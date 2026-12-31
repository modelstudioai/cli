import {
  defineCommand,
  stripUndefined,
  type CommandOutput,
  type Client,
  type DashScopeImageRequest,
  type DashScopeImageSyncResponse,
  type FlagsDef,
  type ParsedFlags,
  type Settings,
  ExitCode,
  BailianError,
  resolveBooleanFlag,
  resolveWatermark,
  resolveImageEditApi,
  imageOptionsToParameters,
  assertImageInputs,
  ASYNC_FLAG,
  CONCURRENT_FLAG,
  redactDataUri,
  bailianMcpPath,
  AIGC_MCP_SERVER,
  AIGC_MCP_TOOL,
  buildImageEditArgs,
  parseAigcImageResults,
} from "bailian-cli-core";
import { getConcurrency, resolveImageSize } from "bailian-cli-runtime";
import { decorateModelError, activationNote } from "../shared/model-activation.ts";
import { BOOL_FLAG_PROMPT_EXTEND_CLI_TRUE, BOOL_FLAG_WATERMARK } from "bailian-cli-runtime";
import {
  isAutoModel,
  assertAutoMcpAvailable,
  assertMcpCompatible,
  withAigcMcpSession,
  resolveAutoImageInput,
  mcpSingleImageOnlyError,
  type Localize,
} from "../shared/aigc-mcp.ts";
import {
  FORCE_FLAG,
  NO_DOWNLOAD_FLAG,
  startPipelinedSubmits,
  submitSettled,
  throwIfInterrupted,
  throwIfNoneSubmitted,
  throwPartialSubmitFailure,
  validateDeliveryFlags,
  withDeliveryBudget,
  type DeliveryBudget,
} from "../shared/delivery.ts";
import {
  IMAGE_NO_TASK_TIMEOUT_HINT,
  defaultImagePrefix,
  deliverImagesPipelined,
  pollImageTask,
  prepareImageDelivery,
  syncImageUrls,
  validateImageDeliveryPrefix,
  type ImageDeliveryPlan,
  type ImageOutcome,
} from "./deliver-shared.ts";
import { requireSubmittedTaskId, submitImageTask } from "../shared/dashscope-task.ts";
import { IMAGE_MODEL_FLAGS, resolveImageModel } from "./shared.ts";
import { previewMediaUrl, temporaryUploadPreviewOptions } from "../shared/media-preview.ts";

const EDIT_FLAGS = {
  image: {
    type: "array",
    valueHint: "<url>",
    description: {
      "en-US": "Source image URL or local file path (repeatable for multi-image merge)",
      "zh-CN": "源图片 URL 或本地文件路径（多图融合时可重复）",
    },
    required: true,
  },
  prompt: {
    type: "string",
    valueHint: "<text>",
    description: { "en-US": "Edit instruction text", "zh-CN": "编辑指令文本" },
    required: true,
  },
  ...IMAGE_MODEL_FLAGS,
  consistentEdit: {
    type: "boolean",
    implicitValue: true,
    valueHint: "[true|false]",
    description: {
      "en-US":
        "Preserve unedited areas across edits (qwen-image-3.5 only, default: false). Pass the previous output as --image.",
      "zh-CN":
        "持续编辑，尽量保持未修改区域一致（仅 qwen-image-3.5，默认关闭）。用 --image 传入上一轮输出。",
    },
  },
  size: {
    type: "string",
    valueHint: "<W*H>",
    description: {
      "en-US": "Output image size: ratio (3:4, 16:9) or pixels (2048*2048)",
      "zh-CN": "输出图片尺寸：比例（3:4、16:9）或像素（2048*2048）",
    },
  },
  n: {
    type: "number",
    valueHint: "<count>",
    description: {
      "en-US": "Number of images (default: 1, max: 6)",
      "zh-CN": "图片数量（默认：1，最多：6）",
    },
  },
  seed: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Random seed for reproducible results",
      "zh-CN": "用于复现结果的随机种子",
    },
  },
  function: {
    type: "string",
    valueHint: "<name>",
    description: {
      "en-US":
        "wanx*-imageedit function (default: description_edit). Examples: stylization_all, description_edit",
      "zh-CN":
        "wanx*-imageedit 功能（默认：description_edit）。例如：stylization_all、description_edit",
    },
  },
  promptExtend: {
    type: "boolean",
    valueHint: "<bool>",
    description: BOOL_FLAG_PROMPT_EXTEND_CLI_TRUE,
  },
  watermark: {
    type: "boolean",
    valueHint: "<bool>",
    description: BOOL_FLAG_WATERMARK,
  },
  outDir: {
    type: "string",
    valueHint: "<dir>",
    description: { "en-US": "Download images to directory", "zh-CN": "将图片下载到指定目录" },
  },
  ...FORCE_FLAG,
  ...NO_DOWNLOAD_FLAG,
  outPrefix: {
    type: "string",
    valueHint: "<prefix>",
    description: {
      "en-US": "Filename prefix (default: edited)",
      "zh-CN": "文件名前缀（默认：edited）",
    },
  },
  ...ASYNC_FLAG,
  ...CONCURRENT_FLAG,
  pollInterval: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US": "Polling interval when waiting (default: 3)",
      "zh-CN": "等待任务时的轮询间隔（默认：3 秒）",
    },
  },
} satisfies FlagsDef;
type EditFlags = ParsedFlags<typeof EDIT_FLAGS>;

export default defineCommand({
  description: {
    "en-US": "Edit an existing image with text instructions (Qwen-Image / Wan 2.7)",
    "zh-CN": "使用文本指令编辑现有图片（Qwen-Image / Wan 2.7）",
  },
  auth: "apiKey",
  usageArgs: "--image <url> --prompt <text> [flags]",
  flags: EDIT_FLAGS,
  exampleArgs: [
    {
      "en-US":
        '--image ./photo.png --prompt "Red mug on a transparent background" --force-rgba --prompt-extend-mode direct --enable-thinking false --response-format b64_json',
      "zh-CN":
        '--image ./photo.png --prompt "透明背景的红色马克杯" --force-rgba --prompt-extend-mode direct --enable-thinking false --response-format b64_json',
    },
    {
      "en-US": '--image ./previous.png --prompt "Change only the cup to blue" --consistent-edit',
      "zh-CN": '--image ./previous.png --prompt "只把杯子改为蓝色" --consistent-edit',
    },
    {
      "en-US": '--image ./photo.png --prompt "Replace the background with a beach"',
      "zh-CN": '--image ./photo.png --prompt "将背景替换为海滩"',
    },
    {
      "en-US": '--image https://example.com/logo.png --prompt "Change color to blue" --n 3',
      "zh-CN": '--image https://example.com/logo.png --prompt "将颜色改为蓝色" --n 3',
    },
    {
      "en-US": '--image ./a.png --image ./b.png --prompt "Merge two images into one collage"',
      "zh-CN": '--image ./a.png --image ./b.png --prompt "将两张图片合并成一张拼贴图"',
    },
    {
      "en-US":
        '--image https://example.com/photo.png --prompt "Remove the person" --model qwen-image-2.0-pro',
      "zh-CN":
        '--image https://example.com/photo.png --prompt "移除人物" --model qwen-image-2.0-pro',
    },
    {
      "en-US": '--image ./photo.png --prompt "Change the style" --model wan2.7-image',
      "zh-CN": '--image ./photo.png --prompt "更改图片风格" --model wan2.7-image',
    },
    {
      "en-US":
        '--image ./photo.png --prompt "Place the subject on a table" --model wan2.5-i2i-preview',
      "zh-CN": '--image ./photo.png --prompt "将主体放在桌面上" --model wan2.5-i2i-preview',
    },
    {
      "en-US":
        '--image ./photo.png --prompt "Convert to a picture-book style" --model wanx2.1-imageedit --function stylization_all',
      "zh-CN":
        '--image ./photo.png --prompt "转换成绘本风格" --model wanx2.1-imageedit --function stylization_all',
    },
    {
      "en-US":
        '--image ./photo.png --prompt "Replace the background with a beach" --watermark false',
      "zh-CN": '--image ./photo.png --prompt "将背景替换为海滩" --watermark false',
    },
  ],
  notes: [
    activationNote("Wan"),
    {
      "en-US":
        "For qwen-image-3.5, --async returns task_ids. Retrieve results with task get / task download using the same Profile. image task remains as a soon-deprecated query alias.",
      "zh-CN":
        "qwen-image-3.5 使用 --async 时返回 task_ids。用相同的 Profile 执行 task get / task download 获取结果。image task 仍作为即将废弃的查询别名保留。",
    },
    {
      "en-US":
        "qwen-image-3.5 accepts 1–10 reference images. For --consistent-edit, use one RGB image to select the base, avoid transparent backgrounds and pass the latest output on each turn.",
      "zh-CN":
        "qwen-image-3.5 支持 1 至 10 张参考图。开启 --consistent-edit 时建议只传一张 RGB 图片作为底图，避免要求透明背景，每轮传入上轮的输出图。",
    },
    {
      "en-US":
        'Model "auto" (via --model auto or a config default model of "auto") routes to the official Bailian MCP with a reduced parameter set; MCP-incompatible flags fail fast with a usage error instead of falling back to REST. Auto edit accepts a single --image only.',
      "zh-CN":
        '模型 "auto"（通过 --model auto 或将配置默认模型设为 "auto"）改走百炼官方 MCP，参数面更小；MCP 不支持的参数会直接报用法错误，而不回退 REST。auto 编辑仅支持单个 --image。',
    },
    {
      "en-US":
        "--timeout is the total budget for submit, polling and download. An existing file is never overwritten silently: auto names get a numeric suffix, and --force with an explicit --out-prefix replaces only a file that already existed at preflight. Extra images beyond the reserved slots get unused names and are never overwritten. --async is rejected for synchronous image models other than qwen-image-3.5; asynchronous requests ignore --out-dir/--out-prefix/--force and only return task IDs. Results add artifacts[] next to the existing fields; failed items are reported before the command exits non-zero. --dry-run does not upload local images: ordinary local files preview as pending-upload markers, Token Plan local files preview as redacted Data URLs. Wait-mode FAILED, CANCELED, and UNKNOWN items use recovery none.",
      "zh-CN":
        "--timeout 是提交、轮询与下载的总预算。已存在的文件不会被静默覆盖：自动命名会追加数字后缀，显式 --out-prefix 配合 --force 只会替换预检时已经存在的文件。超出预留槽位的额外图片使用未占用的名称，不会覆盖已有文件。除 qwen-image-3.5 外，同步图片模型会拒绝 --async；异步请求会忽略 --out-dir/--out-prefix/--force，仅返回任务 ID。结果在原有字段之外新增 artifacts[]；失败项会先报告，再以非零退出。--dry-run 不上传本地图片：普通本地文件预览为 pending-upload 标记，Token Plan 本地文件预览为脱敏 Data URL。等待模式的 FAILED、CANCELED 和 UNKNOWN 项 recovery 为 none。",
    },
  ],
  validate: (flags) => {
    if (flags.async) {
      if (flags.noDownload) {
        return {
          "en-US": "--no-download cannot be combined with --async.",
          "zh-CN": "--no-download 不能与 --async 同时使用。",
        };
      }
      return undefined;
    }
    return validateDeliveryFlags({
      outDir: flags.outDir,
      force: flags.force,
      noDownload: flags.noDownload,
    });
  },
  async run(ctx) {
    const { settings, flags } = ctx;
    const prompt = flags.prompt;
    // Normalize --image to string array (supports both single and repeated flags)
    let rawImages: string[] = [];
    if (Array.isArray(flags.image)) {
      rawImages = flags.image;
    } else if (typeof flags.image === "string") {
      rawImages = [flags.image];
    }

    if (isAutoModel(flags.model || settings.defaultImageModel)) {
      await handleAutoMcpMode(ctx.client, ctx.output, ctx.localize, settings, flags, rawImages);
      return;
    }
    const model = resolveImageModel(
      { ...flags, image: rawImages },
      settings.defaultImageModel,
      ctx.localize,
    );

    // --async only returns task IDs and ignores delivery flags.
    const planDelivery = (): ImageDeliveryPlan =>
      prepareImageDelivery({
        flags,
        settings,
        localize: ctx.localize,
        defaultPrefix: defaultImagePrefix("edited", prompt),
        knownItemCount: (flags.n ?? 1) * getConcurrency(flags),
        imagesPerRequest: flags.n ?? 1,
      });
    // Validate destination before any upload or generation request (dry-run writes nothing).
    if (settings.dryRun && !flags.async) {
      validateImageDeliveryPrefix({
        flags,
        localize: ctx.localize,
        defaultPrefix: defaultImagePrefix("edited", prompt),
      });
    }
    const earlyPlan = flags.async || settings.dryRun ? undefined : planDelivery();

    const route = resolveImageEditApi(model, flags.async);
    if (flags.async && route.useSync) {
      throw new BailianError(
        ctx.localize({
          "en-US": `--async is not supported by the synchronous image model ${model}.`,
          "zh-CN": `同步图片模型 ${model} 不支持 --async。`,
        }),
        ExitCode.USAGE,
        ctx.localize({
          "en-US": "Remove --async, or choose an asynchronous image model.",
          "zh-CN": "请去掉 --async，或改用异步图片模型。",
        }),
      );
    }
    assertImageInputs(rawImages, model, ctx.localize);

    // Start the run budget before local uploads so --timeout covers upload too.
    const budget = settings.dryRun
      ? undefined
      : withDeliveryBudget({
          timeoutSec: settings.timeout,
          localize: ctx.localize,
          ...(route.useSync ? { timeoutHint: IMAGE_NO_TASK_TIMEOUT_HINT } : {}),
        });
    try {
      let resolvedImages: string[];
      if (settings.dryRun) {
        // Preview without uploading; Token Plan local files become redacted Data URLs.
        const previewOptions = {
          inlineLocalImageAsDataUri: ctx.client.usesTokenPlanEndpoint(),
          temporaryUpload: temporaryUploadPreviewOptions(ctx.client),
        };
        resolvedImages = rawImages.map((image) => previewMediaUrl(image, previewOptions));
      } else {
        // Auto-upload local files in parallel and cancel siblings after the first failure.
        const uploadAbort = new AbortController();
        const onBudgetAbort = () => uploadAbort.abort(budget?.signal.reason);
        if (budget?.signal.aborted) onBudgetAbort();
        else budget?.signal.addEventListener("abort", onBudgetAbort, { once: true });
        let uploadFailure: unknown;
        let uploadFailed = false;
        const uploads = rawImages.map((image) =>
          ctx.client
            .resolveImageInput(image, model, { signal: uploadAbort.signal })
            .catch((error: unknown) => {
              if (!uploadFailed) {
                uploadFailed = true;
                uploadFailure = error;
                uploadAbort.abort(error);
              }
              throw error;
            }),
        );
        try {
          const settled = await Promise.allSettled(uploads);
          if (uploadFailed) throw uploadFailure;
          resolvedImages = settled.map((entry) => {
            if (entry.status === "rejected") throw entry.reason;
            return entry.value;
          });
        } finally {
          budget?.signal.removeEventListener("abort", onBudgetAbort);
        }
      }
      const n = flags.n ?? 1;

      const promptExtend = resolveBooleanFlag(
        flags.promptExtend,
        route.promptExtendDefault,
        "prompt-extend",
      );

      const watermark = resolveWatermark(flags.watermark, settings.watermark);

      const parameters: NonNullable<DashScopeImageRequest["parameters"]> = {
        size: resolveImageSize(flags.size, route.sizeProfile),
        n,
        seed: flags.seed,
        prompt_extend: promptExtend,
        ...imageOptionsToParameters(flags),
        watermark,
      };

      let body: DashScopeImageRequest;
      if (route.inputStyle === "function-base-image") {
        const baseImageUrl = resolvedImages[0];
        if (!baseImageUrl) {
          throw new BailianError(
            "wanx*-imageedit requires at least one --image as base_image_url.",
            ExitCode.USAGE,
          );
        }
        body = {
          model,
          input: {
            function: flags.function || "description_edit",
            prompt,
            base_image_url: baseImageUrl,
          },
          parameters,
        };
      } else if (route.inputStyle === "prompt-images") {
        body = {
          model,
          input: {
            prompt,
            images: resolvedImages,
            negative_prompt: flags.negativePrompt || undefined,
          },
          parameters,
        };
      } else {
        const contentItems: Array<{ image?: string; text?: string }> = resolvedImages.map(
          (imageUrl: string) => ({ image: imageUrl }),
        );
        contentItems.push({ text: prompt });
        body = {
          model,
          input: {
            messages: [
              {
                role: "user",
                content: contentItems,
              },
            ],
          },
          parameters: {
            ...parameters,
            negative_prompt: flags.negativePrompt || undefined,
          },
        };
      }

      // Remove undefined parameters
      stripUndefined(body.parameters as Record<string, unknown>);

      if (settings.dryRun) {
        ctx.output.result({
          request: body,
          mode: route.useSync ? "sync" : "async",
          path: route.path,
        });
        return;
      }

      const concurrent = getConcurrency(flags);
      const modeInfo = {
        "en-US": `[Model: ${model}] [Mode: ${route.useSync ? "sync" : "async"}] [Images: ${resolvedImages.length}]`,
        "zh-CN": `[模型：${model}] [模式：${route.useSync ? "同步" : "异步"}] [图片：${resolvedImages.length}]`,
      };
      ctx.output.info(modeInfo);

      if (!route.useSync && flags.async) {
        await handleAsyncSubmit(ctx.client, ctx.output, settings, ctx.localize, route.path, body, {
          concurrent,
          budget: budget!,
        });
        return;
      }

      const plan = earlyPlan ?? planDelivery();
      if (route.useSync) {
        await handleSyncMode(ctx.client, ctx.output, settings, ctx.localize, route.path, body, {
          concurrent,
          plan,
          budget: budget!,
        });
      } else {
        await handleAsyncWait(ctx.client, ctx.output, settings, ctx.localize, route.path, body, {
          concurrent,
          plan,
          pollInterval: flags.pollInterval ?? 3,
          budget: budget!,
        });
      }
    } finally {
      budget?.release();
    }
  },
});

async function handleAutoMcpMode(
  client: Client,
  commandOutput: CommandOutput,
  localize: Localize,
  settings: Settings,
  flags: EditFlags,
  rawImages: string[],
): Promise<void> {
  assertAutoMcpAvailable(client, localize);
  assertMcpCompatible("imageEdit", flags, localize);

  // bailian_image_edit takes a single source image; bailian_image_fusion is out
  // of scope, so multi-image merge is rejected in auto mode.
  if (rawImages.length > 1) {
    throw mcpSingleImageOnlyError(localize);
  }
  const source = rawImages[0];
  if (!source) {
    throw new BailianError("Provide one --image to edit.", ExitCode.USAGE);
  }

  const concurrent = getConcurrency(flags);
  if (settings.dryRun) {
    validateImageDeliveryPrefix({
      flags,
      localize,
      defaultPrefix: defaultImagePrefix("edited", flags.prompt),
    });
    const previewArgs = buildImageEditArgs({
      imageUrl: source,
      prompt: flags.prompt,
      negativePrompt: flags.negativePrompt || undefined,
    });
    commandOutput.result({
      server: AIGC_MCP_SERVER.image,
      url: client.url(bailianMcpPath(AIGC_MCP_SERVER.image)),
      tool: AIGC_MCP_TOOL.imageEdit,
      arguments: { ...previewArgs, image_url: redactDataUri(source) },
      mode: "mcp",
      concurrent,
    });
    return;
  }

  const imageUrl = resolveAutoImageInput(source);
  const args = buildImageEditArgs({
    imageUrl,
    prompt: flags.prompt,
    negativePrompt: flags.negativePrompt || undefined,
  });

  const plan = prepareImageDelivery({
    flags,
    settings,
    localize,
    defaultPrefix: defaultImagePrefix("edited", flags.prompt),
    knownItemCount: concurrent,
  });

  commandOutput.info({
    "en-US": "[Model: auto] [Mode: mcp] [Images: 1]",
    "zh-CN": "[模型：auto] [模式：mcp] [图片：1]",
  });

  const budget = withDeliveryBudget({
    timeoutSec: settings.timeout,
    localize,
    timeoutHint: IMAGE_NO_TASK_TIMEOUT_HINT,
  });
  try {
    // One shared MCP session; --concurrent fans out parallel tools/call on it.
    await withAigcMcpSession(
      client,
      AIGC_MCP_SERVER.image,
      localize,
      async (callTool) => {
        const pipeline = startPipelinedSubmits(
          concurrent,
          commandOutput,
          async () => parseAigcImageResults(await callTool(AIGC_MCP_TOOL.imageEdit, args)),
          async (urls): Promise<ImageOutcome> => ({ kind: "images", urls }),
          (error): ImageOutcome => ({ kind: "failed", stage: "generate", error }),
        );
        await deliverImagesPipelined(pipeline.outcomes, {
          plan,
          settings,
          output: commandOutput,
          budget,
          localize,
          beforeReport: async () => {
            throwIfNoneSubmitted(await pipeline.submissions, budget);
          },
        });
      },
      { signal: budget.signal },
    );
  } finally {
    budget.release();
  }
}

async function handleSyncMode(
  client: Client,
  commandOutput: CommandOutput,
  settings: Settings,
  localize: Localize,
  path: string,
  body: DashScopeImageRequest,
  options: { concurrent: number; plan: ImageDeliveryPlan; budget: DeliveryBudget },
): Promise<void> {
  const { budget } = options;
  const pipeline = startPipelinedSubmits(
    options.concurrent,
    commandOutput,
    () =>
      client
        .requestJson<DashScopeImageSyncResponse>({
          path,
          method: "POST",
          body,
          signal: budget.signal,
        })
        .catch((error: unknown) => {
          throw decorateModelError(error, localize, body.model);
        }),
    async (response): Promise<ImageOutcome> => ({
      kind: "images",
      urls: syncImageUrls(response),
    }),
    (error): ImageOutcome => ({
      kind: "failed",
      stage: "generate",
      error: decorateModelError(error, localize, body.model),
    }),
  );
  await deliverImagesPipelined(pipeline.outcomes, {
    plan: options.plan,
    settings,
    output: commandOutput,
    budget,
    localize,
    beforeReport: async () => {
      throwIfNoneSubmitted(await pipeline.submissions, budget);
    },
  });
}

/** --async: submit task(s) and return their IDs; partial submits still report billed IDs. */
async function handleAsyncSubmit(
  client: Client,
  commandOutput: CommandOutput,
  settings: Settings,
  localize: Localize,
  path: string,
  body: DashScopeImageRequest,
  options: { concurrent: number; budget: DeliveryBudget },
): Promise<void> {
  const { budget } = options;
  const submissions = await submitSettled(
    options.concurrent,
    commandOutput,
    async () => {
      try {
        return await submitImageTask(client, {
          path,
          body,
          signal: budget.signal,
          localize,
        });
      } catch (error) {
        throw decorateModelError(error, localize, body.model);
      }
    },
    "tasks",
  );
  const taskIds = submissions
    .filter((entry) => entry.ok)
    .map((entry) => requireSubmittedTaskId(entry.value, localize));
  if (taskIds.length > 0) commandOutput.result({ task_ids: taskIds });
  // Interrupt wins over settle failures.
  throwIfInterrupted(budget);
  throwIfNoneSubmitted(submissions);
  throwPartialSubmitFailure(submissions);
}

/** Submit task(s), poll them under one budget, then deliver every finished image. */
async function handleAsyncWait(
  client: Client,
  commandOutput: CommandOutput,
  settings: Settings,
  localize: Localize,
  path: string,
  body: DashScopeImageRequest,
  options: {
    concurrent: number;
    plan: ImageDeliveryPlan;
    pollInterval: number;
    budget: DeliveryBudget;
  },
): Promise<void> {
  const { budget } = options;
  const pipeline = startPipelinedSubmits(
    options.concurrent,
    commandOutput,
    async () => {
      try {
        return await submitImageTask(client, {
          path,
          body,
          signal: budget.signal,
          localize,
        });
      } catch (error) {
        throw decorateModelError(error, localize, body.model);
      }
    },
    (response) =>
      pollImageTask({
        client,
        output: commandOutput,
        localize,
        taskId: requireSubmittedTaskId(response, localize),
        pollInterval: options.pollInterval,
        budget,
        model: body.model,
      }),
    (error): ImageOutcome => ({
      kind: "failed",
      stage: "generate",
      error: decorateModelError(error, localize, body.model),
    }),
    "tasks",
  );
  await deliverImagesPipelined(pipeline.outcomes, {
    plan: options.plan,
    settings,
    output: commandOutput,
    budget,
    localize,
    beforeReport: async () => {
      throwIfNoneSubmitted(await pipeline.submissions, budget);
    },
  });
}
