import {
  defineCommand,
  videoGeneratePath,
  type DashScopeVideoRefRequest,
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
import {
  HAPPYWAN_ENDPOINT_NOTE,
  happyWanClient,
  happyWanDurationError,
  isHappyWanVideoModel,
  resolveVideoModel,
  taskVideoUrls,
  unpairedVoiceError,
  videoAsyncResult,
  VIDEO_DURATION_DESCRIPTION,
  VIDEO_TASK_ENDPOINT_NOTE,
} from "./model-defaults.ts";
import {
  previewMediaUrl,
  SPECIALIZED_VIDEO_TIMEOUT_FLOOR_SEC,
  temporaryUploadPreviewOptions,
} from "./specialized-shared.ts";

export default defineCommand({
  description: {
    "en-US":
      "Reference-to-video generation (happywan / wan3.0-video / happyhorse-1.1-r2v): multi-subject, multi-shot with voice",
    "zh-CN": "参考生视频（happywan / wan3.0-video / happyhorse-1.1-r2v）：支持多主体、多镜头和语音",
  },
  auth: "apiKey",
  requiresModelWorkspace: ({ flags, settings, localize }) =>
    isHappyWanVideoModel(
      resolveVideoModel(flags.model, settings.defaultReferenceToVideoModel, flags, false, localize),
    ),
  usageArgs: "--prompt <text> --image <url>... [--ref-video <url>...] [flags]",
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
      description: {
        "en-US": "Video description with reference markers (image1, video1, etc.)",
        "zh-CN": "包含引用标记的视频描述（image1、video1 等）",
      },
      required: true,
    },
    image: {
      type: "array",
      valueHint: "<url>",
      description: {
        "en-US": "Reference image URL or local file (repeatable for multiple subjects)",
        "zh-CN": "参考图片 URL 或本地文件（多个主体时可重复）",
      },
    },
    refVideo: {
      type: "array",
      valueHint: "<url>",
      description: {
        "en-US": "Reference video URL or local file (repeatable)",
        "zh-CN": "参考视频 URL 或本地文件（可重复）",
      },
    },
    imageVoice: {
      type: "array",
      valueHint: "<url>",
      description: {
        "en-US":
          "Voice URL for corresponding image (pairs by position). On happywan and wan3.0-video emitted as reference_audio (refer to Audio 1, Audio 2 in prompt)",
        "zh-CN":
          "对应图片的语音 URL（按位置配对）。在 happywan 和 wan3.0-video 上作为 reference_audio 条目发送（prompt 中用「音频1」「音频2」引用）",
      },
    },
    videoVoice: {
      type: "array",
      valueHint: "<url>",
      description: {
        "en-US":
          "Voice URL for corresponding ref-video (pairs by position). On happywan and wan3.0-video emitted as reference_audio (refer to Audio 1, Audio 2 in prompt)",
        "zh-CN":
          "对应参考视频的语音 URL（按位置配对）。在 happywan 和 wan3.0-video 上作为 reference_audio 条目发送（prompt 中用「音频1」「音频2」引用）",
      },
    },
    resolution: {
      type: "string",
      valueHint: "<res>",
      description: {
        "en-US":
          "Resolution tier: 480P / 720P / 1080P (default: 1080P; valid values depend on the model)",
        "zh-CN": "分辨率档位：480P / 720P / 1080P（默认：1080P；可选值随模型而定）",
      },
    },
    ratio: {
      type: "string",
      valueHint: "<ratio>",
      description: {
        "en-US": "Aspect ratio (16:9, 9:16, 1:1)",
        "zh-CN": "宽高比（16:9、9:16、1:1）",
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
      "en-US": '--prompt "Image1 running on the grass" --image person.jpg',
      "zh-CN": '--prompt "图片 1 中的人物在草地上奔跑" --image person.jpg',
    },
    {
      "en-US":
        '--prompt "Video 1 plays guitar, Image 1 walks over" --ref-video scene.mp4 --image person.jpg',
      "zh-CN":
        '--prompt "视频 1 中的人物弹吉他，图片 1 中的人物走过来" --ref-video scene.mp4 --image person.jpg',
    },
    {
      "en-US":
        '--prompt "Image 1 speaks" --image person.jpg --image-voice voice.mp3 --resolution 1080P',
      "zh-CN":
        '--prompt "图片 1 中的人物说话" --image person.jpg --image-voice voice.mp3 --resolution 1080P',
    },
    {
      "en-US":
        '--prompt "Image 1 and Image 2 have a conversation" --image a.jpg --image b.jpg --image-voice va.mp3 --image-voice vb.mp3',
      "zh-CN":
        '--prompt "图片 1 和图片 2 中的人物进行对话" --image a.jpg --image b.jpg --image-voice va.mp3 --image-voice vb.mp3',
    },
    {
      "en-US": '--prompt "Image 1 drinks water" --image person.jpg --watermark false',
      "zh-CN": '--prompt "图片 1 中的人物喝水" --image person.jpg --watermark false',
    },
  ],
  validate: (flags) => {
    const images = (flags.image as string[] | undefined) ?? [];
    const refVideos = (flags.refVideo as string[] | undefined) ?? [];
    if (!images.length && !refVideos.length) {
      return {
        "en-US": "Provide at least one --image or --ref-video.",
        "zh-CN": "请至少提供一项 --image 或 --ref-video。",
      };
    }
    const voiceError = unpairedVoiceError(
      images.length,
      ((flags.imageVoice as string[] | undefined) ?? []).length,
      refVideos.length,
      ((flags.videoVoice as string[] | undefined) ?? []).length,
    );
    if (voiceError) return voiceError;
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
  notes: [
    videoActivationNote,
    {
      "en-US":
        "Without an explicit --model, --prompt-extend and --seed select wan3.0-video when the Profile default is unset, HappyWan, or auto; other Profile defaults keep their configured model.",
      "zh-CN":
        "未显式指定 --model 时，若 Profile 未配置、为 HappyWan 或 auto，则 --prompt-extend 和 --seed 选用 wan3.0-video；其他已配置的 Profile 默认模型保持不变。",
    },
    {
      "en-US":
        "Omitting --duration uses the model API default (HappyWan smart duration), not a fixed 5s. HappyWan --duration must be an integer: -1 or 2–45. --image-voice / --video-voice pair by position and must not exceed the matching media count.",
      "zh-CN":
        "省略 --duration 时使用模型 API 默认值（HappyWan 为智能时长），不再固定为 5 秒。HappyWan 的 --duration 必须是整数：-1 或 2–45。--image-voice / --video-voice 按位置配对，数量不得超过对应媒体数量。",
    },
    {
      "en-US":
        "Wait-mode uses at least 600s (--timeout lower values are raised). An existing --out/--download file is not overwritten silently; pass --force. --async cannot be combined with --out/--download/--out-dir. A single wait-mode task uses each video URL's mixed original index; later retry uses task get / task download --index. Wait-mode FAILED, CANCELED, and UNKNOWN items use recovery none.",
      "zh-CN":
        "等待模式至少 600 秒（更小的 --timeout 会被抬高）。--out/--download 已存在文件不再静默覆盖，需加 --force。--async 不能与 --out/--download/--out-dir 同时使用。单任务等待模式使用每个视频 URL 的混合原始序号；稍后补取以 task get / task download --index 为准。等待模式的 FAILED、CANCELED 和 UNKNOWN 项 recovery 为 none。",
    },
    {
      "en-US":
        "Resolution tiers by model: happywan, happywan-prime and wan3.0-video accept 480P / 720P / 1080P (4K only on happywan-prime); happyhorse r2v accepts 480P except happyhorse-1.0-r2v; wan2.7-series models accept only 720P / 1080P.",
      "zh-CN":
        "各模型分辨率档位：happywan、happywan-prime 与 wan3.0-video 支持 480P / 720P / 1080P（4K 仅 happywan-prime）；happyhorse r2v 支持 480P，但 happyhorse-1.0-r2v 不支持；wan2.7 系列仅支持 720P / 1080P。",
    },
    HAPPYWAN_ENDPOINT_NOTE,
    VIDEO_TASK_ENDPOINT_NOTE,
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const prompt = flags.prompt;

    const images = flags.image || [];
    const refVideos = flags.refVideo || [];

    const imageVoices = flags.imageVoice || [];
    const videoVoices = flags.videoVoice || [];

    const model = resolveVideoModel(
      flags.model,
      settings.defaultReferenceToVideoModel,
      flags,
      ctx.client.usesTokenPlanEndpoint(),
      ctx.localize,
    );
    const happyWan = isHappyWanVideoModel(model);
    if (happyWan) {
      const durationError = happyWanDurationError(flags.duration);
      if (durationError) {
        throw new BailianError(ctx.localize(durationError), ExitCode.USAGE);
      }
    }
    const client = happyWan ? happyWanClient(ctx.client, ctx.localize, { model }) : ctx.client;

    // HappyWan and Wan 3.x emit voice as standalone reference_audio entries (referenced as Audio 1, Audio 2 in prompt);
    // other models (wan2.7-r2v / happyhorse-1.1-r2v, etc.) keep the legacy reference_voice field attached to each asset.
    const useReferenceAudio = happyWan || /^wan3\./i.test(model);

    const promptExtend = resolveBooleanFlag(flags.promptExtend, undefined, "prompt-extend");
    const watermark = resolveWatermark(flags.watermark, settings.watermark);

    async function resolveMedia(
      resolveImage: (source: string) => Promise<string>,
      resolveFile: (source: string) => Promise<string>,
    ): Promise<DashScopeVideoRefRequest["input"]["media"]> {
      const media: DashScopeVideoRefRequest["input"]["media"] = [];
      const audioEntries: Array<{ type: "reference_audio"; url: string }> = [];

      for (let imageIndex = 0; imageIndex < images.length; imageIndex++) {
        const resolved = await resolveImage(images[imageIndex]!);
        const entry: DashScopeVideoRefRequest["input"]["media"][number] = {
          type: "reference_image",
          url: resolved,
        };
        if (imageVoices[imageIndex]) {
          const resolvedVoice = await resolveFile(imageVoices[imageIndex]!);
          if (useReferenceAudio) {
            audioEntries.push({ type: "reference_audio", url: resolvedVoice });
          } else {
            entry.reference_voice = resolvedVoice;
          }
        }
        media.push(entry);
      }

      for (let videoIndex = 0; videoIndex < refVideos.length; videoIndex++) {
        const resolved = await resolveFile(refVideos[videoIndex]!);
        const entry: DashScopeVideoRefRequest["input"]["media"][number] = {
          type: "reference_video",
          url: resolved,
        };
        if (videoVoices[videoIndex]) {
          const resolvedVoice = await resolveFile(videoVoices[videoIndex]!);
          if (useReferenceAudio) {
            audioEntries.push({ type: "reference_audio", url: resolvedVoice });
          } else {
            entry.reference_voice = resolvedVoice;
          }
        }
        media.push(entry);
      }

      if (useReferenceAudio) {
        for (const audioEntry of audioEntries) {
          media.push(audioEntry);
        }
      }
      return media;
    }

    // Dry-run must not upload; Token Plan images preview as redacted Data URIs.
    if (settings.dryRun) {
      const inlineLocalImageAsDataUri = client.usesTokenPlanEndpoint();
      const temporaryUpload = temporaryUploadPreviewOptions(client);
      const media = await resolveMedia(
        async (source) => previewMediaUrl(source, { inlineLocalImageAsDataUri, temporaryUpload }),
        async (source) => previewMediaUrl(source, { temporaryUpload }),
      );
      const body: DashScopeVideoRefRequest = {
        model,
        input: { prompt, media },
        parameters: {
          ...(happyWan ? { reference_task_type: "reference" as const } : {}),
          resolution: flags.resolution || undefined,
          ratio: flags.ratio || undefined,
          // HappyWan validates duration; legacy models keep omitting falsy 0.
          duration: happyWan ? flags.duration : flags.duration || undefined,
          prompt_extend: promptExtend,
          watermark,
          seed: flags.seed,
        },
      };
      const previewBody = {
        ...body,
        input: {
          ...body.input,
          media: body.input.media.map((item) => ({
            ...item,
            url: redactDataUri(item.url),
            reference_voice: item.reference_voice ? redactDataUri(item.reference_voice) : undefined,
          })),
        },
      };
      ctx.output.result(
        happyWan
          ? { endpoint: client.url(videoGeneratePath()), request: previewBody }
          : { request: previewBody },
      );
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
      const media = await resolveMedia(
        (source) => client.resolveImageInput(source, model, { signal: budget.signal }),
        (source) => client.uploadFile(source, model, { signal: budget.signal }),
      );

      const body: DashScopeVideoRefRequest = {
        model,
        input: {
          prompt: prompt,
          media,
        },
        parameters: {
          ...(happyWan ? { reference_task_type: "reference" as const } : {}),
          resolution: flags.resolution || undefined,
          ratio: flags.ratio || undefined,
          duration: happyWan ? flags.duration : flags.duration || undefined,
          prompt_extend: promptExtend,
          watermark,
          seed: flags.seed,
        },
      };

      ctx.output.info({ "en-US": `[Model: ${model}]`, "zh-CN": `[模型：${model}]` });
      ctx.output.info({
        "en-US": "Note: Reference-to-video typically takes 5-10 minutes. Please be patient.",
        "zh-CN": "提示：参考生视频通常需要 5–10 分钟，请耐心等待。",
      });

      const submitTask = async (): Promise<string> => {
        try {
          const response = await client.requestJson<DashScopeAsyncResponse>({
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
          ctx.output.result(videoAsyncResult(taskIds, happyWan ? client : undefined));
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
                client,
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
        ...(happyWan ? { baseUrl: client.baseUrl, config: client.modelConfigName } : {}),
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
