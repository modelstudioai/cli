export type RerankModelKind = "text" | "vl";

export interface RerankModelSpec {
  model: string;
  kind: RerankModelKind;
  maxDocuments: number;
  maxTextDocuments?: number;
  maxImageDocuments?: number;
  maxVideoDocuments?: number;
  supportsInstruct: boolean;
  /** Local image byte limit for Data URI encoding. */
  maxImageBytes: number;
}

const MB = 1024 * 1024;

const RERANK_MODELS: readonly RerankModelSpec[] = [
  {
    model: "qwen3-rerank",
    kind: "text",
    maxDocuments: 500,
    supportsInstruct: true,
    maxImageBytes: 0,
  },
  {
    model: "gte-rerank-v2",
    kind: "text",
    maxDocuments: 500,
    supportsInstruct: false,
    maxImageBytes: 0,
  },
  {
    model: "qwen3.7-text-rerank",
    kind: "text",
    maxDocuments: 500,
    supportsInstruct: true,
    maxImageBytes: 0,
  },
  {
    // Live verified: server rejects total documents > 100 ("total documents should not be larger than 100"),
    // while still enforcing per-modality caps (text ≤100, image ≤40, video ≤4).
    model: "qwen3-vl-rerank",
    kind: "vl",
    maxDocuments: 100,
    maxTextDocuments: 100,
    maxImageDocuments: 40,
    maxVideoDocuments: 4,
    supportsInstruct: true,
    maxImageBytes: 10 * MB,
  },
];

const RERANK_MODEL_BY_ID = new Map(RERANK_MODELS.map((spec) => [spec.model, spec]));

export const DEFAULT_RERANK_MODEL = "qwen3-rerank";
export const MULTIMODAL_RERANK_MODEL = "qwen3-vl-rerank";
/** Text fallback suggested when multimodal rerank is unavailable on the current endpoint. */
export const TEXT_RERANK_FALLBACK_MODEL = "qwen3-rerank";

export function listRerankModels(): readonly RerankModelSpec[] {
  return RERANK_MODELS;
}

export function lookupRerankModel(model: string): RerankModelSpec | undefined {
  return RERANK_MODEL_BY_ID.get(model);
}

export class RerankRouteError extends Error {
  readonly zhMessage: string;
  constructor(enMessage: string, zhMessage: string) {
    super(enMessage);
    this.name = "RerankRouteError";
    this.zhMessage = zhMessage;
  }
}

/** Resolve a known rerank model; unknown IDs throw with the supported list. */
export function resolveRerankModel(model: string): RerankModelSpec {
  const spec = lookupRerankModel(model);
  if (!spec) {
    const supported = RERANK_MODELS.map((item) => item.model).join(", ");
    throw new RerankRouteError(
      `Unknown rerank model "${model}". Supported: ${supported}.`,
      `未知重排序模型 "${model}"。支持：${supported}。`,
    );
  }
  return spec;
}
