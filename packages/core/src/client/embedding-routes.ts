import { LOCAL_IMAGE_PENDING_ENCODE } from "../files/media-input.ts";
import { embeddingPath, multimodalEmbeddingPath } from "./endpoints.ts";

export { LOCAL_IMAGE_PENDING_ENCODE };

/** Compatible text vs native multimodal embedding protocols. */
export type EmbeddingApiKind = "compatible-text" | "native-multimodal";

/**
 * How `--fuse` maps onto a model family.
 * - `optional`: qwen3-vl `parameters.enable_fusion`
 * - `always`: always fused; `--fuse false` is rejected
 * - `none`: independent only; `--fuse` is rejected
 */
export type EmbeddingFusionMode = "optional" | "always" | "none";

export interface EmbeddingModelSpec {
  model: string;
  kind: EmbeddingApiKind;
  /** Allowed dimensions; `null` means fixed / not adjustable. */
  dimensions: readonly number[] | null;
  /** Fixed output dimension when `dimensions` is null. */
  fixedDimension?: number;
  maxTexts: number;
  maxImages: number;
  maxVideos: number;
  /** Total contents cap when the docs state one; omit when none is documented. */
  maxTotal?: number;
  /** Local image byte limit before Data URI encoding. */
  maxImageBytes: number;
  fusion: EmbeddingFusionMode;
}

const MB = 1024 * 1024;

const EMBEDDING_MODELS: readonly EmbeddingModelSpec[] = [
  {
    model: "text-embedding-v4",
    kind: "compatible-text",
    dimensions: [2048, 1536, 1024, 768, 512, 256, 128, 64],
    maxTexts: 10,
    maxImages: 0,
    maxVideos: 0,
    maxImageBytes: 0,
    fusion: "none",
  },
  {
    // Beijing lists 1024…64 (no 2048/1536); Singapore lists 1024/768/512.
    // Accept the broader Beijing set so Singapore-only dims are not rejected locally.
    model: "text-embedding-v3",
    kind: "compatible-text",
    dimensions: [1024, 768, 512, 256, 128, 64],
    maxTexts: 10,
    maxImages: 0,
    maxVideos: 0,
    maxImageBytes: 0,
    fusion: "none",
  },
  {
    model: "text-embedding-v2",
    kind: "compatible-text",
    dimensions: null,
    fixedDimension: 1536,
    maxTexts: 25,
    maxImages: 0,
    maxVideos: 0,
    maxImageBytes: 0,
    fusion: "none",
  },
  {
    model: "text-embedding-v1",
    kind: "compatible-text",
    dimensions: null,
    fixedDimension: 1536,
    maxTexts: 25,
    maxImages: 0,
    maxVideos: 0,
    maxImageBytes: 0,
    fusion: "none",
  },
  {
    model: "qwen3.7-text-embedding",
    kind: "compatible-text",
    dimensions: [2560, 2048, 1536, 1024, 768, 512, 256],
    maxTexts: 20,
    maxImages: 0,
    maxVideos: 0,
    maxImageBytes: 0,
    fusion: "none",
  },
  {
    model: "qwen3.7-text-embedding-flash",
    kind: "compatible-text",
    dimensions: [1024, 768, 512, 256],
    maxTexts: 20,
    maxImages: 0,
    maxVideos: 0,
    maxImageBytes: 0,
    fusion: "none",
  },
  {
    model: "qwen3-vl-embedding",
    kind: "native-multimodal",
    dimensions: [2560, 2048, 1536, 1024, 768, 512, 256],
    maxTexts: 20,
    maxImages: 10,
    maxVideos: 1,
    maxTotal: 20,
    maxImageBytes: 10 * MB,
    fusion: "optional",
  },
  {
    model: "qwen2.5-vl-embedding",
    kind: "native-multimodal",
    dimensions: [2048, 1024, 768, 512],
    maxTexts: 1,
    maxImages: 1,
    maxVideos: 1,
    maxTotal: 3,
    maxImageBytes: 5 * MB,
    fusion: "always",
  },
  {
    model: "tongyi-embedding-vision-plus",
    kind: "native-multimodal",
    dimensions: [1152, 1024, 512, 256, 128, 64],
    maxTexts: Number.POSITIVE_INFINITY,
    maxImages: Number.POSITIVE_INFINITY,
    maxVideos: Number.POSITIVE_INFINITY,
    maxImageBytes: 3 * MB,
    fusion: "none",
  },
  {
    // Snapshot docs: total ≤20 elements, images ≤64, videos ≤8; image size ≤10MB.
    // Same-object multimodal fusion is a different protocol; this CLI keeps independent mode only.
    model: "tongyi-embedding-vision-plus-2026-03-06",
    kind: "native-multimodal",
    dimensions: [1152, 1024, 512, 256, 128, 64],
    maxTexts: 20,
    maxImages: 64,
    maxVideos: 8,
    maxTotal: 20,
    maxImageBytes: 10 * MB,
    fusion: "none",
  },
  {
    model: "tongyi-embedding-vision-flash",
    kind: "native-multimodal",
    dimensions: [768, 512, 256, 128, 64],
    maxTexts: Number.POSITIVE_INFINITY,
    maxImages: Number.POSITIVE_INFINITY,
    maxVideos: Number.POSITIVE_INFINITY,
    maxImageBytes: 3 * MB,
    fusion: "none",
  },
  {
    // Same caps as plus-2026-03-06; fusion remains independent-only for current flags.
    model: "tongyi-embedding-vision-flash-2026-03-06",
    kind: "native-multimodal",
    dimensions: [768, 512, 256, 128, 64],
    maxTexts: 20,
    maxImages: 64,
    maxVideos: 8,
    maxTotal: 20,
    maxImageBytes: 10 * MB,
    fusion: "none",
  },
  {
    model: "multimodal-embedding-v1",
    kind: "native-multimodal",
    dimensions: null,
    fixedDimension: 1024,
    maxTexts: 20,
    maxImages: 1,
    maxVideos: 1,
    maxTotal: 20,
    maxImageBytes: 3 * MB,
    fusion: "none",
  },
];

const MODEL_BY_ID = new Map(EMBEDDING_MODELS.map((spec) => [spec.model, spec]));

export const DEFAULT_TEXT_EMBEDDING_MODEL = "text-embedding-v4";
export const DEFAULT_MULTIMODAL_EMBEDDING_MODEL = "qwen3-vl-embedding";
/** Intl-friendly multimodal fallback when Beijing-only defaults are unavailable. */
export const INTL_MULTIMODAL_EMBEDDING_MODEL = "tongyi-embedding-vision-plus";

/** Look up a known embedding model; unknown IDs return undefined (no prefix guessing). */
export function lookupEmbeddingModel(model: string): EmbeddingModelSpec | undefined {
  return MODEL_BY_ID.get(model);
}

export function listEmbeddingModels(): readonly EmbeddingModelSpec[] {
  return EMBEDDING_MODELS;
}

export interface ResolveEmbeddingRouteInput {
  model?: string;
  hasMedia: boolean;
}

export interface EmbeddingRoute {
  model: string;
  spec: EmbeddingModelSpec;
  path: string;
}

/**
 * Resolve model + endpoint. Defaults by media presence; an explicit multimodal
 * model with text-only input still uses the multimodal endpoint.
 */
export function resolveEmbeddingRoute(input: ResolveEmbeddingRouteInput): EmbeddingRoute {
  const model =
    input.model?.trim() ||
    (input.hasMedia ? DEFAULT_MULTIMODAL_EMBEDDING_MODEL : DEFAULT_TEXT_EMBEDDING_MODEL);
  const spec = lookupEmbeddingModel(model);
  if (!spec) {
    const supported = EMBEDDING_MODELS.map((item) => item.model).join(", ");
    throw new EmbeddingRouteError(
      `Unknown embedding model "${model}". Supported: ${supported}.`,
      `未知向量模型 "${model}"。支持：${supported}。`,
    );
  }
  if (spec.kind === "compatible-text" && input.hasMedia) {
    throw new EmbeddingRouteError(
      `Model "${model}" is a text embedding model and does not accept --image/--video.`,
      `模型 "${model}" 为文本向量模型，不接受 --image/--video。`,
    );
  }
  return {
    model,
    spec,
    path: spec.kind === "compatible-text" ? embeddingPath() : multimodalEmbeddingPath(),
  };
}

export class EmbeddingRouteError extends Error {
  readonly zhMessage: string;
  constructor(enMessage: string, zhMessage: string) {
    super(enMessage);
    this.name = "EmbeddingRouteError";
    this.zhMessage = zhMessage;
  }
}

/** Validate --dimensions against the model table. */
export function assertEmbeddingDimensions(
  spec: EmbeddingModelSpec,
  dimensions: number | undefined,
): void {
  if (dimensions === undefined) return;
  if (!Number.isInteger(dimensions) || dimensions <= 0) {
    throw new EmbeddingRouteError(
      "--dimensions must be a positive integer.",
      "--dimensions 必须为正整数。",
    );
  }
  if (spec.dimensions === null) {
    throw new EmbeddingRouteError(
      `Model "${spec.model}" uses a fixed dimension` +
        (spec.fixedDimension !== undefined ? ` (${spec.fixedDimension})` : "") +
        " and does not accept --dimensions.",
      `模型 "${spec.model}" 维度固定` +
        (spec.fixedDimension !== undefined ? `（${spec.fixedDimension}）` : "") +
        "，不接受 --dimensions。",
    );
  }
  if (!spec.dimensions.includes(dimensions)) {
    throw new EmbeddingRouteError(
      `Model "${spec.model}" does not support dimensions=${dimensions}. Allowed: ${spec.dimensions.join(", ")}.`,
      `模型 "${spec.model}" 不支持 dimensions=${dimensions}。可选：${spec.dimensions.join(", ")}。`,
    );
  }
}

/** Validate input counts against the model table. */
export function assertEmbeddingInputCounts(
  spec: EmbeddingModelSpec,
  counts: { texts: number; images: number; videos: number },
): void {
  const total = counts.texts + counts.images + counts.videos;
  if (counts.texts > spec.maxTexts) {
    throw new EmbeddingRouteError(
      `Model "${spec.model}" accepts at most ${spec.maxTexts} text input(s); got ${counts.texts}.`,
      `模型 "${spec.model}" 最多接受 ${spec.maxTexts} 条文本；当前为 ${counts.texts}。`,
    );
  }
  if (counts.images > spec.maxImages) {
    throw new EmbeddingRouteError(
      `Model "${spec.model}" accepts at most ${spec.maxImages} image input(s); got ${counts.images}.`,
      `模型 "${spec.model}" 最多接受 ${spec.maxImages} 张图片；当前为 ${counts.images}。`,
    );
  }
  if (counts.videos > spec.maxVideos) {
    throw new EmbeddingRouteError(
      `Model "${spec.model}" accepts at most ${spec.maxVideos} video input(s); got ${counts.videos}.`,
      `模型 "${spec.model}" 最多接受 ${spec.maxVideos} 个视频；当前为 ${counts.videos}。`,
    );
  }
  if (spec.maxTotal !== undefined && total > spec.maxTotal) {
    throw new EmbeddingRouteError(
      `Model "${spec.model}" accepts at most ${spec.maxTotal} content item(s); got ${total}.`,
      `模型 "${spec.model}" 最多接受 ${spec.maxTotal} 个内容项；当前为 ${total}。`,
    );
  }
}

/** Validate --fuse against the model fusion mode. */
export function assertEmbeddingFusion(spec: EmbeddingModelSpec, fuse: boolean | undefined): void {
  if (fuse === undefined) return;
  if (spec.fusion === "none") {
    throw new EmbeddingRouteError(
      `Model "${spec.model}" does not support --fuse (independent embeddings only).`,
      `模型 "${spec.model}" 不支持 --fuse（仅独立向量模式）。`,
    );
  }
  if (spec.fusion === "always" && fuse === false) {
    throw new EmbeddingRouteError(
      `Model "${spec.model}" always returns a fused embedding; --fuse false is not supported.`,
      `模型 "${spec.model}" 始终返回融合向量，不支持 --fuse false。`,
    );
  }
}
