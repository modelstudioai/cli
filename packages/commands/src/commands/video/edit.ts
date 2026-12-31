import {
  defineCommand,
  videoGeneratePath,
  type DashScopeVideoEditRequest,
  type DashScopeAsyncResponse,
  BailianError,
  ExitCode,
  resolveBooleanFlag,
  resolveWatermark,
  ASYNC_FLAG,
  CONCURRENT_FLAG,
  redactDataUri,
} from "bailian-cli-core";
import { getConcurrency } from "bailian-cli-runtime";
import { decorateModelError, videoActivationNote } from "../shared/model-activation.ts";
import { BOOL_FLAG_PROMPT_EXTEND_API_DEFAULT, BOOL_FLAG_WATERMARK } from "bailian-cli-runtime";
import {
  FORCE_FLAG,
  NO_DOWNLOAD_FLAG,
  OUT_DIR_FLAG,
  preflightDeliveryDirectory,
  createDestinationLedger,
  preflightDestPaths,
  resolveExplicitFilePath,
  startPipelinedSubmits,
  submitSettled,
  throwIfInterrupted,
  throwIfNoneSubmitted,
  throwPartialSubmitFailure,
  validateDeliveryFlags,
  withDeliveryBudget,
} from "../shared/delivery.ts";
import { pollDashScopeTask, requireSubmittedVideoTaskId } from "../shared/dashscope-task.ts";
import { taskArtifactIndexMap } from "../shared/task-artifacts.ts";
import { deliverVideosPipelined, type VideoTaskOutcome } from "./deliver-shared.ts";
import { isVideoEditModel, taskVideoUrls } from "./model-defaults.ts";
import {
  previewMediaUrl,
  SPECIALIZED_VIDEO_TIMEOUT_FLOOR_SEC,
  temporaryUploadPreviewOptions,
} from "./specialized-shared.ts";

const DEFAULT_VIDEO_EDIT_MODEL = "happyhorse-1.0-video-edit";

export default defineCommand({
  description: {
    "en-US":
      "Edit a video with happyhorse-1.0-video-edit (prompt-based style/object edits; preset comic/ink restyle → video style)",
    "zh-CN":
      "使用 happyhorse-1.0-video-edit 编辑视频（基于提示词的风格/对象编辑；预设漫画/水墨重绘请用 video style）",
  },
  auth: "apiKey",
  usageArgs: "--video <url> --prompt <text> [flags]",
  flags: {
    model: {
      type: "string",
      valueHint: "<model>",
      description: {
        "en-US": "Model ID (default: happyhorse-1.0-video-edit; also wan2.7-videoedit)",
        "zh-CN": "模型 ID（默认：happyhorse-1.0-video-edit；亦支持 wan2.7-videoedit）",
      },
    },
    video: {
      type: "string",
      valueHint: "<url>",
      description: {
        "en-US": "Input video URL or local file (mp4/mov, 2-10s)",
        "zh-CN": "输入视频 URL 或本地文件（mp4/mov，2–10 秒）",
      },
      required: true,
    },
    prompt: {
      type: "string",
      valueHint: "<text>",
      description: {
        "en-US": 'Edit instruction (e.g. "Convert the scene to a claymation style")',
        "zh-CN": "编辑指令（例如“将场景转换为黏土动画风格”）",
      },
    },
    refImage: {
      type: "string",
      valueHint: "<url>",
      description: {
        "en-US": "Reference image URL (up to 4, comma-separated)",
        "zh-CN": "参考图片 URL（最多 4 个，以逗号分隔）",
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
        "en-US": "Aspect ratio (16:9, 9:16, 1:1, 4:3, 3:4)",
        "zh-CN": "宽高比（16:9、9:16、1:1、4:3、3:4）",
      },
    },
    duration: {
      type: "number",
      valueHint: "<seconds>",
      description: {
        "en-US": "Output video duration in seconds (2-10)",
        "zh-CN": "输出视频时长，单位为秒（2–10）",
      },
    },
    audioSetting: {
      type: "string",
      valueHint: "<mode>",
      description: {
        "en-US": "Audio: auto (default) or origin (keep original)",
        "zh-CN": "音频：auto（默认）或 origin（保留原音频）",
      },
      choices: ["auto", "origin"] as const,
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
        "en-US": "Save video to this file on completion",
        "zh-CN": "完成后将视频保存到此文件",
      },
    },
    download: {
      type: "string",
      valueHint: "<path>",
      description: {
        "en-US": "Alias of --out",
        "zh-CN": "--out 的别名",
      },
    },
    ...OUT_DIR_FLAG,
    ...FORCE_FLAG,
    ...NO_DOWNLOAD_FLAG,
    ...ASYNC_FLAG,
    ...CONCURRENT_FLAG,
    pollInterval: {
      type: "number",
      valueHint: "<seconds>",
      description: {
        "en-US": "Polling interval when waiting (default: 15)",
        "zh-CN": "等待任务时的轮询间隔（默认：15 秒）",
      },
    },
  },
  exampleArgs: [
    {
      "en-US":
        '--video https://example.com/input.mp4 --prompt "Convert the entire scene to claymation style"',
      "zh-CN": '--video https://example.com/input.mp4 --prompt "将整个场景转换为黏土动画风格"',
    },
    {
      "en-US":
        '--video https://example.com/input.mp4 --prompt "Replace the outfit with the style shown in the image" --ref-image https://example.com/clothes.png',
      "zh-CN":
        '--video https://example.com/input.mp4 --prompt "将服装替换为参考图片中的款式" --ref-image https://example.com/clothes.png',
    },
    {
      "en-US":
        '--video https://example.com/input.mp4 --prompt "Convert to anime style" --resolution 720P --download output.mp4',
      "zh-CN":
        '--video https://example.com/input.mp4 --prompt "转换为动漫风格" --resolution 720P --download output.mp4',
    },
    {
      "en-US":
        '--video https://example.com/input.mp4 --prompt "Put clothes on the kitten in the video" --watermark false',
      "zh-CN":
        '--video https://example.com/input.mp4 --prompt "给视频中的小猫穿上衣服" --watermark false',
    },
  ],
  notes: [
    videoActivationNote,
    {
      "en-US":
        "Only compatible edit models are accepted (happyhorse-1.0-video-edit, wan2.7-videoedit). Use video generate / video ref for HappyWan or Wan generation models.",
      "zh-CN":
        "仅接受兼容的编辑模型（happyhorse-1.0-video-edit、wan2.7-videoedit）。HappyWan / Wan 生成类模型请使用 video generate / video ref。",
    },
    {
      "en-US":
        "Wait-mode uses at least 600s (--timeout lower values are raised). An existing --out/--download file is not overwritten silently; pass --force. --async cannot be combined with --out/--download/--out-dir. A single wait-mode task uses each video URL's mixed original index; later retry uses task get / task download --index. Wait-mode FAILED, CANCELED, and UNKNOWN items use recovery none.",
      "zh-CN":
        "等待模式至少 600 秒（更小的 --timeout 会被抬高）。--out/--download 已存在文件不再静默覆盖，需加 --force。--async 不能与 --out/--download/--out-dir 同时使用。单任务等待模式使用每个视频 URL 的混合原始序号；稍后补取以 task get / task download --index 为准。等待模式的 FAILED、CANCELED 和 UNKNOWN 项 recovery 为 none。",
    },
  ],
  validate: (flags) => {
    const model = flags.model || DEFAULT_VIDEO_EDIT_MODEL;
    if (!isVideoEditModel(model)) {
      return {
        "en-US": `video edit does not support model "${model}". Use happyhorse-1.0-video-edit or wan2.7-videoedit, or video generate / video ref for generation models.`,
        "zh-CN": `video edit 不支持模型 "${model}"。请使用 happyhorse-1.0-video-edit 或 wan2.7-videoedit；生成类模型请改用 video generate / video ref。`,
      };
    }
    return validateDeliveryFlags({
      out: flags.out,
      download: flags.download,
      outDir: flags.outDir,
      async: flags.async,
      force: flags.force,
      noDownload: flags.noDownload,
      knownItemCount: getConcurrency(flags),
    });
  },
  async run(ctx) {
    const { settings, flags } = ctx;
    const videoUrl = flags.video;

    // prompt is optional for video edit per API spec
    const prompt = flags.prompt;

    const model = flags.model || DEFAULT_VIDEO_EDIT_MODEL;
    if (!isVideoEditModel(model)) {
      throw new BailianError(
        ctx.localize({
          "en-US": `video edit does not support model "${model}". Use happyhorse-1.0-video-edit or wan2.7-videoedit, or video generate / video ref for generation models.`,
          "zh-CN": `video edit 不支持模型 "${model}"。请使用 happyhorse-1.0-video-edit 或 wan2.7-videoedit；生成类模型请改用 video generate / video ref。`,
        }),
        ExitCode.USAGE,
      );
    }

    const promptExtend = resolveBooleanFlag(flags.promptExtend, undefined, "prompt-extend");
    const watermark = resolveWatermark(flags.watermark, settings.watermark);
    const refImages = (flags.refImage ?? "")
      .split(",")
      .map((image) => image.trim())
      .filter(Boolean);

    function buildEditBody(
      resolvedVideoUrl: string,
      resolvedRefImages: string[],
    ): DashScopeVideoEditRequest {
      const media: DashScopeVideoEditRequest["input"]["media"] = [
        { type: "video", url: resolvedVideoUrl },
        ...resolvedRefImages.map((url) => ({ type: "reference_image" as const, url })),
      ];
      return {
        model,
        input: {
          prompt: prompt || undefined,
          negative_prompt: flags.negativePrompt || undefined,
          media,
        },
        parameters: {
          resolution: flags.resolution || undefined,
          ratio: flags.ratio || undefined,
          duration: flags.duration || undefined,
          audio_setting: flags.audioSetting || undefined,
          prompt_extend: promptExtend,
          watermark,
          seed: flags.seed,
        },
      };
    }

    // Dry-run must not upload local media.
    if (settings.dryRun) {
      const temporaryUpload = temporaryUploadPreviewOptions(ctx.client);
      const body = buildEditBody(
        previewMediaUrl(videoUrl, { temporaryUpload }),
        refImages.map((imageUrl) => previewMediaUrl(imageUrl, { temporaryUpload })),
      );
      ctx.output.result({
        request: {
          ...body,
          input: {
            ...body.input,
            media: body.input.media.map((item) => ({
              ...item,
              url: redactDataUri(item.url),
            })),
          },
        },
      });
      return;
    }

    const explicitOut = resolveExplicitFilePath(flags);
    const force = flags.force === true;
    const concurrent = getConcurrency(flags);

    const ledger = createDestinationLedger();

    if (!flags.async && !flags.noDownload) {
      if (explicitOut) {
        preflightDestPaths([explicitOut], { force, localize: ctx.localize, ledger });
      } else {
        preflightDeliveryDirectory(settings, {
          outDir: flags.outDir,
          subDir: "videos",
          localize: ctx.localize,
          ledger,
        });
      }
    }

    const pollInterval = flags.pollInterval ?? 15;
    const timeoutSec = flags.async
      ? settings.timeout
      : Math.max(settings.timeout, SPECIALIZED_VIDEO_TIMEOUT_FLOOR_SEC);
    const budget = withDeliveryBudget({ timeoutSec, localize: ctx.localize });
    try {
      const resolvedVideoUrl = await ctx.client.uploadFile(videoUrl, model, {
        signal: budget.signal,
      });
      const resolvedRefImages: string[] = [];
      for (const imgUrl of refImages) {
        resolvedRefImages.push(
          await ctx.client.uploadFile(imgUrl, model, { signal: budget.signal }),
        );
      }
      const body = buildEditBody(resolvedVideoUrl, resolvedRefImages);

      ctx.output.info({ "en-US": `[Model: ${model}]`, "zh-CN": `[模型：${model}]` });
      ctx.output.info({
        "en-US": "Note: Video editing typically takes 5-8 minutes. Please be patient.",
        "zh-CN": "提示：视频编辑通常需要 5–8 分钟，请耐心等待。",
      });

      const submitTask = async (): Promise<string> => {
        try {
          const response = await ctx.client.requestJson<DashScopeAsyncResponse>({
            path: videoGeneratePath(),
            method: "POST",
            body,
            async: true,
            signal: budget.signal,
          });
          return requireSubmittedVideoTaskId(response, ctx.localize);
        } catch (error) {
          throw decorateModelError(error, ctx.localize, model);
        }
      };

      if (flags.async) {
        const submissions = await submitSettled(
          concurrent,
          ctx.output,
          () => submitTask(),
          "tasks",
        );
        const taskIds = submissions
          .filter((submission) => submission.ok)
          .map((submission) => submission.value);
        if (taskIds.length > 0) {
          ctx.output.result(taskIds.length === 1 ? { task_id: taskIds[0] } : { task_ids: taskIds });
        }
        throwIfInterrupted(budget);
        throwIfNoneSubmitted(submissions);
        throwPartialSubmitFailure(submissions);
        return;
      }

      const pipeline = startPipelinedSubmits(
        concurrent,
        ctx.output,
        () => submitTask(),
        async (taskId): Promise<VideoTaskOutcome> => {
          try {
            const result = await pollDashScopeTask(
              {
                client: ctx.client,
                output: ctx.output,
                localize: ctx.localize,
                settings: { timeout: budget.remainingSec() },
              },
              taskId,
              { pollInterval, signal: budget.signal },
            );
            const urls = taskVideoUrls(result.output);
            const indexes = taskArtifactIndexMap(result.output);
            return {
              kind: "videos",
              taskId,
              urls,
              indexes: urls.map((url) => indexes.get(url) ?? 0),
            };
          } catch (error) {
            return {
              kind: "failed",
              stage: "poll",
              taskId,
              error: decorateModelError(error, ctx.localize, model),
            };
          }
        },
        (error): VideoTaskOutcome => ({
          kind: "failed",
          stage: "generate",
          error: decorateModelError(error, ctx.localize, model),
        }),
        "tasks",
      );
      await deliverVideosPipelined(pipeline.outcomes, {
        ledger,
        explicitOut,
        outDir: flags.outDir,
        force,
        settings,
        output: ctx.output,
        budget,
        localize: ctx.localize,
        baseUrl: ctx.client.baseUrl,
        config: ctx.client.modelConfigName,
        noDownload: flags.noDownload === true,
        beforeReport: async () => {
          throwIfNoneSubmitted(await pipeline.submissions, budget);
        },
      });
    } finally {
      budget.release();
    }
  },
});
