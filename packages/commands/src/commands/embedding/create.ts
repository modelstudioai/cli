import { dirname } from "node:path";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import {
  BailianError,
  ExitCode,
  assertEmbeddingDimensions,
  assertEmbeddingFusion,
  assertEmbeddingInputCounts,
  defineCommand,
  EmbeddingRouteError,
  imageFileToDataUri,
  LOCAL_IMAGE_PENDING_ENCODE,
  redactDataUri,
  resolveEmbeddingRoute,
  stripUndefined,
  type FlagsDef,
  type LocalizedText,
  type MultimodalEmbeddingContent,
  type MultimodalEmbeddingRequest,
  type MultimodalEmbeddingResponse,
  type TextEmbeddingRequest,
  type TextEmbeddingResponse,
} from "bailian-cli-core";

const CREATE_FLAGS = {
  text: {
    type: "array",
    valueHint: "<text>",
    description: {
      "en-US": "Text to embed (repeatable; order preserved among --text values)",
      "zh-CN": "待向量化文本（可重复；同类 --text 之间保留顺序）",
    },
  },
  image: {
    type: "array",
    valueHint: "<url-or-path>",
    description: {
      "en-US":
        "Image URL or local path (repeatable; public HTTP(S) URL or Data URI preferred for large files)",
      "zh-CN": "图片 URL 或本地路径（可重复；大图优先公网 HTTP(S) URL 或 Data URI）",
    },
  },
  video: {
    type: "array",
    valueHint: "<url>",
    description: {
      "en-US": "Public HTTP(S) video URL only (repeatable; local video paths are not supported)",
      "zh-CN": "仅支持公网 HTTP(S) 视频 URL（可重复；不支持本地视频路径）",
    },
  },
  model: {
    type: "string",
    valueHint: "<model>",
    description: {
      "en-US":
        "Embedding model (default: text-embedding-v4 for text-only; qwen3-vl-embedding when media is present)",
      "zh-CN": "向量模型（默认：纯文本为 text-embedding-v4；含图片/视频为 qwen3-vl-embedding）",
    },
  },
  dimensions: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Embedding dimensions (model-dependent)",
      "zh-CN": "向量维度（取值由模型决定）",
    },
  },
  fuse: {
    type: "boolean",
    valueHint: "<bool>",
    description: {
      "en-US":
        "Enable fusion for qwen3-vl-embedding (maps to parameters.enable_fusion); other models reject this flag",
      "zh-CN": "qwen3-vl-embedding 融合向量（映射为 parameters.enable_fusion）；其他型号拒绝此参数",
    },
  },
  out: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Save the full server response JSON to a file",
      "zh-CN": "将完整服务端响应 JSON 保存到文件",
    },
  },
} satisfies FlagsDef;

function usageError(localize: (text: LocalizedText) => string, text: LocalizedText): never {
  throw new BailianError(localize(text), ExitCode.USAGE);
}

function routeError(localize: (text: LocalizedText) => string, error: EmbeddingRouteError): never {
  throw new BailianError(
    localize({ "en-US": error.message, "zh-CN": error.zhMessage }),
    ExitCode.USAGE,
  );
}

function nonEmptyStrings(
  values: string[] | undefined,
  flagName: string,
  localize: (text: LocalizedText) => string,
): string[] {
  if (!values?.length) return [];
  return values.map((value, index) => {
    const trimmed = value.trim();
    if (!trimmed) {
      usageError(localize, {
        "en-US": `${flagName}[${index}] must be a non-empty string.`,
        "zh-CN": `${flagName}[${index}] 必须为非空字符串。`,
      });
    }
    return trimmed;
  });
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function isDataUri(value: string): boolean {
  return /^data:/i.test(value);
}

function isLocalPathCandidate(value: string): boolean {
  if (isHttpUrl(value) || isDataUri(value)) return false;
  if (value.startsWith("oss://")) return false;
  return true;
}

function redactImageForDryRun(image: string): string {
  if (isDataUri(image)) return redactDataUri(image);
  if (isLocalPathCandidate(image)) return LOCAL_IMAGE_PENDING_ENCODE;
  return image;
}

function resolveLocalImage(
  image: string,
  maxImageBytes: number,
  localize: (text: LocalizedText) => string,
): string {
  if (!existsSync(image)) {
    usageError(localize, {
      "en-US": `Image file not found: ${image}`,
      "zh-CN": `找不到图片文件：${image}`,
    });
  }
  const stats = statSync(image);
  if (!stats.isFile()) {
    usageError(localize, {
      "en-US": `Not a file: ${image}`,
      "zh-CN": `不是文件：${image}`,
    });
  }
  if (maxImageBytes > 0 && stats.size > maxImageBytes) {
    usageError(localize, {
      "en-US": `Local image exceeds the ${Math.round(maxImageBytes / (1024 * 1024))} MB limit for this model (${image}). Prefer a public HTTP(S) URL for large images.`,
      "zh-CN": `本地图片超过该模型 ${Math.round(maxImageBytes / (1024 * 1024))} MB 上限（${image}）。大图请优先使用公网 HTTP(S) URL。`,
    });
  }
  return imageFileToDataUri(image);
}

function resolveImageInput(
  image: string,
  maxImageBytes: number,
  localize: (text: LocalizedText) => string,
): string {
  if (isDataUri(image) || isHttpUrl(image)) return image;
  if (image.startsWith("oss://")) {
    usageError(localize, {
      "en-US":
        "oss:// image URLs are not supported for embedding. Use a public HTTP(S) URL, Data URI, or local image path.",
      "zh-CN":
        "embedding 不支持 oss:// 图片 URL。请使用公网 HTTP(S) URL、Data URI 或本地图片路径。",
    });
  }
  return resolveLocalImage(image, maxImageBytes, localize);
}

function assertVideoUrl(video: string, localize: (text: LocalizedText) => string): string {
  if (isHttpUrl(video)) return video;
  usageError(localize, {
    "en-US": `Video input must be a public HTTP(S) URL (got "${video}"). Local video paths are not supported in this command.`,
    "zh-CN": `视频输入必须是公网 HTTP(S) URL（收到 "${video}"）。本命令不支持本地视频路径。`,
  });
}

function writeResponseFile(
  outPath: string,
  response: unknown,
  localize: (text: LocalizedText) => string,
): string {
  try {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(response, null, 2)}\n`);
    return outPath;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new BailianError(
      localize({
        "en-US": `Failed to write --out file "${outPath}": ${reason}`,
        "zh-CN": `写入 --out 文件 "${outPath}" 失败：${reason}`,
      }),
      ExitCode.GENERAL,
    );
  }
}

function formatTextSummary(options: {
  model: string;
  count: number;
  dimensions?: number;
  fusion?: boolean;
  saved?: string;
}): string {
  const parts = [`model: ${options.model}`, `count: ${options.count}`];
  if (options.dimensions !== undefined) parts.push(`dimensions: ${options.dimensions}`);
  if (options.fusion !== undefined) parts.push(`fusion: ${options.fusion}`);
  if (options.saved) parts.push(`saved: ${options.saved}`);
  return parts.join("\n");
}

function embeddingCount(response: TextEmbeddingResponse | MultimodalEmbeddingResponse): number {
  if ("data" in response && Array.isArray(response.data)) return response.data.length;
  if ("output" in response && Array.isArray(response.output?.embeddings)) {
    return response.output.embeddings.length;
  }
  return 0;
}

function embeddingDimensions(
  response: TextEmbeddingResponse | MultimodalEmbeddingResponse,
): number | undefined {
  if ("data" in response && response.data?.[0]?.embedding) {
    return response.data[0].embedding.length;
  }
  if ("output" in response && response.output?.embeddings?.[0]?.embedding) {
    return response.output.embeddings[0].embedding.length;
  }
  return undefined;
}

export default defineCommand({
  description: {
    "en-US": "Create text or multimodal embeddings",
    "zh-CN": "创建文本或多模态向量",
  },
  auth: "apiKey",
  usageArgs: "(--text <text> | --image <url-or-path> | --video <url>)... [flags]",
  flags: CREATE_FLAGS,
  exampleArgs: [
    {
      "en-US": '--text "城市夜景" --text "繁忙街道" --dimensions 1024 --dry-run --output json',
      "zh-CN": '--text "城市夜景" --text "繁忙街道" --dimensions 1024 --dry-run --output json',
    },
    {
      "en-US":
        '--text "城市夜景" --image ./city.png --model qwen3-vl-embedding --fuse true --out vectors.json',
      "zh-CN":
        '--text "城市夜景" --image ./city.png --model qwen3-vl-embedding --fuse true --out vectors.json',
    },
  ],
  notes: [
    {
      "en-US":
        "Content order is fixed as text → image → video across flags (repeatable flags keep their own order). Multiple inputs do not imply fusion — use --fuse with qwen3-vl-embedding. Local video is unsupported; prefer public HTTP(S) URLs for large images. Billed per call; this command does not auto-batch. For knowledge-base indexing / retrieval use knowledge commands, not embedding create.",
      "zh-CN":
        "跨 flag 的内容顺序固定为 text → image → video（可重复 flag 保留各自顺序）。多输入不等于融合向量——qwen3-vl-embedding 请用 --fuse。不支持本地视频；大图优先公网 HTTP(S) URL。按调用计费，不会自动分批。建库 / 召回请用 knowledge 命令，不要用 embedding create。",
    },
  ],
  validate: (flags) => {
    const texts = (flags.text as string[] | undefined)?.length ?? 0;
    const images = (flags.image as string[] | undefined)?.length ?? 0;
    const videos = (flags.video as string[] | undefined)?.length ?? 0;
    if (texts + images + videos === 0) {
      return {
        "en-US": "Provide at least one of --text, --image, or --video.",
        "zh-CN": "请至少提供 --text、--image 或 --video 之一。",
      };
    }
    return undefined;
  },
  async run(ctx) {
    const { settings, flags } = ctx;
    const localize = ctx.localize;
    const texts = nonEmptyStrings(flags.text as string[] | undefined, "--text", localize);
    const images = nonEmptyStrings(flags.image as string[] | undefined, "--image", localize);
    const videos = nonEmptyStrings(flags.video as string[] | undefined, "--video", localize);
    const hasMedia = images.length > 0 || videos.length > 0;

    let route;
    try {
      route = resolveEmbeddingRoute({
        model: flags.model as string | undefined,
        hasMedia,
      });
      assertEmbeddingDimensions(route.spec, flags.dimensions as number | undefined);
      assertEmbeddingFusion(route.spec, flags.fuse as boolean | undefined);
      assertEmbeddingInputCounts(route.spec, {
        texts: texts.length,
        images: images.length,
        videos: videos.length,
      });
    } catch (error) {
      if (error instanceof EmbeddingRouteError) routeError(localize, error);
      throw error;
    }

    for (const video of videos) assertVideoUrl(video, localize);

    const dimensions = flags.dimensions as number | undefined;
    const fuse = flags.fuse as boolean | undefined;
    const endpoint = ctx.client.url(route.path);

    if (route.spec.kind === "compatible-text") {
      const request: TextEmbeddingRequest = {
        model: route.model,
        input: texts,
        encoding_format: "float",
      };
      if (dimensions !== undefined) request.dimensions = dimensions;

      if (settings.dryRun) {
        ctx.output.result({ endpoint, request });
        return;
      }

      const response = await ctx.client.requestJson<TextEmbeddingResponse>({
        path: route.path,
        method: "POST",
        body: request,
      });

      let saved: string | undefined;
      if (flags.out) {
        saved = writeResponseFile(flags.out as string, response, localize);
      }

      const result = saved ? { ...response, saved } : response;
      const text = formatTextSummary({
        model: route.model,
        count: embeddingCount(response),
        dimensions: dimensions ?? embeddingDimensions(response),
        saved,
      });
      ctx.output.result(result, settings.output === "text" ? { text } : undefined);
      return;
    }

    const dryRunContents: MultimodalEmbeddingContent[] = [
      ...texts.map((text) => ({ text })),
      ...images.map((image) => ({ image: redactImageForDryRun(image) })),
      ...videos.map((video) => ({ video })),
    ];

    const parameters = stripUndefined({
      dimension: dimensions,
      enable_fusion: fuse,
    });

    const dryRunRequest: MultimodalEmbeddingRequest = stripUndefined({
      model: route.model,
      input: { contents: dryRunContents },
      parameters: Object.keys(parameters).length > 0 ? parameters : undefined,
    });

    if (settings.dryRun) {
      ctx.output.result({ endpoint, request: dryRunRequest });
      return;
    }

    const contents: MultimodalEmbeddingContent[] = [
      ...texts.map((text) => ({ text })),
      ...images.map((image) => ({
        image: resolveImageInput(image, route.spec.maxImageBytes, localize),
      })),
      ...videos.map((video) => ({ video: assertVideoUrl(video, localize) })),
    ];

    const request: MultimodalEmbeddingRequest = stripUndefined({
      model: route.model,
      input: { contents },
      parameters: Object.keys(parameters).length > 0 ? parameters : undefined,
    });

    const response = await ctx.client.requestJson<MultimodalEmbeddingResponse>({
      path: route.path,
      method: "POST",
      body: request,
    });

    let saved: string | undefined;
    if (flags.out) {
      saved = writeResponseFile(flags.out as string, response, localize);
    }

    const result = saved ? { ...response, saved } : response;
    const text = formatTextSummary({
      model: route.model,
      count: embeddingCount(response),
      dimensions: dimensions ?? embeddingDimensions(response),
      fusion: fuse,
      saved,
    });
    ctx.output.result(result, settings.output === "text" ? { text } : undefined);
  },
});
