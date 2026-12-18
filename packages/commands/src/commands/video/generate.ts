import {
  defineCommand,
  videoGeneratePath,
  image2videoPath,
  taskPath,
  type DashScopeVideoRequest,
  type DashScopeAsyncResponse,
  type DashScopeTaskResponse,
  type Settings,
  type CommandOutput,
  BailianError,
  ExitCode,
  resolveBooleanFlag,
  resolveWatermark,
  ASYNC_FLAG,
  CONCURRENT_FLAG,
  redactDataUri,
  bailianMcpPath,
  AIGC_MCP_SERVER,
  AIGC_MCP_TOOL,
  buildTextToVideoArgs,
  buildImageToVideoArgs,
  buildVideoFetchArgs,
  parseAigcVideoTaskId,
  parseAigcVideoTaskResult,
} from "bailian-cli-core";
import { abortable, abortableSleep, poll } from "bailian-cli-runtime";
import { formatBytes } from "bailian-cli-runtime";
import { getConcurrency } from "bailian-cli-runtime";
import { BOOL_FLAG_PROMPT_EXTEND_API_DEFAULT, BOOL_FLAG_WATERMARK } from "bailian-cli-runtime";
import { PRIME_FLAGS, resolvePrimeEndpoint, validatePrimeFlags } from "../shared/prime.ts";
import {
  FORCE_FLAG,
  OUT_DIR_FLAG,
  allocateDestPaths,
  assertDeliveryFlags,
  multipleArtifactsForSingleOut,
  preflightDeliveryDirectory,
  preflightDestPaths,
  priorOutcomeFromError,
  reportDeliveryResult,
  resolveExplicitFilePath,
  submitSettled,
  throwIfInterrupted,
  throwIfNoneSubmitted,
  urlArtifactSpec,
  validateDeliveryFlags,
  withDeliveryBudget,
  type DeliveryBudget,
  type DeliveryFlagInput,
} from "../shared/delivery.ts";
import {
  saveArtifacts,
  type ArtifactRecovery,
  type ArtifactRecord,
  type ArtifactSpec,
} from "../shared/save-artifacts.ts";
import {
  isAutoModel,
  assertAutoMcpAvailable,
  assertMcpCompatible,
  withAigcMcpSession,
  resolveAutoImageInput,
  type AigcMcpCallTool,
  type Localize,
} from "../shared/aigc-mcp.ts";

import {
  HAPPYWAN_ENDPOINT_NOTE,
  happyWanClient,
  happyWanDurationError,
  isHappyWanVideoModel,
  resolveVideoModel,
  taskVideoUrls,
  videoAsyncResult,
  VIDEO_DURATION_DESCRIPTION,
  videoProfileDefault,
  VIDEO_TASK_ENDPOINT_NOTE,
} from "./model-defaults.ts";
import { previewMediaUrl, temporaryUploadPreviewOptions } from "./specialized-shared.ts";

export default defineCommand({
  description: {
    "en-US": "Generate a video from text or image (happywan / wan3.0-video / happyhorse-1.1-i2v)",
    "zh-CN": "根据文本或图片生成视频（happywan / wan3.0-video / happyhorse-1.1-i2v）",
  },
  auth: "apiKey",
  requiresModelWorkspace: ({ flags, settings, localize }) =>
    flags.prime ||
    isHappyWanVideoModel(
      resolveVideoModel(flags.model, videoProfileDefault(flags, settings), flags, false, localize),
    ),
  usageArgs: "--prompt <text> [--image <url>] [flags]",
  flags: {
    model: {
      type: "string",
      valueHint: "<model>",
      description: {
        "en-US": "Model ID (built-in default: happywan)",
        "zh-CN": "模型 ID（内置默认：happywan）",
      },
    },
    prompt: {
      type: "string",
      valueHint: "<text>",
      description: { "en-US": "Video description", "zh-CN": "视频描述" },
      required: true,
    },
    image: {
      type: "string",
      valueHint: "<url>",
      description: {
        "en-US": "Input image URL for image-to-video generation",
        "zh-CN": "图生视频使用的输入图片 URL",
      },
    },
    lastFrame: {
      type: "string",
      valueHint: "<url>",
      description: {
        "en-US":
          "Last frame image URL (alone with HappyWan, or with --image for first+last frame mode)",
        "zh-CN": "尾帧图片 URL（HappyWan 支持单独提供，也可与 --image 搭配使用首尾帧模式）",
      },
    },
    negativePrompt: {
      type: "string",
      valueHint: "<text>",
      description: {
        "en-US": "Negative prompt to exclude unwanted content",
        "zh-CN": "负向提示词，用于排除不需要的内容",
      },
    },
    resolution: {
      type: "string",
      valueHint: "<res>",
      description: {
        "en-US": "Resolution: 720P or 1080P (default: 1080P)",
        "zh-CN": "分辨率：720P 或 1080P（默认：1080P）",
      },
    },
    ratio: {
      type: "string",
      valueHint: "<ratio>",
      description: {
        "en-US": "Aspect ratio (e.g. 16:9, 9:16, 1:1)",
        "zh-CN": "宽高比（例如 16:9、9:16、1:1）",
      },
    },
    duration: {
      type: "number",
      valueHint: "<seconds>",
      description: VIDEO_DURATION_DESCRIPTION,
    },
    promptExtend: {
      type: "boolean",
      valueHint: "<bool>",
      description: BOOL_FLAG_PROMPT_EXTEND_API_DEFAULT,
    },
    watermark: {
      type: "boolean",
      valueHint: "<bool>",
      description: BOOL_FLAG_WATERMARK,
    },
    seed: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US": "Random seed for reproducible generation",
        "zh-CN": "用于复现生成结果的随机种子",
      },
    },
    out: {
      type: "string",
      valueHint: "<path>",
      description: {
        "en-US": "Save the video to this file on completion (single output only)",
        "zh-CN": "完成后将视频保存到该文件（仅限单个产物）",
      },
    },
    download: {
      type: "string",
      valueHint: "<path>",
      description: {
        "en-US": "Alias of --out (kept for compatibility)",
        "zh-CN": "--out 的别名（为兼容保留）",
      },
    },
    ...OUT_DIR_FLAG,
    ...FORCE_FLAG,
    file: {
      type: "string",
      valueHint: "<url-or-path>",
      description: {
        "en-US":
          "Reference file URL or local path for file-to-video (wan3.0-video only; mutually exclusive with --image/--last-frame)",
        "zh-CN":
          "参考文件 URL 或本地路径，用于文件生视频（仅 wan3.0-video；与 --image/--last-frame 互斥）",
      },
    },
    ...PRIME_FLAGS,
    ...ASYNC_FLAG,
    ...CONCURRENT_FLAG,
    pollInterval: {
      type: "number",
      valueHint: "<seconds>",
      description: {
        "en-US": "Polling interval when waiting (default: 5)",
        "zh-CN": "等待任务时的轮询间隔（默认：5 秒）",
      },
    },
  },
  exampleArgs: [
    {
      "en-US": '--prompt "A person reading a book, static shot"',
      "zh-CN": '--prompt "一个人正在读书，固定镜头"',
    },
    {
      "en-US": '--prompt "Ocean waves at sunset." --out sunset.mp4',
      "zh-CN": '--prompt "日落时的海浪。" --out sunset.mp4',
    },
    {
      "en-US": '--prompt "Ocean waves at sunset." --concurrent 2 --out-dir ./videos',
      "zh-CN": '--prompt "日落时的海浪。" --concurrent 2 --out-dir ./videos',
    },
    {
      "en-US": '--image https://example.com/cat.png --prompt "Make the cat in the scene move"',
      "zh-CN": '--image https://example.com/cat.png --prompt "让画面中的猫动起来"',
    },
    {
      "en-US": '--prompt "Mountain landscape" --resolution 720P --duration 5',
      "zh-CN": '--prompt "山地景观" --resolution 720P --duration 5',
    },
    {
      "en-US": '--prompt "A cat playing with a ball" --watermark false',
      "zh-CN": '--prompt "一只正在玩球的猫" --watermark false',
    },
    {
      "en-US":
        '--prime --workspace-id <id> --model wan3.0-video-prime --prompt "Ocean waves at sunset"',
      "zh-CN": '--prime --workspace-id <id> --model wan3.0-video-prime --prompt "日落时的海浪"',
    },
  ],
  notes: [
    {
      "en-US":
        "Explicit --model auto routes to the official Bailian MCP with a reduced parameter set; MCP-incompatible flags (such as --seed / --file / --negative-prompt / --prompt-extend) fail fast with a usage error and do not fall back to REST.",
      "zh-CN":
        "显式 --model auto 改走百炼官方 MCP，参数面更小；MCP 不支持的参数（如 --seed / --file / --negative-prompt / --prompt-extend）直接报用法错误，不回退 REST。",
    },
    {
      "en-US":
        "Without an explicit --model, --file, --negative-prompt, --prompt-extend and --seed select wan3.0-video when the Profile default is unset, HappyWan, or auto; other Profile defaults keep their configured model. A Profile default of auto therefore falls back to wan3.0-video for those legacy flags instead of entering MCP.",
      "zh-CN":
        "未显式指定 --model 时，若 Profile 未配置、为 HappyWan 或 auto，则 --file、--negative-prompt、--prompt-extend 和 --seed 选用 wan3.0-video；其他已配置的 Profile 默认模型保持不变。因此 Profile 默认为 auto 时，这些旧参会回退到 wan3.0-video，而不会进入 MCP。",
    },
    {
      "en-US":
        "Omitting --duration uses the model API default (HappyWan smart duration), not a fixed 5s. HappyWan --duration must be an integer: -1 or 2–45.",
      "zh-CN":
        "省略 --duration 时使用模型 API 默认值（HappyWan 为智能时长），不再固定为 5 秒。HappyWan 的 --duration 必须是整数：-1 或 2–45。",
    },
    {
      "en-US": "Prime mode requires an explicit model.",
      "zh-CN": "Prime 模式必须显式指定模型。",
    },
    HAPPYWAN_ENDPOINT_NOTE,
    VIDEO_TASK_ENDPOINT_NOTE,
    {
      "en-US":
        "Prime endpoint: configured --base-url, DASHSCOPE_BASE_URL, or profile base_url takes precedence; otherwise workspace is resolved from --workspace-id, BAILIAN_WORKSPACE_ID, then config workspace_id.",
      "zh-CN":
        "Prime Endpoint：已配置的 --base-url、DASHSCOPE_BASE_URL 或 Profile base_url 优先；否则按 --workspace-id、BAILIAN_WORKSPACE_ID、配置项 workspace_id 解析工作空间。",
    },
    {
      "en-US":
        "--timeout is the total budget for submit, polling and download (default 300s); long videos may need a larger --timeout. On timeout the remote task may still finish and be billed; the report keeps task_id so the video can be fetched later with video download.",
      "zh-CN":
        "--timeout 是提交、轮询与下载的总预算（默认 300 秒），长视频可能需要加大 --timeout。超时后远端任务仍可能完成并计费；报告保留 task_id，可稍后用 video download 补取。",
    },
    {
      "en-US":
        "An existing --out/--download file is no longer overwritten silently: the command exits with a usage error before submitting. Scripts that relied on overwriting must add --force. --out and --out-dir are mutually exclusive, and --out cannot be combined with --concurrent > 1 or --async.",
      "zh-CN":
        "--out/--download 指向的文件已存在时不再静默覆盖：命令会在提交前以用法错误退出，依赖覆盖行为的脚本需加 --force。--out 与 --out-dir 互斥，且不能与 --concurrent > 1 或 --async 同时使用。",
    },
    {
      "en-US":
        "Results add artifacts[] (index, status, path/url, task_id, stage, error, recovery) next to the existing fields; failed items are reported before the command exits non-zero.",
      "zh-CN":
        "结果在原有字段之外新增 artifacts[]（index、status、path/url、task_id、stage、error、recovery）；失败项会先报告，再以非零退出。",
    },
  ],
  validate: (flags) =>
    validatePrimeFlags(flags) ?? validateDeliveryFlags(videoDeliveryInput(flags)),
  async run(ctx) {
    const { settings, flags } = ctx;
    const prompt = flags.prompt;
    const explicitOut = resolveExplicitFilePath(flags);
    const force = flags.force === true;

    const profileDefault = videoProfileDefault(flags, settings);
    const model = resolveVideoModel(
      flags.model,
      profileDefault,
      flags,
      ctx.client.usesTokenPlanEndpoint(),
      ctx.localize,
    );

    // auto model → official AIGC MCP (VideoGenerate); specific models keep the REST path.
    // resolveVideoModel runs first so Profile `auto` + legacy flags fall back to wan3.0-video.
    if (isAutoModel(model)) {
      assertAutoMcpAvailable(ctx.client, ctx.localize);
      const imageInput = flags.image;
      assertMcpCompatible(
        imageInput !== undefined ? "videoImageToVideo" : "videoTextToVideo",
        flags,
        ctx.localize,
      );

      const duration = flags.duration || undefined;
      const resolution = flags.resolution || undefined;
      const firstFrameUrl =
        imageInput !== undefined ? resolveAutoImageInput(imageInput) : undefined;
      const submitTool =
        imageInput !== undefined
          ? AIGC_MCP_TOOL.imageToVideoSubmit
          : AIGC_MCP_TOOL.textToVideoSubmit;
      const submitArgs =
        imageInput !== undefined
          ? buildImageToVideoArgs({ firstFrameUrl, prompt, duration, resolution })
          : buildTextToVideoArgs({ prompt, duration, resolution, ratio: flags.ratio || undefined });
      const concurrent = getConcurrency(flags);

      if (settings.dryRun) {
        ctx.output.result({
          server: AIGC_MCP_SERVER.video,
          url: ctx.client.url(bailianMcpPath(AIGC_MCP_SERVER.video)),
          tool: submitTool,
          arguments: firstFrameUrl
            ? { ...submitArgs, first_frame_url: redactDataUri(firstFrameUrl) }
            : submitArgs,
          mode: "mcp",
          concurrent,
        });
        return;
      }

      assertDeliveryFlags(videoDeliveryInput(flags), ctx.localize);
      if (explicitOut) {
        preflightDestPaths([explicitOut], { force, localize: ctx.localize });
      } else {
        preflightDeliveryDirectory(settings, {
          outDir: flags.outDir,
          subDir: "videos",
          localize: ctx.localize,
        });
      }

      ctx.output.info({
        "en-US": "[Model: auto] [Mode: mcp]",
        "zh-CN": "[模型：auto] [模式：mcp]",
      });

      const pollInterval = flags.pollInterval ?? 5;
      const budget = withDeliveryBudget({ timeoutSec: settings.timeout, localize: ctx.localize });
      try {
        // One shared MCP session: submit N task(s), then poll+save each as it finishes.
        await withAigcMcpSession(
          ctx.client,
          AIGC_MCP_SERVER.video,
          ctx.localize,
          async (callTool) => {
            const submissions = await submitSettled(
              concurrent,
              ctx.output,
              async () =>
                parseAigcVideoTaskId(
                  await abortable(callTool(submitTool, submitArgs), budget.signal),
                ),
              "tasks",
            );
            throwIfNoneSubmitted(submissions, budget);
            await deliverVideosPipelined(
              submissions.map(async (submission): Promise<VideoTaskOutcome> => {
                if (!submission.ok) {
                  return { kind: "failed", stage: "generate", error: submission.error };
                }
                const taskId = submission.value;
                try {
                  const videoUrl = await pollMcpVideoTask(callTool, taskId, {
                    output: ctx.output,
                    pollInterval,
                    localize: ctx.localize,
                    budget,
                  });
                  return { kind: "videos", taskId, urls: videoUrl ? [videoUrl] : [] };
                } catch (error) {
                  return { kind: "failed", stage: "poll", taskId, error };
                }
              }),
              {
                explicitOut,
                outDir: flags.outDir,
                force,
                settings,
                output: ctx.output,
                budget,
                localize: ctx.localize,
                recoveryFor: (url) => (url ? { kind: "url" } : { kind: "none" }),
              },
            );
          },
          { signal: budget.signal },
        );
      } finally {
        budget.release();
      }
      return;
    }

    const happyWan = isHappyWanVideoModel(model);
    if (happyWan) {
      const durationError = happyWanDurationError(flags.duration);
      if (durationError) {
        throw new BailianError(ctx.localize(durationError), ExitCode.USAGE);
      }
    }

    const imageUrl = flags.image;
    const lastFrameUrl = flags.lastFrame;
    const fileUrl = flags.file;

    if (fileUrl && (imageUrl || lastFrameUrl)) {
      throw new BailianError(
        ctx.localize({
          "en-US": "--file is mutually exclusive with --image/--last-frame.",
          "zh-CN": "--file 不能与 --image 或 --last-frame 一起使用。",
        }),
        ExitCode.USAGE,
      );
    }
    if (lastFrameUrl && !imageUrl && !happyWan) {
      throw new BailianError(
        ctx.localize({
          "en-US": "Using --last-frame without --image requires HappyWan.",
          "zh-CN":
            "当前模型使用 --last-frame 时需要同时提供 --image。HappyWan 支持单独使用 --last-frame。",
        }),
        ExitCode.USAGE,
      );
    }

    const workspaceId = flags.workspaceId || ctx.client.modelWorkspaceId;
    const client = happyWan
      ? happyWanClient(ctx.client, ctx.localize, { model, workspaceId })
      : flags.prime
        ? ctx.client.withDefaultBaseUrl(() =>
            resolvePrimeEndpoint({ ...ctx, settings: { workspaceId } }, ""),
          )
        : ctx.client;

    // Wan 3.x and HappyWan use media[] for keyframes; legacy kf2v uses flat fields.
    const isWan30 = /^wan3\./i.test(model);
    const usesMediaKeyframes = isWan30 || happyWan;

    if (fileUrl && !isWan30) {
      throw new BailianError("--file is only supported by wan3.0-video.", ExitCode.USAGE);
    }

    const watermark = resolveWatermark(flags.watermark, settings.watermark);
    const promptExtend = resolveBooleanFlag(flags.promptExtend, undefined, "prompt-extend");
    const includesEndpoint = happyWan || flags.prime;

    function buildGenerateBody(
      resolvedImageUrl: string | undefined,
      resolvedLastFrameUrl: string | undefined,
      resolvedFileUrl: string | undefined,
    ): { requestPath: string; body: DashScopeVideoRequest } {
      const isKf2v = Boolean(resolvedImageUrl && resolvedLastFrameUrl);
      const requestPath = isKf2v && !usesMediaKeyframes ? image2videoPath() : videoGeneratePath();
      const body: DashScopeVideoRequest = {
        model,
        input: {
          prompt: prompt,
          negative_prompt: flags.negativePrompt || undefined,
          // wan3.0 kf2v: media[first_frame, last_frame] via video-generation endpoint.
          // legacy kf2v: first_frame_url/last_frame_url via image2video endpoint.
          // wan2.1~2.6 i2v: flat img_url via video-generation endpoint.
          // wan2.7+ / happyhorse i2v: media[] via video-generation endpoint.
          ...(resolvedFileUrl
            ? { media: [{ type: "file" as const, url: resolvedFileUrl }] }
            : isKf2v
              ? usesMediaKeyframes
                ? {
                    media: [
                      { type: "first_frame" as const, url: resolvedImageUrl! },
                      { type: "last_frame" as const, url: resolvedLastFrameUrl! },
                    ],
                  }
                : { first_frame_url: resolvedImageUrl, last_frame_url: resolvedLastFrameUrl }
              : resolvedImageUrl
                ? /wan[x]?2\.[1-6]/i.test(model)
                  ? { img_url: resolvedImageUrl }
                  : { media: [{ type: "first_frame" as const, url: resolvedImageUrl }] }
                : happyWan && resolvedLastFrameUrl
                  ? { media: [{ type: "last_frame" as const, url: resolvedLastFrameUrl }] }
                  : {}),
        },
        parameters: {
          ...(happyWan ? { reference_task_type: "auto" as const } : {}),
          resolution: flags.resolution || undefined,
          ratio: flags.ratio || undefined,
          // HappyWan validates duration; legacy models keep omitting falsy 0.
          duration: happyWan ? flags.duration : flags.duration || undefined,
          prompt_extend: promptExtend,
          watermark,
          seed: flags.seed,
        },
      };
      return { requestPath, body };
    }

    // Dry-run must not upload; Token Plan images preview as redacted Data URIs.
    if (settings.dryRun) {
      const inlineLocalImageAsDataUri = client.usesTokenPlanEndpoint();
      const temporaryUpload = temporaryUploadPreviewOptions(client);
      const { requestPath, body } = buildGenerateBody(
        imageUrl
          ? previewMediaUrl(imageUrl, { inlineLocalImageAsDataUri, temporaryUpload })
          : undefined,
        lastFrameUrl
          ? previewMediaUrl(lastFrameUrl, { inlineLocalImageAsDataUri, temporaryUpload })
          : undefined,
        fileUrl ? previewMediaUrl(fileUrl, { temporaryUpload }) : undefined,
      );
      const previewBody: DashScopeVideoRequest = {
        ...body,
        input: {
          ...body.input,
          ...(body.input.media
            ? {
                media: body.input.media.map((item) => ({
                  ...item,
                  url: redactDataUri(item.url),
                })),
              }
            : {}),
          ...(body.input.img_url ? { img_url: redactDataUri(body.input.img_url) } : {}),
          ...(body.input.first_frame_url
            ? { first_frame_url: redactDataUri(body.input.first_frame_url) }
            : {}),
          ...(body.input.last_frame_url
            ? { last_frame_url: redactDataUri(body.input.last_frame_url) }
            : {}),
        },
      };
      ctx.output.result(
        includesEndpoint
          ? { endpoint: client.url(requestPath), request: previewBody }
          : { request: previewBody },
      );
      return;
    }

    assertDeliveryFlags(videoDeliveryInput(flags), ctx.localize);
    if (!flags.async) {
      if (explicitOut) {
        preflightDestPaths([explicitOut], { force, localize: ctx.localize });
      } else {
        preflightDeliveryDirectory(settings, {
          outDir: flags.outDir,
          subDir: "videos",
          localize: ctx.localize,
        });
      }
    }

    let resolvedImageUrl: string | undefined;
    if (imageUrl) {
      resolvedImageUrl = await client.resolveImageInput(imageUrl, model);
    }
    let resolvedLastFrameUrl: string | undefined;
    if (lastFrameUrl) {
      resolvedLastFrameUrl = await client.resolveImageInput(lastFrameUrl, model);
    }
    let resolvedFileUrl: string | undefined;
    if (fileUrl) {
      resolvedFileUrl = await client.uploadFile(fileUrl, model);
    }

    const { requestPath, body } = buildGenerateBody(
      resolvedImageUrl,
      resolvedLastFrameUrl,
      resolvedFileUrl,
    );

    // Submit async task(s) — supports --concurrent for parallel generation
    const concurrent = getConcurrency(flags);
    const submitTask = (signal?: AbortSignal) =>
      client.requestJson<DashScopeAsyncResponse>({
        path: requestPath,
        method: "POST",
        body,
        async: true,
        ...(signal ? { signal } : {}),
      });

    // --async: return task ID(s) immediately (still under --timeout / Ctrl-C).
    // Use settle semantics so a partial submit still reports billed task_ids (O3a).
    if (flags.async) {
      const budget = withDeliveryBudget({ timeoutSec: settings.timeout, localize: ctx.localize });
      try {
        const submissions = await submitSettled(
          concurrent,
          ctx.output,
          () => submitTask(budget.signal),
          "tasks",
        );
        const taskIds = submissions
          .filter((entry) => entry.ok)
          .map((entry) => entry.value.output.task_id);
        if (taskIds.length > 0) {
          ctx.output.info({ "en-US": `[Model: ${model}]`, "zh-CN": `[模型：${model}]` });
          ctx.output.result(videoAsyncResult(taskIds, includesEndpoint ? client : undefined));
        }
        // Interrupt wins over QUOTA/AUTH settle failures (W10).
        throwIfInterrupted(budget);
        throwIfNoneSubmitted(submissions);
        const firstFailure = submissions.find((entry) => !entry.ok);
        if (firstFailure && !firstFailure.ok) throw firstFailure.error;
      } finally {
        budget.release();
      }
      return;
    }

    const pollInterval = flags.pollInterval ?? 5;
    const budget = withDeliveryBudget({ timeoutSec: settings.timeout, localize: ctx.localize });
    try {
      const submissions = await submitSettled(
        concurrent,
        ctx.output,
        async () => (await submitTask(budget.signal)).output.task_id,
        "tasks",
      );
      throwIfNoneSubmitted(submissions, budget);

      ctx.output.info({ "en-US": `[Model: ${model}]`, "zh-CN": `[模型：${model}]` });

      // Poll and save each task as it finishes so early completions do not wait on the slowest peer.
      await deliverVideosPipelined(
        submissions.map(async (submission): Promise<VideoTaskOutcome> => {
          if (!submission.ok) {
            return { kind: "failed", stage: "generate", error: submission.error };
          }
          const taskId = submission.value;
          try {
            const result = await poll<DashScopeTaskResponse>(client, {
              output: ctx.output,
              url: client.url(taskPath(taskId)),
              intervalSec: pollInterval,
              timeoutSec: budget.remainingSec(),
              signal: budget.signal,
              isComplete: (data) =>
                (data as DashScopeTaskResponse).output.task_status === "SUCCEEDED",
              isFailed: (data) => (data as DashScopeTaskResponse).output.task_status === "FAILED",
              getStatus: (data) => (data as DashScopeTaskResponse).output.task_status,
              getErrorMessage: (data) => {
                const output = (data as DashScopeTaskResponse).output;
                return output.message || output.code || undefined;
              },
            });
            return { kind: "videos", taskId, urls: taskVideoUrls(result.output) };
          } catch (error) {
            return { kind: "failed", stage: "poll", taskId, error };
          }
        }),
        {
          explicitOut,
          outDir: flags.outDir,
          force,
          settings,
          output: ctx.output,
          budget,
          localize: ctx.localize,
          ...(includesEndpoint ? { baseUrl: client.baseUrl, config: client.modelConfigName } : {}),
        },
      );
    } finally {
      budget.release();
    }
  },
});

function videoDeliveryInput(flags: {
  out?: string;
  outDir?: string;
  download?: string;
  async?: boolean;
  concurrent?: number;
}): DeliveryFlagInput {
  return {
    out: flags.out,
    outDir: flags.outDir,
    download: flags.download,
    async: flags.async,
    knownItemCount: getConcurrency(flags),
  };
}

type VideoTaskOutcome =
  | { kind: "videos"; taskId: string; urls: string[] }
  | { kind: "failed"; stage: "generate" | "poll"; taskId?: string; error: unknown };

interface DeliverVideosOptions {
  explicitOut: string | undefined;
  outDir: string | undefined;
  force: boolean;
  settings: Settings;
  output: CommandOutput;
  budget: DeliveryBudget;
  localize: Localize;
  baseUrl?: string;
  config?: string;
  /** Explicit recovery per item (MCP task IDs are not verified for task get). */
  recoveryFor?: (url: string | undefined) => ArtifactRecovery;
}

type VideoSavedRow = { index: number; taskId: string; url: string; destPath: string };

/** Build ArtifactSpec[] for one or more task outcomes (O3 / O7 / F1b). */
function planVideoItems(
  outcomes: VideoTaskOutcome[],
  options: DeliverVideosOptions,
): { items: ArtifactSpec[]; savedRows: VideoSavedRow[] } {
  const { explicitOut, budget, localize } = options;
  const planned = outcomes.flatMap((outcome) =>
    outcome.kind === "videos"
      ? outcome.urls.map((url, ordinal) => ({
          taskId: outcome.taskId,
          url,
          name:
            outcome.urls.length > 1
              ? `${outcome.taskId}_${ordinal + 1}.mp4`
              : `${outcome.taskId}.mp4`,
        }))
      : [],
  );
  const unexpectedMultiple = explicitOut !== undefined && planned.length > 1;
  const destPaths = unexpectedMultiple
    ? planned.map(() => explicitOut ?? "")
    : allocateDestPaths({
        count: planned.length,
        explicitOut,
        outDir: options.outDir,
        settings: options.settings,
        subDir: "videos",
        nameForIndex: (index) => planned[index]!.name,
      });
  const routeFields = {
    ...(options.baseUrl ? { base_url: options.baseUrl } : {}),
    ...(options.config ? { config: options.config } : {}),
  };

  const items: ArtifactSpec[] = [];
  const savedRows: VideoSavedRow[] = [];
  let plannedCursor = 0;
  for (const outcome of outcomes) {
    if (outcome.kind === "failed") {
      items.push({
        index: items.length,
        destPath: "",
        ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
        ...routeFields,
        ...(options.recoveryFor ? { recovery: options.recoveryFor(undefined) } : {}),
        ...priorOutcomeFromError(outcome.error, outcome.stage, budget.signal),
      });
      continue;
    }
    if (outcome.urls.length === 0) {
      items.push({
        index: items.length,
        destPath: "",
        task_id: outcome.taskId,
        ...routeFields,
        ...(options.recoveryFor ? { recovery: options.recoveryFor(undefined) } : {}),
        priorFailure: {
          stage: "poll",
          error: {
            message: localize({
              "en-US": `Video task succeeded but returned no URL: ${outcome.taskId}`,
              "zh-CN": `视频任务已成功但未返回 URL：${outcome.taskId}`,
            }),
            code: ExitCode.GENERAL,
          },
        },
      });
      continue;
    }
    for (const url of outcome.urls) {
      const destPath = destPaths[plannedCursor]!;
      plannedCursor += 1;
      const spec = urlArtifactSpec({
        index: items.length,
        destPath,
        url,
        force: options.force,
        format: "mp4",
        taskId: outcome.taskId,
        baseUrl: options.baseUrl,
        config: options.config,
        recovery: options.recoveryFor?.(url),
      });
      items.push(
        unexpectedMultiple
          ? { ...spec, ...multipleArtifactsForSingleOut(planned.length, localize) }
          : spec,
      );
      savedRows.push({ index: spec.index, taskId: outcome.taskId, url, destPath });
    }
  }
  return { items, savedRows };
}

/**
 * As each task poll settles, save its artifacts immediately so early completions
 * are not starved by a slow peer under the shared --timeout budget.
 */
async function deliverVideosPipelined(
  outcomePromises: Promise<VideoTaskOutcome>[],
  options: DeliverVideosOptions,
): Promise<void> {
  const quiet = options.settings.quiet || options.settings.output === "json";
  const parts = await Promise.all(
    outcomePromises.map(async (pending) => {
      const outcome = await pending;
      const planned = planVideoItems([outcome], options);
      if (planned.items.length === 0) {
        return { artifacts: [] as ArtifactRecord[], savedRows: planned.savedRows };
      }
      const saved = await saveArtifacts({
        items: planned.items,
        quiet,
        signal: options.budget.signal,
      });
      return { artifacts: saved.artifacts, savedRows: planned.savedRows };
    }),
  );

  const artifacts: ArtifactRecord[] = [];
  const savedRows: VideoSavedRow[] = [];
  let nextIndex = 0;
  for (const part of parts) {
    const indexMap = new Map<number, number>();
    for (const artifact of part.artifacts) {
      const mapped = nextIndex;
      indexMap.set(artifact.index, mapped);
      artifacts.push({ ...artifact, index: mapped });
      nextIndex += 1;
    }
    for (const row of part.savedRows) {
      savedRows.push({ ...row, index: indexMap.get(row.index) ?? row.index });
    }
  }

  const explicitOut = options.explicitOut;
  reportDeliveryResult({
    artifacts,
    output: options.output,
    budget: options.budget,
    legacy: (rows) => {
      if (explicitOut) {
        const row = savedRows[0]!;
        return {
          task_id: row.taskId,
          video_url: row.url,
          status: "SUCCEEDED",
          saved: explicitOut,
          size: formatBytes(rows[row.index]?.size ?? 0),
        };
      }
      const videos = savedRows.map((row) => ({
        task_id: row.taskId,
        video_url: row.url,
        saved: row.destPath,
      }));
      return videos.length === 1 ? videos[0]! : { videos, total: videos.length };
    },
  });
}

/** Supplementary context for a failed MCP video task (server message is primary). */
function videoTaskIdHint(localize: Localize, taskId: string): string {
  return localize({
    "en-US": `The failed video task id is ${taskId}.`,
    "zh-CN": `失败的视频任务 ID 为 ${taskId}。`,
  });
}

/**
 * Poll a video task to completion over MCP `bailian_text_to_video_fetch_result`.
 * Mirrors the REST `poll` progress output, but the transport is a repeated
 * tools/call on the shared session rather than an HTTP GET.
 */
async function pollMcpVideoTask(
  callTool: AigcMcpCallTool,
  taskId: string,
  options: {
    output: CommandOutput;
    pollInterval: number;
    localize: Localize;
    budget: DeliveryBudget;
  },
): Promise<string | undefined> {
  const { output: commandOutput, budget, localize } = options;
  const signal = budget.signal;
  const deadline = Date.now() + budget.remainingSec() * 1000;
  signal.throwIfAborted();
  commandOutput.progress({ "en-US": "Polling...", "zh-CN": "正在查询任务状态……" });

  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const inner = await abortable(
      callTool(AIGC_MCP_TOOL.videoFetchResult, buildVideoFetchArgs(taskId)),
      signal,
    );
    const result = parseAigcVideoTaskResult(inner);

    commandOutput.progress({
      "en-US": `Status: ${result.taskStatus}`,
      "zh-CN": `状态：${result.taskStatus}`,
    });

    if (result.taskStatus === "SUCCEEDED") {
      commandOutput.progress({ "en-US": "Done.", "zh-CN": "已完成。" });
      return result.videoUrl || undefined;
    }

    if (result.taskStatus === "FAILED") {
      commandOutput.progress({ "en-US": "Failed.", "zh-CN": "任务失败。" });
      // Pass the server's failure reason through verbatim (AGENTS.md §3);
      // the task id stays as supplementary context in the hint.
      const serverReason = result.message ?? result.code;
      if (serverReason) {
        throw new BailianError(serverReason, ExitCode.GENERAL, videoTaskIdHint(localize, taskId));
      }
      throw new BailianError(`Video task failed: ${taskId}`, ExitCode.GENERAL);
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    await abortableSleep(Math.min(options.pollInterval * 1000, remainingMs), signal);
  }

  signal.throwIfAborted();
  throw new BailianError(
    "Polling timed out.",
    ExitCode.TIMEOUT,
    "Try increasing --timeout or check task status manually.",
  );
}
