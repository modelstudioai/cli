import { dirname, isAbsolute, resolve as resolvePath } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import {
  BailianError,
  ExitCode,
  DEFAULT_RERANK_MODEL,
  defineCommand,
  isDataUri,
  isLocalMediaPath,
  redactDataUri,
  rerankPath,
  resolveImageMediaInput,
  resolveRerankModel,
  rethrowWithQwen3VlRerankUnavailableHint,
  RerankRouteError,
  assertPublicHttpUrl,
  stripUndefined,
  throwUsage,
  type FlagsDef,
  type LocalizedText,
  type RerankDocumentInput,
  type RerankModelSpec,
  type RerankQueryInput,
  type RerankRequest,
  type RerankResponse,
  type RerankResultItem,
} from "bailian-cli-core";

const RERANK_FLAGS = {
  query: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "Query text (mutually exclusive with --query-image)",
      "zh-CN": "查询文本（与 --query-image 二选一）",
    },
  },
  queryImage: {
    type: "string",
    valueHint: "<url-or-path>",
    description: {
      "en-US":
        "Query image URL or local path (qwen3-vl-rerank only; mutually exclusive with --query)",
      "zh-CN": "查询图片 URL 或本地路径（仅 qwen3-vl-rerank；与 --query 二选一）",
    },
  },
  document: {
    type: "array",
    valueHint: "<text>",
    description: {
      "en-US": "Candidate document text (repeatable; mutually exclusive with --documents-file)",
      "zh-CN": "候选文档文本（可重复；与 --documents-file 二选一）",
    },
  },
  documentsFile: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "JSON file containing candidate documents",
      "zh-CN": "候选文档 JSON 文件",
    },
  },
  model: {
    type: "string",
    valueHint: "<model>",
    description: {
      "en-US":
        "Rerank model (default: qwen3-rerank; also gte-rerank-v2, qwen3.7-text-rerank, qwen3-vl-rerank)",
      "zh-CN":
        "重排序模型（默认：qwen3-rerank；另支持 gte-rerank-v2、qwen3.7-text-rerank、qwen3-vl-rerank）",
    },
  },
  topN: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US":
        "Return top N results (positive integer; values larger than the candidate count are allowed)",
      "zh-CN": "返回前 N 条结果（正整数；大于候选数时由服务端返回全部）",
    },
  },
  instruct: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "Rerank instruction (qwen3 / qwen3.7 / qwen3-vl; rejected by gte-rerank-v2)",
      "zh-CN": "重排序指令（qwen3 / qwen3.7 / qwen3-vl；gte-rerank-v2 拒绝）",
    },
  },
  returnDocuments: {
    type: "boolean",
    valueHint: "<bool>",
    description: {
      "en-US":
        "Ask the server to return document payloads (false is preserved; qwen3.7 support follows the server)",
      "zh-CN": "请求服务端返回文档内容（false 会保留；qwen3.7 是否支持以服务端为准）",
    },
  },
  fps: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Video frame sampling rate for qwen3-vl-rerank only, in (0, 5] frames per second",
      "zh-CN": "仅 qwen3-vl-rerank 视频抽帧率，取值 (0, 5] 帧/秒",
    },
  },
} satisfies FlagsDef;

function routeError(localize: (text: LocalizedText) => string, error: RerankRouteError): never {
  throw new BailianError(
    localize({ "en-US": error.message, "zh-CN": error.zhMessage }),
    ExitCode.USAGE,
  );
}

function resolveImageRelativeTo(image: string, baseDir: string | undefined): string {
  if (!isLocalMediaPath(image)) return image;
  if (isAbsolute(image) || baseDir === undefined) return image;
  return resolvePath(baseDir, image);
}

function resolveImageValue(
  image: string,
  options: {
    baseDir?: string;
    maxImageBytes: number;
    dryRun: boolean;
    localize: (text: LocalizedText) => string;
  },
): string {
  const resolved = resolveImageRelativeTo(image, options.baseDir);
  return resolveImageMediaInput(resolved, {
    maxImageBytes: options.maxImageBytes,
    dryRun: options.dryRun,
    localize: options.localize,
    ossUnsupported: {
      "en-US":
        "oss:// media URLs are not supported for rerank. Use a public HTTP(S) URL, Data URI, or local image path.",
      "zh-CN": "rerank 不支持 oss:// 媒体 URL。请使用公网 HTTP(S) URL、Data URI 或本地图片路径。",
    },
  });
}

function assertVideoUrl(video: string, localize: (text: LocalizedText) => string): string {
  return assertPublicHttpUrl(video, localize, {
    "en-US": `Video document must be a public HTTP(S) URL (got "${video}"). Local video paths are not supported.`,
    "zh-CN": `视频文档必须是公网 HTTP(S) URL（收到 "${video}"）。不支持本地视频路径。`,
  });
}

function parseDocumentsFile(filePath: string, localize: (text: LocalizedText) => string): unknown {
  if (!existsSync(filePath)) {
    throwUsage(localize, {
      "en-US": `Documents file not found: ${filePath}`,
      "zh-CN": `找不到候选文档文件：${filePath}`,
    });
  }
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throwUsage(localize, {
      "en-US": `Failed to read documents file "${filePath}": ${reason}`,
      "zh-CN": `读取候选文档文件 "${filePath}" 失败：${reason}`,
    });
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throwUsage(localize, {
      "en-US": `Documents file is not valid JSON: ${reason}`,
      "zh-CN": `候选文档文件不是合法 JSON：${reason}`,
    });
  }
}

function normalizeDocumentEntry(
  entry: unknown,
  index: number,
  localize: (text: LocalizedText) => string,
): RerankDocumentInput {
  if (typeof entry === "string") {
    if (!entry.trim()) {
      throwUsage(localize, {
        "en-US": `Document[${index}] must be a non-empty string.`,
        "zh-CN": `Document[${index}] 必须为非空字符串。`,
      });
    }
    return entry;
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throwUsage(localize, {
      "en-US": `Document[${index}] must be a string or an object with exactly one of text/image/video.`,
      "zh-CN": `Document[${index}] 必须是字符串，或仅含 text/image/video 之一的对象。`,
    });
  }
  const record = entry as Record<string, unknown>;
  const keys = ["text", "image", "video"].filter((key) => record[key] !== undefined);
  if (keys.length !== 1) {
    throwUsage(localize, {
      "en-US": `Document[${index}] must contain exactly one of text/image/video.`,
      "zh-CN": `Document[${index}] 必须且只能包含 text/image/video 之一。`,
    });
  }
  const key = keys[0]!;
  const value = record[key];
  if (typeof value !== "string" || !value.trim()) {
    throwUsage(localize, {
      "en-US": `Document[${index}].${key} must be a non-empty string.`,
      "zh-CN": `Document[${index}].${key} 必须为非空字符串。`,
    });
  }
  if (key === "text") return { text: value };
  if (key === "image") return { image: value };
  return { video: value };
}

function countModalities(documents: RerankDocumentInput[]): {
  text: number;
  image: number;
  video: number;
} {
  let text = 0;
  let image = 0;
  let video = 0;
  for (const document of documents) {
    if (typeof document === "string" || "text" in document) text += 1;
    else if ("image" in document) image += 1;
    else if ("video" in document) video += 1;
  }
  return { text, image, video };
}

function assertDocumentLimits(
  spec: RerankModelSpec,
  documents: RerankDocumentInput[],
  localize: (text: LocalizedText) => string,
): void {
  if (documents.length === 0) {
    throwUsage(localize, {
      "en-US": "Provide at least one candidate document.",
      "zh-CN": "请至少提供一条候选文档。",
    });
  }
  if (documents.length > spec.maxDocuments) {
    throwUsage(localize, {
      "en-US": `Model "${spec.model}" accepts at most ${spec.maxDocuments} documents; got ${documents.length}.`,
      "zh-CN": `模型 "${spec.model}" 最多接受 ${spec.maxDocuments} 条候选；当前为 ${documents.length}。`,
    });
  }
  const counts = countModalities(documents);
  if (spec.kind === "text" && (counts.image > 0 || counts.video > 0)) {
    throwUsage(localize, {
      "en-US": `Model "${spec.model}" only accepts text documents. Use qwen3-vl-rerank for image/video candidates.`,
      "zh-CN": `模型 "${spec.model}" 仅接受文本文档。图/视频候选请使用 qwen3-vl-rerank。`,
    });
  }
  if (spec.maxTextDocuments !== undefined && counts.text > spec.maxTextDocuments) {
    throwUsage(localize, {
      "en-US": `Model "${spec.model}" accepts at most ${spec.maxTextDocuments} text documents; got ${counts.text}.`,
      "zh-CN": `模型 "${spec.model}" 最多接受 ${spec.maxTextDocuments} 条文本文档；当前为 ${counts.text}。`,
    });
  }
  if (spec.maxImageDocuments !== undefined && counts.image > spec.maxImageDocuments) {
    throwUsage(localize, {
      "en-US": `Model "${spec.model}" accepts at most ${spec.maxImageDocuments} image documents; got ${counts.image}.`,
      "zh-CN": `模型 "${spec.model}" 最多接受 ${spec.maxImageDocuments} 张图片文档；当前为 ${counts.image}。`,
    });
  }
  if (spec.maxVideoDocuments !== undefined && counts.video > spec.maxVideoDocuments) {
    throwUsage(localize, {
      "en-US": `Model "${spec.model}" accepts at most ${spec.maxVideoDocuments} video documents; got ${counts.video}.`,
      "zh-CN": `模型 "${spec.model}" 最多接受 ${spec.maxVideoDocuments} 个视频文档；当前为 ${counts.video}。`,
    });
  }
}

function encodeDocuments(
  documents: RerankDocumentInput[],
  options: {
    baseDir?: string;
    maxImageBytes: number;
    dryRun: boolean;
    localize: (text: LocalizedText) => string;
  },
): RerankDocumentInput[] {
  return documents.map((document) => {
    if (typeof document === "string") return document;
    if ("text" in document) return document;
    if ("image" in document) {
      return {
        image: resolveImageValue(document.image, options),
      };
    }
    return { video: assertVideoUrl(document.video, options.localize) };
  });
}

function summarizeDocument(document: unknown): string {
  if (document === undefined || document === null) return "";
  if (typeof document === "string") {
    return document.length > 80 ? `${document.slice(0, 77)}...` : document;
  }
  if (typeof document === "object") {
    const record = document as Record<string, unknown>;
    if (typeof record.text === "string") {
      return record.text.length > 80 ? `${record.text.slice(0, 77)}...` : record.text;
    }
    if (typeof record.image === "string") {
      const image = isDataUri(record.image) ? redactDataUri(record.image) : record.image;
      return `image:${image.length > 60 ? `${image.slice(0, 57)}...` : image}`;
    }
    if (typeof record.video === "string") return `video:${record.video}`;
    return JSON.stringify(document);
  }
  if (
    typeof document === "number" ||
    typeof document === "boolean" ||
    typeof document === "bigint"
  ) {
    return String(document);
  }
  return JSON.stringify(document);
}

function formatTextResults(
  results: RerankResultItem[],
  localDocuments?: RerankDocumentInput[],
): string {
  if (results.length === 0) return "No results.";
  return results
    .map((item) => {
      const fromServer = summarizeDocument(item.document);
      const fromLocal =
        !fromServer &&
        localDocuments !== undefined &&
        Number.isInteger(item.index) &&
        item.index >= 0 &&
        item.index < localDocuments.length
          ? summarizeDocument(localDocuments[item.index])
          : "";
      const documentSummary = fromServer || fromLocal;
      const suffix = documentSummary ? `  ${documentSummary}` : "";
      return `#${item.index}  score=${item.relevance_score}${suffix}`;
    })
    .join("\n");
}

export default defineCommand({
  description: {
    "en-US": "Rerank candidate documents for a query",
    "zh-CN": "对查询与候选文档进行重排序",
  },
  auth: "apiKey",
  usageArgs:
    "(--query <text> | --query-image <url-or-path>) (--document <text>... | --documents-file <path>) [flags]",
  flags: RERANK_FLAGS,
  exampleArgs: [
    {
      "en-US":
        '--query "城市夜景" --document "白天的田野" --document "霓虹街道与夜空" --top-n 1 --return-documents true --dry-run --output json',
      "zh-CN":
        '--query "城市夜景" --document "白天的田野" --document "霓虹街道与夜空" --top-n 1 --return-documents true --dry-run --output json',
    },
    {
      "en-US":
        '--model qwen3-vl-rerank --query "城市夜景" --documents-file candidates.json --output json',
      "zh-CN":
        '--model qwen3-vl-rerank --query "城市夜景" --documents-file candidates.json --output json',
    },
  ],
  notes: [
    {
      "en-US":
        "relevance_score is comparable only within one request; this CLI never re-sorts or merges scores across batches. Text mode previews documents from local inputs when the server omits them. Paths in --documents-file are resolved relative to that file's directory; --query-image uses the process cwd. If qwen3-vl-rerank is unavailable on the current endpoint, text rerank can fall back to qwen3-rerank. Local video is unsupported. Billed per call (up to 500 candidates). For knowledge-base retrieval / server-side hybrid ranking use knowledge commands, not rerank.",
      "zh-CN":
        "relevance_score 仅可在单次请求内比较；CLI 不会二次排序或跨批合并分数。text 模式在服务端未返回文档时用本地输入做预览。--documents-file 内相对路径相对该文件目录解析；--query-image 相对进程 cwd。若当前端点未提供 qwen3-vl-rerank，文本重排可改用 qwen3-rerank。不支持本地视频。按调用计费（最多 500 候选）。建库 / 召回 / 服务侧混排请用 knowledge 命令，不要用 rerank。",
    },
  ],
  validate: (flags) => {
    const queryCount =
      (flags.query !== undefined ? 1 : 0) + (flags.queryImage !== undefined ? 1 : 0);
    if (queryCount !== 1) {
      return {
        "en-US":
          queryCount === 0
            ? "Provide --query or --query-image."
            : "Use only one of --query or --query-image.",
        "zh-CN":
          queryCount === 0
            ? "请提供 --query 或 --query-image。"
            : "--query 与 --query-image 只能选择一个。",
      };
    }
    const documentCount =
      ((flags.document as string[] | undefined)?.length ? 1 : 0) +
      (flags.documentsFile !== undefined ? 1 : 0);
    if (documentCount !== 1) {
      return {
        "en-US":
          documentCount === 0
            ? "Provide --document or --documents-file."
            : "Use only one of --document or --documents-file.",
        "zh-CN":
          documentCount === 0
            ? "请提供 --document 或 --documents-file。"
            : "--document 与 --documents-file 只能选择一个。",
      };
    }
    return undefined;
  },
  async run(ctx) {
    const { settings, flags } = ctx;
    const localize = ctx.localize;
    const model = ((flags.model as string | undefined) || DEFAULT_RERANK_MODEL).trim();
    let spec: RerankModelSpec;
    try {
      spec = resolveRerankModel(model);
    } catch (error) {
      if (error instanceof RerankRouteError) routeError(localize, error);
      throw error;
    }

    const queryText = flags.query as string | undefined;
    const queryImage = flags.queryImage as string | undefined;
    if (queryText !== undefined && !queryText.trim()) {
      throwUsage(localize, {
        "en-US": "--query must be a non-empty string.",
        "zh-CN": "--query 必须为非空字符串。",
      });
    }
    if (queryImage !== undefined && !queryImage.trim()) {
      throwUsage(localize, {
        "en-US": "--query-image must be a non-empty string.",
        "zh-CN": "--query-image 必须为非空字符串。",
      });
    }
    if (queryImage !== undefined && spec.kind !== "vl") {
      throwUsage(localize, {
        "en-US": `--query-image is only supported by qwen3-vl-rerank (got "${model}").`,
        "zh-CN": `--query-image 仅 qwen3-vl-rerank 支持（当前为 "${model}"）。`,
      });
    }

    const topN = flags.topN as number | undefined;
    if (topN !== undefined) {
      if (!Number.isInteger(topN) || topN <= 0) {
        throwUsage(localize, {
          "en-US": "--top-n must be a positive integer.",
          "zh-CN": "--top-n 必须为正整数。",
        });
      }
    }

    const instruct = flags.instruct as string | undefined;
    if (instruct !== undefined) {
      if (!instruct.trim()) {
        throwUsage(localize, {
          "en-US": "--instruct must be a non-empty string.",
          "zh-CN": "--instruct 必须为非空字符串。",
        });
      }
      if (!spec.supportsInstruct) {
        throwUsage(localize, {
          "en-US": `Model "${model}" does not support --instruct.`,
          "zh-CN": `模型 "${model}" 不支持 --instruct。`,
        });
      }
    }

    const fps = flags.fps as number | undefined;
    if (fps !== undefined) {
      if (spec.kind !== "vl") {
        throwUsage(localize, {
          "en-US": `--fps is only supported by qwen3-vl-rerank (got "${model}").`,
          "zh-CN": `--fps 仅 qwen3-vl-rerank 支持（当前为 "${model}"）。`,
        });
      }
      if (!(fps > 0 && fps <= 5)) {
        throwUsage(localize, {
          "en-US": "--fps must be in (0, 5].",
          "zh-CN": "--fps 必须在 (0, 5] 范围内。",
        });
      }
    }

    let documents: RerankDocumentInput[] = [];
    let documentsBaseDir: string | undefined;
    if (flags.documentsFile !== undefined) {
      const filePath = flags.documentsFile as string;
      const parsed = parseDocumentsFile(filePath, localize);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        throwUsage(localize, {
          "en-US": "Documents file must be a non-empty JSON array.",
          "zh-CN": "候选文档文件必须是非空 JSON 数组。",
        });
      }
      documents = parsed.map((entry, index) => normalizeDocumentEntry(entry, index, localize));
      documentsBaseDir = dirname(resolvePath(filePath));
    } else {
      const documentFlags = flags.document as string[] | undefined;
      documents = (documentFlags ?? []).map((value, index) => {
        if (!value.trim()) {
          throwUsage(localize, {
            "en-US": `--document[${index}] must be a non-empty string.`,
            "zh-CN": `--document[${index}] 必须为非空字符串。`,
          });
        }
        return value;
      });
    }

    assertDocumentLimits(spec, documents, localize);

    const dryRun = settings.dryRun;
    const encodedDocuments = encodeDocuments(documents, {
      baseDir: documentsBaseDir,
      maxImageBytes: spec.maxImageBytes,
      dryRun,
      localize,
    });

    let query: RerankQueryInput;
    if (queryImage !== undefined) {
      query = {
        image: resolveImageValue(queryImage, {
          maxImageBytes: spec.maxImageBytes,
          dryRun,
          localize,
        }),
      };
    } else {
      // Preserve original query text; emptiness was checked above via trim().
      query = queryText!;
    }

    const returnDocuments = flags.returnDocuments as boolean | undefined;
    if (model === "qwen3.7-text-rerank" && returnDocuments === true) {
      ctx.output.warning({
        code: "RERANK_RETURN_DOCUMENTS_UNCONFIRMED",
        message: {
          "en-US":
            'Model "qwen3.7-text-rerank" may not support return_documents; the server response is authoritative. Text mode previews use local inputs.',
          "zh-CN":
            '模型 "qwen3.7-text-rerank" 可能不支持 return_documents；以服务端响应为准。text 模式会用本地输入做预览。',
        },
      });
    }

    const parameters = stripUndefined({
      top_n: topN,
      return_documents: returnDocuments,
      instruct: instruct?.trim(),
      fps,
    });

    const request: RerankRequest = stripUndefined({
      model,
      input: {
        query,
        documents: encodedDocuments,
      },
      parameters: Object.keys(parameters).length > 0 ? parameters : undefined,
    });

    const endpoint = ctx.client.url(rerankPath());
    if (dryRun) {
      ctx.output.result({ endpoint, request });
      return;
    }

    let response: RerankResponse;
    try {
      response = await ctx.client.requestJson<RerankResponse>({
        path: rerankPath(),
        method: "POST",
        body: request,
      });
    } catch (error) {
      rethrowWithQwen3VlRerankUnavailableHint(error, {
        model,
        localize,
      });
    }

    const results = response.output?.results ?? [];
    ctx.output.result(
      response,
      settings.output === "text" ? { text: formatTextResults(results, documents) } : undefined,
    );
  },
});
