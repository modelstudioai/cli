import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertPathWithinDir,
  ContextError,
  isScopeAllowed,
  slugify,
  type InboxItem,
  type PluginEntryConfig,
  type Scope,
} from "../shared/index.ts";
import type { ContextEngine, DirtyFlusher, PointerResolver } from "../engine/index.ts";
import type { LlmProvider } from "../adapters/llm/index.ts";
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
  lastAliveAt?: string;
}

interface ActivePluginRuntime {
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
}

export interface PluginHostOptions {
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
  private readonly bailianKnowledge?: BailianKnowledgeAdapter;
  private readonly bailianParsex?: BailianParsexAdapter;
  private readonly debounceMs: number;
  private readonly maxEventsBeforeFlush: number;
  private readonly builtinLoaders: Record<string, () => Promise<ContextSourcePlugin>>;

  private active = new Map<string, ActivePluginRuntime>();
  private schemeToPlugin = new Map<string, string>();

  constructor(options: PluginHostOptions) {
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
        return mod.dingtalkDwsPlugin;
      },
      ...options.builtinLoaders,
    };
  }

  registerBuiltin(sourceKey: string, loader: () => Promise<ContextSourcePlugin>): void {
    this.builtinLoaders[sourceKey] = loader;
  }

  async startAll(): Promise<void> {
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
    options: { skipDoctor?: boolean } = {},
  ): Promise<PluginStatusSummary> {
    const cfg = this.engine.getConfig();
    const entry = cfg.plugins[id];
    if (!entry) {
      throw new ContextError("NOT_FOUND", `Plugin "${id}" is not registered in config.json.`, 404);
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

    entry.enabled = true;
    this.engine.stateStore.saveConfig(cfg);
    await this.stopSinglePlugin(id);
    await this.startSinglePlugin(id, entry);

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

      if (messages.length > 0) {
        const distilled = await this.llm.summarizeBatch(messages);
        const bucketLabel = bucket?.bucketName ?? bucketId;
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

        this.engine.mdStore.appendDailyEntry({
          title: `${pluginId}: ${bucketLabel}`,
          text: fullDaily,
          scope: rt.entry.scope,
          source: `${rt.plugin.schemes?.[0] ?? pluginId}://chat/${bucketId}`,
        });

        for (const action of distilled.actionItems) {
          this.engine.mdStore.upsertActiveSignal({
            id: `${pluginId}_${bucketId}_${randomUUID().slice(0, 6)}`,
            category: "mention",
            title: action,
            sourceUri: `${rt.plugin.schemes?.[0] ?? pluginId}://chat/${bucketId}`,
          });
        }

        // Route kb_candidate attachments strictly through Inbox approval (never auto-pollute KB)
        for (const att of distilled.attachments) {
          if (att.disposition === "kb_candidate") {
            const inboxItem: InboxItem = {
              id: `inbox_kb_${randomUUID().slice(0, 8)}`,
              createdAt: new Date().toISOString(),
              status: "pending",
              kind: "kb_candidate",
              scope: att.scope,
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

        this.engine.reindex();
        this.engine.logger.info({
          module: "plugin",
          event: "bucket.flushed",
          message: `Flushed ${messages.length} messages from ${pluginId}/${bucketId} to daily log`,
          durationMs: Date.now() - flushStart,
          meta: {
            pluginId,
            bucketId,
            messageCount: messages.length,
            actionCount: distilled.actionItems.length,
            decisionCount: distilled.decisions.length,
          },
        });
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

  async resolvePointer(uri: string): Promise<PointerResolution | undefined> {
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

    this.active.delete(id);
  }

  private createHostContext(rt: ActivePluginRuntime): PluginHostContext {
    return {
      pluginId: rt.id,
      scope: rt.entry.scope,
      getState: <T extends Record<string, unknown>>() => this.getPluginState(rt.id) as T,
      setState: <T extends Record<string, unknown>>(patch: Partial<T>) => {
        this.patchPluginState(rt.id, (s) => {
          Object.assign(s, patch);
        });
      },
      emitActiveSignal: (signal: ActiveSignal) => {
        void this.engine.queue.enqueue(`plugin:active:${rt.id}:${signal.id}`, async () => {
          this.engine.mdStore.upsertActiveSignal(signal);
        });
      },
      markDirty: (bucketId: string, meta) => {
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
            lastProcessedAt: prev?.lastProcessedAt ?? now,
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
        void this.processArtifact(rt.id, ref);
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
        title: `${artifact.kind.toUpperCase()}: ${artifact.title}`,
        text: dailyBody,
        scope: rt.entry.scope,
        source: artifact.sourceUri,
      });

      // 2. Cloud Bailian Memory v2: durable decisions (non-private)
      if (rt.entry.scope !== "private" && this.bailianMemory?.isConfigured()) {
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
      if (
        artifact.autoKb &&
        artifact.fullText &&
        this.bailianKnowledge &&
        rt.entry.scope !== "private"
      ) {
        const tmpDir = mkdtempSync(join(tmpdir(), "pctx-art-"));
        const safeFileName = `${slugify(artifact.title || artifact.id)}.md`;
        const tmpFile = assertPathWithinDir(tmpDir, safeFileName);
        try {
          writeFileSync(tmpFile, `# ${artifact.title}\n\n${artifact.fullText}\n`, "utf-8");
          await this.bailianKnowledge
            .syncFile({
              filePath: tmpFile,
              logicalKey: artifact.sourceUri,
              fileNameOverride: safeFileName,
              scope: rt.entry.scope,
            })
            .catch(() => undefined);
        } finally {
          rmSync(tmpDir, { recursive: true, force: true });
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
