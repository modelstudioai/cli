import { dirname } from "node:path";
import { accessSync, constants, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import {
  BailianError,
  ExitCode,
  assertEmbeddingDimensions,
  assertEmbeddingFusion,
  assertEmbeddingInputCounts,
  assertPublicHttpUrl,
  defineCommand,
  EmbeddingRouteError,
  resolveEmbeddingRoute,
  resolveImageMediaInput,
  rethrowWithQwen3VlRegionHint,
  stripUndefined,
  throwUsage,
  type CommandContext,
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
        "Enable fusion for qwen3-vl-embedding (maps to parameters.enable_fusion); ignored on always-fusion models; rejected elsewhere",
      "zh-CN":
        "qwen3-vl-embedding 融合向量（映射为 parameters.enable_fusion）；始终融合型号会忽略；其余型号拒绝",
    },
  },
  out: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US":
        "Save the full server response JSON to a file. Text/JSON stdout then print a summary only; if the write fails, the same full response JSON is printed to stdout instead",
      "zh-CN":
        "将完整服务端响应 JSON 保存到文件。此时 text/JSON stdout 仅输出摘要；若写盘失败，改为将同一份完整响应 JSON 输出到 stdout",
    },
  },
} satisfies FlagsDef;

function routeError(localize: (text: LocalizedText) => string, error: EmbeddingRouteError): never {
  throw new BailianError(
    localize({ "en-US": error.message, "zh-CN": error.zhMessage }),
    ExitCode.USAGE,
  );
}

/** Keep original text values; trim only for emptiness checks. Paths/URLs are trimmed. */
function nonEmptyStrings(
  values: string[] | undefined,
  flagName: string,
  localize: (text: LocalizedText) => string,
  options?: { preserveWhitespace?: boolean },
): string[] {
  if (!values?.length) return [];
  return values.map((value, index) => {
    if (!value.trim()) {
      throwUsage(localize, {
        "en-US": `${flagName}[${index}] must be a non-empty string.`,
        "zh-CN": `${flagName}[${index}] 必须为非空字符串。`,
      });
    }
    return options?.preserveWhitespace ? value : value.trim();
  });
}

function resolveEmbeddingImage(
  image: string,
  maxImageBytes: number,
  dryRun: boolean,
  localize: (text: LocalizedText) => string,
): string {
  return resolveImageMediaInput(image, {
    maxImageBytes,
    dryRun,
    localize,
    ossUnsupported: {
      "en-US":
        "oss:// image URLs are not supported for embedding. Use a public HTTP(S) URL, Data URI, or local image path.",
      "zh-CN":
        "embedding 不支持 oss:// 图片 URL。请使用公网 HTTP(S) URL、Data URI 或本地图片路径。",
    },
  });
}

function assertVideoUrl(video: string, localize: (text: LocalizedText) => string): string {
  return assertPublicHttpUrl(video, localize, {
    "en-US": `Video input must be a public HTTP(S) URL (got "${video}"). Local video paths are not supported in this command.`,
    "zh-CN": `视频输入必须是公网 HTTP(S) URL（收到 "${video}"）。本命令不支持本地视频路径。`,
  });
}

/** Fail early before a billed request when --out cannot be written. */
function assertWritableOutPath(outPath: string, localize: (text: LocalizedText) => string): void {
  if (!outPath.trim()) {
    throwUsage(localize, {
      "en-US": "--out must be a non-empty path.",
      "zh-CN": "--out 必须为非空路径。",
    });
  }
  if (existsSync(outPath)) {
    const stats = statSync(outPath);
    if (stats.isDirectory()) {
      throwUsage(localize, {
        "en-US": `--out path is a directory: ${outPath}`,
        "zh-CN": `--out 路径是目录：${outPath}`,
      });
    }
  }
  const parentDir = dirname(outPath);
  if (existsSync(parentDir)) {
    const parentStats = statSync(parentDir);
    if (!parentStats.isDirectory()) {
      throwUsage(localize, {
        "en-US": `--out parent path is not a directory: ${parentDir}`,
        "zh-CN": `--out 父路径不是目录：${parentDir}`,
      });
    }
    try {
      accessSync(parentDir, constants.W_OK);
    } catch {
      throwUsage(localize, {
        "en-US": `--out parent directory is not writable: ${parentDir}`,
        "zh-CN": `--out 父目录不可写：${parentDir}`,
      });
    }
    return;
  }
  try {
    mkdirSync(parentDir, { recursive: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throwUsage(localize, {
      "en-US": `Cannot create --out parent directory "${parentDir}": ${reason}`,
      "zh-CN": `无法创建 --out 父目录 "${parentDir}"：${reason}`,
    });
  }
}

function tryWriteResponseFile(
  outPath: string,
  response: unknown,
): { saved?: string; error?: string } {
  try {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(response, null, 2)}\n`);
    return { saved: outPath };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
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

/** Compatible text responses often expose `id`; native multimodal uses `request_id`. */
function embeddingRequestId(
  response: TextEmbeddingResponse | MultimodalEmbeddingResponse,
): string | undefined {
  if ("data" in response) return response.request_id ?? response.id;
  return response.request_id;
}

function emitEmbeddingResult(
  ctx: CommandContext,
  options: {
    response: TextEmbeddingResponse | MultimodalEmbeddingResponse;
    model: string;
    dimensions?: number;
    fusion?: boolean;
    outPath?: string;
  },
): void {
  const count = embeddingCount(options.response);
  const dimensions = options.dimensions ?? embeddingDimensions(options.response);
  let saved: string | undefined;
  let useSummary = false;

  if (options.outPath) {
    const writeResult = tryWriteResponseFile(options.outPath, options.response);
    if (writeResult.saved) {
      saved = writeResult.saved;
      useSummary = true;
    } else {
      ctx.output.warning({
        code: "EMBEDDING_OUT_WRITE_FAILED",
        message: {
          "en-US": `Failed to write --out (${writeResult.error}); printing the full response JSON to stdout instead.`,
          "zh-CN": `写入 --out 失败（${writeResult.error}）；改为将完整响应 JSON 输出到 stdout。`,
        },
      });
    }
  }

  // --out write failed: emit the same JSON body that would have been saved.
  if (options.outPath && !useSummary) {
    const jsonText = JSON.stringify(options.response, null, 2);
    ctx.output.result(
      options.response,
      ctx.settings.output === "text" ? { text: jsonText } : undefined,
    );
    return;
  }

  const result = useSummary
    ? stripUndefined({
        model: options.model,
        count,
        dimensions,
        usage: options.response.usage,
        request_id: embeddingRequestId(options.response),
        fusion: options.fusion,
        saved,
      })
    : options.response;

  const textPresentation =
    ctx.settings.output === "text"
      ? {
          text: formatTextSummary({
            model: options.model,
            count,
            dimensions,
            fusion: options.fusion,
            saved,
          }),
        }
      : undefined;
  ctx.output.result(result, textPresentation);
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
        "Content order is fixed as text → image → video across flags (repeatable flags keep their own order). Multiple inputs do not imply fusion — use --fuse with qwen3-vl-embedding. Text embeddings use the OpenAI-compatible API in this release (no text_type / instruct / sparse). Dated tongyi-*-2026-03-06 snapshots stay independent-only here. Default multimodal model qwen3-vl-embedding is Beijing-only; on international endpoints use --model tongyi-embedding-vision-plus. Default text stdout prints a summary only (model/count/dimensions); full vectors require --output json or --out. With --out, text/JSON stdout stay summary-only after a successful write; if the write fails, the same full response JSON is printed to stdout instead. --dry-run never writes --out. Local video is unsupported; prefer public HTTP(S) URLs for large images. Billed per call; this command does not auto-batch. For knowledge-base indexing / retrieval use knowledge commands, not embedding create.",
      "zh-CN":
        "跨 flag 的内容顺序固定为 text → image → video（可重复 flag 保留各自顺序）。多输入不等于融合向量——qwen3-vl-embedding 请用 --fuse。本版文本向量走 OpenAI 兼容接口（不支持 text_type / instruct / 稀疏向量）。tongyi-*-2026-03-06 快照版在此仅支持独立模式。默认多模态模型 qwen3-vl-embedding 仅北京可用；国际站请用 --model tongyi-embedding-vision-plus。默认 text stdout 只输出摘要（model/count/dimensions）；完整向量需 --output json 或 --out。传 --out 且写盘成功时，text/JSON stdout 仍只输出摘要；写盘失败则改为将同一份完整响应 JSON 输出到 stdout。--dry-run 不会写入 --out。不支持本地视频；大图优先公网 HTTP(S) URL。按调用计费，不会自动分批。建库 / 召回请用 knowledge 命令，不要用 embedding create。",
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
    const texts = nonEmptyStrings(flags.text as string[] | undefined, "--text", localize, {
      preserveWhitespace: true,
    });
    const images = nonEmptyStrings(flags.image as string[] | undefined, "--image", localize);
    const videos = nonEmptyStrings(flags.video as string[] | undefined, "--video", localize);
    const hasMedia = images.length > 0 || videos.length > 0;
    const outPath = flags.out as string | undefined;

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
    const dryRun = settings.dryRun;

    if (route.spec.kind === "compatible-text") {
      const request: TextEmbeddingRequest = {
        model: route.model,
        input: texts,
        encoding_format: "float",
      };
      if (dimensions !== undefined) request.dimensions = dimensions;

      if (dryRun) {
        ctx.output.result({ endpoint, request });
        return;
      }

      if (outPath) assertWritableOutPath(outPath, localize);

      const response = await ctx.client.requestJson<TextEmbeddingResponse>({
        path: route.path,
        method: "POST",
        body: request,
      });

      emitEmbeddingResult(ctx, {
        response,
        model: route.model,
        dimensions,
        outPath,
      });
      return;
    }

    const contents: MultimodalEmbeddingContent[] = [
      ...texts.map((text) => ({ text })),
      ...images.map((image) => ({
        image: resolveEmbeddingImage(image, route.spec.maxImageBytes, dryRun, localize),
      })),
      ...videos.map((video) => ({ video: assertVideoUrl(video, localize) })),
    ];

    const parameters = stripUndefined({
      dimension: dimensions,
      enable_fusion: route.spec.fusion === "optional" ? fuse : undefined,
    });

    const request: MultimodalEmbeddingRequest = stripUndefined({
      model: route.model,
      input: { contents },
      parameters: Object.keys(parameters).length > 0 ? parameters : undefined,
    });

    if (dryRun) {
      ctx.output.result({ endpoint, request });
      return;
    }

    if (outPath) assertWritableOutPath(outPath, localize);

    let response: MultimodalEmbeddingResponse;
    try {
      response = await ctx.client.requestJson<MultimodalEmbeddingResponse>({
        path: route.path,
        method: "POST",
        body: request,
      });
    } catch (error) {
      rethrowWithQwen3VlRegionHint(error, {
        model: route.model,
        endpoint,
        localize,
      });
    }

    emitEmbeddingResult(ctx, {
      response,
      model: route.model,
      dimensions,
      fusion: fuse,
      outPath,
    });
  },
});
