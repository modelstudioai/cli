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

export interface RuntimeBundleOptions {
  home?: string;
  transport?: BailianTransport;
  llm?: LlmProvider;
  debounceMs?: number;
  maxEventsBeforeFlush?: number;
  builtinLoaders?: Record<string, () => Promise<ContextSourcePlugin>>;
}

export interface RuntimeBundle {
  engine: ContextEngine;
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

  const getAuth = () => resolveBailianAuth(engine.getConfig());
  const transport = options.transport ?? new FetchBailianTransport(() => getAuth().apiKey);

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

  const bailianParsex = new BailianParsexAdapter(transport);

  const llm =
    options.llm ??
    (getAuth().apiKey && engine.getConfig().bailian.enabled
      ? new BailianLlmProvider({
          transport,
          getConfig: () => engine.getConfig(),
          getBaseUrl: () => getAuth().baseUrl,
        })
      : new HeuristicLlmProvider());

  if (engine.getConfig().bailian.enabled) {
    engine.setCloudProviders({
      cloudMemory: bailianMemory,
      cloudKnowledge: bailianKnowledge,
    });
  }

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
  });

  const scheduler = new CronScheduler();

  return {
    engine,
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
