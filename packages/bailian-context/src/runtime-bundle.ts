import {
  BailianKnowledgeAdapter,
  BailianMemoryAdapter,
  BailianParsexAdapter,
  FetchBailianTransport,
  resolveBailianAuth,
  type BailianTransport,
} from "./adapters/bailian/index.ts";
import {
  BailianLlmProvider,
  HeuristicLlmProvider,
  type LlmProvider,
} from "./adapters/llm/index.ts";
import { ContextEngine, CronScheduler, DreamEngine, GovernanceEngine } from "./engine/index.ts";
import { PluginHost, type ContextSourcePlugin } from "./plugins/index.ts";
import { ContextError } from "./shared/index.ts";

export interface RuntimeBundleOptions {
  home?: string;
  transport?: BailianTransport;
  llm?: LlmProvider;
  blConfigPath?: string;
  debounceMs?: number;
  maxEventsBeforeFlush?: number;
  builtinLoaders?: Record<string, () => Promise<ContextSourcePlugin>>;
}

export interface RuntimeBundle {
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

  const getAuth = () => resolveBailianAuth(engine.getConfig(), options.blConfigPath);
  const transport =
    options.transport ??
    new FetchBailianTransport(() => getAuth().apiKey, { logger: engine.logger });

  const bailianMemory = new BailianMemoryAdapter({
    transport,
    getConfig: () => engine.getConfig(),
    getWorkspaceId: () => getAuth().workspaceId,
  });

  const bailianKnowledge = new BailianKnowledgeAdapter({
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

  const cloudLlm = new BailianLlmProvider({
    transport,
    getConfig: () => engine.getConfig(),
    getBaseUrl: () => getAuth().baseUrl,
  });
  const heuristicLlm = new HeuristicLlmProvider();

  const llm: LlmProvider = options.llm ?? {
    summarizeBatch(messages) {
      return getAuth().apiKey && engine.getConfig().bailian.enabled
        ? cloudLlm.summarizeBatch(messages)
        : heuristicLlm.summarizeBatch(messages);
    },
    distillDream(dailyDocs, existingDigest, maxUnits) {
      return getAuth().apiKey && engine.getConfig().bailian.enabled
        ? cloudLlm.distillDream(dailyDocs, existingDigest, maxUnits)
        : heuristicLlm.distillDream(dailyDocs, existingDigest, maxUnits);
    },
    synthesizeMultiHop(query, hits) {
      return getAuth().apiKey && engine.getConfig().bailian.enabled
        ? cloudLlm.synthesizeMultiHop(query, hits)
        : heuristicLlm.synthesizeMultiHop(query, hits);
    },
  };

  engine.setCloudProviders({
    cloudMemory: bailianMemory,
    cloudKnowledge: bailianKnowledge,
  });

  const pluginHost = new PluginHost({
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
