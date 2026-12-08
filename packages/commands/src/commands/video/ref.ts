import {
  defineCommand,
  videoGeneratePath,
  taskPath,
  type DashScopeVideoRefRequest,
  type DashScopeAsyncResponse,
  type DashScopeTaskResponse,
  resolveOutputDir,
  BailianError,
  ExitCode,
  resolveBooleanFlag,
  resolveWatermark,
  ASYNC_FLAG,
  CONCURRENT_FLAG,
  redactDataUri,
} from "bailian-cli-core";
import { poll } from "bailian-cli-runtime";
import { downloadFile, formatBytes } from "bailian-cli-runtime";
import { runConcurrent, getConcurrency } from "bailian-cli-runtime";
import { BOOL_FLAG_PROMPT_EXTEND_API_DEFAULT, BOOL_FLAG_WATERMARK } from "bailian-cli-runtime";

import {
  HAPPYWAN_ENDPOINT_NOTE,
  happyWanClient,
  isHappyWanVideoModel,
  resolveVideoModel,
  videoAsyncResult,
  VIDEO_DURATION_DESCRIPTION,
  VIDEO_TASK_ENDPOINT_NOTE,
} from "./model-defaults.ts";

export default defineCommand({
  description: {
    "en-US":
      "Reference-to-video generation (happywan / wan3.0-video / happyhorse-1.1-r2v): multi-subject, multi-shot with voice",
    "zh-CN": "参考生视频（happywan / wan3.0-video / happyhorse-1.1-r2v）：支持多主体、多镜头和语音",
  },
  auth: "apiKey",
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
        "en-US": "Resolution: 720P or 1080P (default: 1080P)",
        "zh-CN": "分辨率：720P 或 1080P（默认：1080P）",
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
  validate: (flags) =>
    !(flags.image as string[] | undefined)?.length &&
    !(flags.refVideo as string[] | undefined)?.length
      ? {
          "en-US": "Provide at least one --image or --ref-video.",
          "zh-CN": "请至少提供一项 --image 或 --ref-video。",
        }
      : undefined,
  notes: [
    {
      "en-US":
        "Without a model override, --prompt-extend and --seed keep wan3.0-video. Token Plan defaults are unchanged.",
      "zh-CN":
        "未指定模型时，--prompt-extend 和 --seed 沿用 wan3.0-video。Token Plan 默认值保持不变。",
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
      flags.model || settings.defaultReferenceToVideoModel,
      [
        ...(flags.promptExtend != null ? ["--prompt-extend"] : []),
        ...(flags.seed != null ? ["--seed"] : []),
      ],
      ctx.client.usesTokenPlanEndpoint(),
      ctx.localize,
    );
    const happyWan = isHappyWanVideoModel(model);
    const client = happyWan ? happyWanClient(ctx.client, ctx.localize) : ctx.client;

    // HappyWan and Wan 3.x emit voice as standalone reference_audio entries (referenced as Audio 1, Audio 2 in prompt);
    // other models (wan2.7-r2v / happyhorse-1.1-r2v, etc.) keep the legacy reference_voice field attached to each asset.
    const useReferenceAudio = happyWan || /^wan3\./i.test(model);

    // --- Resolve file URLs (auto-upload local files) ---
    const media: DashScopeVideoRefRequest["input"]["media"] = [];
    const audioEntries: Array<{ type: "reference_audio"; url: string }> = [];

    // Add reference images
    for (let imageIndex = 0; imageIndex < images.length; imageIndex++) {
      const resolved = await client.resolveImageInput(images[imageIndex]!, model);
      const entry: DashScopeVideoRefRequest["input"]["media"][number] = {
        type: "reference_image",
        url: resolved,
      };

      // Pair voice by position
      if (imageVoices[imageIndex]) {
        const resolvedVoice = await client.uploadFile(imageVoices[imageIndex]!, model);
        if (useReferenceAudio) {
          audioEntries.push({ type: "reference_audio", url: resolvedVoice });
        } else {
          entry.reference_voice = resolvedVoice;
        }
      }

      media.push(entry);
    }

    // Add reference videos
    for (let videoIndex = 0; videoIndex < refVideos.length; videoIndex++) {
      const resolved = await client.uploadFile(refVideos[videoIndex]!, model);
      const entry: DashScopeVideoRefRequest["input"]["media"][number] = {
        type: "reference_video",
        url: resolved,
      };

      // Pair voice by position
      if (videoVoices[videoIndex]) {
        const resolvedVoice = await client.uploadFile(videoVoices[videoIndex]!, model);
        if (useReferenceAudio) {
          audioEntries.push({ type: "reference_audio", url: resolvedVoice });
        } else {
          entry.reference_voice = resolvedVoice;
        }
      }

      media.push(entry);
    }

    // HappyWan and Wan 3.x: append reference voices as standalone media entries, ordered image-voice then video-voice (Audio 1, Audio 2, ...)
    if (useReferenceAudio) {
      for (const audioEntry of audioEntries) {
        media.push(audioEntry);
      }
    }

    // --- Build request body ---
    const promptExtend = resolveBooleanFlag(flags.promptExtend, undefined, "prompt-extend");
    const watermark = resolveWatermark(flags.watermark, settings.watermark);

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
        duration: flags.duration,
        prompt_extend: promptExtend,
        watermark,
        seed: flags.seed,
      },
    };

    if (settings.dryRun) {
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
    );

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
        poll<DashScopeTaskResponse>(client, {
          output: ctx.output,
          url: client.url(taskPath(taskId)),
          intervalSec: pollInterval,
          timeoutSec: refTimeout,
          isComplete: (data) => (data as DashScopeTaskResponse).output.task_status === "SUCCEEDED",
          isFailed: (data) => (data as DashScopeTaskResponse).output.task_status === "FAILED",
          getStatus: (data) => (data as DashScopeTaskResponse).output.task_status,
          getErrorMessage: (data) => {
            const output = (data as DashScopeTaskResponse).output;
            return output.message || output.code || undefined;
          },
        }),
      ),
    );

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
