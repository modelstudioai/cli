import { randomUUID } from "node:crypto";
import type { Archive } from "../v3/runtime.ts";
import { journalParts } from "../v3/governance.ts";
import type { Job } from "../v3/jobs.ts";
import { digest } from "../v3/store.ts";
import { externalChatReference } from "../v3/privacy.ts";
import {
  estimateTokens,
  isCaptureDisabledByEnv,
  ScopeSchema,
  type DreamOperation,
  type InboxItem,
  type Scope,
} from "../shared/index.ts";
import type { LocalMemoryDocument } from "../store/index.ts";
import type { ContextEngine } from "./context-engine.ts";
import { findLatestCronMatch } from "./scheduler.ts";
import type { LlmProvider } from "../adapters/llm/index.ts";
import type { BailianMemoryAdapter } from "../adapters/bailian/index.ts";

const CATCHUP_RETRY_BACKOFF_MS = [60_000, 300_000, 900_000] as const;

function getDocumentEarliestMs(doc: LocalMemoryDocument): number {
  const validFromMs = doc.frontmatter.valid_from ? Date.parse(doc.frontmatter.valid_from) : NaN;
  if (!Number.isNaN(validFromMs)) {
    return Math.min(validFromMs, doc.mtimeMs);
  }
  return doc.mtimeMs;
}

/**
 * Strip `scope: private` sections (or whole private daily files) before sending to cloud LLM
 * when `dream.includePrivate` is disabled (default: false).
 */
export function filterDailyContentForDream(
  doc: LocalMemoryDocument,
  includePrivate: boolean,
): string | null {
  const lines = doc.body.split("\n");
  const preamble: string[] = [];
  const sections: string[][] = [];
  let current: string[] | null = null;

  for (const line of lines) {
    if (line.startsWith("### ")) {
      if (current) sections.push(current);
      current = [line];
    } else if (current) {
      current.push(line);
    } else {
      preamble.push(line);
    }
  }
  if (current) sections.push(current);

  if (sections.length === 0) {
    return (!includePrivate && doc.scope === "private") || externalChatReference(doc.body)
      ? null
      : doc.body;
  }

  if (externalChatReference(preamble.join("\n"))) preamble.length = 0;
  const keptSections = sections.filter((sec) => {
    if (externalChatReference(sec.join("\n"))) return false;
    const metaLine = sec.find((l) => l.trimStart().startsWith(">"));
    // These entries already have a dedicated Memory or Knowledge route.
    if (metaLine && /source: dingtalk:\/\/(chat|minutes|doc)\//.test(metaLine)) return false;
    if (includePrivate) return true;
    if (!metaLine) {
      return doc.scope !== "private";
    }
    const match = /\bscope:\s*([a-zA-Z0-9_-]+)/i.exec(metaLine);
    if (!match) {
      return doc.scope !== "private";
    }
    const parsed = ScopeSchema.safeParse(match[1]);
    const entryScope: Scope = parsed.success ? parsed.data : doc.scope;
    return entryScope !== "private";
  });

  if (keptSections.length === 0) {
    return null;
  }

  const out = [...preamble, ...keptSections.map((s) => s.join("\n"))].join("\n").trim();
  return out.length > 0 ? `${out}\n` : null;
}

export interface DreamRunResult {
  governance?: { state: string; count: number };
  cloud?: {
    state: string;
    count: number;
    jointCandidates?: number;
    job?: string;
    legacyBySource?: Record<string, number>;
    coveredBySource?: Record<string, number>;
    duplicateBySource?: Record<string, number>;
  };
  reason?: "disabled";
  dryRun: boolean;
  scannedDailyFiles: string[];
  applied: Array<{ type: string; id: string; relPath: string; cloudSynced: boolean }>;
  queuedToInbox: InboxItem[];
  interests: string[];
  checkpoint: string | null;
}

export type DreamCatchUpReason =
  | "disabled"
  | "no_eligible_daily_logs"
  | "not_due"
  | "cooldown"
  | "completed"
  | "failed";

export interface DreamCatchUpResult {
  triggered: boolean;
  reason: DreamCatchUpReason;
  matchedWindow?: string;
  nextRetryAt?: string;
  result?: DreamRunResult;
  error?: string;
}

export class DreamEngine {
  private readonly archive?: Archive;
  private readonly engine: ContextEngine;
  private readonly llm: LlmProvider;
  private readonly bailianMemory?: BailianMemoryAdapter;
  private retryState: { windowMin: number; attempts: number; nextRetryAtMs: number } | null = null;

  constructor(options: {
    archive?: Archive;
    engine: ContextEngine;
    llm: LlmProvider;
    bailianMemory?: BailianMemoryAdapter;
  }) {
    this.engine = options.engine;
    this.archive = options.archive;
    this.llm = options.llm;
    this.bailianMemory = options.bailianMemory;
  }

  /**
   * Evaluates whether a scheduled Cron window (e.g. `0 23 * * *`) has occurred since the last
   * `dreamCheckpoint` AND since the earliest undreamed eligible `daily/*.md` note.
   * Covers on-time 23:00 ticks, macOS lid-closed sleep/wake gaps, and daemon cold starts.
   */
  isCatchUpDue(options: { now?: Date; ignoreCooldown?: boolean } = {}): {
    due: boolean;
    reason: DreamCatchUpReason;
    matchedWindow?: Date;
    nextRetryAt?: Date;
  } {
    const now = options.now ?? new Date();
    const nowMs = now.getTime();
    const cfg = this.engine.getConfig();
    if (isCaptureDisabledByEnv() || !cfg.dream.enabled || cfg.v3?.mode === "readonly") {
      return { due: false, reason: "disabled" };
    }
    const cloud = this.archive?.cloudDream;
    if (cloud?.enabled()) {
      const since = cloud.status().since ?? nowMs;
      const minute = Math.floor(nowMs / 60000);
      const window = findLatestCronMatch(
        cfg.dream.cron,
        Math.max(Math.ceil(since / 60000), minute - 7 * 1440),
        minute,
      );
      if (
        window &&
        !this.archive?.store.get("window", String(Math.floor(window.getTime() / 60000)))
      )
        return { due: true, reason: "completed", matchedWindow: window };
      if (cloud.due(nowMs)) return { due: true, reason: "completed", matchedWindow: now };
    }
    if (
      this.archive?.store
        .all<Job>("job")
        .some(
          (job) =>
            job.action === "segment" &&
            (((job.state === "delay" || job.state === "ready") && job.due <= nowMs) ||
              (job.state === "leased" && job.expires <= nowMs)),
        )
    ) {
      return { due: true, reason: "completed", matchedWindow: now };
    }

    const state = this.engine.stateStore.loadState();

    const rawDailyDocs = this.engine.mdStore.listDailyDocumentsSince(
      state.dreamCheckpoint,
      cfg.dream.scanDays,
      nowMs,
    );
    const eligibleDocs = rawDailyDocs.filter(
      (doc) => filterDailyContentForDream(doc, cfg.dream.includePrivate) !== null,
    );
    if (eligibleDocs.length === 0) {
      return { due: false, reason: "no_eligible_daily_logs" };
    }

    const nowMin = Math.floor(nowMs / 60_000);
    const checkpointMs = state.dreamCheckpoint ? Date.parse(state.dreamCheckpoint) : NaN;
    const checkpointMinBound = !Number.isNaN(checkpointMs)
      ? Math.floor(checkpointMs / 60_000) + 1
      : Number.NEGATIVE_INFINITY;

    const earliestDocMs = Math.min(...eligibleDocs.map(getDocumentEarliestMs));
    const docMinBound = Math.floor(earliestDocMs / 60_000);
    const maxLookbackMinutes = cfg.dream.scanDays * 24 * 60;
    const minBound = Math.max(checkpointMinBound, docMinBound, nowMin - maxLookbackMinutes);

    const matchedWindow = findLatestCronMatch(cfg.dream.cron, minBound, nowMin);
    if (!matchedWindow) {
      return { due: false, reason: "not_due" };
    }

    const matchedMin = Math.floor(matchedWindow.getTime() / 60_000);
    if (this.archive?.store.get("window", String(matchedMin)))
      return { due: false, reason: "not_due" };
    if (
      this.retryState &&
      this.retryState.windowMin === matchedMin &&
      nowMs < this.retryState.nextRetryAtMs
    ) {
      return {
        due: false,
        reason: "cooldown",
        matchedWindow,
        nextRetryAt: new Date(this.retryState.nextRetryAtMs),
      };
    }

    return { due: true, reason: "completed", matchedWindow };
  }

  /**
   * Runs Auto Dream if a scheduled window is currently due or was missed while the laptop was asleep/offline.
   * Uses a `1m -> 5m -> 15m` backoff if network/Wi-Fi is transiently unavailable right after wake.
   */
  async maybeCatchUp(
    options: { now?: Date; ignoreCooldown?: boolean; localOnly?: boolean } = {},
  ): Promise<DreamCatchUpResult> {
    const now = options.now ?? new Date();
    const check = this.isCatchUpDue(options);
    if (!check.due || !check.matchedWindow) {
      return {
        triggered: false,
        reason: check.reason,
        matchedWindow: check.matchedWindow?.toISOString(),
        nextRetryAt: check.nextRetryAt?.toISOString(),
      };
    }

    const matchedMin = Math.floor(check.matchedWindow.getTime() / 60_000);
    const windowIso = check.matchedWindow.toISOString();
    this.engine.logger.info({
      module: "dream",
      event: "catchup.triggered",
      message: `Auto Dream catch-up due for scheduled window ${windowIso}`,
      meta: { matchedWindow: windowIso },
    });
    try {
      const result = await this.run({
        dryRun: false,
        now,
        localOnly: options.localOnly,
        window: windowIso,
      });
      if (this.archive && !result.reason && result.cloud?.state !== "claimed")
        this.archive.store.put("window", String(matchedMin), true);
      this.retryState = null;
      return {
        triggered: true,
        reason: "completed",
        matchedWindow: windowIso,
        result,
      };
    } catch (err) {
      const prevAttempts =
        this.retryState && this.retryState.windowMin === matchedMin ? this.retryState.attempts : 0;
      const attempts = prevAttempts + 1;
      const backoffMs =
        CATCHUP_RETRY_BACKOFF_MS[Math.min(attempts - 1, CATCHUP_RETRY_BACKOFF_MS.length - 1)]!;
      const nextRetryAtMs = now.getTime() + backoffMs;
      const nextRetryAtIso = new Date(nextRetryAtMs).toISOString();
      const errMsg = err instanceof Error ? err.message : String(err);
      this.retryState = { windowMin: matchedMin, attempts, nextRetryAtMs };

      this.engine.logger.warn({
        module: "dream",
        event: "catchup.retry_scheduled",
        message: `Auto Dream catch-up failed (attempt ${attempts}); next retry at ${nextRetryAtIso}: ${errMsg}`,
        meta: {
          matchedWindow: windowIso,
          attempts,
          backoffMs,
          nextRetryAt: nextRetryAtIso,
        },
      });

      return {
        triggered: false,
        reason: "failed",
        matchedWindow: windowIso,
        nextRetryAt: nextRetryAtIso,
        error: errMsg,
      };
    }
  }

  async run(
    options: { dryRun?: boolean; now?: Date; localOnly?: boolean; window?: string } = {},
  ): Promise<DreamRunResult> {
    const started = Date.now();
    try {
      const result = await this.execute(options);
      if (!result.reason)
        this.engine.logger.info({
          module: "dream",
          event: result.dryRun ? "run.preview" : "run.completed",
          durationMs: Date.now() - started,
          message: "Dream run finished",
          meta: {
            scanned: result.scannedDailyFiles.length,
            applied: result.applied.length,
            pending: result.queuedToInbox.length,
            governance: result.governance?.state,
            cloud: result.cloud?.state,
          },
        });
      return result;
    } catch (error) {
      this.engine.logger.warn({
        module: "dream",
        event: "run.failed",
        durationMs: Date.now() - started,
        message: "Dream run failed",
      });
      throw error;
    }
  }
  private async execute(options: {
    window?: string;
    dryRun?: boolean;
    now?: Date;
    localOnly?: boolean;
  }): Promise<DreamRunResult> {
    const start = Date.now();
    const refNow = options.now ?? new Date();
    const dryRun = options.dryRun ?? false;
    const cfg = this.engine.getConfig();
    const state = this.engine.stateStore.loadState();
    if (!cfg.dream.enabled || cfg.v3?.mode === "readonly") {
      return {
        dryRun,
        reason: "disabled",
        scannedDailyFiles: [],
        applied: [],
        queuedToInbox: [],
        interests: [],
        checkpoint: state.dreamCheckpoint,
      };
    }

    if (cfg.v3 || this.archive) {
      const archive = this.archive;
      if (
        !archive ||
        !cfg.v3 ||
        cfg.v3.tenant !== archive.options.tenant ||
        cfg.v3.principal !== archive.options.principal
      ) {
        throw new Error("V3 scope changed, restart required / 身份变更需重启");
      }
      const cutoff = refNow.getTime() - cfg.dream.scanDays * 86400000;
      const pending = archive.journal.pendingKeys();
      const docs = this.engine.mdStore.listDailyDocumentsSince(
        null,
        pending.size ? Infinity : cfg.dream.scanDays,
        refNow.getTime(),
      );
      const parts = docs.flatMap((doc) =>
        journalParts(doc.relPath, doc.body)
          .filter((part) => doc.mtimeMs >= cutoff || pending.has(archive.journal.segmentKey(part)))
          .filter((part) => !/^\s*# Daily Log[^\n]*\s*$/u.test(part.text))
          .map((part) => ({ ...part, private: part.private || doc.scope === "private" })),
      );
      archive.journal.enabled = true;
      const governance = await archive.journal.run(
        parts,
        async (evidence) => {
          const part = parts.find(
            (item) => item.anchor === evidence.segment && digest(item.text) === evidence.hash,
          );
          if (!part) throw new Error("invalid");
          // Daily notes are not a model grant. Keep original evidence for local review only.
          archive.store.put("review", evidence.key, {
            source: evidence.source,
            evidence: evidence.key,
            reason: "journal",
          });
        },
        { preview: dryRun, limit: cfg.dream.maxUnits },
      );
      return {
        dryRun,
        governance,
        cloud: options.localOnly
          ? undefined
          : await archive.cloudDream?.run(dryRun, cfg.dream.maxUnits, options.window),
        scannedDailyFiles: docs.map((doc) => doc.relPath),
        applied: [],
        queuedToInbox: [],
        interests: [],
        checkpoint: state.dreamCheckpoint,
      };
    }
    const rawDailyDocs = this.engine.mdStore.listDailyDocumentsSince(
      state.dreamCheckpoint,
      cfg.dream.scanDays,
      refNow.getTime(),
    );
    const includePrivate = cfg.dream.includePrivate;
    const preparedDaily = rawDailyDocs
      .map((doc) => {
        const filtered = filterDailyContentForDream(doc, includePrivate);
        return filtered ? { relPath: doc.relPath, content: filtered } : null;
      })
      .filter((x): x is { relPath: string; content: string } => x !== null);

    if (preparedDaily.length === 0) {
      return {
        dryRun,
        scannedDailyFiles: [],
        applied: [],
        queuedToInbox: [],
        interests: this.engine.mdStore.readInterests().topics,
        checkpoint: state.dreamCheckpoint,
      };
    }

    const existingDigest = this.engine.index
      .listAll()
      .filter(
        (d) =>
          (d.kind === "personal" || d.kind === "procedure" || d.kind === "wiki") &&
          !d.frontmatter.valid_until &&
          (includePrivate || d.scope !== "private"),
      )
      .map((d) => ({
        id: d.id,
        kind: d.kind,
        title: d.title,
        summary: d.summary,
        scope: d.scope,
      }));

    const llmOutput = await this.llm.distillDream(
      preparedDaily,
      existingDigest,
      cfg.dream.maxUnits,
    );

    const boundedOps = llmOutput.operations
      .filter((op) => includePrivate || op.scope !== "private")
      .slice(0, cfg.dream.maxUnits);
    const applied: DreamRunResult["applied"] = [];
    const queuedToInbox: InboxItem[] = [];

    if (dryRun) {
      for (const op of boundedOps) {
        if (this.requiresHumanApproval(op)) {
          queuedToInbox.push(this.toInboxItem(op));
        } else {
          applied.push({
            type: op.type,
            id: op.targetId ?? op.title,
            relPath: `digest/${op.targetKind}/${op.title}.md`,
            cloudSynced: false,
          });
        }
      }
      return {
        dryRun: true,
        scannedDailyFiles: preparedDaily.map((d) => d.relPath),
        applied,
        queuedToInbox,
        interests: llmOutput.interests,
        checkpoint: state.dreamCheckpoint,
      };
    }

    const newCheckpoint = refNow.toISOString();
    await this.engine.queue.enqueue(`dream:${newCheckpoint.slice(0, 16)}`, async () => {
      for (const op of boundedOps) {
        if (this.requiresHumanApproval(op)) {
          const item = this.toInboxItem(op);
          this.engine.stateStore.addInboxItem(item);
          queuedToInbox.push(item);
          continue;
        }

        if (op.type === "updates") {
          const result = await this.applySoftSupersede(op);
          applied.push(result);
        } else {
          const result = await this.applyExtend(op);
          applied.push(result);
        }
      }

      if (llmOutput.interests.length > 0) {
        this.engine.mdStore.writeInterests(llmOutput.interests);
      }

      this.engine.stateStore.updateState((s) => {
        s.dreamCheckpoint = newCheckpoint;
      });
      this.engine.reindex();
    });

    const durationMs = Date.now() - start;
    this.engine.sidecar.appendTrace({
      traceId: randomUUID(),
      timestamp: new Date().toISOString(),
      kind: "dream",
      scopes: includePrivate ? ["default", "private"] : ["default"],
      tier: "N/A",
      hitCount: applied.length + queuedToInbox.length,
      sources: preparedDaily.map((d) => d.relPath),
      latencyMs: durationMs,
      approxTokens: estimateTokens(JSON.stringify(boundedOps)),
      note: `applied=${applied.length}, inbox=${queuedToInbox.length}`,
    });

    this.engine.logger.info({
      module: "dream",
      event: "run.completed",
      message: `Auto Dream distilled ${preparedDaily.length} daily files -> applied=${applied.length}, inbox=${queuedToInbox.length}`,
      durationMs,
      meta: {
        scannedFiles: preparedDaily.map((d) => d.relPath),
        appliedCount: applied.length,
        inboxCount: queuedToInbox.length,
        checkpoint: newCheckpoint,
      },
    });

    return {
      dryRun: false,
      scannedDailyFiles: preparedDaily.map((d) => d.relPath),
      applied,
      queuedToInbox,
      interests: llmOutput.interests,
      checkpoint: newCheckpoint,
    };
  }

  private requiresHumanApproval(op: DreamOperation): boolean {
    return op.type === "derives" || op.targetKind === "profile" || op.targetKind === "skill";
  }

  private toInboxItem(op: DreamOperation): InboxItem {
    const kind =
      op.targetKind === "profile"
        ? "profile_update"
        : op.targetKind === "skill"
          ? "skill_update"
          : "digest_derive";
    const existing = op.targetId ? this.engine.index.getById(op.targetId) : undefined;
    const targetPath =
      op.targetKind === "profile"
        ? "profile.md"
        : op.targetKind === "skill"
          ? `skills/${op.title}.md`
          : (existing?.relPath ?? `digest/${op.targetKind}/${op.title}.md`);

    return {
      id: `inbox_${randomUUID().slice(0, 8)}`,
      createdAt: new Date().toISOString(),
      status: "pending",
      kind,
      scope: op.scope,
      title: op.title,
      reason: `Auto Dream (${op.type}) derived from ${op.source}`,
      source: op.source,
      trust: "dream",
      payload: {
        targetPath,
        before:
          existing?.body ??
          (op.targetKind === "profile" ? this.engine.mdStore.readProfile() : undefined),
        after: op.content,
        metadata: {
          summary: op.summary,
          targetKind: op.targetKind,
          links: op.links,
        },
      },
    };
  }

  private async applySoftSupersede(
    op: DreamOperation,
  ): Promise<{ type: string; id: string; relPath: string; cloudSynced: boolean }> {
    const now = new Date().toISOString();
    const targetKind =
      op.targetKind === "personal" || op.targetKind === "procedure" || op.targetKind === "wiki"
        ? op.targetKind
        : "wiki";

    const oldDoc = op.targetId ? this.engine.index.getById(op.targetId) : undefined;
    const newDoc = this.engine.mdStore.writeDigestEntry({
      kind: targetKind,
      title: op.title,
      summary: op.summary,
      content: op.content,
      scope: op.scope,
      source: op.source,
      trust: "dream",
      links: op.links,
      validFrom: now,
    });

    if (oldDoc) {
      this.engine.mdStore.markDocumentSuperseded(oldDoc.absPath, newDoc.id, now);
      if (oldDoc.frontmatter.cloud_node_id && this.bailianMemory?.isConfigured()) {
        await this.bailianMemory
          .softInvalidate(oldDoc.frontmatter.cloud_node_id, oldDoc.summary, now, newDoc.id)
          .catch((err: unknown) => {
            this.engine.logger.warn({
              module: "dream",
              event: "cloud.soft_invalidate_failed",
              message: `Failed to soft-invalidate cloud memory node "${oldDoc.frontmatter.cloud_node_id}": ${err instanceof Error ? err.message : String(err)}`,
              meta: { oldDocId: oldDoc.id, newDocId: newDoc.id },
            });
            return undefined;
          });
      }
    }

    const syncRes = await this.maybeSyncToBailianMemory(
      op.scope,
      op.content,
      op.summary,
      op.source,
      now,
    );
    if (syncRes.memoryNodeId) {
      this.engine.mdStore.setDocumentCloudNodeId(newDoc.absPath, syncRes.memoryNodeId);
    }

    return {
      type: "updates",
      id: newDoc.id,
      relPath: newDoc.relPath,
      cloudSynced: syncRes.synced,
    };
  }

  private async applyExtend(
    op: DreamOperation,
  ): Promise<{ type: string; id: string; relPath: string; cloudSynced: boolean }> {
    const targetKind =
      op.targetKind === "personal" || op.targetKind === "procedure" || op.targetKind === "wiki"
        ? op.targetKind
        : "wiki";
    const existing = op.targetId ? this.engine.index.getById(op.targetId) : undefined;

    let doc;
    if (existing) {
      doc = this.engine.mdStore.appendToDocument(existing.absPath, op.content, op.links);
    } else {
      doc = this.engine.mdStore.writeDigestEntry({
        kind: targetKind,
        title: op.title,
        summary: op.summary,
        content: op.content,
        scope: op.scope,
        source: op.source,
        trust: "dream",
        links: op.links,
      });
    }

    const syncRes = await this.maybeSyncToBailianMemory(
      op.scope,
      op.content,
      op.summary,
      op.source,
    );
    if (syncRes.memoryNodeId && !doc.frontmatter.cloud_node_id) {
      this.engine.mdStore.setDocumentCloudNodeId(doc.absPath, syncRes.memoryNodeId);
    }

    return { type: "extends", id: doc.id, relPath: doc.relPath, cloudSynced: syncRes.synced };
  }

  private async maybeSyncToBailianMemory(
    scope: Scope,
    content: string,
    summary: string,
    source: string,
    validFrom?: string,
  ): Promise<{ synced: boolean; memoryNodeId?: string }> {
    const cfg = this.engine.getConfig();
    if (
      cfg.v3 ||
      (scope === "private" && !cfg.bailian.syncPrivate) ||
      !this.bailianMemory?.isConfigured()
    ) {
      return { synced: false };
    }
    try {
      const res = await this.bailianMemory.addMemory({
        content,
        summary,
        scope,
        source,
        validFrom,
      });
      return { synced: Boolean(res), memoryNodeId: res?.memoryNodeId };
    } catch (err) {
      this.engine.logger.warn({
        module: "dream",
        event: "cloud.sync_memory_failed",
        message: `Failed to sync Dream digest entry to Bailian Memory (saved locally): ${err instanceof Error ? err.message : String(err)}`,
        meta: { scope, source },
      });
      return { synced: false };
    }
  }
}
