import {
  defineCommand,
  chatPath,
  multimodalGenerationPath,
  type ChatRequest,
  type ChatResponse,
  type ChatMessageContent,
  type NativeOcrRequest,
  type NativeOcrResponse,
  type OcrBuiltinTask,
  type OcrResult,
  BailianError,
  ExitCode,
  isLocalFile,
  imageFileToDataUri,
  redactDataUri,
  type LocalizedText,
} from "bailian-cli-core";

import { existsSync, statSync } from "fs";
import { extname } from "path";

type Localize = (text: LocalizedText) => string;

const DEFAULT_VISION_MODEL = "qwen3-vl-plus";

/**
 * Model used only when `--ocr-task` is set. It never becomes the default of a
 * plain describe call, so image/video description behaviour stays untouched.
 */
const DEFAULT_OCR_MODEL = "qwen-vl-ocr";

/** Built-in tasks forwarded to `parameters.ocr_options.task`. */
const OCR_TASKS: readonly OcrBuiltinTask[] = [
  "advanced_recognition",
  "key_information_extraction",
  "table_parsing",
  "document_parsing",
  "formula_recognition",
  "text_recognition",
  "multi_lan",
] as const;

/**
 * Model ids whose native multimodal-generation API accepts `ocr_options`.
 * `qwen-vl-ocr-2024-10-28` predates the built-in tasks, and any id outside
 * this set (including future snapshots) is refused locally instead of being
 * guessed at.
 */
const OCR_SUPPORTED_MODELS: readonly string[] = [
  "qwen-vl-ocr",
  "qwen-vl-ocr-2025-11-20",
  "qwen3.5-ocr",
];

/**
 * Since qwen3.5-ocr a built-in task and a user prompt coexist; earlier models
 * use a fixed internal prompt per task, so an explicit prompt would be
 * silently overridden by the service.
 */
const OCR_PROMPT_AWARE_MODELS: readonly string[] = ["qwen3.5-ocr"];

/** Documented ceiling for a Base64 data URI on Qwen-OCR image input. */
const MAX_DATA_URI_BYTES = 10 * 1024 * 1024;

/** Base64 inflates payloads by roughly a third; used as a read-only precheck. */
const BASE64_INFLATE_RATIO = 4 / 3;

const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".avi", ".mkv", ".webm", ".flv", ".wmv"]);

function isVideoInput(input: string): boolean {
  // Check by extension
  const ext = extname(input).toLowerCase().split("?")[0]!;
  if (VIDEO_EXTENSIONS.has(ext)) return true;
  // URL heuristic: contains common video extensions
  if (/\.(mp4|mov|avi|mkv|webm|flv|wmv)(\?|$)/i.test(input)) return true;
  return false;
}

async function toImageUrl(image: string): Promise<string> {
  if (image.startsWith("data:")) return image;
  if (image.startsWith("http://") || image.startsWith("https://")) return image;
  if (image.startsWith("oss://")) return image;
  return imageFileToDataUri(image);
}

function isRemoteOrInline(image: string): boolean {
  return (
    image.startsWith("http://") ||
    image.startsWith("https://") ||
    image.startsWith("data:") ||
    image.startsWith("oss://")
  );
}

/**
 * Read-only estimate of the encoded size, used only to *route* a local file:
 * over budget goes straight to the upload path instead of encoding first. The
 * authoritative decision still compares the real `Buffer.byteLength` of the
 * produced data URI in {@link resolveOcrImage}.
 */
function exceedsDataUriBudget(imagePath: string): boolean {
  try {
    return statSync(imagePath).size * BASE64_INFLATE_RATIO > MAX_DATA_URI_BYTES;
  } catch {
    return false;
  }
}

/**
 * The native multimodal-generation route is a plain DashScope capability. Both
 * Token Plan shapes (token-plan endpoint and `sk-sp-` key) were verified unable
 * to serve it, so the boundary is raised locally with an actionable hint rather
 * than passing through an opaque server error. Checked before dry-run: a preview
 * of a request that can never succeed would advertise the capability.
 */
function assertNativeOcrAvailable(isTokenPlan: boolean, localize: Localize): void {
  if (!isTokenPlan) return;
  throw new BailianError(
    localize({
      "en-US":
        "Built-in OCR tasks require the native DashScope multimodal-generation API, which a Token Plan connection (endpoint or API key) does not provide.",
      "zh-CN":
        "内置 OCR 任务需要 DashScope 原生多模态接口，Token Plan 连接（端点或 API Key）不提供该能力。",
    }),
    ExitCode.USAGE,
    localize({
      "en-US":
        "Run the image description without --ocr-task on this profile, or switch to a config profile with a standard DashScope API key.",
      "zh-CN": "该配置下去掉 --ocr-task 走图像描述，或切换到含标准 DashScope API Key 的配置。",
    }),
  );
}

/**
 * OCR input contract: an http(s) URL, an in-budget data URI, an already-resolved
 * `oss://` URL, or a local regular file. `isLocalFile` reports false for a
 * missing path, so without this check a typo would be forwarded verbatim as if it
 * were a URL. Existence alone is not enough: a directory named like `invoice.png`
 * must fail here too, so dry-run and the real encode path share the same gate
 * instead of previewing success and then throwing `Not a file` later.
 */
function assertOcrImageSource(image: string | undefined, localize: Localize): string {
  if (image === undefined) {
    throw new BailianError(
      localize({
        "en-US": "Built-in OCR tasks need an image passed to --image.",
        "zh-CN": "内置 OCR 任务需要通过 --image 传入图片。",
      }),
      ExitCode.USAGE,
    );
  }
  // An inline payload must respect the same documented ceiling as an encoded
  // local file, and it is checked here so dry-run catches it too: identical
  // bytes passed as a path would take the upload fallback instead of failing
  // server-side with an unexplainable error. Only the length is reported, so a
  // data URI never leaks into diagnostics.
  if (image.startsWith("data:") && Buffer.byteLength(image, "utf8") > MAX_DATA_URI_BYTES) {
    throw new BailianError(
      localize({
        "en-US": `The inline data URI is ${Buffer.byteLength(image, "utf8")} bytes, which exceeds the ${MAX_DATA_URI_BYTES}-byte limit for encoded image input.`,
        "zh-CN": `内联 data URI 长 ${Buffer.byteLength(image, "utf8")} 字节，超过编码后图片输入的 ${MAX_DATA_URI_BYTES} 字节上限。`,
      }),
      ExitCode.USAGE,
      localize({
        "en-US":
          "Pass a local image path (large files are uploaded to temporary storage automatically) or an http(s) image URL.",
        "zh-CN": "请改传本地图片路径（大图会自动上传临时存储）或 http(s) 图片 URL。",
      }),
    );
  }
  if (isRemoteOrInline(image)) return image;
  if (!existsSync(image)) {
    throw new BailianError(
      localize({ "en-US": `Image file not found: ${image}`, "zh-CN": `图片文件不存在：${image}` }),
      ExitCode.USAGE,
      localize({
        "en-US": "Pass an existing local path, an http(s) image URL or a data URI.",
        "zh-CN": "请传入存在的本地路径、http(s) 图片 URL 或 data URI。",
      }),
    );
  }
  if (!statSync(image).isFile()) {
    throw new BailianError(
      localize({ "en-US": `Not a file: ${image}`, "zh-CN": `不是普通文件：${image}` }),
      ExitCode.USAGE,
      localize({
        "en-US": "Pass a regular image file, an http(s) image URL or a data URI.",
        "zh-CN": "请传入普通图片文件、http(s) 图片 URL 或 data URI。",
      }),
    );
  }
  return image;
}

/** Read-only dry-run stand-in for the image value; never encodes or uploads. */
function ocrImagePreview(image: string): string {
  if (image.startsWith("data:")) return redactDataUri(image);
  if (isRemoteOrInline(image)) return image;
  return `<local-file:${image};${exceedsDataUriBudget(image) ? "pending-upload" : "pending-encode"}>`;
}

/**
 * Resolve the image for the native request. Small local files become data URIs,
 * which is the input form documented for Qwen-OCR; anything whose *encoded* size
 * would exceed the data URI budget falls back to the shared temporary upload
 * (`resolveImageInput`), the same route `bl omni translate` already uses against
 * this endpoint. The client adds `X-DashScope-OssResourceResolve` automatically,
 * so large local images keep working instead of regressing against plain
 * describe, which uploads them today.
 */
async function resolveOcrImage(
  uploadLocalFile: (path: string) => Promise<string>,
  image: string,
): Promise<string> {
  if (isRemoteOrInline(image)) return image;
  if (exceedsDataUriBudget(image)) return uploadLocalFile(image);
  const dataUri = imageFileToDataUri(image);
  if (Buffer.byteLength(dataUri, "utf8") <= MAX_DATA_URI_BYTES) return dataUri;
  return uploadLocalFile(image);
}

function buildOcrRequest(input: {
  model: string;
  task: OcrBuiltinTask;
  image: string;
  minPixels?: number;
  maxPixels?: number;
  text?: string;
}): NativeOcrRequest {
  const content: NativeOcrRequest["input"]["messages"][number]["content"] = [
    {
      image: input.image,
      ...(input.minPixels !== undefined ? { min_pixels: input.minPixels } : {}),
      ...(input.maxPixels !== undefined ? { max_pixels: input.maxPixels } : {}),
    },
    // Only models that combine a task with an instruction receive one; the
    // earlier generations would silently override it with a fixed task prompt.
    ...(input.text !== undefined ? [{ text: input.text }] : []),
  ];
  return {
    model: input.model,
    input: { messages: [{ role: "user", content }] },
    parameters: { ocr_options: { task: input.task } },
  };
}

function assertPositiveIntegers(
  value: number | undefined,
  flag: string,
): LocalizedText | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value <= 0) {
    return {
      "en-US": `--${flag} must be a positive integer.`,
      "zh-CN": `参数 --${flag} 必须为正整数。`,
    };
  }
  return undefined;
}

/**
 * The native OCR endpoint answers under `output.choices`, while the compatible
 * chat path answers with a top-level `choices` array. Text mode merges the
 * content parts and falls back to readable JSON for structured results, so an
 * `ocr_result` object never renders as "[object Object]".
 */
/**
 * Merged `content[].text` wins over `ocr_result` for the text rendering. That is
 * deliberate and verified against the live service: for `key_information_extraction`
 * and `advanced_recognition` the `text` part already mirrors the structured payload
 * (a fenced JSON block carrying `kv_result` / `words_info`), so choosing `text` does
 * not hide the extraction result. `ocr_result` is only serialized when no text part
 * is present. JSON output always carries the full service envelope either way.
 */
function ocrTextPreview(response: NativeOcrResponse): string {
  const parts = response.output?.choices?.[0]?.message?.content ?? [];
  const texts = parts
    .map((part) => part.text)
    .filter((text): text is string => typeof text === "string" && text.length > 0);
  if (texts.length > 0) return texts.join("\n");
  const structured = parts.filter((part) => part.ocr_result !== undefined);
  if (structured.length === 1) return JSON.stringify(structured[0]!.ocr_result, null, 2);
  if (structured.length > 1) {
    return JSON.stringify(
      structured.map((part) => part.ocr_result as OcrResult),
      null,
      2,
    );
  }
  return "";
}

export default defineCommand({
  description: {
    "en-US": "Describe an image or video using Qwen-VL",
    "zh-CN": "使用 Qwen-VL 描述图片或视频",
  },
  auth: "apiKey",
  usageArgs:
    "--image <path-or-url> [--video <url>] [--prompt <text>] [--ocr-task <task>] [--min-pixels <n>] [--max-pixels <n>]",
  flags: {
    image: {
      type: "string",
      valueHint: "<path-or-url>",
      description: { "en-US": "Local image path or URL", "zh-CN": "本地图片路径或 URL" },
    },
    video: {
      type: "array",
      valueHint: "<url>",
      description: {
        "en-US": "Video file URL or local path (mp4/mov/avi/mkv/webm)",
        "zh-CN": "视频文件 URL 或本地路径（mp4/mov/avi/mkv/webm）",
      },
    },
    prompt: {
      type: "string",
      valueHint: "<text>",
      description: {
        "en-US": "Question about the content (default: auto-detected)",
        "zh-CN": "针对内容的问题（默认：自动识别）",
      },
    },
    model: {
      type: "string",
      valueHint: "<model>",
      description: {
        "en-US":
          "Vision model (default: qwen3-vl-plus; with --ocr-task the default becomes qwen-vl-ocr and only qwen-vl-ocr, qwen-vl-ocr-2025-11-20 and qwen3.5-ocr are accepted)",
        "zh-CN":
          "视觉模型（默认 qwen3-vl-plus；带 --ocr-task 时默认改为 qwen-vl-ocr，且仅支持 qwen-vl-ocr、qwen-vl-ocr-2025-11-20、qwen3.5-ocr）",
      },
    },
    ocrTask: {
      type: "string",
      // Help renders the choices union instead of this hint (registry.ts:32);
      // the field itself is required by ValueFlag.
      valueHint: "<task>",
      choices: OCR_TASKS,
      description: {
        "en-US": "Built-in OCR task (uses the native API)",
        "zh-CN": "内置 OCR 任务（使用原生接口）",
      },
    },
    minPixels: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US": "Minimum pixels for the image item (bounds depend on the model)",
        "zh-CN": "图片项的最小像素（合法区间随型号变化）",
      },
    },
    maxPixels: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US": "Maximum pixels for the image item (bounds depend on the model)",
        "zh-CN": "图片项的最大像素（合法区间随型号变化）",
      },
    },
  },
  exampleArgs: [
    "--image photo.jpg",
    {
      "en-US": '--image https://example.com/photo.jpg --prompt "What breed is this dog?"',
      "zh-CN": '--image https://example.com/photo.jpg --prompt "这只狗是什么品种？"',
    },
    {
      "en-US": '--video https://example.com/video.mp4 --prompt "Summarize the video content"',
      "zh-CN": '--video https://example.com/video.mp4 --prompt "总结视频内容"',
    },
    "--video ./local-video.mp4",
    {
      "en-US": '--image photo.png --prompt "Extract the text" --model qwen3-vl-plus',
      "zh-CN": '--image photo.png --prompt "提取文字" --model qwen3-vl-plus',
    },
    "--image receipt.png --ocr-task key_information_extraction",
    {
      "en-US":
        '--image table.png --ocr-task table_parsing --model qwen3.5-ocr --min-pixels 3072 --max-pixels 8388608 --prompt "Convert the table to HTML"',
      "zh-CN":
        '--image table.png --ocr-task table_parsing --model qwen3.5-ocr --min-pixels 3072 --max-pixels 8388608 --prompt "把表格转成 HTML"',
    },
  ],
  notes: [
    {
      "en-US":
        "--ocr-task switches to the native DashScope multimodal-generation API: the response nests choices under output.choices instead of a top-level choices array, so parse the two modes differently.",
      "zh-CN":
        "--ocr-task 会切换到 DashScope 原生多模态接口：响应的 choices 位于 output 下，不再是顶层 choices，两种模式需分别解析。",
    },
    {
      "en-US":
        "Without --ocr-task, --dry-run prints an input summary rather than the wire body: min_pixels / max_pixels appear at the top of that summary, while the actual request attaches them to the image content item next to type and image_url. With --ocr-task the previewed body is the real request.",
      "zh-CN":
        "不带 --ocr-task 时，--dry-run 输出的是入参摘要而非真实请求体：摘要里 min_pixels / max_pixels 位于顶层，实际请求会把它们挂在图片 content 项上（与 type、image_url 同级）。带 --ocr-task 时预览的 body 就是真实请求。",
    },
    {
      "en-US":
        "The qwen-vl-ocr default applies only when --ocr-task is set; without it the model, request path and output stay exactly as before.",
      "zh-CN": "qwen-vl-ocr 默认仅在带 --ocr-task 时生效；不带时型号、请求路径与输出保持不变。",
    },
    {
      "en-US":
        "Pixel bounds are model-specific (qwen3.5-ocr and qwen-vl-ocr-2025-11-20 start at 3072, qwen-vl-ocr at 3136, qwen3-vl-plus at 65536) and are not checked locally; the service reports out-of-range values.",
      "zh-CN":
        "像素区间与型号绑定（qwen3.5-ocr 与 qwen-vl-ocr-2025-11-20 下限 3072，qwen-vl-ocr 为 3136，qwen3-vl-plus 为 65536），本地不校验，越界由服务端返回原始错误。",
    },
    {
      "en-US":
        "Built-in OCR tasks take a single image only, reject --video, and need a standard DashScope connection (not Token Plan). Output length is capped per model (qwen-vl-ocr up to 4096 tokens), so long tables or documents can be truncated; the CLI warns when the service reports length truncation.",
      "zh-CN":
        "内置 OCR 任务仅支持单张图片，不接受 --video，且需普通 DashScope 连接（不支持 Token Plan）。输出长度按型号封顶（qwen-vl-ocr 最大 4096 Token），长表格或文档可能被截断；服务端判定截断时 CLI 会告警。",
    },
    {
      "en-US":
        "Not supported in this release: enable_rotate, custom extraction schema (ocr_options.task_config.result_schema), multi-turn OCR and PDF input.",
      "zh-CN":
        "本期不支持：旋转矫正、自定义抽取 schema（ocr_options.task_config.result_schema）、多轮 OCR 与 PDF 输入。",
    },
    {
      "en-US":
        "OCR results often contain personal data (identity documents, invoices). Keep the JSON out of project logs and fixtures, and never run live tests against real credentials or identity documents.",
      "zh-CN":
        "OCR 结果常含个人信息（证件、票据）。请勿把结果写入项目日志与测试素材，live 测试不要使用真实证件。",
    },
  ],
  validate: (flags) => {
    if (!flags.image && !(flags.video ?? []).length) {
      return {
        "en-US": "Provide --image or --video.",
        "zh-CN": "请提供 --image 或 --video。",
      };
    }

    // A video file passed to --image is reclassified as video input at run time,
    // so pixel flags and OCR tasks would silently lose their image item.
    const imageIsVideo = flags.image !== undefined && isVideoInput(flags.image);
    const hasVideo = (flags.video ?? []).length > 0 || imageIsVideo;

    const minPixelsError = assertPositiveIntegers(flags.minPixels, "min-pixels");
    if (minPixelsError) return minPixelsError;
    const maxPixelsError = assertPositiveIntegers(flags.maxPixels, "max-pixels");
    if (maxPixelsError) return maxPixelsError;

    const hasPixels = flags.minPixels !== undefined || flags.maxPixels !== undefined;
    if (hasPixels && flags.minPixels !== undefined && flags.maxPixels !== undefined) {
      if (flags.minPixels > flags.maxPixels) {
        return {
          "en-US": "--min-pixels must not exceed --max-pixels.",
          "zh-CN": "--min-pixels 不能大于 --max-pixels。",
        };
      }
    }
    if (hasPixels && (flags.image === undefined || imageIsVideo)) {
      return {
        "en-US":
          "--min-pixels / --max-pixels belong to an image item. Provide --image with an image (video input does not accept them).",
        "zh-CN":
          "--min-pixels / --max-pixels 属于图片项。请为 --image 传入图片（视频输入不接受该参数）。",
      };
    }

    if (flags.ocrTask !== undefined) {
      if (hasVideo) {
        return {
          "en-US":
            "Built-in OCR tasks accept image input only. Remove --video, or pass an image to --image.",
          "zh-CN": "内置 OCR 任务仅接受图片输入。请去掉 --video，或给 --image 传入图片。",
        };
      }
      const model = flags.model || DEFAULT_OCR_MODEL;
      if (!OCR_SUPPORTED_MODELS.includes(model)) {
        return {
          "en-US": `--ocr-task is supported by ${OCR_SUPPORTED_MODELS.join(", ")}. Got "${model}".`,
          "zh-CN": `--ocr-task 仅支持 ${OCR_SUPPORTED_MODELS.join("、")}，当前为 "${model}"。`,
        };
      }
    }

    return undefined;
  },
  async run(ctx) {
    const { settings, flags } = ctx;
    let image = flags.image;
    const videoInputs = flags.video ?? [];
    const ocrTask = flags.ocrTask;

    // Auto-detect: if --image was given a video file, treat it as --video
    if (image && isVideoInput(image)) {
      videoInputs.push(image);
      image = undefined;
    }

    // OCR mode never borrows the Token Plan text-model fallback; its own default
    // is the stable OCR model id and stays local to this mode.
    const model =
      ocrTask !== undefined
        ? flags.model || DEFAULT_OCR_MODEL
        : flags.model ||
          (ctx.client.usesTokenPlanEndpoint() ? settings.defaultTextModel : undefined) ||
          DEFAULT_VISION_MODEL;

    const hasVideo = videoInputs.length > 0;
    const defaultPrompt = hasVideo ? "Describe the video." : "Describe the image.";
    const prompt = flags.prompt || defaultPrompt;

    const format = settings.output;

    // Checked before dry-run so a Token Plan connection never previews a request
    // that cannot succeed.
    if (ocrTask !== undefined) {
      assertNativeOcrAvailable(ctx.client.usesTokenPlanConnection(), ctx.localize);
    }

    // An empty --prompt counts as unset, the same way the compatible path below
    // treats it (`flags.prompt || defaultPrompt`). Otherwise a shell variable that
    // expanded to "" would add a useless empty text item, or claim a prompt was
    // dropped when there was nothing to drop.
    const userPrompt = flags.prompt || undefined;

    // A built-in task carries its own prompt on the pre-qwen3.5 generations, so
    // an explicit --prompt would be silently overridden. Drop it from the request
    // and say so instead of pretending the combination works.
    const promptAware = OCR_PROMPT_AWARE_MODELS.includes(model);
    const ocrPrompt = ocrTask !== undefined && promptAware ? userPrompt : undefined;
    if (ocrTask !== undefined && !promptAware && userPrompt !== undefined) {
      ctx.output.warning({
        code: "OCR_TASK_PROMPT_IGNORED",
        message: ctx.localize({
          "en-US": `Model "${model}" applies a fixed prompt for built-in OCR tasks, so --prompt is not sent. Use qwen3.5-ocr to combine a task with an instruction.`,
          "zh-CN": `型号 "${model}" 的内置 OCR 任务使用固定 prompt，--prompt 不会被发送。需要任务与指令组合请改用 qwen3.5-ocr。`,
        }),
      });
    }

    if (settings.dryRun) {
      if (ocrTask === undefined) {
        // Legacy summary shape: identical keys unless the new flags are given.
        ctx.output.result({
          request: {
            prompt,
            image: image ? redactDataUri(image) : undefined,
            video: videoInputs.length ? videoInputs.map(redactDataUri) : undefined,
            model,
            ...(flags.minPixels !== undefined ? { min_pixels: flags.minPixels } : {}),
            ...(flags.maxPixels !== undefined ? { max_pixels: flags.maxPixels } : {}),
          },
        });
        return;
      }
      ctx.output.result({
        endpoint: ctx.client.url(multimodalGenerationPath()),
        request: buildOcrRequest({
          model,
          task: ocrTask,
          image: ocrImagePreview(assertOcrImageSource(image, ctx.localize)),
          minPixels: flags.minPixels,
          maxPixels: flags.maxPixels,
          text: ocrPrompt,
        }),
      });
      return;
    }

    if (ocrTask !== undefined) {
      // Synchronous by design: no X-DashScope-Async header and no task polling,
      // unlike the omni translate flow that shares this endpoint path.
      const imageSource = assertOcrImageSource(image, ctx.localize);
      const request = buildOcrRequest({
        model,
        task: ocrTask,
        image: await resolveOcrImage(
          (path) => ctx.client.resolveImageInput(path, model),
          imageSource,
        ),
        minPixels: flags.minPixels,
        maxPixels: flags.maxPixels,
        text: ocrPrompt,
      });
      const response = await ctx.client.requestJson<NativeOcrResponse>({
        path: multimodalGenerationPath(),
        method: "POST",
        body: request,
      });
      // qwen-vl-ocr caps output at 4096 tokens and that ceiling is not
      // self-service, so a truncated table or document must never look complete.
      if (response.output?.choices?.[0]?.finish_reason === "length") {
        ctx.output.warning({
          code: "OCR_OUTPUT_TRUNCATED",
          message: ctx.localize({
            "en-US":
              "The OCR result was truncated by the model output limit. Try qwen3.5-ocr, or split the source into smaller images.",
            "zh-CN":
              "OCR 结果被模型输出上限截断。建议改用 qwen3.5-ocr，或将原图拆分为多张更小图片。",
          }),
        });
      }
      ctx.output.result(
        response,
        format === "text" ? { text: ocrTextPreview(response) } : undefined,
      );
      return;
    }

    const contentArray: ChatMessageContent[] = [];
    // ---- Handle video inputs ----
    if (videoInputs.length > 0) {
      for (const videoInput of videoInputs) {
        let videoUrl = videoInput;

        // Local video file → upload to OSS
        if (isLocalFile(videoInput)) {
          if (!existsSync(videoInput)) {
            throw new BailianError(`Video file not found: ${videoInput}`, ExitCode.USAGE);
          }
          videoUrl = await ctx.client.uploadFile(videoInput, model);
        }

        contentArray.push({ type: "video_url", video_url: { url: videoUrl } });
      }
    }

    // ---- Handle image input ----
    if (image) {
      const imageUrl = await toImageUrl(image);

      let finalImageUrl = imageUrl;
      if (isLocalFile(image) && imageUrl.startsWith("data:")) {
        const fileSize = statSync(image).size;
        if (fileSize > 5 * 1024 * 1024) {
          finalImageUrl = await ctx.client.resolveImageInput(image, model);
        }
      }

      // On the compatible chat path the pixel keys sit next to `type` and
      // `image_url`, not inside `image_url` and not at request level.
      contentArray.push({
        type: "image_url",
        image_url: { url: finalImageUrl },
        ...(flags.minPixels !== undefined ? { min_pixels: flags.minPixels } : {}),
        ...(flags.maxPixels !== undefined ? { max_pixels: flags.maxPixels } : {}),
      });
    }

    // ---- Text prompt ----
    contentArray.push({ type: "text", text: prompt });

    const body: ChatRequest = {
      model,
      messages: [
        {
          role: "user",
          content: contentArray,
        },
      ],
    };

    const response = await ctx.client.requestJson<ChatResponse>({
      path: chatPath(),
      method: "POST",
      body,
    });

    const content = response.choices?.[0]?.message?.content;

    ctx.output.result(response, format === "text" ? { text: String(content || "") } : undefined);
  },
});
