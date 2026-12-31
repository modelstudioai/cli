import { httpTransport } from "bailian-cli-core";
import {
  BailianError,
  defineCommand,
  ExitCode,
  formatOutput,
  type CommandOutput,
  type Client,
  type Settings,
  type DashScopeASRRequest,
  type DashScopeASRTaskResult,
  type DashScopeAsyncResponse,
  stripUndefined,
  taskPath,
  speechRecognizePath,
  resolveAsrApi,
  isLocalFile,
  validateQwenAudioModel,
  buildAsrFlashRequest,
  buildAsrContextMessages,
  buildAsyncAsrLanguageFields,
  collectAsrTranscriptionItems,
  extractAsrFlashText,
  parseInstantVocabulary,
  type AsrApiRoute,
  type AsrFlashFamily,
  type FlagsDef,
  type ParsedFlags,
  ASYNC_FLAG,
  redactDataUri,
  bailianMcpPath,
  AIGC_MCP_SERVER,
  AIGC_MCP_TOOL,
  buildSpeechToTextArgs,
  parseAigcAsrTexts,
} from "bailian-cli-core";
import { poll, publishFile } from "bailian-cli-runtime";
import {
  isAutoModel,
  assertAutoMcpAvailable,
  assertMcpCompatible,
  withAigcMcpSession,
  resolveAutoAsrInput,
  type Localize,
} from "../shared/aigc-mcp.ts";
import {
  FORCE_FLAG,
  createDestinationLedger,
  ledgerDestIdentity,
  preflightDestPaths,
  type DestinationLedger,
} from "../shared/delivery.ts";

const RECOGNIZE_FLAGS = {
  url: {
    type: "array",
    valueHint: "<url>",
    description: {
      "en-US": "Audio file URL or local file path (repeatable, max 100)",
      "zh-CN": "音频文件 URL 或本地文件路径（可重复，最多 100 个）",
    },
    required: true,
  },
  model: {
    type: "string",
    valueHint: "<model>",
    description: {
      "en-US":
        "Model ID (default: configured Profile ASR model, otherwise fun-asr). Async: fun-asr, filetrans or Paraformer models. Sync: qwen-audio-4-asr, qwen3-asr-flash, fun-asr-flash or Qwen-Audio-ASR-Flash",
      "zh-CN":
        "模型 ID（默认：Profile 配置的 ASR 模型，否则为 fun-asr）。异步：fun-asr、filetrans 或 Paraformer 系列。同步：qwen-audio-4-asr、qwen3-asr-flash、fun-asr-flash 或 Qwen-Audio-ASR-Flash 系列",
    },
  },
  language: {
    type: "string",
    valueHint: "<lang>",
    description: {
      "en-US":
        "Language hint (e.g. zh, en, ja). Classic async/input-audio: language_hints; qwen3-filetrans: language; qwen3 sync: asr_options.language",
      "zh-CN":
        "语言提示（例如 zh、en、ja）。传统异步/input-audio：language_hints；qwen3-filetrans：language；qwen3 同步：asr_options.language",
    },
  },
  acousticScene: {
    type: "string",
    choices: ["near_field", "far_field"] as const,
    valueHint: "<scene>",
    description: {
      "en-US": "qwen-audio-4-asr recording environment, near_field or far_field (default)",
      "zh-CN": "qwen-audio-4-asr 录音场景，可选 near_field（近场）或 far_field（远场，默认）",
    },
  },
  keepDialect: {
    type: "switch",
    description: {
      "en-US": "Preserve dialect expressions with qwen-audio-4-asr",
      "zh-CN": "使用 qwen-audio-4-asr 时保留方言原文",
    },
  },
  diarization: {
    type: "switch",
    description: { "en-US": "Enable automatic speaker diarization", "zh-CN": "启用自动说话人分离" },
  },
  speakerCount: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Expected number of speakers (async models only, requires --diarization)",
      "zh-CN": "预期的说话人数量（仅异步模型，需启用 --diarization）",
    },
  },
  vocabularyId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US":
        "Pre-built hot-word vocabulary ID (create it via `speech vocabulary create`). Its target_model must exactly match --model, otherwise it is silently ignored. Wider model support than --vocabulary, including Fun-ASR and Paraformer",
      "zh-CN":
        "预编译热词列表 ID（可用 `speech vocabulary create` 创建）。其 target_model 必须与 --model 完全一致，否则静默失效且无报错。支持模型比 --vocabulary 更广，含 Fun-ASR 与 Paraformer 系列",
    },
  },
  vocabulary: {
    type: "string",
    valueHint: "<json>",
    description: {
      "en-US":
        "Instant hot words for qwen-audio-4-asr and Qwen-Audio-3.0-ASR-Flash, e.g. '{\"Fendouzhe\":4}'. Weight 1-5 (4 recommended), 50 for super hot words",
      "zh-CN":
        "qwen-audio-4-asr 和 Qwen-Audio-3.0-ASR-Flash 即时热词，例如 '{\"奋斗者\":4}'。权重 1-5（推荐 4），50 表示超级热词",
    },
  },
  context: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US":
        "Context for qwen-audio-4-asr, Qwen-Audio-3.0-ASR-Flash and Fun-ASR-Flash. Include the target words themselves (up to 400 characters)",
      "zh-CN":
        "qwen-audio-4-asr、Qwen-Audio-3.0-ASR-Flash 和 Fun-ASR-Flash 的上下文增强词表，须包含待识别的原词本身，最长 400 字符",
    },
  },
  channelId: {
    type: "number",
    valueHint: "<n>",
    description: { "en-US": "Audio channel ID (default: 0)", "zh-CN": "音频声道 ID（默认：0）" },
  },
  out: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Save full transcription result to JSON file",
      "zh-CN": "将完整转写结果保存到 JSON 文件",
    },
  },
  ...FORCE_FLAG,
  ...ASYNC_FLAG,
  pollInterval: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US": "Polling interval in seconds (default: 2)",
      "zh-CN": "轮询间隔，单位为秒（默认：2）",
    },
  },
} satisfies FlagsDef;
type RecognizeFlags = ParsedFlags<typeof RECOGNIZE_FLAGS>;

/** Write ASR JSON through publishFile so existing --out files are not clobbered. */
async function saveRecognizeJson(
  destPath: string,
  payload: unknown,
  force: boolean,
  settings: Settings,
  ledger: DestinationLedger,
): Promise<void> {
  const expectedDest = ledgerDestIdentity(ledger, destPath);
  await publishFile({
    destPath,
    clobber: force,
    ...(expectedDest ? { expectedDest } : {}),
    quiet: settings.quiet || settings.output === "json",
    source: { kind: "bytes", data: Buffer.from(`${JSON.stringify(payload, null, 2)}\n`) },
  });
}

function assertSyncFlashFlagsAllowed(
  flags: RecognizeFlags,
  model: string,
  flashFamily: AsrFlashFamily,
  localize: Localize,
): void {
  const unsupported: string[] = [];
  if (flags.diarization === true && flashFamily !== "qwen-audio-4")
    unsupported.push("--diarization");
  if (flags.speakerCount !== undefined) unsupported.push("--speaker-count");
  // qwen3 sync Flash has no place for vocabulary_id / vocabulary / context in its body shape
  if (flashFamily === "qwen3") {
    if (flags.vocabularyId !== undefined) unsupported.push("--vocabulary-id");
    if (flags.vocabulary !== undefined) unsupported.push("--vocabulary");
    if (flags.context !== undefined) unsupported.push("--context");
  }
  if (flags.channelId !== undefined) unsupported.push("--channel-id");
  if (flags.async === true) unsupported.push("--async");
  if (flags.pollInterval !== undefined) unsupported.push("--poll-interval");

  if (unsupported.length > 0) {
    if (flashFamily === "qwen-audio-4") {
      const list = unsupported.join(", ");
      throw new BailianError(
        localize({
          "en-US": `${model} uses synchronous recognition and does not support ${list}. Use fun-asr for asynchronous transcription.`,
          "zh-CN": `${model} 使用同步识别，不支持 ${list}。异步转写请使用 fun-asr。`,
        }),
        ExitCode.USAGE,
      );
    }
    throw new BailianError(
      `Model "${model}" uses sync Flash ASR and does not support: ${unsupported.join(", ")}.\n` +
        syncFlashUnsupportedHint(unsupported),
      ExitCode.USAGE,
    );
  }
}

/** Pick a hint that matches the rejected flags (vocab/context vs diarization/async/…). */
function syncFlashUnsupportedHint(unsupported: string[]): string {
  const vocabularyRelated = new Set(["--vocabulary", "--vocabulary-id", "--context"]);
  const hasVocabularyRelated = unsupported.some((flag) => vocabularyRelated.has(flag));
  const hasOtherFlags = unsupported.some((flag) => !vocabularyRelated.has(flag));

  if (hasVocabularyRelated && !hasOtherFlags) {
    return (
      "Hint: Use qwen-audio-3.0-asr-flash (or an async filetrans model such as " +
      "qwen-audio-3.0-asr-flash-filetrans) for vocabulary/context flags."
    );
  }
  if (hasVocabularyRelated && hasOtherFlags) {
    return (
      "Hint: For vocabulary/context flags use qwen-audio-3.0-asr-flash or " +
      "qwen-audio-3.0-asr-flash-filetrans; for the other flags use an async filetrans model " +
      "(e.g. fun-asr)."
    );
  }
  return "Hint: Use an async filetrans model (e.g. fun-asr, qwen3-asr-flash-filetrans) for those flags.";
}

export default defineCommand({
  description: {
    "en-US": "Recognize speech from audio files (FunAudio-ASR / Qwen-Audio-ASR / Qwen3-ASR)",
    "zh-CN": "识别音频文件中的语音（FunAudio-ASR / Qwen-Audio-ASR / Qwen3-ASR）",
  },
  auth: "apiKey",
  usageArgs: "--url <audio-url> [flags]",
  flags: RECOGNIZE_FLAGS,
  exampleArgs: [
    "--url https://example.com/audio.mp3",
    "--model qwen-audio-4-asr --url ./interview.wav --diarization --acoustic-scene near_field --keep-dialect --output json",
    "--url https://example.com/a.mp3 --url https://example.com/b.mp3",
    "--url https://example.com/meeting.wav --diarization --speaker-count 3",
    "--url https://example.com/audio.mp3 --language zh",
    "--url https://example.com/audio.mp3 --vocabulary-id vocab-abc123",
    '--url https://example.com/audio.mp3 --model qwen-audio-3.0-asr-flash-filetrans --vocabulary \'{"奋斗者":4,"鲸落":4}\'',
    '--url https://example.com/audio.mp3 --model qwen-audio-3.0-asr-flash-filetrans --context "奋斗者号 鲸落 深海勇士"',
    "--url https://example.com/audio.mp3 --out result.json",
    "--url https://example.com/audio.mp3 --async --quiet",
    "--url https://example.com/audio.mp3 --model qwen-audio-3.0-asr-flash --language en",
  ],
  notes: [
    {
      "en-US":
        "qwen-audio-4-asr uses a regular API key and returns a synchronous result for one file up to 5 minutes. For --diarization use mono audio and read sentences[].speaker_id in JSON. For longer or multiple recordings use fun-asr.",
      "zh-CN":
        "qwen-audio-4-asr 使用普通 API Key，同步识别单个不超过 5 分钟的文件。--diarization 请使用单声道音频，在 JSON 的 sentences[].speaker_id 中查看说话人。长录音或多文件请使用 fun-asr。",
    },
    {
      "en-US":
        'Model "auto" (via --model auto or a config default model of "auto") routes to the official Bailian MCP with a reduced parameter set and simplified text output; MCP-incompatible flags fail fast with a usage error instead of falling back to REST.',
      "zh-CN":
        '模型 "auto"（通过 --model auto 或将配置默认模型设为 "auto"）改走百炼官方 MCP，参数面更小、输出为简化文本；MCP 不支持的参数会直接报用法错误，而不回退 REST。',
    },
    {
      "en-US":
        "An existing --out file is not overwritten unless --force is passed. Transcription text is still printed to stdout; --out only saves the JSON payload.",
      "zh-CN":
        "已存在的 --out 文件除非加 --force 否则不会覆盖。转写文本仍输出到 stdout；--out 只保存 JSON 内容。",
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    // Normalize --url to string[] (supports both single and repeated flags)
    let rawUrls: string[] = [];
    if (Array.isArray(flags.url)) {
      rawUrls = flags.url;
    } else if (typeof flags.url === "string") {
      rawUrls = [flags.url];
    }

    const ledger = createDestinationLedger();
    if (flags.out && !settings.dryRun) {
      preflightDestPaths([flags.out], {
        force: flags.force === true,
        localize: ctx.localize,
        ledger,
      });
    }

    const resolvedModel = flags.model || settings.defaultSpeechRecognitionModel;
    if (isAutoModel(resolvedModel)) {
      await handleAutoMcpMode(
        ctx.client,
        ctx.output,
        ctx.localize,
        settings,
        flags,
        rawUrls,
        ledger,
      );
      return;
    }

    // Strict validation: --speaker-count requires --diarization
    const speakerCount = flags.speakerCount;
    const diarization = flags.diarization === true;
    if (speakerCount !== undefined && !diarization) {
      throw new BailianError(
        "--speaker-count requires --diarization to be enabled.\nHint: Add --diarization flag to enable speaker separation.",
        ExitCode.USAGE,
      );
    }

    const model = resolvedModel || "fun-asr";
    const route = resolveAsrApi(model);
    if (route.kind === "unsupported") {
      throw new BailianError(
        route.unsupportedReason ?? `Unsupported ASR model: ${model}`,
        ExitCode.USAGE,
      );
    }

    const modelIssue = validateQwenAudioModel(model, "asr", ctx.client);
    if (modelIssue) throw new BailianError(ctx.localize(modelIssue), ExitCode.USAGE);
    if (
      route.flashFamily !== "qwen-audio-4" &&
      (flags.acousticScene !== undefined || flags.keepDialect)
    ) {
      throw new BailianError(
        ctx.localize({
          "en-US": "--acoustic-scene and --keep-dialect require qwen-audio-4-asr.",
          "zh-CN": "--acoustic-scene 和 --keep-dialect 仅适用于 qwen-audio-4-asr。",
        }),
        ExitCode.USAGE,
      );
    }
    if (route.kind === "sync-flash") {
      assertSyncFlashFlagsAllowed(flags, model, route.flashFamily!, ctx.localize);
      if (rawUrls.length !== 1) {
        throw new BailianError(
          ctx.localize({
            "en-US": `Model "${model}" accepts exactly one --url (got ${rawUrls.length}). Use an async filetrans model for batch files.`,
            "zh-CN": `模型 ${model} 只接受一个 --url（收到 ${rawUrls.length} 个）。批量识别请使用异步转写模型。`,
          }),
          ExitCode.USAGE,
        );
      }
    }
    if (
      route.kind === "async-filetrans" &&
      route.asyncInputStyle === "file_url" &&
      rawUrls.length !== 1
    ) {
      throw new BailianError(
        `Model "${model}" accepts exactly one --url (got ${rawUrls.length}).\n` +
          "Hint: qwen3-asr-flash-filetrans* requires a single file_url.",
        ExitCode.USAGE,
      );
    }

    const vocabulary =
      flags.vocabulary !== undefined ? parseInstantVocabulary(flags.vocabulary) : undefined;

    const resolvedUrls = settings.dryRun
      ? rawUrls.map((url) =>
          isLocalFile(url) ? `<local-file:${url};pending-upload>` : redactDataUri(url),
        )
      : await Promise.all(rawUrls.map((url) => ctx.client.uploadFile(url, model)));

    if (route.kind === "sync-flash") {
      await handleSyncFlashMode(
        ctx.client,
        ctx.output,
        settings,
        flags,
        model,
        route,
        resolvedUrls[0]!,
        rawUrls[0]!,
        vocabulary,
        ledger,
      );
      return;
    }

    const channelId = flags.channelId;
    const vocabularyId = flags.vocabularyId;
    const languageFields = buildAsyncAsrLanguageFields(
      route.asyncLanguageStyle ?? "language_hints",
      flags.language,
    );

    const body: DashScopeASRRequest = {
      model,
      input: {
        ...(route.asyncInputStyle === "file_url"
          ? { file_url: resolvedUrls[0]! }
          : { file_urls: resolvedUrls }),
        ...(flags.context !== undefined ? { context: buildAsrContextMessages(flags.context) } : {}),
      },
      parameters: {
        channel_id: channelId !== undefined ? [channelId] : [0],
        ...languageFields,
        diarization_enabled: diarization ? true : undefined,
        speaker_count: speakerCount,
        vocabulary_id: vocabularyId,
        vocabulary,
      },
    };

    // Remove undefined parameter fields
    stripUndefined(body.parameters as Record<string, unknown>);

    if (settings.dryRun) {
      ctx.output.result({ request: body, mode: "async", path: speechRecognizePath() });
      return;
    }

    ctx.output.info({
      "en-US": `[Model: ${model}] [Mode: async] [Files: ${resolvedUrls.length}]`,
      "zh-CN": `[模型：${model}] [模式：异步] [文件数：${resolvedUrls.length}]`,
    });

    await handleAsyncMode(
      ctx.client,
      ctx.output,
      settings,
      body,
      flags,
      resolvedUrls.length,
      ledger,
    );
  },
});

async function handleAutoMcpMode(
  client: Client,
  commandOutput: CommandOutput,
  localize: Localize,
  settings: Settings,
  flags: RecognizeFlags,
  rawUrls: string[],
  ledger: DestinationLedger,
): Promise<void> {
  assertAutoMcpAvailable(client, localize);
  assertMcpCompatible("asr", flags, localize);

  if (rawUrls.length === 0) {
    throw new BailianError("Provide at least one --url to recognize.", ExitCode.USAGE);
  }

  // The live MCP ASR server only transcribes public http(s) URLs; local files
  // and data URIs are rejected up front instead of silently empty results.
  const fileUrls = rawUrls.map((source) => resolveAutoAsrInput(source, localize));
  const args = buildSpeechToTextArgs(fileUrls);

  if (settings.dryRun) {
    commandOutput.result({
      server: AIGC_MCP_SERVER.asr,
      url: client.url(bailianMcpPath(AIGC_MCP_SERVER.asr)),
      tool: AIGC_MCP_TOOL.speechToText,
      arguments: { ...args, file_urls: fileUrls.map((fileUrl) => redactDataUri(fileUrl)) },
      mode: "mcp",
    });
    return;
  }

  commandOutput.info({
    "en-US": `[Model: auto] [Mode: mcp] [Files: ${fileUrls.length}]`,
    "zh-CN": `[模型：auto] [模式：mcp] [文件：${fileUrls.length}]`,
  });

  // bailian_speech_to_text is synchronous: one tools/call returns all transcripts.
  const result = await withAigcMcpSession(client, AIGC_MCP_SERVER.asr, localize, (callTool) =>
    callTool(AIGC_MCP_TOOL.speechToText, args),
  );

  const texts = parseAigcAsrTexts(result);

  if (flags.out) {
    await saveRecognizeJson(flags.out, texts, flags.force === true, settings, ledger);
    commandOutput.info({
      "en-US": `Full result saved to: ${flags.out}`,
      "zh-CN": `完整结果已保存至：${flags.out}`,
    });
  }
  commandOutput.result(result, {
    text: texts.map((text) => (text.endsWith("\n") ? text.slice(0, -1) : text)).join("\n"),
  });
}

async function handleSyncFlashMode(
  client: Client,
  commandOutput: CommandOutput,
  settings: Settings,
  flags: RecognizeFlags,
  model: string,
  route: AsrApiRoute,
  audioUrl: string,
  audioSource: string,
  vocabulary: Record<string, number> | undefined,
  ledger: DestinationLedger,
): Promise<void> {
  const flashFamily = route.flashFamily as AsrFlashFamily;
  const body = buildAsrFlashRequest({
    model,
    audioUrl,
    audioSource,
    diarization: flags.diarization,
    acousticScene: flags.acousticScene,
    keepDialect: flags.keepDialect,
    language: flags.language,
    vocabularyId: flags.vocabularyId,
    vocabulary,
    context: flags.context,
    flashFamily,
  });

  if (settings.dryRun) {
    commandOutput.result({ request: body, mode: "sync", path: route.path });
    return;
  }

  commandOutput.info({
    "en-US": `[Model: ${model}] [Mode: sync] [Files: 1]`,
    "zh-CN": `[模型：${model}] [模式：同步] [文件数：1]`,
  });

  const response = await client.requestJson<Record<string, unknown>>({
    path: route.path,
    method: "POST",
    headers: { "X-DashScope-SSE": "disable" },
    body,
  });

  if (flags.out) {
    await saveRecognizeJson(flags.out, response, flags.force === true, settings, ledger);
  }

  const text = settings.output === "text" ? extractAsrFlashText(response, flashFamily) : "";
  commandOutput.result(
    response,
    settings.output === "text"
      ? { text: text ? text.replace(/\n$/, "") : JSON.stringify(response) }
      : undefined,
  );
  if (flags.out) {
    commandOutput.info({
      "en-US": `Full result saved to: ${flags.out}`,
      "zh-CN": `完整结果已保存至：${flags.out}`,
    });
  }
}

async function handleAsyncMode(
  client: Client,
  commandOutput: CommandOutput,
  settings: Settings,
  body: DashScopeASRRequest,
  flags: RecognizeFlags,
  fileCount: number,
  ledger: DestinationLedger,
): Promise<void> {
  // Submit async task (always required for fun-asr)
  const response = await client.requestJson<DashScopeAsyncResponse>({
    path: speechRecognizePath(),
    method: "POST",
    body,
    async: true,
  });

  const taskId = response.output.task_id;

  // --async: return task ID immediately
  if (flags.async) {
    commandOutput.result({ task_id: taskId });
    return;
  }

  // Poll until completion
  const pollInterval = flags.pollInterval ?? 2;
  const pollUrl = client.url(taskPath(taskId));

  const result = await poll<DashScopeASRTaskResult>(client, {
    output: commandOutput,
    url: pollUrl,
    intervalSec: pollInterval,
    timeoutSec: settings.timeout,
    isComplete: (data) => (data as DashScopeASRTaskResult).output.task_status === "SUCCEEDED",
    isFailed: (data) => (data as DashScopeASRTaskResult).output.task_status === "FAILED",
    getStatus: (data) => (data as DashScopeASRTaskResult).output.task_status,
    getErrorMessage: (data) => {
      const output = (data as DashScopeASRTaskResult).output;
      return (output as unknown as Record<string, unknown>).message as string | undefined;
    },
  });

  const results = collectAsrTranscriptionItems(result.output);

  if (results.length === 0) {
    commandOutput.result(
      { ...result, transcriptions: [] },
      { text: formatOutput({ task_id: taskId, status: result.output.task_status }, "text") },
    );
    return;
  }

  // Collect all transcription data for --out
  const allTransData: Record<string, unknown>[] = [];
  const textParts: string[] = [];

  for (let index = 0; index < results.length; index++) {
    const subResult = results[index]!;
    const isMulti = fileCount > 1;

    if (settings.output === "text" && isMulti) {
      textParts.push(`=== [${index + 1}/${results.length}] ${subResult.file_url ?? ""} ===\n`);
    }

    if (subResult.subtask_status === "FAILED") {
      const errMsg = subResult.message ?? subResult.code ?? "unknown error";
      if (settings.output === "text") {
        textParts.push(`[FAILED] ${subResult.file_url ?? ""} — ${errMsg}\n`);
        if (isMulti) textParts.push("\n");
      }
      continue;
    }

    if (!subResult.transcription_url) {
      if (settings.output === "text" && isMulti) textParts.push("\n");
      continue;
    }

    // Fetch transcription JSON
    const transRes = await httpTransport.fetch(subResult.transcription_url);
    if (!transRes.ok) {
      throw new BailianError(
        `Failed to download transcription: HTTP ${transRes.status}`,
        ExitCode.GENERAL,
      );
    }
    const transData = (await transRes.json()) as Record<string, unknown>;
    allTransData.push(transData);

    if (settings.output === "text") {
      // Extract and output text from transcripts[]
      const transcripts = transData.transcripts as
        | Array<{
            text?: string;
            sentences?: Array<{ text: string; speaker_id?: number }>;
          }>
        | undefined;

      if (transcripts && transcripts.length > 0) {
        for (const transcript of transcripts) {
          if (transcript.sentences && transcript.sentences.length > 0) {
            for (const sentence of transcript.sentences) {
              const speakerTag =
                sentence.speaker_id !== undefined ? ` [Speaker ${sentence.speaker_id}]` : "";
              textParts.push(`${sentence.text}${speakerTag}\n`);
            }
          } else if (transcript.text) {
            textParts.push(transcript.text + "\n");
          }
        }
      } else {
        textParts.push(JSON.stringify(transData) + "\n");
      }

      if (isMulti) textParts.push("\n");
    }
  }

  // Save to --out file
  if (flags.out) {
    const outData = allTransData.length === 1 ? allTransData[0] : allTransData;
    await saveRecognizeJson(flags.out, outData, flags.force === true, settings, ledger);
  }

  if (settings.output === "json" || textParts.length > 0) {
    commandOutput.result(
      { ...result, transcriptions: allTransData },
      { text: textParts.join("").replace(/\n$/, "") },
    );
  }
  if (flags.out) {
    commandOutput.info({
      "en-US": `Full result saved to: ${flags.out}`,
      "zh-CN": `完整结果已保存至：${flags.out}`,
    });
  }
}
