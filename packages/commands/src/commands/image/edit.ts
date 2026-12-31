import {
  defineCommand,
  stripUndefined,
  type CommandContext,
  type CommandOutput,
  type Client,
  type DashScopeImageRequest,
  type DashScopeImageSyncResponse,
  type DashScopeAsyncResponse,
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
import { pollDashScopeTask } from "../shared/dashscope-task.ts";
import { onModelError, activationNote } from "../shared/model-activation.ts";
import { saveImages } from "./results.ts";
import { runConcurrent, getConcurrency } from "bailian-cli-runtime";
import { resolveImageSize } from "bailian-cli-runtime";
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
import { collectTaskImageUrls } from "../shared/task-images.ts";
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
        "For qwen-image-3.5, --async returns task_ids. Use image task --task-id <id> --out-dir ./images to retrieve the result with the same Profile.",
      "zh-CN":
        "qwen-image-3.5 使用 --async 时返回 task_ids。用相同的 Profile 执行 image task --task-id <id> --out-dir ./images 获取结果。",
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
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const { image: rawImages, prompt } = flags;

    const model = resolveImageModel(flags, settings.defaultImageModel, ctx.localize);
    if (isAutoModel(model)) {
      await handleAutoMcpMode(ctx.client, ctx.output, ctx.localize, settings, flags, rawImages);
      return;
    }

    const route = resolveImageEditApi(model, flags.async);
    assertImageInputs(rawImages, model, ctx.localize);

    // Preview inputs before building any of the edit request shapes. Never upload on dry-run.
    const previewOptions = settings.dryRun
      ? {
          inlineLocalImageAsDataUri: ctx.client.usesTokenPlanEndpoint(),
          temporaryUpload: temporaryUploadPreviewOptions(ctx.client),
        }
      : undefined;
    const resolvedImages = previewOptions
      ? rawImages.map((image) => previewMediaUrl(image, previewOptions))
      : await Promise.all(rawImages.map((image) => ctx.client.resolveImageInput(image, model)));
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

    ctx.output.info({
      "en-US": `[Model: ${model}] [Mode: ${route.useSync ? "sync" : "async"}] [Images: ${resolvedImages.length}]`,
      "zh-CN": `[模型：${model}] [模式：${route.useSync ? "同步" : "异步"}] [图片：${resolvedImages.length}]`,
    });

    const concurrent = getConcurrency(flags);

    const handle = route.useSync ? handleSyncMode : handleAsyncMode;
    await handle(ctx, route.path, body, flags, concurrent).catch(onModelError(ctx.localize, model));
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

  const imageUrl = resolveAutoImageInput(source);
  const concurrent = getConcurrency(flags);
  const args = buildImageEditArgs({
    imageUrl,
    prompt: flags.prompt,
    negativePrompt: flags.negativePrompt || undefined,
  });

  if (settings.dryRun) {
    commandOutput.result({
      server: AIGC_MCP_SERVER.image,
      url: client.url(bailianMcpPath(AIGC_MCP_SERVER.image)),
      tool: AIGC_MCP_TOOL.imageEdit,
      arguments: { ...args, image_url: redactDataUri(imageUrl) },
      mode: "mcp",
      concurrent,
    });
    return;
  }

  commandOutput.info({
    "en-US": "[Model: auto] [Mode: mcp] [Images: 1]",
    "zh-CN": "[模型：auto] [模式：mcp] [图片：1]",
  });

  // One shared MCP session; --concurrent fans out parallel tools/call on it.
  await withAigcMcpSession(client, AIGC_MCP_SERVER.image, localize, async (callTool) => {
    const perRequest = await runConcurrent(concurrent, commandOutput, async () => {
      const inner = await callTool(AIGC_MCP_TOOL.imageEdit, args);
      return parseAigcImageResults(inner);
    });

    const imageUrls = perRequest.flat();
    if (imageUrls.length === 0) {
      throw new BailianError("Edit completed but no images returned.", ExitCode.GENERAL);
    }

    await saveImages(imageUrls, flags, settings, commandOutput, "edited");
  });
}

async function handleSyncMode(
  ctx: Pick<CommandContext, "client" | "output" | "settings" | "localize">,
  path: string,
  body: DashScopeImageRequest,
  flags: EditFlags,
  concurrent: number,
): Promise<void> {
  const { client, output: commandOutput, settings } = ctx;
  const results = await runConcurrent(concurrent, commandOutput, () =>
    client.requestJson<DashScopeImageSyncResponse>({
      path,
      method: "POST",
      body,
    }),
  );

  const imageUrls = results
    .flatMap((result) => result.output.choices || [])
    .flatMap((choice) => choice.message?.content || [])
    .map((item) => item.image)
    .filter(Boolean);

  if (imageUrls.length === 0) {
    throw new BailianError("Edit completed but no images returned.", ExitCode.GENERAL);
  }

  await saveImages(imageUrls, flags, settings, commandOutput, "edited");
}

async function handleAsyncMode(
  ctx: Pick<CommandContext, "client" | "output" | "settings" | "localize">,
  path: string,
  body: DashScopeImageRequest,
  flags: EditFlags,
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

  if (flags.async) {
    commandOutput.result({ task_ids: taskIds });
    return;
  }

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

  await saveImages(imageUrls, flags, settings, commandOutput, "edited");
}
