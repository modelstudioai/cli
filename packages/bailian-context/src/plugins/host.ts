import { options as searchSettings, switches } from "./dingtalk-dws/search.ts";
import { createHash, randomUUID } from "node:crypto";
import type { Archive } from "../v3/runtime.ts";
import { type DwsInput, type GroupReference, messageBody } from "../v3/dws-cloud.ts";
import { archiveRestriction, excludedFromArchive } from "../v3/privacy.ts";
import { access as sourceAccess, scopeId, rememberObject } from "../v3/source-policy.ts";
import { dwsAuto, dwsChannel } from "../v3/permissions.ts";
import { keyOf } from "../v3/store.ts";
import type { Evidence } from "../v3/registry.ts";
import { DwsIngress } from "../v3/dws.ts";
import { isDeepStrictEqual } from "node:util";
import { pctxEntry } from "../v3/meter.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertPathWithinDir,
  ContextError,
  isCaptureDisabledByEnv,
  isScopeAllowed,
  slugify,
  sha256Text,
  type InboxItem,
  type PluginEntryConfig,
  type Scope,
  formatDateYmd,
} from "../shared/index.ts";
import type { ContextEngine, DirtyFlusher, PointerResolver } from "../engine/index.ts";
import { HeuristicLlmProvider, type LlmProvider } from "../adapters/llm/index.ts";
import type {
  BailianKnowledgeAdapter,
  BailianMemoryAdapter,
  BailianParsexAdapter,
} from "../adapters/bailian/index.ts";
import type {
  ActiveSignal,
  ArtifactRef,
  ContextSourcePlugin,
  PluginDoctorResult,
  PluginHealthStatus,
  PluginHostContext,
  PointerResolution,
  StandardMessage,
} from "./contract.ts";

interface DirtyBucketRecord {
  dirty: boolean;
  eventCount: number;
  lastEventAt: string;
  lastProcessedAt: string;
  hasAtMe: boolean;
  bucketName?: string;
}

interface PluginStateSlice extends Record<string, unknown> {
  buckets?: Record<string, DirtyBucketRecord>;
  resumedSince?: string;
  pausedAt?: string;
  lastAliveAt?: string;
}

const bucketRetryReason = "Bucket write failed, retry pending / 写入失败，等待重试";

interface ActivePluginRuntime {
  inheritDws?: boolean;
  localIngress?: DwsIngress;
  id: string;
  entry: PluginEntryConfig;
  plugin: ContextSourcePlugin;
  status: PluginHealthStatus;
  reason?: string;
  timers: Map<string, ReturnType<typeof setTimeout>>;
}

export interface PluginStatusSummary {
  id: string;
  enabled: boolean;
  source: string;
  scope: Scope;
  status: PluginHealthStatus;
  reason?: string;
  schemes: string[];
  dirtyBuckets: string[];
  mode?: "poll" | "live";
  lastPollAt?: string;
  lastEventAt?: string;
}

export interface PluginHostOptions {
  archiveDws?: (input: DwsInput) => Promise<string | undefined>;
  inheritDws?: boolean;
  archive?: Archive;
  engine: ContextEngine;
  llm: LlmProvider;
  bailianMemory?: BailianMemoryAdapter;
  bailianKnowledge?: BailianKnowledgeAdapter;
  bailianParsex?: BailianParsexAdapter;
  debounceMs?: number;
  maxEventsBeforeFlush?: number;
  builtinLoaders?: Record<string, () => Promise<ContextSourcePlugin>>;
}

export class PluginHost implements DirtyFlusher, PointerResolver {
  private readonly engine: ContextEngine;
  private readonly llm: LlmProvider;
  private readonly bailianMemory?: BailianMemoryAdapter;
  private readonly archive?: Archive;
  private readonly inheritDws: boolean;
  private readonly archiveDws?: PluginHostOptions["archiveDws"];
  private readonly bailianKnowledge?: BailianKnowledgeAdapter;
  private readonly bailianParsex?: BailianParsexAdapter;
  private readonly debounceMs: number;
  private readonly maxEventsBeforeFlush: number;
  private readonly builtinLoaders: Record<string, () => Promise<ContextSourcePlugin>>;

  private active = new Map<string, ActivePluginRuntime>();
  private schemeToPlugin = new Map<string, string>();

  constructor(options: PluginHostOptions) {
    this.archive = options.archive;
    this.inheritDws = options.inheritDws === true;
    this.archiveDws = options.archiveDws;
    this.engine = options.engine;
    this.llm = options.llm;
    this.bailianMemory = options.bailianMemory;
    this.bailianKnowledge = options.bailianKnowledge;
    this.bailianParsex = options.bailianParsex;
    this.debounceMs = options.debounceMs ?? 4 * 60_000;
    this.maxEventsBeforeFlush = options.maxEventsBeforeFlush ?? 20;
    this.builtinLoaders = {
      "builtin:dingtalk-dws": async () => {
        const mod = await import("./dingtalk-dws/index.ts");
        return mod.createDingtalkDwsPlugin();
      },
      ...options.builtinLoaders,
    };
  }

  registerBuiltin(sourceKey: string, loader: () => Promise<ContextSourcePlugin>): void {
    this.builtinLoaders[sourceKey] = loader;
  }

  async startAll(): Promise<void> {
    if (isCaptureDisabledByEnv()) return;
    const cfg = this.engine.getConfig();
    for (const [id, entry] of Object.entries(cfg.plugins)) {
      if (!entry.enabled) continue;
      await this.startSinglePlugin(id, entry);
    }
  }

  async stopAll(): Promise<void> {
    const ids = [...this.active.keys()];
    for (const id of ids) {
      await this.stopSinglePlugin(id);
    }
  }

  async reload(): Promise<PluginStatusSummary[]> {
    await this.stopAll();
    await this.startAll();
    return this.listPlugins();
  }

  listPlugins(): PluginStatusSummary[] {
    const cfg = this.engine.getConfig();
    const state = this.engine.stateStore.loadState();

    return Object.entries(cfg.plugins).map(([id, entry]) => {
      const runtime = this.active.get(id);
      const slice = (state.plugins[id] ?? {}) as PluginStateSlice;
      const dirtyBuckets = Object.entries(slice.buckets ?? {})
        .filter(([, b]) => b.dirty)
        .map(([k]) => k);

      return {
        id,
        enabled: entry.enabled,
        source: entry.source,
        scope: entry.scope,
        status: runtime?.status ?? "stopped",
        reason: runtime?.reason,
        ...(entry.source === "builtin:dingtalk-dws"
          ? {
              mode: entry.config.mode === "poll" ? ("poll" as const) : ("live" as const),
              lastPollAt: (slice.history as { lastPollAt?: string } | undefined)?.lastPollAt,
              lastEventAt: Object.values(slice.buckets ?? {})
                .map((b) => b.lastEventAt)
                .sort()
                .at(-1),
            }
          : {}),
        schemes: runtime?.plugin.schemes ? [...runtime.plugin.schemes] : [],
        dirtyBuckets,
      };
    });
  }

  async doctorPlugin(id: string): Promise<PluginDoctorResult> {
    const cfg = this.engine.getConfig();
    const entry = cfg.plugins[id];
    if (!entry) {
      throw new ContextError("NOT_FOUND", `Plugin "${id}" is not registered in config.json.`, 404);
    }
    const plugin = await this.loadPluginModule(entry.source);
    return plugin.doctor(entry.config);
  }

  async enablePlugin(
    id: string,
    options: { skipDoctor?: boolean; start?: boolean; since?: string } = {},
  ): Promise<PluginStatusSummary> {
    const cfg = this.engine.getConfig();
    const entry = cfg.plugins[id];
    if (!entry) {
      throw new ContextError("NOT_FOUND", `Plugin "${id}" is not registered in config.json.`, 404);
    }

    if (
      options.since !== undefined &&
      (entry.enabled ||
        entry.source !== "builtin:dingtalk-dws" ||
        entry.config.mode !== "poll" ||
        !Number.isFinite(Date.parse(options.since)) ||
        Date.parse(options.since) > Date.now())
    ) {
      throw new ContextError(
        "INVALID_INPUT",
        "--since requires a past timestamp and a disabled DingTalk plugin in poll mode.",
        400,
      );
    }
    if (!options.skipDoctor) {
      const check = await this.doctorPlugin(id);
      if (!check.ok) {
        throw new ContextError(
          "PLUGIN_ERROR",
          `Plugin "${id}" doctor check failed: ${check.details.join("; ")}`,
          400,
          check,
        );
      }
    }

    if (!entry.enabled && entry.source === "builtin:dingtalk-dws") {
      if (cfg.dingtalkArchive?.mode === "auto") cfg.dingtalkArchive.since = Date.now();
      this.patchPluginState(id, (s) => {
        delete s.history;
        s.historyStart = {
          profile: entry.config.profile,
          since: new Date(options.since ?? Date.now()).toISOString(),
        };
        if (s.pausedAt) {
          s.resumedSince = new Date().toISOString();
          for (const b of Object.values(s.buckets ?? {})) {
            b.lastProcessedAt = s.resumedSince;
            b.dirty = false;
            b.eventCount = 0;
          }
          delete s.pausedAt;
        }
      });
    }
    entry.enabled = true;
    this.engine.stateStore.saveConfig(cfg);
    await this.stopSinglePlugin(id);
    if (options.start !== false) await this.startSinglePlugin(id, entry);

    return this.listPlugins().find((p) => p.id === id)!;
  }

  setSearch(key: unknown, enabled: unknown) {
    const cfg = this.engine.getConfig(),
      entry = cfg.plugins["dingtalk-dws"];
    if (
      entry?.source !== "builtin:dingtalk-dws" ||
      typeof key !== "string" ||
      !switches.some((option) => option === key) ||
      typeof enabled !== "boolean"
    )
      throw new ContextError("INVALID_INPUT", "Invalid search setting / 无效检索选项", 400);
    entry.config[key] = enabled;
    this.engine.stateStore.saveConfig(cfg);
    return searchSettings(entry.config);
  }
  async setMode(id: string, mode: unknown): Promise<PluginStatusSummary> {
    const cfg = this.engine.getConfig();
    const entry = cfg.plugins[id];
    if (entry?.source !== "builtin:dingtalk-dws" || (mode !== "poll" && mode !== "live")) {
      throw new ContextError("INVALID_INPUT", "Expected dingtalk-dws mode live or poll.", 400);
    }
    const runtime = this.active.get(id);
    if (entry.enabled && runtime && (entry.config.mode ?? "live") !== mode) {
      if (!runtime.plugin.switchMode) throw new Error("Plugin does not support mode switching");
      await runtime.plugin.switchMode(mode);
    }
    const latest = this.engine.getConfig();
    latest.plugins[id]!.config.mode = mode;
    this.engine.stateStore.saveConfig(latest);
    if (runtime) {
      runtime.entry.config.mode = mode;
      if (mode === "poll") await this.flushPendingBuckets(id);
    }
    return this.listPlugins().find((p) => p.id === id)!;
  }

  async disablePlugin(id: string): Promise<PluginStatusSummary> {
    const cfg = this.engine.getConfig();
    const entry = cfg.plugins[id];
    if (!entry) {
      throw new ContextError("NOT_FOUND", `Plugin "${id}" is not registered in config.json.`, 404);
    }
    entry.enabled = false;
    this.engine.stateStore.saveConfig(cfg);
    await this.stopSinglePlugin(id);
    if (entry.source === "builtin:dingtalk-dws") {
      this.patchPluginState(id, (s) => {
        s.pausedAt = new Date().toISOString();
      });
    }
    return this.listPlugins().find((p) => p.id === id)!;
  }

  addExternalPlugin(id: string, source: string, scope: Scope = "default"): PluginEntryConfig {
    const cfg = this.engine.getConfig();
    cfg.plugins[id] = {
      enabled: false,
      source,
      scope,
      config: {},
    };
    this.engine.stateStore.saveConfig(cfg);
    return cfg.plugins[id]!;
  }

  async removePlugin(id: string): Promise<void> {
    await this.stopSinglePlugin(id);
    const cfg = this.engine.getConfig();
    if (!cfg.plugins[id]) {
      throw new ContextError("NOT_FOUND", `Plugin "${id}" not found.`, 404);
    }
    delete cfg.plugins[id];
    this.engine.stateStore.saveConfig(cfg);
  }

  async flushDirtyWithTimeout(scopes: readonly Scope[], timeoutMs: number): Promise<number> {
    const targets: Array<{ pluginId: string; bucketId: string }> = [];
    const state = this.engine.stateStore.loadState();

    for (const [pluginId, rt] of this.active) {
      if (!isScopeAllowed(scopes, rt.entry.scope)) continue;
      const slice = (state.plugins[pluginId] ?? {}) as PluginStateSlice;
      for (const [bucketId, bucket] of Object.entries(slice.buckets ?? {})) {
        if (bucket.dirty) {
          targets.push({ pluginId, bucketId });
        }
      }
    }

    if (targets.length === 0) return 0;

    let flushed = 0;
    const work = Promise.allSettled(
      targets.map(async ({ pluginId, bucketId }) => {
        await this.flushBucket(pluginId, bucketId);
        flushed += 1;
      }),
    );

    await Promise.race([work, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
    return flushed;
  }

  async flushBucket(pluginId: string, bucketId: string): Promise<void> {
    if (isCaptureDisabledByEnv()) return;
    const rt = this.active.get(pluginId);
    if (!rt || !rt.plugin.pullMessages) return;

    const timer = rt.timers.get(bucketId);
    if (timer) {
      clearTimeout(timer);
      rt.timers.delete(bucketId);
    }

    await this.engine.queue.enqueue(`plugin:flush:${pluginId}:${bucketId}`, async () => {
      const slice = this.getPluginState(pluginId);
      const bucket = slice.buckets?.[bucketId];
      const snapshotEventCount = bucket?.eventCount ?? 0;
      const sinceIso =
        bucket?.lastProcessedAt ?? new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const untilIso = new Date().toISOString();

      if (rt.inheritDws) {
        this.checkLocalDws(rt);
        if (!rt.localIngress?.accepts(bucketId, "group")) return;
      }
      let messages;
      const flushStart = Date.now();
      try {
        messages = await rt.plugin.pullMessages!(bucketId, sinceIso, untilIso, rt.entry.config);
      } catch (error) {
        rt.status = "degraded";
        rt.reason = error instanceof Error ? error.message : String(error);
        this.engine.logger.warn({
          module: "plugin",
          event: "bucket.pull_failed",
          message: `Plugin "${pluginId}" failed to pull bucket "${bucketId}": ${rt.reason}`,
          durationMs: Date.now() - flushStart,
          meta: { pluginId, bucketId },
        });
        return;
      }

      try {
        if (messages.length)
          await pctxEntry("dws", () =>
            this.writeMessages(rt, bucketId, bucket?.bucketName ?? bucketId, messages, flushStart),
          );
      } catch {
        rt.status = "degraded";
        rt.reason = bucketRetryReason;
        this.engine.logger.warn({
          module: "plugin",
          event: "bucket.write_failed",
          message: rt.reason,
        });
        if (this.active.get(pluginId) === rt && !rt.timers.has(bucketId)) {
          const retry = setTimeout(() => {
            rt.timers.delete(bucketId);
            if (this.active.get(pluginId) === rt) void this.flushBucket(pluginId, bucketId);
          }, 60_000);
          retry.unref();
          rt.timers.set(bucketId, retry);
        }
        return;
      }

      if (rt.reason === bucketRetryReason) {
        rt.status = "running";
        rt.reason = undefined;
      }
      // Advance watermark only after durable write succeeded; preserve dirty flag if new events arrived concurrently!
      let remainingEvents = 0;
      this.patchPluginState(pluginId, (s) => {
        s.buckets = s.buckets ?? {};
        const live = s.buckets[bucketId];
        const liveCount = live?.eventCount ?? 0;
        remainingEvents = Math.max(0, liveCount - snapshotEventCount);
        s.buckets[bucketId] = {
          dirty: remainingEvents > 0,
          eventCount: remainingEvents,
          lastEventAt: live?.lastEventAt ?? bucket?.lastEventAt ?? untilIso,
          lastProcessedAt: untilIso,
          hasAtMe: remainingEvents > 0 ? Boolean(live?.hasAtMe) : false,
          bucketName: live?.bucketName ?? bucket?.bucketName,
        };
      });

      if (remainingEvents > 0 && !rt.timers.has(bucketId)) {
        const t = setTimeout(() => {
          rt.timers.delete(bucketId);
          void this.flushBucket(pluginId, bucketId);
        }, this.debounceMs);
        t.unref?.();
        rt.timers.set(bucketId, t);
      }
    });
  }

  private async autoChat(
    rt: ActivePluginRuntime,
    input: Omit<DwsInput, "valid">,
    authorized: () => boolean,
  ) {
    const archive = this.archive;
    if (
      !archive ||
      !rt.inheritDws ||
      !this.archiveDws ||
      !input.text ||
      archiveRestriction(input.text) ||
      !dwsAuto(this.engine.getConfig())
    )
      return;
    const valid = () => {
      this.checkLocalDws(rt);
      return authorized();
    };
    try {
      if (!valid()) return;
      await pctxEntry("dws", () => this.archiveDws!({ ...input, valid }));
    } catch {
      // Cloud errors must not rewind the collection cursor or repeat a send.
      archive.store.put("review", keyOf(input.original.key, input.kind, input.object), {
        source: input.original.source,
        evidence: input.original.key,
        reason: "dws_cloud_review",
      });
    }
  }

  private async autoChatArtifact(
    rt: ActivePluginRuntime,
    uri: string,
    title: string,
    text: string,
    refs: GroupReference[],
    legacyPermission: boolean,
  ) {
    const ingress = rt.localIngress;
    if (!ingress || !dwsAuto(this.engine.getConfig())) return;
    const { tenant, account } = ingress.policy;
    const minutes = uri.startsWith("dingtalk://poll-minutes/");
    const prefix = minutes ? "poll-minutes" : "poll-doc";
    if (!uri.startsWith("dingtalk://" + prefix + "/" + sha256Text(account) + "/")) return;
    const allowed = rt.entry.config.minutesAutoKb;
    for (const ref of refs) {
      const chatKind = ref.chatKind ?? "group";
      if (!ingress.accepts(ref.conversationId, chatKind)) continue;
      if (
        minutes &&
        Array.isArray(allowed) &&
        allowed.length &&
        !allowed.includes(ref.conversationId)
      )
        continue;
      const key = keyOf(tenant, account, ref.conversationId, ref.messageId);
      const row = ingress.store.get<{ kind: string; sent: number; evidence: string }>(
        "message",
        key,
      );
      if (
        !row ||
        row.sent !== Date.parse(ref.time) ||
        row.kind !== chatKind ||
        !ingress.store.get("dwsChatRef", row.evidence)
      )
        continue;
      const original = ingress.store.require<Evidence>("evidence", row.evidence);
      const body = minutes
        ? text
            .replace(
              /^来源：https:\/\/shanji\.dingtalk\.com\/meeting\/minutes\?taskUuid=\S+$/mu,
              "",
            )
            .trim()
        : text;
      if (
        !body ||
        excludedFromArchive(title, this.engine.getConfig()) ||
        /私密|保密|机密|不得外传|禁止上传|禁止转发|仅限本地|不外传/u.test(title)
      )
        return;
      const channel = chatKind === "private" ? "dingtalk.direct" : "dingtalk.group";
      const sourceName = minutes ? "dingtalk.minutes" : "dingtalk.documents";
      const parents = [scopeId(ingress.store, channel, account, ref.conversationId)];
      const allowedArtifact = () =>
        sourceAccess(ingress.store, channel, parents, row.sent).sync &&
        sourceAccess(ingress.store, sourceName, parents, row.sent).sync &&
        dwsChannel(
          this.engine.getConfig(),
          chatKind,
          row.sent,
          minutes ? "minutes" : "document",
          legacyPermission,
        );
      if (!allowedArtifact()) continue;
      await this.autoChat(
        rt,
        {
          kind: minutes ? "minutes" : "document",
          sourceName,
          parents,
          object: keyOf(uri),
          text: body,
          original,
          sent: row.sent,
          self: false,
        },
        allowedArtifact,
      );
      return;
    }
  }

  private async writeMessages(
    rt: ActivePluginRuntime,
    bucketId: string,
    bucketLabel: string,
    rows: StandardMessage[],
    flushStart: number,
  ) {
    const pluginId = rt.id;
    const dws = rt.entry.source === "builtin:dingtalk-dws";
    const byDay = new Map<string, StandardMessage[][]>();
    if (this.archive || this.engine.getConfig().v3) {
      const archive = this.archive;
      const ingress = archive?.dws ?? rt.localIngress;
      if (rt.inheritDws) this.checkLocalDws(rt);
      const scope = this.engine.getConfig().v3;
      if (
        !archive ||
        !ingress ||
        !dws ||
        scope?.mode !== "shadow" ||
        rt.entry.scope === "private" ||
        scope.tenant !== archive.options.tenant ||
        scope.principal !== archive.options.principal
      )
        return;
      const localRows: StandardMessage[] = [];
      for (const row of rows) {
        const kind = row.chatKind ?? "unknown";
        if (!ingress.accepts(row.bucketId, kind)) continue;
        const sourceName = kind === "private" ? "dingtalk.direct" : "dingtalk.group";
        const parents = [scopeId(archive.store, sourceName, ingress.policy.account, row.bucketId)];
        const limits = sourceAccess(archive.store, sourceName, parents);
        if (!limits.collect && !row.withdrawn) continue;
        const sent = Date.parse(row.timestamp);
        if (!Number.isFinite(sent)) continue;
        const evidenceText = row.attachments?.length ? keyOf(row.text, row.attachments) : row.text;
        const evidence = ingress.ingest({
          chat: row.bucketId,
          kind: row.chatKind ?? "unknown",
          message: row.id,
          version: row.revision ?? sent,
          sent,
          senderId: row.senderId,
          isSelf: rt.inheritDws ? row.isSelf : undefined,
          identityUnknown:
            !rt.inheritDws || row.identityUnknown || row.profile !== ingress.policy.account,
          subjectId: row.subjectId,
          quoted: row.quoted,
          replyTo: row.replyTo,
          blocked:
            !!row.localOnly ||
            row.externalShare === false ||
            row.profile !== ingress.policy.account ||
            !!row.attachments?.length,
          withdrawn: row.withdrawn,
          text: evidenceText,
        });
        if (evidence) {
          if (row.profile === ingress.policy.account && !row.withdrawn && kind !== "unknown")
            rememberObject(
              archive.store,
              this.engine.getConfig(),
              sourceName,
              parents[0],
              kind === "private" ? "私聊联系人" : "群聊",
              row.bucketName,
              evidence.key,
            );
          // Group membership or a download grant alone does not grant cloud sharing.
          const owner =
            row.isSelf === true &&
            !!row.senderId &&
            row.senderId === ingress.policy.account.split(":")[1];
          const trusted =
            !!rt.inheritDws &&
            kind !== "unknown" &&
            row.profile === ingress.policy.account &&
            !row.quoted &&
            !row.withdrawn &&
            !row.localOnly &&
            row.externalShare !== false &&
            (!row.text.trim() || !archiveRestriction(row.text)) &&
            !/撤回|禁止外发|不得外发|禁止分享|禁止转发|禁止外传|仅供内部|未经许可|无权转发/u.test(
              row.text,
            );
          const currentSource = () => {
            const live = sourceAccess(archive.store, sourceName, parents, sent);
            return live.sync && live.version === limits.version;
          };
          const allowedMessage = () =>
            currentSource() &&
            trusted &&
            !!row.senderId?.trim() &&
            dwsChannel(
              this.engine.getConfig(),
              kind,
              sent,
              "message",
              owner || row.externalShare === true,
            );
          if (
            trusted &&
            currentSource() &&
            !limits.private &&
            !excludedFromArchive(row.text, this.engine.getConfig()) &&
            /alidocs\.dingtalk\.com|shanji\.dingtalk\.com|taskUuid|minutesId|dentryUuid|nodeId/iu.test(
              row.text,
            )
          )
            archive.store.put("dwsChatRef", evidence.key, true);
          if (rt.inheritDws && row.attachments?.length) {
            const eligible =
              trusted &&
              !!row.senderId?.trim() &&
              (!row.text.trim() || !excludedFromArchive(row.text, this.engine.getConfig()));
            if (eligible && archive.originals && rt.plugin.readAttachment) {
              for (const att of row.attachments) {
                const allowedAttachment = () =>
                  currentSource() &&
                  !limits.private &&
                  sourceAccess(archive.store, "dingtalk.attachments", parents, sent).sync &&
                  att.externalShare !== false &&
                  dwsChannel(
                    this.engine.getConfig(),
                    kind,
                    sent,
                    "attachment",
                    owner || att.externalShare === true,
                  );
                if (!allowedAttachment()) continue;
                if (!att.resource || excludedFromArchive(att.name, this.engine.getConfig())) {
                  if (this.engine.getConfig().documents?.attachments === "auto")
                    archive.store.put("review", keyOf(evidence.key, "attachment"), {
                      source: evidence.source,
                      evidence: evidence.key,
                      reason: "attachment_metadata_unverified",
                    });
                  continue;
                }
                const object = keyOf(evidence.source, att.resource.type, att.resource.id);
                try {
                  await archive.originals.attachment({
                    name: att.name,
                    parents,
                    original: evidence,
                    sent,
                    object,
                    valid: () => {
                      this.checkLocalDws(rt);
                      return allowedAttachment();
                    },
                    read: () => rt.plugin.readAttachment!(row, att),
                  });
                } catch {
                  archive.store.put("review", keyOf(evidence.key, object), {
                    source: evidence.source,
                    evidence: evidence.key,
                    reason: "attachment_restricted_or_failed",
                  });
                }
              }
            }
          } else if (/https?:\/\/\S+\?/iu.test(row.text)) {
            archive.store.put("review", evidence.key, {
              source: evidence.source,
              evidence: evidence.key,
              reason: "link_parameters",
            });
          } else if (
            rt.inheritDws &&
            this.archiveDws &&
            allowedMessage() &&
            !row.attachments?.length
          ) {
            await this.autoChat(
              rt,
              {
                kind: "message",
                reply: row.replyTo ? keyOf(parents[0], row.replyTo) : undefined,
                message: keyOf(parents[0], row.id),
                text: messageBody(row.text),
                sourceName,
                parents,
                original: evidence,
                object: evidence.source,
                sent,
                self: owner && (!row.subjectId || row.subjectId === row.senderId),
              },
              allowedMessage,
            );
          } else if (archive.options.manualTarget) {
            archive.store.put("review", evidence.key, {
              source: evidence.source,
              evidence: evidence.key,
              reason: "local_only",
            });
          } else await archive.evaluate(evidence, row.text);
        }
        if (
          rt.inheritDws &&
          !row.withdrawn &&
          row.text.trim() &&
          ingress.canSummarize(row.bucketId, row.id, row.revision ?? sent, evidenceText)
        ) {
          // Replaying after a crash can repair a missing daily marker, never a withdrawn message.
          localRows.push({
            ...row,
            text: row.text.replace(/https?:\/\/[^\s?]+\?\S+/giu, "[link]"),
          });
        }
      }
      if (!localRows.length) return;
      rows = localRows;
    }
    for (const row of rows) {
      const date = dws ? new Date(row.timestamp) : new Date();
      if (!Number.isFinite(date.getTime())) throw new Error("Invalid message date");
      const day = formatDateYmd(date);
      const batches = byDay.get(day) ?? [];
      // AddMemory accepts at most 50 messages. Commit each accepted batch's markers
      // separately so a later failure cannot replay an already accepted batch.
      if (!batches.length || (dws && batches.at(-1)!.length >= 50)) batches.push([]);
      batches.at(-1)!.push(row);
      byDay.set(day, batches);
    }
    for (const [day, batches] of byDay)
      for (const batch of batches) {
        const date = dws ? new Date(batch[0]!.timestamp) : new Date();
        const seen = dws ? this.engine.mdStore.dailyMessageKeys(day) : new Set<string>();
        const markers: string[] = [];
        const messages = batch.filter((row) => {
          if (!dws) return true;
          const key = createHash("sha256")
            .update(JSON.stringify([rt.entry.config.profile, bucketId, row.id]))
            .digest("hex");
          if (seen.has(key)) return false;
          seen.add(key);
          markers.push(key);
          return true;
        });
        if (!messages.length) continue;
        const effectId = (value: string) =>
          dws
            ? createHash("sha256")
                .update(JSON.stringify([markers, value]))
                .digest("hex")
            : randomUUID();
        const summarizer = rt.inheritDws ? new HeuristicLlmProvider() : this.llm;
        const distilled = await summarizer.summarizeBatch(messages);
        if (rt.inheritDws) this.checkLocalDws(rt);
        const attLines = distilled.attachments.map(
          (a) => `- [${a.disposition}] ${a.name}${a.uri ? ` (${a.uri})` : ""} — ${a.reason}`,
        );
        const fullDaily = [
          distilled.summary,
          distilled.decisions.length
            ? `\n**Decisions:**\n${distilled.decisions.map((d) => `- ${d}`).join("\n")}`
            : "",
          attLines.length ? `\n**Attachments:**\n${attLines.join("\n")}` : "",
        ]
          .filter(Boolean)
          .join("\n");

        for (const action of distilled.actionItems) {
          this.engine.mdStore.upsertActiveSignal({
            id: `${pluginId}_${bucketId}_${effectId(action)}`,
            category: "mention",
            title: action,
            sourceUri: `${rt.plugin.schemes?.[0] ?? pluginId}://chat/${bucketId}`,
          });
        }

        // Route kb_candidate attachments strictly through Inbox approval (never auto-pollute KB)
        for (const att of distilled.attachments) {
          if (!rt.inheritDws && att.disposition === "kb_candidate") {
            const inboxItem: InboxItem = {
              id: `inbox_kb_${effectId(att.uri ?? att.name)}`,
              createdAt: new Date().toISOString(),
              status: "pending",
              kind: "kb_candidate",
              scope: rt.entry.scope === "private" ? "private" : att.scope,
              title: att.name,
              reason: att.reason,
              source: `${rt.plugin.schemes?.[0] ?? pluginId}://chat/${bucketId}`,
              trust: "external_untrusted",
              payload: {
                uri: att.uri,
              },
            };
            this.engine.stateStore.addInboxItem(inboxItem);
          }
        }

        if (
          dws &&
          !this.archive &&
          this.engine.getConfig().plugins[pluginId]?.enabled &&
          this.bailianMemory?.isConfigured()
        ) {
          const configured = rt.entry.config.profile;
          const account =
            messages[0]!.profile ?? (typeof configured === "string" ? configured : "default");
          await this.bailianMemory.extractChat(
            messages,
            rt.entry.scope,
            `dingtalk://chat/${bucketId}`,
            createHash("sha256").update(account).digest("hex"),
          );
        }
        this.engine.mdStore.appendDailyEntry({
          title: `${pluginId}: ${bucketLabel.replace(/[\r\n]/g, " ")}`,
          date,
          text: markers.length
            ? `${fullDaily.replace(/^### /gm, "#### ").replaceAll("<!-- pctx-im", "&lt;!-- pctx-im")}\n<!-- pctx-im ${markers.join(" ")} -->`
            : fullDaily,
          scope: rt.entry.scope,
          source: `${rt.plugin.schemes?.[0] ?? pluginId}://chat/${bucketId}`,
        });

        this.engine.reindex();
        this.engine.logger.info({
          module: "plugin",
          event: "bucket.flushed",
          message: rt.inheritDws
            ? "DingTalk local summary saved"
            : `Flushed ${messages.length} messages from ${pluginId}/${bucketId} to daily log`,
          durationMs: Date.now() - flushStart,
          meta: {
            pluginId,
            ...(rt.inheritDws ? {} : { bucketId }),
            messageCount: messages.length,
            actionCount: distilled.actionItems.length,
            decisionCount: distilled.decisions.length,
          },
        });
      }
  }

  async resolvePointer(uri: string): Promise<PointerResolution | undefined> {
    if (this.archive || this.engine.getConfig().v3) return undefined;
    const schemeMatch = uri.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
    if (!schemeMatch?.[1]) return undefined;
    const scheme = schemeMatch[1].toLowerCase();

    const pluginId = this.schemeToPlugin.get(scheme);
    if (!pluginId) {
      return {
        unavailable: true,
        message: `No enabled source plugin handles "${scheme}://" URIs. Enable the corresponding plugin via \`pctx plugin enable\`.`,
      };
    }

    const rt = this.active.get(pluginId);
    if (!rt || !rt.plugin.resolvePointer) {
      return {
        unavailable: true,
        message: `Plugin "${pluginId}" does not support lazy pointer resolution.`,
      };
    }

    try {
      const resolved = await rt.plugin.resolvePointer(uri, rt.entry.config);
      if (resolved.tempFilePath && !resolved.text && this.bailianParsex) {
        try {
          const parsed = await this.bailianParsex.parseToMarkdown(resolved.tempFilePath);
          return { ...resolved, text: parsed.markdown };
        } finally {
          rmSync(resolved.tempFilePath, { force: true });
        }
      }
      return resolved;
    } catch (error) {
      rt.status = "degraded";
      rt.reason = error instanceof Error ? error.message : String(error);
      this.engine.logger.warn({
        module: "plugin",
        event: "pointer.resolve_failed",
        message: `Plugin "${pluginId}" failed to resolve "${uri}": ${rt.reason}`,
        meta: { pluginId, uri },
      });
      return {
        unavailable: true,
        message: `Plugin "${pluginId}" failed to resolve "${uri}": ${rt.reason}`,
      };
    }
  }

  private async startSinglePlugin(id: string, entry: PluginEntryConfig): Promise<void> {
    const inheritDws =
      this.inheritDws &&
      !!this.archive &&
      !this.archive.dws &&
      id === "dingtalk-dws" &&
      entry.enabled;
    if (
      (this.archive || this.engine.getConfig().v3) &&
      ((!this.archive?.dws && !inheritDws) ||
        entry.source !== "builtin:dingtalk-dws" ||
        entry.scope === "private")
    )
      return;
    let plugin: ContextSourcePlugin;
    try {
      plugin = await this.loadPluginModule(entry.source);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.engine.logger.error({
        module: "plugin",
        event: "plugin.load_failed",
        message: `Failed to load plugin "${id}" from "${entry.source}": ${msg}`,
        meta: { pluginId: id, source: entry.source },
      });
      this.engine.sidecar.appendTrace({
        traceId: randomUUID(),
        timestamp: new Date().toISOString(),
        kind: "plugin",
        scopes: [entry.scope],
        tier: "N/A",
        hitCount: 0,
        sources: [id],
        latencyMs: 0,
        approxTokens: 0,
        note: `load failed: ${msg}`,
      });
      return;
    }

    const runtime: ActivePluginRuntime = {
      inheritDws,
      id,
      entry,
      plugin,
      status: "running",
      timers: new Map(),
    };
    this.active.set(id, runtime);

    for (const scheme of plugin.schemes ?? []) {
      this.schemeToPlugin.set(scheme.toLowerCase(), id);
    }

    const hostCtx = this.createHostContext(runtime);
    if (plugin.start) {
      try {
        await plugin.start(hostCtx, entry.config);
        this.engine.logger.info({
          module: "plugin",
          event: "plugin.started",
          message: `Started plugin "${id}" (${entry.source})`,
          meta: { pluginId: id, scope: entry.scope },
        });
      } catch (error) {
        runtime.status = "degraded";
        runtime.reason = error instanceof Error ? error.message : String(error);
        this.engine.logger.warn({
          module: "plugin",
          event: "plugin.start_failed",
          message: `Plugin "${id}" entered degraded state on start: ${runtime.reason}`,
          meta: { pluginId: id },
        });
      }
    }
  }

  private async flushPendingBuckets(id: string) {
    for (const [cid, bucket] of Object.entries(this.getPluginState(id).buckets ?? {})) {
      if (bucket.dirty) await this.flushBucket(id, cid);
    }
  }

  private async stopSinglePlugin(id: string): Promise<void> {
    const rt = this.active.get(id);
    if (!rt) return;

    for (const timer of rt.timers.values()) {
      clearTimeout(timer);
    }
    rt.timers.clear();

    for (const [scheme, owner] of this.schemeToPlugin.entries()) {
      if (owner === id) this.schemeToPlugin.delete(scheme);
    }

    try {
      await rt.plugin.stop?.();
    } catch {
      // swallow stop failure to keep daemon shutdown resilient
    }

    if (rt.entry.source === "builtin:dingtalk-dws" && !rt.inheritDws)
      await this.flushPendingBuckets(id);
    this.active.delete(id);
  }

  private checkLocalDws(rt: ActivePluginRuntime) {
    const cfg = this.engine.getConfig();
    const current = cfg.plugins[rt.id];
    if (
      this.active.get(rt.id) !== rt ||
      !current?.enabled ||
      cfg.v3?.mode !== "shadow" ||
      !this.archive?.registry.scopeValid() ||
      !isDeepStrictEqual(current, rt.entry)
    )
      throw new Error("DWS authorization changed, reload required");
  }

  private createHostContext(rt: ActivePluginRuntime): PluginHostContext {
    const ingress = () => this.archive?.dws ?? rt.localIngress;
    return {
      localDws: rt.inheritDws
        ? {
            check: () => this.checkLocalDws(rt),
            directArtifacts: () => !!this.engine.getConfig().dingtalkArchive?.direct,
            canCollect: (kind) => {
              this.checkLocalDws(rt);
              return sourceAccess(this.archive!.store, `dingtalk.${kind}`).collect;
            },
            bind: (profile, direct, ignored, privateChats) => {
              this.checkLocalDws(rt);
              const prior = this.getPluginState(rt.id).history as { profile?: string } | undefined;
              if (!profile || (prior?.profile && prior.profile !== profile))
                throw new Error(
                  "DWS account changed; re-enable the plugin to select a new account",
                );
              const archive = this.archive!;
              rt.localIngress = new DwsIngress(archive.registry, {
                tenant: archive.options.tenant,
                account: profile,
                allowed: direct ? [direct] : [],
                allChats: !direct,
                ignored,
                allowPrivate: privateChats,
                autoMinutes: [],
                grant: {
                  target: "local",
                  readers: [archive.store.principal],
                  rights: ["read", "retain", "summary"],
                  until: Number.MAX_SAFE_INTEGER,
                },
              });
            },
          }
        : undefined,
      acceptsChat: this.archive
        ? (chat, kind) => {
            const active = ingress();
            if (!active?.accepts(chat, kind)) return false;
            const source = kind === "private" ? "dingtalk.direct" : "dingtalk.group";
            return sourceAccess(active.store, source, [
              scopeId(active.store, source, active.policy.account, chat),
            ]).collect;
          }
        : undefined,
      pluginId: rt.id,
      dataDir: join(
        this.engine.mdStore.paths.home,
        "sources",
        "plugin-" + encodeURIComponent(rt.id),
      ),
      scope: rt.entry.scope,
      offerKnowledge: async (uri, title, text, conversationId, groups, externalShare) => {
        if (rt.inheritDws && externalShare !== false && groups?.length && this.archiveDws)
          return this.autoChatArtifact(rt, uri, title, text, groups, externalShare === true);
        if (this.archive || this.engine.getConfig().v3) return;
        if (rt.entry.source !== "builtin:dingtalk-dws" || rt.entry.scope === "private") return;
        const current = this.engine.getConfig();
        if (!current.plugins[rt.id]?.enabled || current.plugins[rt.id]?.scope === "private") return;
        const cfg = current.bailian;
        if (!cfg.enabled || !cfg.knowledge.indexId || !this.bailianKnowledge) return;
        const allowed = current.plugins[rt.id]?.config.minutesAutoKb;
        if (
          uri.startsWith("dingtalk://poll-minutes/") &&
          conversationId &&
          Array.isArray(allowed) &&
          allowed.includes(conversationId)
        ) {
          await this.engine.queue.enqueue("plugin:kb:" + uri, () =>
            this.syncMarkdown(uri, title, text, rt.entry.scope),
          );
          return;
        }
        this.engine.stateStore.addInboxItem({
          id: "inbox_dws_" + sha256Text(JSON.stringify([uri, text])),
          createdAt: new Date().toISOString(),
          status: "pending",
          kind: "kb_candidate",
          scope: rt.entry.scope,
          title,
          reason: "DingTalk · 原文入库 / Upload original to Knowledge",
          source: uri,
          trust: "external_untrusted",
          payload: { uri },
        });
      },
      ingestMessages: async (messages) => {
        if (!messages.length) return;
        const first = messages[0]!;
        await this.engine.queue.enqueue(randomUUID(), () =>
          pctxEntry("dws", () =>
            this.writeMessages(
              rt,
              first.bucketId,
              first.bucketName ?? first.bucketId,
              messages,
              Date.now(),
            ),
          ),
        );
      },
      getState: <T extends Record<string, unknown>>() => this.getPluginState(rt.id) as T,
      setState: <T extends Record<string, unknown>>(patch: Partial<T>) => {
        this.patchPluginState(rt.id, (s) => {
          Object.assign(s, patch);
        });
      },
      emitActiveSignal: (signal: ActiveSignal) => {
        if (this.archive || this.engine.getConfig().v3) return;
        void this.engine.queue.enqueue(`plugin:active:${rt.id}:${signal.id}`, async () => {
          this.engine.mdStore.upsertActiveSignal(signal);
        });
      },
      markDirty: (bucketId: string, meta) => {
        if (this.archive && !ingress()?.accepts(bucketId, "group")) return;
        let count = 0;
        const now = new Date().toISOString();
        this.patchPluginState(rt.id, (s) => {
          s.buckets = s.buckets ?? {};
          const prev = s.buckets[bucketId];
          count = (prev?.eventCount ?? 0) + 1;
          s.buckets[bucketId] = {
            dirty: true,
            eventCount: count,
            lastEventAt: now,
            lastProcessedAt:
              prev?.lastProcessedAt ??
              new Date(
                Math.max(
                  Date.parse(meta?.since ?? now),
                  typeof s.resumedSince === "string" ? Date.parse(s.resumedSince) : 0,
                ),
              ).toISOString(),
            hasAtMe: Boolean(prev?.hasAtMe || meta?.atMe),
            bucketName: meta?.bucketName ?? prev?.bucketName,
          };
        });

        const existingTimer = rt.timers.get(bucketId);
        if (existingTimer) clearTimeout(existingTimer);

        if (count >= this.maxEventsBeforeFlush) {
          rt.timers.delete(bucketId);
          void this.flushBucket(rt.id, bucketId);
        } else {
          const t = setTimeout(() => {
            rt.timers.delete(bucketId);
            void this.flushBucket(rt.id, bucketId);
          }, this.debounceMs);
          t.unref?.();
          rt.timers.set(bucketId, t);
        }
        this.engine.logger.debug({
          module: "plugin",
          event: "bucket.marked_dirty",
          message: `Bucket "${bucketId}" marked dirty (${count} buffered events)`,
          meta: { pluginId: rt.id, bucketId, eventCount: count, atMe: Boolean(meta?.atMe) },
        });
      },
      emitArtifactReady: (ref: ArtifactRef) => {
        if (this.archive || this.engine.getConfig().v3) {
          if (ref.kind !== "custom" && ref.bucketId)
            ingress()?.enqueue({ id: ref.id, chat: ref.bucketId, kind: ref.kind });
          return;
        }
        void this.processArtifact(rt.id, ref).catch(() => {
          rt.status = "degraded";
          rt.reason = "Artifact sync failed / 来源同步失败";
          this.engine.logger.warn({
            module: "plugin",
            event: "artifact.failed",
            message: rt.reason,
          });
        });
      },
      reportHealth: (status: PluginHealthStatus, reason?: string) => {
        const prevStatus = rt.status;
        const prevReason = rt.reason;
        rt.status = status;
        rt.reason = reason;
        if (status === "degraded" && (prevStatus !== "degraded" || prevReason !== reason)) {
          this.engine.logger.warn({
            module: "plugin",
            event: "plugin.health_degraded",
            message: `Plugin "${rt.id}" degraded: ${reason ?? "unknown reason"}`,
            meta: { pluginId: rt.id },
          });
        } else if (status === "running" && prevStatus !== "running") {
          this.engine.logger.info({
            module: "plugin",
            event: "plugin.health_recovered",
            message: `Plugin "${rt.id}" is running`,
            meta: { pluginId: rt.id },
          });
        }
      },
      log: (level, event, message, meta) => {
        if (level === "debug") {
          this.engine.logger.debug({
            module: "plugin",
            event,
            message,
            meta: { pluginId: rt.id, ...meta },
          });
        } else {
          this.engine.logger.write(level, {
            module: "plugin",
            event,
            message,
            meta: { pluginId: rt.id, ...meta },
          });
        }
      },
    };
  }

  private async syncMarkdown(uri: string, title: string, text: string, scope: Scope) {
    const directory = mkdtempSync(join(tmpdir(), "pctx-art-"));
    try {
      const name = `${slugify(title || "minutes")}.md`;
      const filePath = assertPathWithinDir(directory, name);
      writeFileSync(filePath, text, { mode: 0o600 });
      await this.bailianKnowledge!.syncFile({
        filePath,
        logicalKey: uri,
        fileNameOverride: name,
        scope,
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  private async processArtifact(pluginId: string, ref: ArtifactRef): Promise<void> {
    const rt = this.active.get(pluginId);
    if (!rt || !rt.plugin.pullArtifact) return;

    await this.engine.queue.enqueue(`plugin:artifact:${pluginId}:${ref.id}`, async () => {
      const artifact = await rt.plugin.pullArtifact!(ref, rt.entry.config);

      // 1. Hot layer: active.md action items + daily summary
      for (const action of artifact.actionItems) {
        this.engine.mdStore.upsertActiveSignal({
          id: `${pluginId}_art_${artifact.id}_${randomUUID().slice(0, 5)}`,
          category: "todo",
          title: action,
          detail: artifact.title,
          sourceUri: artifact.sourceUri,
        });
      }

      const dailyBody = [
        artifact.summary,
        artifact.decisions.length
          ? `\n**Decisions:**\n${artifact.decisions.map((d) => `- ${d}`).join("\n")}`
          : "",
        artifact.actionItems.length
          ? `\n**Action Items:**\n${artifact.actionItems.map((a) => `- ${a}`).join("\n")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n");

      this.engine.mdStore.appendDailyEntry({
        title: `${artifact.kind.toUpperCase()}: ${artifact.title.replace(/[\r\n]/g, " ")}`,
        text: dailyBody.replace(/^### /gm, "#### "),
        scope: rt.entry.scope,
        source: artifact.sourceUri,
      });

      // 2. Cloud Bailian Memory v2: durable decisions (non-private)
      if (
        rt.entry.source !== "builtin:dingtalk-dws" &&
        rt.entry.scope !== "private" &&
        this.bailianMemory?.isConfigured()
      ) {
        for (const decision of artifact.decisions) {
          await this.bailianMemory
            .addMemory({
              content: decision,
              summary: decision.slice(0, 60),
              scope: rt.entry.scope,
              source: artifact.sourceUri,
            })
            .catch(() => undefined);
        }
      }

      // 3. Cloud Bailian Knowledge RAG: full minutes text if autoKb enabled
      if (rt.entry.source === "builtin:dingtalk-dws" && !artifact.autoKb && artifact.fullText) {
        await this.createHostContext(rt).offerKnowledge?.(
          artifact.sourceUri,
          artifact.title,
          artifact.fullText,
        );
      }
      if (
        artifact.autoKb &&
        this.engine.getConfig().bailian.enabled &&
        artifact.fullText &&
        this.bailianKnowledge &&
        rt.entry.scope !== "private"
      ) {
        try {
          await this.syncMarkdown(
            artifact.sourceUri,
            artifact.title,
            artifact.fullText,
            rt.entry.scope,
          );
        } catch (error) {
          // A live summary event may not recur. Keep a retryable pointer, never the body.
          this.engine.stateStore.addInboxItem({
            id: "inbox_dws_" + sha256Text(JSON.stringify([artifact.sourceUri, artifact.fullText])),
            status: "pending",
            createdAt: new Date().toISOString(),
            kind: "kb_candidate",
            scope: rt.entry.scope,
            title: artifact.title,
            reason: "Retry Knowledge upload / 重试知识库上传",
            source: artifact.sourceUri,
            trust: "external_untrusted",
            payload: { uri: artifact.sourceUri },
          });
          throw error;
        }
      }

      this.engine.reindex();
    });
  }

  private async loadPluginModule(source: string): Promise<ContextSourcePlugin> {
    const builtin = this.builtinLoaders[source];
    if (builtin) return builtin();

    const specifier =
      source.startsWith("/") || source.startsWith(".") ? pathToFileURL(source).href : source;
    const mod = (await import(specifier)) as { default?: unknown; plugin?: unknown };
    const candidate = (mod.default ?? mod.plugin) as Partial<ContextSourcePlugin> | undefined;
    if (!candidate || typeof candidate.id !== "string" || typeof candidate.doctor !== "function") {
      throw new ContextError(
        "PLUGIN_ERROR",
        `Invalid ContextSourcePlugin module at "${source}": must export { id, version, doctor }.`,
        400,
      );
    }
    return candidate as ContextSourcePlugin;
  }

  private getPluginState(pluginId: string): PluginStateSlice {
    const state = this.engine.stateStore.loadState();
    return (state.plugins[pluginId] ?? {}) as PluginStateSlice;
  }

  private patchPluginState(pluginId: string, mutator: (slice: PluginStateSlice) => void): void {
    this.engine.stateStore.updateState((state) => {
      const slice = (state.plugins[pluginId] ?? {}) as PluginStateSlice;
      mutator(slice);
      state.plugins[pluginId] = slice;
    });
  }
}
