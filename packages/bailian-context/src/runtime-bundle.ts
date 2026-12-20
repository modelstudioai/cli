import {
  BailianKnowledgeAdapter,
  BailianMemoryAdapter,
  BailianParsexAdapter,
  FetchBailianTransport,
  resolveBailianAuth,
  type BailianTransport,
} from "./adapters/bailian/index.ts";
import { HeuristicLlmProvider, type LlmProvider } from "./adapters/llm/index.ts";
import { ContextEngine, CronScheduler, DreamEngine, GovernanceEngine } from "./engine/index.ts";
import { PluginHost, type ContextSourcePlugin } from "./plugins/index.ts";
import { ContextError } from "./shared/index.ts";
import { Archive, type ArchiveOptions } from "./v3/runtime.ts";
import { PctxMeter } from "./v3/meter.ts";
import { observeSend } from "./v3/ports.ts";

export interface RuntimeBundleOptions {
  /** Caller-owned, scoped test/pilot ports. Never infer model grants from credentials. */
  archive?: Omit<ArchiveOptions, "home" | "tenant" | "principal">;
  home?: string;
  transport?: BailianTransport;
  llm?: LlmProvider;
  blConfigPath?: string;
  debounceMs?: number;
  maxEventsBeforeFlush?: number;
  builtinLoaders?: Record<string, () => Promise<ContextSourcePlugin>>;
}

export interface RuntimeBundle {
  archive?: Archive;
  engine: ContextEngine;
  transport: BailianTransport;
  bailianMemory: BailianMemoryAdapter;
  bailianKnowledge: BailianKnowledgeAdapter;
  bailianParsex: BailianParsexAdapter;
  llm: LlmProvider;
  dream: DreamEngine;
  governance: GovernanceEngine;
  scheduler: CronScheduler;
  pluginHost: PluginHost;
}

export function createRuntimeBundle(options: RuntimeBundleOptions = {}): RuntimeBundle {
  const engine = new ContextEngine({ home: options.home });
  const initial = engine.getConfig();
  const scope = initial.v3;
  const writable = scope?.mode === "shadow";
  const archive = scope
    ? new Archive({
        ...(writable ? options.archive : {}),
        home: engine.stateStore.paths.home,
        tenant: scope.tenant,
        principal: scope.principal,
        scopeValid: () => {
          const live = engine.getConfig().v3;
          return (
            !!live &&
            live.tenant === scope.tenant &&
            live.principal === scope.principal &&
            live.epoch === scope.epoch &&
            live.mode === scope.mode &&
            options.archive?.scopeValid?.() !== false
          );
        },
        access: () => {
          const live = engine.getConfig().v3;
          const allowed =
            !!live && live.tenant === scope.tenant && live.principal === scope.principal;
          return { epoch: live?.epoch ?? 0, aggregate: allowed, detail: allowed && !!live?.detail };
        },
        grant:
          writable && options.archive
            ? options.archive.grant
            : {
                rights: ["read", "retain"],
                target: "local",
                readers: [scope.principal],
                until: Number.MAX_SAFE_INTEGER,
              },
        dream: writable && initial.dream.enabled,
        enabled: {
          split: !!(
            writable &&
            initial.models &&
            initial.split?.enabled &&
            options.archive?.enabled?.split
          ),
          route: !!(
            writable &&
            initial.models &&
            initial.route?.enabled &&
            options.archive?.enabled?.route
          ),
          synthesis: !!(
            writable &&
            initial.models &&
            initial.dream.synthesisEnabled &&
            options.archive?.enabled?.synthesis
          ),
        },
      })
    : undefined;
  if (archive && !writable) archive.store.put("mode", "writer", "readonly");
  if (archive?.options.dailyGrant && writable) {
    engine.recordDaily = async (journal, segmentId, text) => {
      try {
        await archive.curateDaily(journal, segmentId, text);
      } catch {
        engine.logger.warn({
          module: "engine",
          event: "curate.review",
          message: "Daily entry requires review / 日记条目待复核",
        });
      }
    };
  }
  if (archive?.delivery?.manifest.entries && scope && writable) {
    engine.declareDocument = (object, final, taskEnded) => {
      const current = engine.getConfig().v3;
      if (
        !current ||
        current.mode !== "shadow" ||
        current.tenant !== scope.tenant ||
        current.principal !== scope.principal ||
        current.epoch !== scope.epoch
      )
        throw new ContextError("SCOPE_DENIED", "Grant changed / 授权已变化", 403);
      try {
        return archive.declareDocument(object, final, taskEnded);
      } catch {
        throw new ContextError(
          "SCOPE_DENIED",
          "Cannot declare this document / 无法登记此交付件",
          403,
        );
      }
    };
  }

  const getAuth = () => resolveBailianAuth(engine.getConfig(), options.blConfigPath);
  const legacyTransport =
    options.transport ??
    new FetchBailianTransport(() => getAuth().apiKey, {
      logger: engine.logger,
      observe: observeSend,
    });
  const meter = new PctxMeter(engine.stateStore.paths.home, archive?.usage);
  engine.recordCacheHit = (kind) => meter.cache(kind);
  const ensureLegacy = () => {
    if (archive || engine.getConfig().v3) {
      throw new ContextError(
        "SCOPE_DENIED",
        "Legacy cloud writer disabled / V3 已关闭旧云端通路",
        403,
      );
    }
  };
  const transport: BailianTransport = meter.bind({
    requestJson(request) {
      ensureLegacy();
      return legacyTransport.requestJson(request);
    },
    putRaw(url, data, headers) {
      ensureLegacy();
      return legacyTransport.putRaw(url, data, headers);
    },
  });

  const bailianMemory = new BailianMemoryAdapter({
    transport,
    getConfig: () => engine.getConfig(),
    getWorkspaceId: () => getAuth().workspaceId,
  });

  const bailianKnowledge = new BailianKnowledgeAdapter({
    meter,
    transport,
    getConfig: () => engine.getConfig(),
    getWorkspaceId: () => getAuth().workspaceId,
    stateStore: engine.stateStore,
  });

  const bailianParsex = new BailianParsexAdapter(transport, {
    getWorkspaceId: () => getAuth().workspaceId,
    uploadLocalForUrl: async (filePath: string) => {
      const ws = getAuth().workspaceId;
      if (!ws) {
        throw new ContextError(
          "BAILIAN_ERROR",
          "Missing Bailian workspaceId for ParseX temporary file upload.",
          400,
        );
      }
      const uploaded = await bailianKnowledge.uploadFileToDataCenter({
        workspaceId: ws,
        filePath,
        categoryId: engine.getConfig().bailian.knowledge.categoryId ?? "default",
        categoryType: "SESSION_FILE",
      });
      return uploaded.signedUrl;
    },
  });

  // Memory / Knowledge credentials never imply consent to Chat Completions.
  const llm = options.llm ?? new HeuristicLlmProvider();

  engine.setCloudProviders({
    cloudMemory: bailianMemory,
    cloudKnowledge: bailianKnowledge,
  });

  const pluginHost = new PluginHost({
    archive,
    engine,
    llm,
    bailianMemory,
    bailianKnowledge,
    bailianParsex,
    debounceMs: options.debounceMs,
    maxEventsBeforeFlush: options.maxEventsBeforeFlush,
    builtinLoaders: options.builtinLoaders,
  });

  engine.setPluginBridges({
    dirtyFlusher: pluginHost,
    pointerResolver: pluginHost,
  });

  const dream = new DreamEngine({
    archive,
    engine,
    llm,
    bailianMemory,
  });

  const governance = new GovernanceEngine({
    engine,
    bailianMemory,
    bailianKnowledge,
    pointerResolver: pluginHost,
  });

  const scheduler = new CronScheduler();

  return {
    archive,
    engine,
    transport,
    bailianMemory,
    bailianKnowledge,
    bailianParsex,
    llm,
    dream,
    governance,
    scheduler,
    pluginHost,
  };
}
