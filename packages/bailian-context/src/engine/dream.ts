import { randomUUID } from "node:crypto";
import {
  estimateTokens,
  ScopeSchema,
  type DreamOperation,
  type InboxItem,
  type Scope,
} from "../shared/index.ts";
import type { LocalMemoryDocument } from "../store/index.ts";
import type { ContextEngine } from "./context-engine.ts";
import type { LlmProvider } from "../adapters/llm/index.ts";
import type { BailianMemoryAdapter } from "../adapters/bailian/index.ts";

/**
 * Strip `scope: private` sections (or whole private daily files) before sending to cloud LLM
 * when `dream.includePrivate` is disabled (default: false).
 */
export function filterDailyContentForDream(
  doc: LocalMemoryDocument,
  includePrivate: boolean,
): string | null {
  if (includePrivate) {
    return doc.body;
  }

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
    return doc.scope === "private" ? null : doc.body;
  }

  const keptSections = sections.filter((sec) => {
    const metaLine = sec.find((l) => l.trimStart().startsWith(">"));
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
  dryRun: boolean;
  scannedDailyFiles: string[];
  applied: Array<{ type: string; id: string; relPath: string; cloudSynced: boolean }>;
  queuedToInbox: InboxItem[];
  interests: string[];
  checkpoint: string | null;
}

export class DreamEngine {
  private readonly engine: ContextEngine;
  private readonly llm: LlmProvider;
  private readonly bailianMemory?: BailianMemoryAdapter;

  constructor(options: {
    engine: ContextEngine;
    llm: LlmProvider;
    bailianMemory?: BailianMemoryAdapter;
  }) {
    this.engine = options.engine;
    this.llm = options.llm;
    this.bailianMemory = options.bailianMemory;
  }

  async run(options: { dryRun?: boolean } = {}): Promise<DreamRunResult> {
    const start = Date.now();
    const dryRun = options.dryRun ?? false;
    const cfg = this.engine.getConfig();
    const state = this.engine.stateStore.loadState();

    const rawDailyDocs = this.engine.mdStore.listDailyDocumentsSince(
      state.dreamCheckpoint,
      cfg.dream.scanDays,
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

    const newCheckpoint = new Date().toISOString();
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

    this.engine.sidecar.appendTrace({
      traceId: randomUUID(),
      timestamp: new Date().toISOString(),
      kind: "dream",
      scopes: includePrivate ? ["default", "private"] : ["default"],
      tier: "N/A",
      hitCount: applied.length + queuedToInbox.length,
      sources: preparedDaily.map((d) => d.relPath),
      latencyMs: Date.now() - start,
      approxTokens: estimateTokens(JSON.stringify(boundedOps)),
      note: `applied=${applied.length}, inbox=${queuedToInbox.length}`,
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
          .catch(() => undefined);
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
    if ((scope === "private" && !cfg.bailian.syncPrivate) || !this.bailianMemory?.isConfigured()) {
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
    } catch {
      return { synced: false };
    }
  }
}
