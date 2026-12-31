import {
  defineCommand,
  type CommandOutput,
  type Client,
  type Settings,
  type FlagsDef,
  type ParsedFlags,
  type DashScopeImageRequest,
  type DashScopeImageSyncResponse,
  resolveBooleanFlag,
  resolveWatermark,
  resolveImageGenerateApi,
  imageOptionsToParameters,
  ASYNC_FLAG,
  CONCURRENT_FLAG,
  bailianMcpPath,
  AIGC_MCP_SERVER,
  AIGC_MCP_TOOL,
  buildImageGenArgs,
  parseAigcImageResults,
  BailianError,
  ExitCode,
} from "bailian-cli-core";
import { getConcurrency, resolveImageSize } from "bailian-cli-runtime";
import { decorateModelError, activationNote } from "../shared/model-activation.ts";
import { BOOL_FLAG_PROMPT_EXTEND_IMAGE_GENERATE, BOOL_FLAG_WATERMARK } from "bailian-cli-runtime";
import {
  isAutoModel,
  assertAutoMcpAvailable,
  assertMcpCompatible,
  resolveAutoImageSize,
  withAigcMcpSession,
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

const GENERATE_FLAGS = {
  prompt: {
    type: "string",
    valueHint: "<text>",
    description: { "en-US": "Image description", "zh-CN": "图片描述" },
    required: true,
  },
  ...IMAGE_MODEL_FLAGS,
  size: {
    type: "string",
    valueHint: "<W*H>",
    description: {
      "en-US": "Image size: ratio (3:4, 16:9, 1:1) or pixels (2048*2048)",
      "zh-CN": "图片尺寸：比例（3:4、16:9、1:1）或像素（2048*2048）",
    },
  },
  n: {
    type: "number",
    valueHint: "<count>",
    description: {
      "en-US": "Number of images per request (default: 1, max: 6)",
      "zh-CN": "每次请求生成的图片数量（默认：1，最多：6）",
    },
  },
  seed: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Random seed for reproducible generation",
      "zh-CN": "用于复现生成结果的随机种子",
    },
  },
  promptExtend: {
    type: "boolean",
    valueHint: "<bool>",
    description: BOOL_FLAG_PROMPT_EXTEND_IMAGE_GENERATE,
  },
  watermark: {
    type: "boolean",
    valueHint: "<bool>",
    description: BOOL_FLAG_WATERMARK,
  },
  ...ASYNC_FLAG,
  ...CONCURRENT_FLAG,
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
      "en-US": "Filename prefix (default: image)",
      "zh-CN": "文件名前缀（默认：image）",
    },
  },
  pollInterval: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US": "Polling interval when waiting (default: 3)",
      "zh-CN": "等待任务时的轮询间隔（默认：3 秒）",
    },
  },
} satisfies FlagsDef;
type GenerateFlags = ParsedFlags<typeof GENERATE_FLAGS>;

export default defineCommand({
  description: {
    "en-US": "Generate images (Qwen-Image / wan2.x)",
    "zh-CN": "生成图片（Qwen-Image / wan2.x）",
  },
  auth: "apiKey",
  usageArgs: "--prompt <text> [flags]",
  flags: GENERATE_FLAGS,
  exampleArgs: [
    {
      "en-US":
        '--prompt "Red mug on a transparent background" --force-rgba --prompt-extend-mode direct --enable-thinking false --response-format b64_json',
      "zh-CN":
        '--prompt "透明背景的红色马克杯" --force-rgba --prompt-extend-mode direct --enable-thinking false --response-format b64_json',
    },
    {
      "en-US": '--prompt "A cat in a spacesuit on Mars"',
      "zh-CN": '--prompt "一只穿着宇航服的猫站在火星上"',
    },
    {
      "en-US": '--prompt "Logo design" --n 3 --out-dir ./generated/',
      "zh-CN": '--prompt "Logo 设计" --n 3 --out-dir ./generated/',
    },
    {
      "en-US": '--prompt "Mountain landscape" --size 2688*1536',
      "zh-CN": '--prompt "山地景观" --size 2688*1536',
    },
    {
      "en-US": '--prompt "A castle" --seed 42 --prompt-extend false',
      "zh-CN": '--prompt "一座城堡" --seed 42 --prompt-extend false',
    },
    {
      "en-US": '--prompt "Logo" --watermark false',
      "zh-CN": '--prompt "Logo" --watermark false',
    },
    {
      "en-US": '--prompt "An alien in the space" --watermark false',
      "zh-CN": '--prompt "太空中的外星人" --watermark false',
    },
    {
      "en-US": '--prompt "sunset" --model wan2.6-t2i --async --quiet',
      "zh-CN": '--prompt "日落" --model wan2.6-t2i --async --quiet',
    },
    {
      "en-US": '--prompt "plush doll" --model z-image-turbo --size 1024*1024',
      "zh-CN": '--prompt "毛绒玩偶" --model z-image-turbo --size 1024*1024',
    },
    {
      "en-US": '--prompt "sunset" --model wanx2.0-t2i-turbo --size 1024*1024',
      "zh-CN": '--prompt "日落" --model wanx2.0-t2i-turbo --size 1024*1024',
    },
    {
      "en-US": '--prompt "Pro quality" --model qwen-image-2.0-pro',
      "zh-CN": '--prompt "专业品质" --model qwen-image-2.0-pro',
    },
    {
      "en-US": '--prompt "Product shots" --n 2 --concurrent 3  # 6 images in parallel',
      "zh-CN": '--prompt "产品摄影" --n 2 --concurrent 3  # 并行生成 6 张图片',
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
        'Model "auto" (via --model auto or a config default model of "auto") routes to the official Bailian MCP with a reduced parameter set; MCP-incompatible flags fail fast with a usage error instead of falling back to REST.',
      "zh-CN":
        '模型 "auto"（通过 --model auto 或将配置默认模型设为 "auto"）改走百炼官方 MCP，参数面更小；MCP 不支持的参数会直接报用法错误，而不回退 REST。',
    },
    {
      "en-US":
        "--timeout is the total budget for submit, polling and download. An existing file is never overwritten silently: auto names get a numeric suffix, and --force with an explicit --out-prefix replaces only a file that already existed at preflight. Extra images beyond the reserved slots get unused names and are never overwritten. --async is rejected for synchronous image models other than qwen-image-3.5; asynchronous requests ignore --out-dir/--out-prefix/--force and only return task IDs. Results add artifacts[] next to the existing fields; failed items are reported before the command exits non-zero. Wait-mode FAILED, CANCELED, and UNKNOWN items use recovery none.",
      "zh-CN":
        "--timeout 是提交、轮询与下载的总预算。已存在的文件不会被静默覆盖：自动命名会追加数字后缀，显式 --out-prefix 配合 --force 只会替换预检时已经存在的文件。超出预留槽位的额外图片使用未占用的名称，不会覆盖已有文件。除 qwen-image-3.5 外，同步图片模型会拒绝 --async；异步请求会忽略 --out-dir/--out-prefix/--force，仅返回任务 ID。结果在原有字段之外新增 artifacts[]；失败项会先报告，再以非零退出。等待模式的 FAILED、CANCELED 和 UNKNOWN 项 recovery 为 none。",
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

    if (isAutoModel(flags.model || settings.defaultImageModel)) {
      await handleAutoMcpMode(ctx.client, ctx.output, ctx.localize, settings, flags);
      return;
    }
    const model = resolveImageModel(flags, settings.defaultImageModel, ctx.localize);

    const route = resolveImageGenerateApi(model, flags.async);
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
    const defaultSize = "1:1";
    const sizeInput = flags.size || defaultSize;
    const size = resolveImageSize(sizeInput, route.sizeProfile);
    const n = flags.n ?? 1;
    const concurrent = getConcurrency(flags);

    const promptExtend = resolveBooleanFlag(
      flags.promptExtend,
      route.promptExtendDefault,
      "prompt-extend",
    );

    const watermark = resolveWatermark(flags.watermark, settings.watermark);

    const parameters: NonNullable<DashScopeImageRequest["parameters"]> = {
      size,
      n,
      seed: flags.seed,
      ...imageOptionsToParameters(flags),
      prompt_extend: promptExtend,
      watermark,
    };

    const body: DashScopeImageRequest =
      route.inputStyle === "prompt"
        ? {
            model,
            input: {
              prompt,
              negative_prompt: flags.negativePrompt || undefined,
            },
            parameters,
          }
        : {
            model,
            input: {
              messages: [{ role: "user", content: [{ text: prompt }] }],
            },
            parameters: {
              ...parameters,
              negative_prompt: flags.negativePrompt || undefined,
            },
          };

    if (settings.dryRun) {
      if (!flags.async) {
        validateImageDeliveryPrefix({
          flags,
          localize: ctx.localize,
          defaultPrefix: defaultImagePrefix("image", prompt),
        });
      }
      ctx.output.result({
        request: body,
        mode: route.useSync ? "sync" : "async",
        path: route.path,
      });
      return;
    }

    // --async only returns task IDs and ignores delivery flags.
    const planDelivery = (): ImageDeliveryPlan =>
      prepareImageDelivery({
        flags,
        settings,
        localize: ctx.localize,
        defaultPrefix: defaultImagePrefix("image", prompt),
        knownItemCount: n * concurrent,
        imagesPerRequest: n,
      });

    if (!route.useSync && flags.async) {
      ctx.output.info({
        "en-US": `[Model: ${model}] [Mode: async]`,
        "zh-CN": `[模型：${model}] [模式：异步]`,
      });
      await handleAsyncSubmit(ctx.client, ctx.output, settings, ctx.localize, route.path, body, {
        concurrent,
      });
      return;
    }

    const plan = planDelivery();
    ctx.output.info({
      "en-US": `[Model: ${model}] [Mode: ${route.useSync ? "sync" : "async"}]`,
      "zh-CN": `[模型：${model}] [模式：${route.useSync ? "同步" : "异步"}]`,
    });

    if (route.useSync) {
      await handleSyncMode(ctx.client, ctx.output, settings, ctx.localize, route.path, body, {
        concurrent,
        plan,
      });
    } else {
      await handleAsyncWait(ctx.client, ctx.output, settings, ctx.localize, route.path, body, {
        concurrent,
        plan,
        pollInterval: flags.pollInterval ?? 3,
      });
    }
  },
});

// ---- Auto mode: Bailian AIGC MCP (bailian_image_gen) ----

async function handleAutoMcpMode(
  client: Client,
  commandOutput: CommandOutput,
  localize: Localize,
  settings: Settings,
  flags: GenerateFlags,
): Promise<void> {
  assertAutoMcpAvailable(client, localize);
  assertMcpCompatible("imageGen", flags, localize);

  const concurrent = getConcurrency(flags);
  const args = buildImageGenArgs({
    prompt: flags.prompt,
    size: resolveAutoImageSize(flags.size, localize),
    n: flags.n,
    negativePrompt: flags.negativePrompt || undefined,
    promptExtend: flags.promptExtend,
  });

  if (settings.dryRun) {
    validateImageDeliveryPrefix({
      flags,
      localize,
      defaultPrefix: defaultImagePrefix("image", flags.prompt),
    });
    commandOutput.result({
      server: AIGC_MCP_SERVER.image,
      url: client.url(bailianMcpPath(AIGC_MCP_SERVER.image)),
      tool: AIGC_MCP_TOOL.imageGen,
      arguments: args,
      mode: "mcp",
      concurrent,
    });
    return;
  }

  const plan = prepareImageDelivery({
    flags,
    settings,
    localize,
    defaultPrefix: defaultImagePrefix("image", flags.prompt),
    knownItemCount: (flags.n ?? 1) * concurrent,
    imagesPerRequest: flags.n ?? 1,
  });

  commandOutput.info({ "en-US": "[Model: auto] [Mode: mcp]", "zh-CN": "[模型：auto] [模式：mcp]" });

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
          async () => parseAigcImageResults(await callTool(AIGC_MCP_TOOL.imageGen, args)),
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

// ---- Sync mode: qwen-image / wan2.7-image / z-image ----

async function handleSyncMode(
  client: Client,
  commandOutput: CommandOutput,
  settings: Settings,
  localize: Localize,
  path: string,
  body: DashScopeImageRequest,
  options: { concurrent: number; plan: ImageDeliveryPlan },
): Promise<void> {
  const budget = withDeliveryBudget({
    timeoutSec: settings.timeout,
    localize,
    timeoutHint: IMAGE_NO_TASK_TIMEOUT_HINT,
  });
  try {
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
  } finally {
    budget.release();
  }
}

// ---- Async mode: wan2.6-t2i / wan2.6-image / legacy text2image / qwen-image-3.5 --async ----

/** --async: submit task(s) and return their IDs; partial submits still report billed IDs. */
async function handleAsyncSubmit(
  client: Client,
  commandOutput: CommandOutput,
  settings: Settings,
  localize: Localize,
  path: string,
  body: DashScopeImageRequest,
  options: { concurrent: number },
): Promise<void> {
  const budget = withDeliveryBudget({ timeoutSec: settings.timeout, localize });
  try {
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
  } finally {
    budget.release();
  }
}

/** Submit task(s), poll them under one budget, then deliver every finished image. */
async function handleAsyncWait(
  client: Client,
  commandOutput: CommandOutput,
  settings: Settings,
  localize: Localize,
  path: string,
  body: DashScopeImageRequest,
  options: { concurrent: number; plan: ImageDeliveryPlan; pollInterval: number },
): Promise<void> {
  const budget = withDeliveryBudget({ timeoutSec: settings.timeout, localize });
  try {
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
    const taskIds: string[] = [];
    await deliverImagesPipelined(pipeline.outcomes, {
      plan: options.plan,
      settings,
      output: commandOutput,
      budget,
      localize,
      taskIds,
      beforeReport: async () => {
        const submissions = await pipeline.submissions;
        throwIfNoneSubmitted(submissions, budget);
        taskIds.push(
          ...submissions.flatMap((entry) =>
            entry.ok ? [requireSubmittedTaskId(entry.value, localize)] : [],
          ),
        );
      },
    });
  } finally {
    budget.release();
  }
}
