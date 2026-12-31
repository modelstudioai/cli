import {
  defineCommand,
  type CommandContext,
  type CommandOutput,
  type Client,
  type Settings,
  type FlagsDef,
  type ParsedFlags,
  type DashScopeImageRequest,
  type DashScopeImageSyncResponse,
  BailianError,
  ExitCode,
  type DashScopeAsyncResponse,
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
} from "bailian-cli-core";
import { pollDashScopeTask } from "../shared/dashscope-task.ts";
import { onModelError, activationNote } from "../shared/model-activation.ts";
import { saveImages } from "./results.ts";
import { runConcurrent, getConcurrency } from "bailian-cli-runtime";
import { resolveImageSize } from "bailian-cli-runtime";
import { BOOL_FLAG_PROMPT_EXTEND_IMAGE_GENERATE, BOOL_FLAG_WATERMARK } from "bailian-cli-runtime";
import {
  isAutoModel,
  assertAutoMcpAvailable,
  assertMcpCompatible,
  resolveAutoImageSize,
  withAigcMcpSession,
  type Localize,
} from "../shared/aigc-mcp.ts";
import { collectTaskImageUrls } from "../shared/task-images.ts";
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
        "For qwen-image-3.5, --async returns task_ids. Use image task --task-id <id> --out-dir ./images to retrieve the result with the same Profile.",
      "zh-CN":
        "qwen-image-3.5 使用 --async 时返回 task_ids。用相同的 Profile 执行 image task --task-id <id> --out-dir ./images 获取结果。",
    },
    {
      "en-US":
        'Model "auto" (via --model auto or a config default model of "auto") routes to the official Bailian MCP with a reduced parameter set; MCP-incompatible flags fail fast with a usage error instead of falling back to REST.',
      "zh-CN":
        '模型 "auto"（通过 --model auto 或将配置默认模型设为 "auto"）改走百炼官方 MCP，参数面更小；MCP 不支持的参数会直接报用法错误，而不回退 REST。',
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const prompt = flags.prompt;

    const model = resolveImageModel(flags, settings.defaultImageModel, ctx.localize);
    if (isAutoModel(model)) {
      await handleAutoMcpMode(ctx.client, ctx.output, ctx.localize, settings, flags);
      return;
    }

    const route = resolveImageGenerateApi(model, flags.async);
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
      ctx.output.result({
        request: body,
        mode: route.useSync ? "sync" : "async",
        path: route.path,
      });
      return;
    }

    ctx.output.info({
      "en-US": `[Model: ${model}] [Mode: ${route.useSync ? "sync" : "async"}]`,
      "zh-CN": `[模型：${model}] [模式：${route.useSync ? "同步" : "异步"}]`,
    });

    const handle = route.useSync ? handleSyncMode : handleAsyncMode;
    await handle(ctx, route.path, body, flags, concurrent).catch(onModelError(ctx.localize, model));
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

  commandOutput.info({ "en-US": "[Model: auto] [Mode: mcp]", "zh-CN": "[模型：auto] [模式：mcp]" });

  // One shared MCP session; --concurrent fans out parallel tools/call on it.
  await withAigcMcpSession(client, AIGC_MCP_SERVER.image, localize, async (callTool) => {
    const perRequest = await runConcurrent(concurrent, commandOutput, async () => {
      const inner = await callTool(AIGC_MCP_TOOL.imageGen, args);
      return parseAigcImageResults(inner);
    });

    const imageUrls = perRequest.flat();
    if (imageUrls.length === 0) {
      throw new BailianError("Generation completed but no images returned.", ExitCode.GENERAL);
    }

    await saveImages(imageUrls, flags, settings, commandOutput, "image");
  });
}

// ---- Sync mode: qwen-image / wan2.7-image / z-image ----

async function handleSyncMode(
  ctx: Pick<CommandContext, "client" | "output" | "settings" | "localize">,
  path: string,
  body: DashScopeImageRequest,
  flags: GenerateFlags,
  concurrent: number,
): Promise<void> {
  const { client, output: commandOutput, settings } = ctx;
  const results = await runConcurrent(concurrent, commandOutput, () =>
    client.requestJson<DashScopeImageSyncResponse>({ path, method: "POST", body }),
  );

  const imageUrls = results
    .flatMap((result) => result.output.choices || [])
    .flatMap((choice) => choice.message?.content || [])
    .map((item) => item.image)
    .filter(Boolean);

  if (imageUrls.length === 0) {
    throw new BailianError("Generation completed but no images returned.", ExitCode.GENERAL);
  }

  await saveImages(imageUrls, flags, settings, commandOutput, "image");
}

// ---- Async mode: wan2.6-t2i / wan2.6-image / legacy text2image ----

async function handleAsyncMode(
  ctx: Pick<CommandContext, "client" | "output" | "settings" | "localize">,
  path: string,
  body: DashScopeImageRequest,
  flags: GenerateFlags,
  concurrent: number,
): Promise<void> {
  const { client, output: commandOutput, settings } = ctx;
  const responses = await runConcurrent(
    concurrent,
    commandOutput,
    () =>
      client.requestJson<DashScopeAsyncResponse>({
        path,
        method: "POST",
        body,
        async: true,
      }),
    "tasks",
  );
  const taskIds = responses.map((response) => response.output.task_id);

  // --async: return all task IDs immediately
  if (flags.async) {
    commandOutput.result({ task_ids: taskIds });
    return;
  }

  // Poll all tasks concurrently
  const pollInterval = flags.pollInterval ?? 3;

  const results = await Promise.all(
    taskIds.map((taskId) =>
      pollDashScopeTask(ctx, taskId, {
        pollInterval,
      }),
    ),
  );
  const imageUrls = results.flatMap((result) => collectTaskImageUrls(result.output));

  if (imageUrls.length === 0) {
    throw new BailianError("All tasks completed but no images returned.", ExitCode.GENERAL);
  }

  await saveImages(imageUrls, flags, settings, commandOutput, "image", taskIds);
}
