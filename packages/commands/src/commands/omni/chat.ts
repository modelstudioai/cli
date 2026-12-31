import { parseModelStreamEvent } from "../shared/model-stream.ts";
import { extname } from "path";
import {
  defineCommand,
  chatPath,
  parseSSE,
  BailianError,
  ExitCode,
  looksLikeOmniClonedVoiceId,
  type ChatMessage,
  type ChatMessageContent,
  type ChatRequest,
  type StreamChunk,
  type LocalizedText,
} from "bailian-cli-core";

import { publishFile, throwAsPublishDownloadError } from "bailian-cli-runtime";
import {
  allocateDestPaths,
  FORCE_FLAG,
  createDestinationLedger,
  ledgerDestIdentity,
  preflightDeliveryDirectory,
  preflightDestPaths,
  withDeliveryBudget,
} from "../shared/delivery.ts";
import { decodeStrictBase64 } from "../shared/strict-base64.ts";

const OMNI_AUDIO_SUB_DIR = "omni";

/** Timeout hint for streamed omni chat, which has no task_id to fetch later. */
const OMNI_TIMEOUT_HINT: LocalizedText = {
  "en-US":
    "Increase --timeout. The request may still complete on the server and be billed; the result cannot be fetched later.",
  "zh-CN": "请加大 --timeout。服务端可能仍会完成请求并计费，且结果无法稍后获取。",
};

interface VoiceEntry {
  voice: string;
  name: string;
  desc: string;
  lang: string;
}

// qwen-omni 系统音色
const OMNI_VOICES: VoiceEntry[] = [
  { voice: "Tina", name: "甜妹", desc: "甜美亲切", lang: "中文/英文" },
  { voice: "Dylan", name: "北京-晓东", desc: "胡同少年", lang: "中文/北京" },
  { voice: "Kiki", name: "粤语-阿清", desc: "甜美港妹", lang: "中文/英文" },
  { voice: "Li", name: "南京-老李", desc: "南京大叔", lang: "中文/英文" },
  { voice: "Sunny", name: "四川-晴儿", desc: "甜飒川妹", lang: "中文" },
  { voice: "Marcus", name: "陕西-秦川", desc: "陕北汉子", lang: "中文/英文" },
  { voice: "Eric", name: "四川-程川", desc: "成都大哥", lang: "中文/英文" },
  { voice: "Rocky", name: "粤语-阿强", desc: "幽默港仔", lang: "中文/英文" },
  { voice: "Jennifer", name: "詹妮弗", desc: "美剧大女主", lang: "中文/英文" },
  { voice: "Ryan", name: "甜茶", desc: "美剧张力男", lang: "中文/英文" },
  { voice: "Katerina", name: "卡捷琳娜", desc: "御姐深情女", lang: "中文/英文" },
  { voice: "Peter", name: "天津-李彼得", desc: "天津捧哏", lang: "中文/英文" },
  { voice: "Ethan", name: "晨煦", desc: "北方口音男", lang: "中文/英文" },
];

function formatVoiceList(localize: (message: LocalizedText) => string): string {
  const column = (value: string, width: number) => value.padEnd(width);
  const lines = [
    "",
    localize({ "en-US": "Omni output voices:", "zh-CN": "Omni 输出音色：" }),
    `${column(localize({ "en-US": "VOICE ID", "zh-CN": "音色 ID" }), 12)} ${column(localize({ "en-US": "NAME", "zh-CN": "名称" }), 14)} ${column(localize({ "en-US": "DESCRIPTION", "zh-CN": "描述" }), 14)} ${localize({ "en-US": "LANGUAGE", "zh-CN": "语言" })}`,
    `${"-".repeat(12)} ${"-".repeat(14)} ${"-".repeat(14)} ${"-".repeat(12)}`,
    ...OMNI_VOICES.map(
      (voice) =>
        `${column(voice.voice, 12)} ${column(voice.name, 14)} ${column(voice.desc, 14)} ${voice.lang}`,
    ),
    "",
    localize({
      "en-US": `Total: ${OMNI_VOICES.length} voices`,
      "zh-CN": `共 ${OMNI_VOICES.length} 个音色`,
    }),
  ];
  return lines.join("\n");
}

/**
 * Extension to input audio format.
 */
const OMNI_INPUT_AUDIO_EXT: Record<string, string> = {
  wav: "wav",
  mp3: "mp3",
  amr: "amr",
  aac: "aac",
  m4a: "aac",
  ogg: "ogg",
  "3gp": "3gp",
  "3gpp": "3gpp",
};

const audioExts = Object.keys(OMNI_INPUT_AUDIO_EXT);

/**
 * Infer the input audio format from the source URL or local file path.
 */
function inferInputAudioFormat(source: string): string {
  const pathPart = source.split("?")[0].split("#")[0];
  const ext = extname(pathPart).slice(1).toLowerCase();
  if (!ext) {
    throw new BailianError(
      `Cannot infer audio format from "${source}". ` +
        `Use a file/URL whose path ends with: ${audioExts.join(", ")}.`,
      ExitCode.USAGE,
    );
  }
  const format = OMNI_INPUT_AUDIO_EXT[ext];
  if (!format) {
    throw new BailianError(
      `Unsupported audio extension ".${ext}" for "${source}". ` +
        `Supported extensions: ${audioExts.join(", ")}.`,
      ExitCode.USAGE,
    );
  }
  return format;
}

/**
 * Build a standard WAV file header for PCM 16-bit mono 24kHz audio.
 */
function buildWavHeader(dataLength: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataLength, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // format = PCM
  header.writeUInt16LE(1, 22); // channels = 1 (mono)
  header.writeUInt32LE(24000, 24); // sample rate
  header.writeUInt32LE(48000, 28); // byte rate (24000 * 1 * 2)
  header.writeUInt16LE(2, 32); // block align (channels * bitsPerSample / 8)
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36);
  header.writeUInt32LE(dataLength, 40);
  return header;
}

/** True when publish refused a destination that already exists. */
function isExistingDestinationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /already exists|目标文件已存在/.test(message);
}

/** Wrap a local audio save failure; the audio bytes are not recoverable after the stream ends. */
function toAudioSaveError(
  error: unknown,
  localize: (message: LocalizedText) => string,
  canOverwrite: boolean,
): BailianError {
  const message = error instanceof Error ? error.message : String(error);
  const exitCode = error instanceof BailianError ? error.exitCode : ExitCode.GENERAL;
  const existingHint = error instanceof BailianError ? error.hint : undefined;
  const hint =
    existingHint ??
    (isExistingDestinationError(error) && !canOverwrite
      ? localize({
          "en-US":
            "The text content was still returned. Fix the output path (or pass --force to replace an existing file) and run again; the generated audio was not kept.",
          "zh-CN":
            "文本内容已返回。请修正输出路径（或加 --force 覆盖已存在的文件）后重新运行；已生成的音频未保留。",
        })
      : localize({
          "en-US":
            "The text content was still returned. Fix the output path and run again; the generated audio was not kept.",
          "zh-CN": "文本内容已返回。请修正输出路径后重新运行；已生成的音频未保留。",
        }));
  return new BailianError(
    localize({
      "en-US": `Failed to save audio: ${message}`,
      "zh-CN": `保存音频失败：${message}`,
    }),
    exitCode,
    hint,
    { cause: error },
  );
}

/** Keep the original failure class and state that text was returned without audio. */
function omniAudioFailure(
  error: unknown,
  localize: (message: LocalizedText) => string,
): BailianError {
  let classified: unknown = error;
  try {
    throwAsPublishDownloadError(error);
  } catch (mapped) {
    classified = mapped;
  }
  const message = classified instanceof Error ? classified.message : String(classified);
  const exitCode =
    classified instanceof BailianError
      ? classified.exitCode
      : classified instanceof Error &&
          (classified.name === "AbortError" || classified.name === "TimeoutError")
        ? ExitCode.TIMEOUT
        : ExitCode.GENERAL;
  return new BailianError(
    localize({
      "en-US": `${message} The text content was returned; the audio was not saved.`,
      "zh-CN": `${message} 文本内容已返回；音频未保存。`,
    }),
    exitCode,
    localize({
      "en-US": "The inline audio cannot be recovered later. Run the command again to generate it.",
      "zh-CN": "内联音频无法稍后补取。请重新运行该命令以生成音频。",
    }),
    classified instanceof BailianError
      ? {
          cause: classified,
          api: classified.api ?? (error instanceof BailianError ? error.api : undefined),
          rawResponse:
            classified.rawResponse ??
            (error instanceof BailianError ? error.rawResponse : undefined),
        }
      : { cause: classified },
  );
}

/** Timeout / Ctrl-C after the stream must keep the budget error, not a --force save hint. */
function isDeliveryAbortError(error: unknown, signal: AbortSignal): boolean {
  if (error instanceof BailianError) {
    return error.exitCode === ExitCode.TIMEOUT || error.exitCode === ExitCode.INTERRUPTED;
  }
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return signal.aborted || error.name === "TimeoutError";
  }
  return false;
}

export default defineCommand({
  description: {
    "en-US": "Multimodal chat with text + audio output (Qwen-Omni)",
    "zh-CN": "支持文本输入与音频输出的多模态对话（Qwen-Omni）",
  },
  auth: "apiKey",
  usageArgs: "--message <text> [flags]",
  flags: {
    message: {
      type: "array",
      valueHint: "<text>",
      description: {
        "en-US": "Message text (repeatable, prefix role: to set role)",
        "zh-CN": "消息文本（可重复；可使用 role: 前缀指定角色）",
      },
    },
    model: {
      type: "string",
      valueHint: "<model>",
      description: {
        "en-US":
          "Model ID (default: qwen3.8-omni-flash; when --model is omitted and --text-only is absent, auto-switches to qwen3.5-omni-plus for audio output)",
        "zh-CN":
          "模型 ID（默认：qwen3.8-omni-flash；省略 --model 且未带 --text-only 时，自动切换为支持音频输出的 qwen3.5-omni-plus）",
      },
    },
    system: {
      type: "string",
      valueHint: "<text>",
      description: { "en-US": "System prompt", "zh-CN": "系统提示词" },
    },
    image: {
      type: "array",
      valueHint: "<url>",
      description: {
        "en-US": "Image URL or local file (repeatable)",
        "zh-CN": "图片 URL 或本地文件（可重复）",
      },
    },
    audio: {
      type: "array",
      valueHint: "<url>",
      description: {
        "en-US": "Audio URL or local file (.wav/.mp3/.amr/.aac/.m4a/.ogg/.3gp/.3gpp)",
        "zh-CN": "音频 URL 或本地文件（.wav/.mp3/.amr/.aac/.m4a/.ogg/.3gp/.3gpp）",
      },
    },
    video: {
      type: "array",
      valueHint: "<url>",
      description: {
        "en-US": "Video file URL / local path, or comma-separated frame URLs",
        "zh-CN": "视频文件 URL / 本地路径，或以逗号分隔的帧 URL",
      },
    },
    voice: {
      type: "string",
      valueHint: "<voice>",
      description: {
        "en-US":
          "Output voice ID (default: Tina). Use --list-voices for system voices. Cloned ids (qwen-omni-vc-*) must resolve to the speech voice clone --target-model; the qwen3.8-omni-flash audio auto-switch is rejected",
        "zh-CN":
          "输出音色 ID（默认：Tina）。系统音色用 --list-voices。复刻音色（qwen-omni-vc-*）必须解析到 speech voice clone 的 --target-model；从 qwen3.8-omni-flash 自动切到音频模型会被拒绝",
      },
    },
    listVoices: {
      type: "switch",
      description: {
        "en-US": "List available output voices and exit",
        "zh-CN": "列出可用的输出音色并退出",
      },
    },
    audioFormat: {
      type: "string",
      valueHint: "<fmt>",
      description: {
        "en-US": "Audio output format (default: wav)",
        "zh-CN": "音频输出格式（默认：wav）",
      },
    },
    audioOut: {
      type: "string",
      valueHint: "<path>",
      description: {
        "en-US": "Save audio to file (default: auto-generate)",
        "zh-CN": "将音频保存到文件（默认：自动生成路径）",
      },
    },
    ...FORCE_FLAG,
    textOnly: {
      type: "switch",
      description: {
        "en-US": "Output text only, no audio generation",
        "zh-CN": "仅输出文本，不生成音频",
      },
    },
    maxTokens: {
      type: "number",
      valueHint: "<n>",
      description: { "en-US": "Maximum tokens to generate", "zh-CN": "最大生成 Token 数" },
    },
    temperature: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US": "Sampling temperature (0.0, 2.0]",
        "zh-CN": "采样温度 (0.0, 2.0]",
      },
    },
  },
  notes: [
    {
      "en-US":
        "Audio is written without overwriting an existing file unless --force is passed, and --force replaces only a file that already existed at preflight (default names are unique). Without --text-only, missing, incomplete, or undecodable audio still returns the text and then fails without saving audio. This command does not return artifacts[]. --dry-run does not upload local image, audio, or video files and keeps the original local paths in the preview. Remote URL dry-run still constructs input_audio.",
      "zh-CN":
        "保存音频时不会覆盖已存在的文件，除非加 --force，且 --force 只会替换预检时已经存在的文件（默认文件名唯一）。未使用 --text-only 时，音频缺失、未完成或无法解码仍会返回文本，随后失败且不保存音频。本命令不返回 artifacts[]。--dry-run 不上传本地图片、音频或视频，预览保留原始本地路径。远程 URL 的 dry-run 仍构造 input_audio。",
    },
    {
      "en-US":
        "For file translation (documents / images / audio), use `omni translate` instead of this multimodal chat entry.",
      "zh-CN": "如需翻译文档/图片/音频文件，请使用 `omni translate`，而不是本多模态对话入口。",
    },
    {
      "en-US":
        "Cloned voices (qwen-omni-vc-*) are bound to the enrollment model. Omitting --model is rejected only when the resolved model is still qwen3.8-omni-flash, because audio output would auto-switch to qwen3.5-omni-plus. A Profile default_omni_model other than qwen3.8-omni-flash is used as-is.",
      "zh-CN":
        "复刻音色（qwen-omni-vc-*）绑定创建时的目标模型。仅当解析结果仍是 qwen3.8-omni-flash 时，省略 --model 会被拒绝，因为音频输出会自动切换为 qwen3.5-omni-plus。Profile 的 default_omni_model 若不是 qwen3.8-omni-flash，则按该默认模型发送。",
    },
  ],
  exampleArgs: [
    "--list-voices",
    {
      "en-US": '--message "Hello, who are you?"',
      "zh-CN": '--message "你好，你是谁？"',
    },
    {
      "en-US": '--message "Describe this image" --image ./photo.jpg',
      "zh-CN": '--message "描述这张图片" --image ./photo.jpg',
    },
    {
      "en-US": '--message "What is this audio saying?" --audio https://example.com/audio.wav',
      "zh-CN": '--message "这段音频说了什么？" --audio https://example.com/audio.wav',
    },
    {
      "en-US": '--message "Summarize this video" --video https://example.com/video.mp4',
      "zh-CN": '--message "总结这段视频" --video https://example.com/video.mp4',
    },
    {
      "en-US": '--message "What is this video about?" --video ./local-video.mp4 --text-only',
      "zh-CN": '--message "这段视频讲了什么？" --video ./local-video.mp4 --text-only',
    },
    {
      "en-US": '--message "Answer in Sichuan dialect: How\'s the weather today?" --voice Sunny',
      "zh-CN": '--message "请用四川话回答：今天天气怎么样？" --voice Sunny',
    },
    {
      "en-US":
        '--message "Read this in my voice" --model qwen3.5-omni-flash --voice qwen-omni-vc-demo-voice-1-abcd',
      "zh-CN":
        '--message "用我的音色读这段话" --model qwen3.5-omni-flash --voice qwen-omni-vc-demo-voice-1-abcd',
    },
    {
      "en-US": '--message "Hello" --text-only --output json',
      "zh-CN": '--message "你好" --text-only --output json',
    },
    {
      "en-US": '--message "Read this passage aloud" --audio-out greeting.wav',
      "zh-CN": '--message "朗读这段文字" --audio-out greeting.wav',
    },
  ],
  validate: (f) => (f.listVoices || f.message ? undefined : "Missing required flag: --message"),
  async run(ctx) {
    const { settings, flags } = ctx;
    if (flags.listVoices) {
      ctx.output.result(
        { voices: OMNI_VOICES, total: OMNI_VOICES.length },
        ctx.settings.output === "text" ? { text: formatVoiceList(ctx.localize) } : undefined,
      );
      return;
    }

    // --- Parse messages ---
    const userMessages = flags.message ?? [];

    // Default to flash; switch to plus when --model is omitted and --text-only is absent (flash has no audio out).
    const textOnly = flags.textOnly === true;
    let model = flags.model || settings.defaultOmniModel || "qwen3.8-omni-flash";
    const autoSwitchedToPlus = !flags.model && !textOnly && model === "qwen3.8-omni-flash";
    if (autoSwitchedToPlus) {
      model = "qwen3.5-omni-plus";
    }
    const voice = flags.voice || "Tina";
    const audioFormat = flags.audioFormat || "wav";
    const format = settings.output;

    // Only the flash→plus auto-switch is rejected. An explicit flag or Profile default is kept.
    if (autoSwitchedToPlus && flags.voice && looksLikeOmniClonedVoiceId(flags.voice)) {
      throw new BailianError(
        ctx.localize({
          "en-US": "Cloned Omni voices require --model matching the enrollment target model.",
          "zh-CN": "Omni 复刻音色必须显式传入与创建时 --target-model 相同的 --model。",
        }),
        ExitCode.USAGE,
        ctx.localize({
          "en-US":
            "Omitting --model auto-switches audio output to qwen3.5-omni-plus. Pass the same model used in speech voice clone.",
          "zh-CN":
            "省略 --model 时，音频输出会自动切换为 qwen3.5-omni-plus。请传入 speech voice clone 时使用的同一模型。",
        }),
      );
    }

    // Explicit flash + audio path will be rejected by the server; warn locally without overriding --model.
    if (flags.model === "qwen3.8-omni-flash" && !textOnly) {
      ctx.output.warning({
        "en-US":
          "qwen3.8-omni-flash does not support audio output. Add --text-only, or omit --model to auto-switch to qwen3.5-omni-plus.",
        "zh-CN":
          "qwen3.8-omni-flash 不支持音频输出。请添加 --text-only，或省略 --model 以自动切换为 qwen3.5-omni-plus。",
      });
    }

    // --- Build messages array ---
    const allMessages: ChatMessage[] = [];
    if (flags.system) {
      allMessages.push({ role: "system", content: flags.system });
    }

    // Build multimodal content for user messages
    const validRoles = new Set(["system", "user", "assistant"]);
    for (const m of userMessages) {
      const colonIdx = m.indexOf(":");
      const maybeRole = colonIdx !== -1 ? m.slice(0, colonIdx) : "";

      if (validRoles.has(maybeRole)) {
        const content = m.slice(colonIdx + 1);
        if (maybeRole === "system") {
          allMessages.push({ role: "system", content });
        } else {
          allMessages.push({ role: maybeRole as "user" | "assistant", content });
        }
      } else {
        allMessages.push({ role: "user", content: m });
      }
    }

    // Attach multimodal inputs to the last user message
    const rawImageUrls = flags.image || [];
    const rawAudioUrls = flags.audio || [];
    const rawVideoUrls = flags.video || [];

    // Auto-upload local files
    const imageUrls: string[] = [];
    const audioInputs: Array<{ source: string; data: string }> = [];
    const videoUrls: string[] = [];

    const needsResolve =
      rawImageUrls.length > 0 || rawAudioUrls.length > 0 || rawVideoUrls.length > 0;
    const budget = settings.dryRun
      ? undefined
      : withDeliveryBudget({
          timeoutSec: settings.timeout,
          localize: ctx.localize,
          timeoutHint: OMNI_TIMEOUT_HINT,
        });
    try {
      // Check the audio destination before local uploads. The default name is only known
      // after the stream, so only its directory is checked up front.
      const ledger = createDestinationLedger();
      if (!textOnly && !settings.dryRun) {
        if (flags.audioOut) {
          preflightDestPaths([flags.audioOut], {
            force: flags.force === true,
            localize: ctx.localize,
            ledger,
          });
        } else {
          preflightDeliveryDirectory(settings, {
            subDir: OMNI_AUDIO_SUB_DIR,
            localize: ctx.localize,
            ledger,
          });
        }
      }

      if (needsResolve) {
        for (const imageUrl of rawImageUrls) {
          const resolved = settings.dryRun
            ? imageUrl
            : await ctx.client.uploadFile(imageUrl, model, { signal: budget?.signal });
          imageUrls.push(resolved);
        }
        for (const audioUrl of rawAudioUrls) {
          const resolved = settings.dryRun
            ? audioUrl
            : await ctx.client.uploadFile(audioUrl, model, { signal: budget?.signal });
          audioInputs.push({ source: audioUrl, data: resolved });
        }
        for (const videoUrl of rawVideoUrls) {
          // Detect: comma-separated = frame list, otherwise single video URL/file
          if (videoUrl.includes(",")) {
            // Legacy frame list mode
            const frames = videoUrl
              .split(",")
              .map((frame) => frame.trim())
              .filter(Boolean);
            // Resolve each frame URL
            for (const frame of frames) {
              const resolved = settings.dryRun
                ? frame
                : await ctx.client.uploadFile(frame, model, {
                    signal: budget?.signal,
                  });
              videoUrls.push(`frame:${resolved}`);
            }
          } else {
            const resolved = settings.dryRun
              ? videoUrl
              : await ctx.client.uploadFile(videoUrl, model, {
                  signal: budget?.signal,
                });
            videoUrls.push(resolved);
          }
        }
      }

      if (imageUrls.length > 0 || audioInputs.length > 0 || videoUrls.length > 0) {
        // Find last user message and convert to multimodal content array
        for (let i = allMessages.length - 1; i >= 0; i--) {
          if (allMessages[i].role === "user") {
            const existingContent = allMessages[i].content;
            const contentArray: ChatMessageContent[] = [];

            // Keep existing text
            if (typeof existingContent === "string") {
              contentArray.push({ type: "text", text: existingContent });
            } else if (Array.isArray(existingContent)) {
              contentArray.push(...existingContent);
            }

            // Add image URLs
            for (const url of imageUrls) {
              contentArray.push({ type: "image_url", image_url: { url } });
            }

            for (const { source, data } of audioInputs) {
              contentArray.push({
                type: "input_audio",
                input_audio: { data, format: inferInputAudioFormat(source) },
              });
            }

            // Add video URLs: frame:xxx are frame list items, others are direct video URLs
            const frameItems = videoUrls
              .filter((v) => v.startsWith("frame:"))
              .map((v) => v.slice(6));
            const directVideoUrls = videoUrls.filter((v) => !v.startsWith("frame:"));

            if (frameItems.length > 0) {
              contentArray.push({ type: "video", video: frameItems });
            }
            for (const url of directVideoUrls) {
              contentArray.push({ type: "video_url", video_url: { url } });
            }

            allMessages[i] = { role: "user", content: contentArray };
            break;
          }
        }
      }

      // --- Build request body ---
      const body: ChatRequest = {
        model,
        messages: allMessages,
        stream: true,
        stream_options: { include_usage: true },
      };

      if (!textOnly) {
        body.modalities = ["text", "audio"];
        body.audio = { voice, format: audioFormat };
      }

      if (flags.maxTokens !== undefined) body.max_tokens = flags.maxTokens;
      if (flags.temperature !== undefined) body.temperature = flags.temperature;

      if (settings.dryRun) {
        ctx.output.result({ request: body });
        return;
      }

      const modeLabel = textOnly ? "text-only" : `text+audio, voice: ${voice}`;
      ctx.output.info({
        "en-US": `[Model: ${model}] [${modeLabel}]`,
        "zh-CN": `[模型: ${model}] [${textOnly ? "仅文本" : `文本及音频，音色: ${voice}`}]`,
      });

      if (!budget) return;

      // --- Stream request ---
      const res = await ctx.client.request({
        path: chatPath(),
        method: "POST",
        body,
        stream: true,
        signal: budget.signal,
      });

      let textContent = "";
      const audioChunks: Buffer[] = [];
      const streamText = format === "text" && !!process.stdout.isTTY;
      const resultOut = process.stdout;

      let sawDone = false;
      let sawStop = false;
      let sawNonStopFinish = false;
      let streamEndedNormally = false;
      let audioFailure: BailianError | undefined;
      const rememberAudioFailure = (error: unknown) => {
        if (audioFailure) return;
        audioFailure = omniAudioFailure(error, ctx.localize);
      };
      try {
        for await (const event of parseSSE(res)) {
          if (event.data === "[DONE]") {
            sawDone = true;
            break;
          }
          const parsed = parseModelStreamEvent(event) as unknown as StreamChunk | undefined;
          if (!parsed) {
            // Keep the shared text-stream parser permissive. Only a malformed,
            // non-empty JSON data frame invalidates this audio result.
            if (!textOnly && event.data.trim().length > 0) {
              try {
                JSON.parse(event.data);
              } catch {
                rememberAudioFailure(
                  new BailianError(
                    ctx.localize({
                      "en-US": "The audio stream contained malformed JSON data.",
                      "zh-CN": "音频流包含无法解析的 JSON 数据。",
                    }),
                    ExitCode.GENERAL,
                  ),
                );
              }
            }
            continue;
          }

          for (const choice of parsed.choices ?? []) {
            const delta = choice.delta;
            const finishReason = choice.finish_reason;
            if (typeof finishReason === "string" && finishReason.length > 0) {
              if (finishReason === "stop") sawStop = true;
              else sawNonStopFinish = true;
            }

            // Collect text content
            if (delta.content) {
              textContent += delta.content;
              if (streamText) {
                resultOut.write(delta.content);
              }
            }

            // Decode each independently padded chunk before concatenating bytes
            if (delta.audio?.data) {
              if (textOnly) {
                audioChunks.push(Buffer.from(delta.audio.data, "base64"));
              } else {
                try {
                  audioChunks.push(decodeStrictBase64(delta.audio.data));
                } catch (error) {
                  rememberAudioFailure(error);
                }
              }
            }
          }
        }
        streamEndedNormally = true;
      } catch (error) {
        if (textOnly) throw error;
        rememberAudioFailure(error);
      }
      if (!textOnly && !audioFailure) {
        const completed = !sawNonStopFinish && (sawDone || (sawStop && streamEndedNormally));
        if (!completed) {
          rememberAudioFailure(
            new BailianError(
              ctx.localize({
                "en-US": "The audio stream ended before the response was complete.",
                "zh-CN": "音频流在响应完成前结束。",
              }),
              ExitCode.GENERAL,
            ),
          );
        } else if (audioChunks.length === 0) {
          rememberAudioFailure(
            new BailianError(
              ctx.localize({
                "en-US": "The response did not include audio.",
                "zh-CN": "响应中没有音频。",
              }),
              ExitCode.GENERAL,
            ),
          );
        }
      }

      // --- Save audio ---
      let audioSaved: string | undefined;
      let saveError: BailianError | undefined;
      let deliveryAbort: unknown;
      if (audioChunks.length > 0 && !textOnly && !audioFailure) {
        try {
          const pcmBuffer = Buffer.concat(audioChunks);
          const wavBuffer = Buffer.concat([buildWavHeader(pcmBuffer.length), pcmBuffer]);
          budget.signal.throwIfAborted();
          const destPath =
            flags.audioOut ??
            allocateDestPaths({
              count: 1,
              settings,
              subDir: OMNI_AUDIO_SUB_DIR,
              nameForIndex: () => `omni_${Date.now()}.wav`,
            })[0]!;
          const expectedDest = ledgerDestIdentity(ledger, destPath);
          await publishFile({
            destPath,
            source: { kind: "bytes", data: wavBuffer },
            clobber: flags.audioOut ? flags.force === true : false,
            ...(expectedDest ? { expectedDest } : {}),
            quiet: true,
            signal: budget.signal,
          });
          audioSaved = destPath;
          ctx.output.info({
            "en-US": `Audio saved: ${audioSaved}`,
            "zh-CN": `音频已保存: ${audioSaved}`,
          });
        } catch (error) {
          if (isDeliveryAbortError(error, budget.signal)) deliveryAbort = error;
          else
            saveError = toAudioSaveError(
              error,
              ctx.localize,
              Boolean(flags.audioOut) && flags.force === true,
            );
        }
      }

      // Always emit the text content, even when the audio could not be saved.
      const result: Record<string, unknown> = { content: textContent };
      if (audioSaved) {
        result.audio_saved = audioSaved;
        result.voice = voice;
      }
      ctx.output.result(result, streamText ? { text: "" } : undefined);

      if (budget.interrupted) {
        const interrupt = budget.interruptError();
        throw saveError
          ? new BailianError(interrupt.message, interrupt.exitCode, interrupt.hint, {
              cause: saveError,
            })
          : interrupt;
      }
      if (deliveryAbort !== undefined) {
        const reason = budget.signal.aborted ? budget.signal.reason : deliveryAbort;
        throw reason instanceof Error ? reason : deliveryAbort;
      }
      if (audioFailure) throw audioFailure;
      if (saveError) throw saveError;
    } finally {
      budget?.release();
    }
  },
});
