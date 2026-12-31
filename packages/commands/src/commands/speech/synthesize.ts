import { readFileSync, createWriteStream } from "fs";
import {
  BailianError,
  defineCommand,
  ExitCode,
  type CommandOutput,
  type LocalizedText,
  type Client,
  type Settings,
  type DashScopeTTSRequest,
  type DashScopeTTSResponse,
  type DashScopeTTSStreamChunk,
  stripUndefined,
  speechSynthesizePath,
  QWEN_AUDIO_4_TTS,
  QWEN_AUDIO_4_VOICES,
  getLegacyTtsVoices,
  validateQwenAudioModel,
  validateTtsOptions,
  parseSSE,
  resolveOutputDir,
  DOCS_HOSTS,
  type FlagsDef,
  type ParsedFlags,
  CONCURRENT_FLAG,
  bailianMcpPath,
  AIGC_MCP_SERVER,
  AIGC_MCP_TOOL,
  buildTtsArgs,
  parseAigcTtsResult,
} from "bailian-cli-core";

import { downloadFile } from "bailian-cli-runtime";
import { runConcurrent, downloadParallel, getConcurrency } from "bailian-cli-runtime";
import { VOICE_TTS_PAGE } from "bailian-cli-runtime";
import {
  isAutoModel,
  assertAutoMcpAvailable,
  assertMcpCompatible,
  assertMcpTtsVoice,
  withAigcMcpSession,
  type Localize,
} from "../shared/aigc-mcp.ts";

const COSYVOICE_CLONE_DESIGN_DOC = `${DOCS_HOSTS.cn}/cosyvoice-clone-design-api`;
const QWEN_AUDIO_TTS_VOICE_DOC = `${DOCS_HOSTS.cn}/qwen-audio-tts-voice-list`;

/** Official voice-list docs URL for the model family. */
function voiceDocsUrl(model: string): string {
  if (model.startsWith("qwen-audio-")) return QWEN_AUDIO_TTS_VOICE_DOC;
  return VOICE_TTS_PAGE;
}

function outputVoiceList(
  model: string,
  output: CommandOutput,
  localize: (text: LocalizedText) => string,
): void {
  const voices =
    model === QWEN_AUDIO_4_TTS
      ? QWEN_AUDIO_4_VOICES.map(({ voice, name, gender }) => ({
          voice,
          name,
          desc: localize(
            gender === "female"
              ? { "en-US": "Female", "zh-CN": "女声" }
              : { "en-US": "Male", "zh-CN": "男声" },
          ),
          lang: localize({ "en-US": "Multilingual", "zh-CN": "多语种" }),
        }))
      : getLegacyTtsVoices(model);
  const docsUrl = voiceDocsUrl(model);
  const data = {
    model,
    voices: voices ?? null,
    total: voices?.length ?? null,
    voice_list_url: docsUrl,
    ...(voices?.length === 0
      ? { clone_design_docs_url: COSYVOICE_CLONE_DESIGN_DOC, console_url: VOICE_TTS_PAGE }
      : {}),
  };
  if (!voices) {
    output.result(data, {
      text: [
        localize({
          "en-US": `No built-in voice list available for model: ${model}`,
          "zh-CN": `模型 ${model} 未提供内置音色列表`,
        }),
        localize({
          "en-US": `See official voice list: ${docsUrl}`,
          "zh-CN": `请查看官方音色列表：${docsUrl}`,
        }),
      ].join("\n"),
    });
    return;
  }
  if (voices.length === 0) {
    output.result(data, {
      text: [
        localize({
          "en-US": `Model ${model} has no system voices.`,
          "zh-CN": `模型 ${model} 没有系统音色。`,
        }),
        localize({
          "en-US": "Use clone or design voices created via the CosyVoice API.",
          "zh-CN": "请使用通过 CosyVoice API 创建的复刻或设计音色。",
        }),
        localize({
          "en-US": `See: ${COSYVOICE_CLONE_DESIGN_DOC}`,
          "zh-CN": `参考文档：${COSYVOICE_CLONE_DESIGN_DOC}`,
        }),
        localize({
          "en-US": `Browse voices in the console: ${VOICE_TTS_PAGE}`,
          "zh-CN": `在控制台浏览音色：${VOICE_TTS_PAGE}`,
        }),
      ].join("\n"),
    });
    return;
  }
  const col = (value: string, width: number) => value.padEnd(width);
  const lines = [
    "",
    localize({ "en-US": `System voices for ${model}:`, "zh-CN": `${model} 的系统音色：` }),
    `${col(localize({ "en-US": "VOICE ID", "zh-CN": "音色 ID" }), 26)} ${col(localize({ "en-US": "NAME", "zh-CN": "名称" }), 10)} ${col(localize({ "en-US": "DESCRIPTION", "zh-CN": "描述" }), 16)} ${localize({ "en-US": "LANGUAGE", "zh-CN": "语言" })}`,
    `${"-".repeat(26)} ${"-".repeat(10)} ${"-".repeat(16)} ${"-".repeat(12)}`,
    ...voices.map(
      (entry) =>
        `${col(entry.voice, 26)} ${col(entry.name, 10)} ${col(entry.desc, 16)} ${entry.lang}`,
    ),
    "",
    localize({ "en-US": `Total: ${voices.length} voices`, "zh-CN": `共 ${voices.length} 个音色` }),
    localize({
      "en-US": `Preview and browse more voices: \n${docsUrl}`,
      "zh-CN": `试听并浏览更多音色：\n${docsUrl}`,
    }),
  ];
  output.result(data, { text: lines.join("\n") });
}

const SYNTHESIZE_FLAGS = {
  text: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "Text to synthesize into speech (or use --text-file)",
      "zh-CN": "要合成为语音的文本（也可使用 --text-file）",
    },
  },
  textFile: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Read text from a file instead of --text",
      "zh-CN": "从文件读取文本，而非使用 --text",
    },
  },
  model: {
    type: "string",
    valueHint: "<model>",
    description: {
      "en-US":
        "Model ID (default: configured Profile TTS model, otherwise qwen-audio-3.1-tts-flash). System voices vary by model",
      "zh-CN":
        "模型 ID（默认：Profile 配置的 TTS 模型，否则为 qwen-audio-3.1-tts-flash）。系统音色因模型而异",
    },
  },
  voice: {
    type: "string",
    valueHint: "<voice>",
    description: {
      "en-US":
        "Required for synthesis. Use --list-voices for the selected model (e.g. longanlingxin_v4 for qwen-audio-4-tts). For cosyvoice-v3.5-flash use a clone/design ID",
      "zh-CN":
        "合成语音时必填的音色 ID。使用 --list-voices 查看所选模型的内置音色（如 qwen-audio-4-tts 的 longanlingxin_v4）。cosyvoice-v3.5-flash 需要复刻或设计音色 ID",
    },
  },
  duration: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US":
        "qwen-audio-4-tts target duration before rate adjustment (0–60 seconds, decimals allowed, 0 for automatic)",
      "zh-CN": "qwen-audio-4-tts 调整语速前的目标时长（0 至 60 秒，支持小数，0 为自动）",
    },
  },
  speakerTimbre: {
    type: "string",
    valueHint: "<voice-id>",
    description: {
      "en-US": "Cloned qwen-audio-4-tts voice for timbre (defaults to --voice)",
      "zh-CN": "指定音色特征的 qwen-audio-4-tts 复刻音色 ID（默认沿用 --voice）",
    },
  },
  speakerProsody: {
    type: "string",
    valueHint: "<voice-id>",
    description: {
      "en-US": "Cloned qwen-audio-4-tts voice for prosody (defaults to --voice)",
      "zh-CN": "指定韵律的 qwen-audio-4-tts 复刻音色 ID（默认沿用 --voice）",
    },
  },
  speechMode: {
    type: "string",
    choices: ["prosody", "similarity"] as const,
    valueHint: "<mode>",
    description: {
      "en-US": "qwen-audio-4-tts prosody (default) or similarity (cloned voices only)",
      "zh-CN": "qwen-audio-4-tts 韵律模式，可选 prosody（默认）或 similarity（仅限复刻音色）",
    },
  },
  listVoices: {
    type: "switch",
    description: {
      "en-US":
        "List built-in system voices for the selected model and exit (console link shown in output)",
      "zh-CN": "列出所选模型的内置系统音色并退出（输出中会显示控制台链接）",
    },
  },
  format: {
    type: "string",
    valueHint: "<format>",
    description: {
      "en-US": "Audio format: mp3, pcm, wav, opus (default: mp3; streaming default: pcm)",
      "zh-CN": "音频格式：mp3、pcm、wav、opus（默认：mp3；流式模式默认：pcm）",
    },
    choices: ["mp3", "pcm", "wav", "opus"] as const,
  },
  sampleRate: {
    type: "string",
    valueHint: "<rate>",
    description: {
      "en-US": "Audio sample rate in Hz (e.g. 24000)",
      "zh-CN": "音频采样率，单位为 Hz（例如 24000）",
    },
  },
  volume: {
    type: "string",
    valueHint: "<volume>",
    description: {
      "en-US": "Volume 0-100 (default: 50)",
      "zh-CN": "音量 0–100（默认：50）",
    },
  },
  rate: {
    type: "string",
    valueHint: "<rate>",
    description: {
      "en-US": "Speech rate 0.5-2.0 (default: 1.0)",
      "zh-CN": "语速 0.5–2.0（默认：1.0）",
    },
  },
  pitch: {
    type: "string",
    valueHint: "<pitch>",
    description: {
      "en-US": "Pitch multiplier 0.5-2.0 (default: 1.0)",
      "zh-CN": "音高倍数 0.5–2.0（默认：1.0）",
    },
  },
  seed: {
    type: "string",
    valueHint: "<seed>",
    description: {
      "en-US": "Random seed 0-65535 for reproducible synthesis",
      "zh-CN": "用于复现合成结果的随机种子 0–65535",
    },
  },
  language: {
    type: "string",
    valueHint: "<lang>",
    description: {
      "en-US": "Language hint (e.g. zh, en, ja, ko, fr, de)",
      "zh-CN": "语言提示（例如 zh、en、ja、ko、fr、de）",
    },
  },
  instruction: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": 'Natural language instruction to control speech style (e.g. "Use a gentle tone"）',
      "zh-CN": "用于控制语音风格的自然语言指令（例如“使用温柔的语气”）",
    },
  },
  enableSsml: {
    type: "switch",
    description: {
      "en-US": "Enable SSML markup parsing in input text",
      "zh-CN": "解析输入文本中的 SSML 标记",
    },
  },
  out: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Save audio to file (default: auto-generate in temp dir)",
      "zh-CN": "将音频保存到文件（默认：在临时目录中自动生成路径）",
    },
  },
  stream: {
    type: "switch",
    description: {
      "en-US": "Stream raw PCM audio to stdout (pipe to player); JSON output requires --out",
      "zh-CN": "将原始 PCM 音频流式输出到 stdout（可通过管道传给播放器）；JSON 输出需要 --out",
    },
  },
  ...CONCURRENT_FLAG,
} satisfies FlagsDef;
type SynthesizeFlags = ParsedFlags<typeof SYNTHESIZE_FLAGS>;

export default defineCommand({
  description: {
    "en-US": "Synthesize speech from text",
    "zh-CN": "将文本合成为语音",
  },
  auth: "apiKey",
  usageArgs: "(--list-voices | (--text <text> | --text-file <path>) --voice <voice>) [flags]",
  flags: SYNTHESIZE_FLAGS,
  exampleArgs: [
    {
      "en-US": "# Ordinary API Key",
      "zh-CN": "# 普通 API Key",
    },
    "--list-voices --model qwen-audio-3.1-tts-flash",
    "--list-voices --model qwen-audio-4-tts",
    {
      "en-US":
        '--model qwen-audio-4-tts --voice longanlingxin_v4 --text "See you tomorrow" --duration 1.5',
      "zh-CN":
        '--model qwen-audio-4-tts --voice longanlingxin_v4 --text "我们明天见" --duration 1.5',
    },
    "--model qwen-audio-4-tts --voice <clone-a> --speaker-timbre <clone-a> --speaker-prosody <clone-b> --speech-mode similarity --text-file script.txt",
    "--list-voices --model cosyvoice-v3-flash",
    {
      "en-US":
        '--text "Hello, I am Qwen" --model qwen-audio-3.1-tts-flash --voice longanlingxin_v3.1',
      "zh-CN":
        '--text "你好，我是通义千问" --model qwen-audio-3.1-tts-flash --voice longanlingxin_v3.1',
    },
    {
      "en-US": "# Token Plan (omit --model to use Profile default qwen-audio-3.0-tts-plus)",
      "zh-CN": "# Token Plan（省略 --model，使用 Profile 默认 qwen-audio-3.0-tts-plus）",
    },
    {
      "en-US": '--text "Hello, I am Qwen" --voice longanlingxin',
      "zh-CN": '--text "你好，我是通义千问" --voice longanlingxin',
    },
    {
      "en-US": '--text "Hello world" --voice <voice_id> --language en',
      "zh-CN": '--text "你好，世界" --voice <voice_id> --language zh',
    },
    "--text-file script.txt --format wav --out speech.wav --voice <voice_id>",
    {
      "en-US": '--text "Today is a good day" --voice <voice_id> --instruction "Use a gentle tone"',
      "zh-CN": '--text "今天天气很好" --voice <voice_id> --instruction "使用温柔的语气"',
    },
    {
      "en-US": '--text "Hello" --voice <voice_id> --format wav --sample-rate 24000',
      "zh-CN": '--text "你好" --voice <voice_id> --format wav --sample-rate 24000',
    },
    {
      "en-US": "# Stream to audio player (macOS)",
      "zh-CN": "# 流式传输到音频播放器（macOS）",
    },
    {
      "en-US": '--text "Hello" --voice <voice_id> --stream | afplay -',
      "zh-CN": '--text "你好" --voice <voice_id> --stream | afplay -',
    },
    {
      "en-US": "# Pipe to ffplay",
      "zh-CN": "# 通过管道传输到 ffplay",
    },
    {
      "en-US":
        '--text "Hello" --voice <voice_id> --stream | ffplay -nodisp -autoexit -f s16le -ar 24000 -ac 1 -',
      "zh-CN":
        '--text "你好" --voice <voice_id> --stream | ffplay -nodisp -autoexit -f s16le -ar 24000 -ac 1 -',
    },
  ],
  notes: [
    {
      "en-US":
        "For qwen-audio-4-tts use a regular API key and a V4 system or cloned voice. Use `<strong>...</strong>` for emphasis. Timbre and prosody mixing requires cloned voices from this model.",
      "zh-CN":
        "qwen-audio-4-tts 使用普通 API Key 和 V4 系统音色或复刻音色。可用 `<strong>...</strong>` 标记重音。混合音色和韵律时只能使用该模型的复刻音色。",
    },
    {
      "en-US":
        "Built-in default (when --model and Profile default_speech_model are both unset) is qwen-audio-3.1-tts-flash. Voice IDs are model-specific: keep CosyVoice voices such as longanyang only with --model cosyvoice-v3-flash; for the new default use matching IDs (e.g. longanlingxin_v3.1) via --list-voices.",
      "zh-CN":
        "未传 --model 且 Profile 未配置 default_speech_model 时，内置默认为 qwen-audio-3.1-tts-flash。音色 ID 与模型绑定：继续使用 CosyVoice 旧音色（如 longanyang）时请显式加 --model cosyvoice-v3-flash；使用新默认时请用匹配音色（如 longanlingxin_v3.1，可用 --list-voices 查看）。",
    },
    {
      "en-US":
        'Model "auto" (via --model auto or a config default model of "auto") routes to the official Bailian MCP with a reduced parameter set; MCP-incompatible flags fail fast with a usage error instead of falling back to REST.',
      "zh-CN":
        '模型 "auto"（通过 --model auto 或将配置默认模型设为 "auto"）改走百炼官方 MCP，参数面更小；MCP 不支持的参数会直接报用法错误，而不回退 REST。',
    },
  ],
  validate: (flags) => {
    if (flags.listVoices) return undefined;
    if (!flags.text && !flags.textFile) return "Provide --text or --text-file.";
    if (!flags.voice)
      return `Missing required flag: --voice (use --list-voices; browse more voices: ${VOICE_TTS_PAGE})`;
    return undefined;
  },
  async run(ctx) {
    const { settings, flags } = ctx;

    const resolvedModel = flags.model || settings.defaultSpeechModel;
    if (isAutoModel(resolvedModel)) {
      await handleAutoMcpMode(ctx.client, ctx.output, ctx.localize, settings, flags);
      return;
    }

    const model = resolvedModel || "qwen-audio-3.1-tts-flash";

    // --list-voices: print voice list for the model and exit
    if (flags.listVoices) {
      outputVoiceList(model, ctx.output, (text) => ctx.localize(text));
      return;
    }
    const modelIssue = validateQwenAudioModel(model, "tts", ctx.client);
    if (modelIssue) throw new BailianError(ctx.localize(modelIssue), ExitCode.USAGE);

    const useStream = flags.stream === true;
    if (useStream && settings.output === "json" && !flags.out && !settings.dryRun) {
      throw new BailianError(
        ctx.localize({
          "en-US": "--stream with --output json requires --out <path>.",
          "zh-CN": "--stream 与 --output json 同用时需要指定 --out <path>。",
        }),
        ExitCode.USAGE,
        ctx.localize({
          "en-US":
            "Use --out to save audio and return JSON metadata, or --output text to stream audio to stdout.",
          "zh-CN":
            "使用 --out 保存音频并返回 JSON 元数据，或使用 --output text 将音频流输出到 stdout。",
        }),
      );
    }

    const voice = flags.voice as string;

    const language = flags.language || undefined;
    const instruction = flags.instruction || undefined;
    const audioFormat = flags.format || (useStream ? "pcm" : "mp3");
    const sampleRate = flags.sampleRate !== undefined ? Number(flags.sampleRate) : undefined;
    const volume = flags.volume !== undefined ? Number(flags.volume) : undefined;
    const rate = flags.rate !== undefined ? Number(flags.rate) : undefined;
    const pitch = flags.pitch !== undefined ? Number(flags.pitch) : undefined;
    const seed = flags.seed !== undefined ? Number(flags.seed) : undefined;
    const enableSsml = flags.enableSsml === true ? true : undefined;

    const body: DashScopeTTSRequest = {
      model,
      input: {
        text: flags.text || "",
        voice,
        duration: flags.duration,
        speaker_timbre: flags.speakerTimbre,
        speaker_prosody: flags.speakerProsody,
        speech_mode: flags.speechMode,
        format: audioFormat,
        sample_rate: sampleRate,
        volume,
        rate,
        pitch,
        seed,
        language_hints: language ? [language] : undefined,
        instruction,
        enable_ssml: enableSsml,
      },
    };

    // Remove undefined fields from input
    stripUndefined(body.input as Record<string, unknown>);
    const issue = validateTtsOptions(body);
    if (issue) throw new BailianError(ctx.localize(issue), ExitCode.USAGE);

    // --text / --text-file presence enforced by validate; empty file content → API rejects.
    if (!body.input.text && flags.textFile) {
      const filePath = flags.textFile;
      try {
        body.input.text = readFileSync(filePath, "utf-8").trim();
      } catch {
        throw new BailianError(`Cannot read text file: ${filePath}`, ExitCode.USAGE);
      }
    }

    if (settings.dryRun) {
      ctx.output.result({ request: body });
      return;
    }

    ctx.output.info({
      "en-US": `[Model: ${model}] [Voice: ${voice}]`,
      "zh-CN": `[模型：${model}] [音色：${voice}]`,
    });

    if (useStream) {
      await handleStreamMode(ctx.client, ctx.output, body, flags);
    } else {
      await handleNonStreamMode(ctx.client, ctx.output, settings, body, flags);
    }
  },
});

async function handleAutoMcpMode(
  client: Client,
  commandOutput: CommandOutput,
  localize: Localize,
  settings: Settings,
  flags: SynthesizeFlags,
): Promise<void> {
  assertAutoMcpAvailable(client, localize);
  assertMcpCompatible("tts", flags, localize);

  // Same text precedence as REST: --text, else --text-file.
  let text = flags.text || "";
  if (!text && flags.textFile) {
    const filePath = flags.textFile;
    try {
      text = readFileSync(filePath, "utf-8").trim();
    } catch {
      throw new BailianError(`Cannot read text file: ${filePath}`, ExitCode.USAGE);
    }
  }
  // Voice must be one of the MCP enum values; REST voice IDs are rejected up
  // front so dry-run never previews a request the server cannot accept.
  const voice = flags.voice as string;
  assertMcpTtsVoice(voice, localize);
  const args = buildTtsArgs({ text, voice });

  if (settings.dryRun) {
    commandOutput.result({
      server: AIGC_MCP_SERVER.speech,
      url: client.url(bailianMcpPath(AIGC_MCP_SERVER.speech)),
      tool: AIGC_MCP_TOOL.tts,
      arguments: args,
      mode: "mcp",
    });
    return;
  }

  commandOutput.info({
    "en-US": `[Model: auto] [Mode: mcp] [Voice: ${voice}]`,
    "zh-CN": `[模型：auto] [模式：mcp] [音色：${voice}]`,
  });

  const concurrent = getConcurrency(flags);
  // One shared MCP session; --concurrent fans out parallel tools/call on it.
  const audios = await withAigcMcpSession(
    client,
    AIGC_MCP_SERVER.speech,
    localize,
    async (callTool) =>
      runConcurrent(concurrent, commandOutput, async () => {
        const inner = await callTool(AIGC_MCP_TOOL.tts, args);
        return parseAigcTtsResult(inner);
      }),
  );

  const path = await import("path");
  const destDir = resolveOutputDir(settings, { subDir: "speech" });
  const audioUrls = audios.map((audio) => audio.audioUrl);
  const items = audioUrls.map((audioUrl, index) => {
    const suffix = audioUrls.length > 1 ? `_${String(index + 1).padStart(3, "0")}` : "";
    const destPath =
      flags.out && audioUrls.length === 1
        ? flags.out
        : path.join(destDir, `tts_${Date.now()}${suffix}.wav`);
    return { url: audioUrl, destPath };
  });

  const saved = await downloadParallel(items, downloadFile, {
    quiet: settings.quiet || settings.output === "json",
  });

  // auto output intentionally omits `model` (there is no specific REST model).
  if (saved.length === 1) {
    commandOutput.result({ saved: saved[0], audio_url: audioUrls[0], voice });
  } else {
    commandOutput.result({ saved, audio_urls: audioUrls, total: saved.length, voice });
  }
}

async function handleNonStreamMode(
  client: Client,
  commandOutput: CommandOutput,
  settings: Settings,
  body: DashScopeTTSRequest,
  flags: SynthesizeFlags,
): Promise<void> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () =>
      controller.abort(
        new BailianError(
          `Audio synthesis timed out after ${settings.timeout}s. / 音频合成在 ${settings.timeout} 秒后超时。`,
          ExitCode.TIMEOUT,
        ),
      ),
    settings.timeout * 1000,
  );
  const pending: Promise<unknown>[] = [];
  const track = <Result>(operation: Promise<Result>): Promise<Result> => {
    pending.push(operation);
    return operation;
  };
  try {
    await synthesizeAndDownload(
      client,
      commandOutput,
      settings,
      body,
      flags,
      controller.signal,
      track,
    );
  } catch (error) {
    // Cancel peer requests/downloads without replacing the original failure.
    const reason = controller.signal.aborted ? controller.signal.reason : error;
    controller.abort(reason);
    await Promise.allSettled(pending);
    throw reason;
  } finally {
    clearTimeout(timeout);
  }
}

async function synthesizeAndDownload(
  client: Client,
  commandOutput: CommandOutput,
  settings: Settings,
  body: DashScopeTTSRequest,
  flags: SynthesizeFlags,
  signal: AbortSignal,
  track: <Result>(operation: Promise<Result>) => Promise<Result>,
): Promise<void> {
  const concurrent = getConcurrency(flags);

  const results = await runConcurrent(concurrent, commandOutput, () =>
    track(
      client.requestJson<DashScopeTTSResponse>({
        path: speechSynthesizePath(),
        method: "POST",
        body,
        signal,
      }),
    ),
  );

  const audioUrls = results.map((result) => result.output?.audio?.url).filter(Boolean) as string[];

  if (audioUrls.length === 0) {
    throw new BailianError("API returned no audio URL.", ExitCode.GENERAL);
  }

  // Determine output paths
  const path = await import("path");
  const destDir = resolveOutputDir(settings, { subDir: "speech" });

  const items = audioUrls.map((audioUrl, index) => {
    let destPath = flags.out;
    if (destPath && audioUrls.length === 1) {
      // Single explicit output path
    } else {
      const timestamp = Date.now();
      const suffix = audioUrls.length > 1 ? `_${String(index + 1).padStart(3, "0")}` : "";
      const ext = body.input.format ?? "mp3";
      destPath = path.join(destDir, `tts_${timestamp}${suffix}.${ext}`);
    }
    return { url: audioUrl, destPath: destPath! };
  });

  const saved = await downloadParallel(
    items,
    (url, destPath, options) => track(downloadFile(url, destPath, { ...options, signal })),
    { quiet: settings.quiet || settings.output === "json" },
  );

  if (saved.length === 1) {
    const expiresAt = results[0]!.output?.audio?.expires_at;
    commandOutput.result({
      saved: saved[0],
      audio_url: audioUrls[0],
      model: body.model,
      voice: body.input.voice,
      ...(expiresAt ? { url_expires_at: expiresAt } : {}),
    });
  } else {
    commandOutput.result({
      saved,
      audio_urls: audioUrls,
      total: saved.length,
      model: body.model,
      voice: body.input.voice,
    });
  }
}

async function handleStreamMode(
  client: Client,
  commandOutput: CommandOutput,
  body: DashScopeTTSRequest,
  flags: SynthesizeFlags,
): Promise<void> {
  const res = await client.request({
    path: speechSynthesizePath(),
    method: "POST",
    body,
    stream: true,
    headers: {
      Accept: "text/event-stream",
      "X-DashScope-SSE": "enable",
    },
  });

  const outPath = flags.out;
  const writer = outPath ? createWriteStream(outPath) : null;
  let lastAudioUrl: string | undefined;

  try {
    for await (const event of parseSSE(res)) {
      if (!event.data || event.data === "[DONE]") continue;

      let chunk: DashScopeTTSStreamChunk;
      try {
        chunk = JSON.parse(event.data) as DashScopeTTSStreamChunk;
      } catch {
        continue;
      }

      const audioData = chunk.output?.audio?.data;
      if (audioData) {
        const buffer = Buffer.from(audioData, "base64");
        if (writer) {
          const ok = writer.write(buffer);
          if (!ok) await new Promise<void>((resolve) => writer.once("drain", () => resolve()));
        } else {
          process.stdout.write(buffer);
        }
      }

      if (chunk.output?.finish_reason === "stop") {
        lastAudioUrl = chunk.output?.audio?.url;
        if (lastAudioUrl) {
          commandOutput.info({
            "en-US": `\nFull audio URL: ${lastAudioUrl}`,
            "zh-CN": `\n完整音频 URL：${lastAudioUrl}`,
          });
        }
        break;
      }
    }
  } finally {
    if (writer) {
      await new Promise<void>((resolve, reject) => {
        writer.on("finish", resolve);
        writer.on("error", reject);
        writer.end();
      });
      if (outPath) {
        commandOutput.info({ "en-US": `Saved: ${outPath}`, "zh-CN": `已保存：${outPath}` });
      }
    }
  }

  // Emit structured result for agent consumption
  if (outPath) {
    commandOutput.result({
      saved: outPath,
      ...(lastAudioUrl ? { audio_url: lastAudioUrl } : {}),
      model: body.model,
      voice: body.input.voice,
    });
  }
}
