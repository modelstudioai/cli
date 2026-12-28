import {
  defineCommand,
  videoGeneratePath,
  type DashScopeVideoRefRequest,
  type DashScopeAsyncResponse,
  resolveOutputDir,
  BailianError,
  ExitCode,
  resolveBooleanFlag,
  resolveWatermark,
  ASYNC_FLAG,
  CONCURRENT_FLAG,
  redactDataUri,
} from "bailian-cli-core";
import { pollDashScopeTask } from "../shared/dashscope-task.ts";
import { onModelError, videoActivationNote } from "../shared/model-activation.ts";
import { downloadFile, formatBytes } from "bailian-cli-runtime";
import { runConcurrent, getConcurrency } from "bailian-cli-runtime";
import { BOOL_FLAG_PROMPT_EXTEND_API_DEFAULT, BOOL_FLAG_WATERMARK } from "bailian-cli-runtime";

import {
  HAPPYWAN_ENDPOINT_NOTE,
  happyWanClient,
  happyWanDurationError,
  isHappyWanVideoModel,
  resolveVideoModel,
  unpairedVoiceError,
  videoAsyncResult,
  VIDEO_DURATION_DESCRIPTION,
  VIDEO_TASK_ENDPOINT_NOTE,
} from "./model-defaults.ts";
import { previewMediaUrl, temporaryUploadPreviewOptions } from "./specialized-shared.ts";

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
    download: {
      type: "string",
      valueHint: "<path>",
      description: {
        "en-US": "Save video to file on completion",
        "zh-CN": "完成后将视频保存到文件",
      },
    },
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
    return unpairedVoiceError(
      images.length,
      ((flags.imageVoice as string[] | undefined) ?? []).length,
      refVideos.length,
      ((flags.videoVoice as string[] | undefined) ?? []).length,
    );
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

    const media = await resolveMedia(
      (source) => client.resolveImageInput(source, model),
      (source) => client.uploadFile(source, model),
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

    const concurrent = getConcurrency(flags);
    const responses = await runConcurrent(
      concurrent,
      ctx.output,
      () =>
        client.requestJson<DashScopeAsyncResponse>({
          path: videoGeneratePath(),
          method: "POST",
          body,
          async: true,
        }),
      "tasks",
    ).catch(onModelError(ctx.localize, model));

    const taskIds = responses.map((response) => response.output.task_id);

    ctx.output.info({ "en-US": `[Model: ${model}]`, "zh-CN": `[模型：${model}]` });
    ctx.output.info({
      "en-US": "Note: Reference-to-video typically takes 5-10 minutes. Please be patient.",
      "zh-CN": "提示：参考生视频通常需要 5–10 分钟，请耐心等待。",
    });

    // --async: return task ID(s) immediately
    if (flags.async) {
      ctx.output.result(videoAsyncResult(taskIds, happyWan ? client : undefined));
      return;
    }

    // --- Poll until completion ---
    const pollInterval = flags.pollInterval ?? 15;
    const refTimeout = Math.max(settings.timeout, 600);

    const results = await Promise.all(
      taskIds.map((taskId) =>
        pollDashScopeTask({ ...ctx, client, settings: { timeout: refTimeout } }, taskId, {
          pollInterval,
        }),
      ),
    ).catch(onModelError(ctx.localize, model));

    const videos: Array<{ taskId: string; videoUrl: string }> = [];
    for (let resultIndex = 0; resultIndex < results.length; resultIndex++) {
      const result = results[resultIndex]!;
      const videoUrl =
        result.output.video_url || (result.output.results && result.output.results[0]?.url);
      if (videoUrl) videos.push({ taskId: taskIds[resultIndex]!, videoUrl });
    }

    if (videos.length === 0) {
      throw new BailianError("All tasks completed but no video URLs returned.", ExitCode.GENERAL);
    }

    // --download: save to file
    if (flags.download) {
      const destPath = flags.download;
      const { size } = await downloadFile(videos[0]!.videoUrl, destPath, {
        quiet: settings.quiet || settings.output === "json",
      });

      ctx.output.result({
        task_id: videos[0]!.taskId,
        video_url: videos[0]!.videoUrl,
        status: "SUCCEEDED",
        saved: destPath,
        size: formatBytes(size),
      });
      return;
    }

    // Default: auto-download to output directory
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const { join } = await import("path");
    const destDir = resolveOutputDir(settings, { subDir: "videos" });
    const saved: Array<{ task_id: string; video_url: string; saved: string }> = [];
    await Promise.all(
      videos.map(async ({ taskId, videoUrl }) => {
        const destPath = join(destDir, `${taskId}.mp4`);
        await downloadFile(videoUrl, destPath, {
          quiet: settings.quiet || settings.output === "json",
        });
        saved.push({ task_id: taskId, video_url: videoUrl, saved: destPath });
      }),
    );

    if (saved.length === 1) {
      ctx.output.result(saved[0]!);
    } else {
      ctx.output.result({ videos: saved, total: saved.length });
    }
  },
});
