import { httpTransport } from "bailian-cli-core";
/**
 * Direct in-process API call implementations for pipeline steps.
 * Bypasses the CLI command handler layer and calls requestJson/request directly.
 */
import {
  chatPath,
  DEFAULT_IMAGE_MODEL,
  imageParameterError,
  imageOptionsToParameters,
  assertImageInputs,
  type ImageApiRoute,
  resolveImageEditApi,
  resolveImageGenerateApi,
  videoGeneratePath,
  taskPath,
  speechSynthesizePath,
  speechRecognizePath,
  validateQwenAudioModel,
  validateTtsOptions,
  resolveAsrApi,
  buildAsrFlashRequest,
  buildAsrContextMessages,
  buildAsyncAsrLanguageFields,
  collectAsrTranscriptionItems,
  extractAsrFlashText,
  stripUndefined,
  resolveBooleanFlag,
  resolveWatermark,
  type ChatRequest,
  type ChatResponse,
  type DashScopeImageRequest,
  type DashScopeImageSyncResponse,
  type DashScopeAsyncResponse,
  type DashScopeTaskResponse,
  type DashScopeVideoRequest,
  type DashScopeTTSRequest,
  type DashScopeTTSResponse,
  type DashScopeASRRequest,
  type DashScopeASRTaskResult,
  type ChatMessageContent,
  isLocalFile,
} from "bailian-cli-core";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { PipelineError } from "../errors.ts";
import type { PipelineEnv } from "../bl-config.ts";
import type { StepContext } from "../types.ts";
import { resolveImageSize } from "../../utils/image-size.ts";
import { downloadFile } from "../../utils/download.ts";

// --- text/chat ---

export interface TextChatInput {
  message?: string;
  model?: string;
  system?: string;
  "max-tokens"?: number;
  temperature?: number;
  "top-p"?: number;
  "enable-thinking"?: boolean;
  "thinking-budget"?: number;
}

export async function textChat(
  env: PipelineEnv,
  input: TextChatInput,
  ctx: StepContext,
): Promise<ChatResponse> {
  if (!input.message) {
    throw new PipelineError("missing_input", "text/chat requires 'message' input", {
      step: "text/chat",
    });
  }

  const model = input.model || "qwen4-max";
  const messages: Array<{ role: string; content: string }> = [];
  if (input.system) messages.push({ role: "system", content: input.system });
  messages.push({ role: "user", content: input.message });

  const body: ChatRequest = {
    model,
    messages: messages as ChatRequest["messages"],
    max_tokens: input["max-tokens"] ?? 4096,
    stream: false,
  };
  if (input.temperature !== undefined) body.temperature = input.temperature;
  if (input["top-p"] !== undefined) body.top_p = input["top-p"];
  if (input["enable-thinking"]) {
    body.enable_thinking = true;
    if (input["thinking-budget"] !== undefined) {
      body.thinking_budget = input["thinking-budget"];
    }
  }

  const url = chatPath();
  const response = await env.client.requestJson<ChatResponse>({
    path: url,
    method: "POST",
    body,
    timeout: ctx.blRequestTimeoutSeconds,
    signal: ctx.signal,
  });
  return response;
}

// --- vision/describe ---

export interface VisionDescribeInput {
  image?: string | string[];
  video?: string;
  prompt?: string;
  model?: string;
}

export async function visionDescribe(
  env: PipelineEnv,
  input: VisionDescribeInput,
  ctx: StepContext,
): Promise<ChatResponse> {
  const model = input.model || "qwen3-vl-plus";
  const images = Array.isArray(input.image) ? input.image : input.image ? [input.image] : [];
  const hasVideo = !!input.video;
  const defaultPrompt = hasVideo ? "Describe the video." : "Describe the image.";
  const prompt = input.prompt || defaultPrompt;

  const contentArray: ChatMessageContent[] = [];

  // Handle video
  if (input.video) {
    let videoUrl = input.video;
    if (isLocalFile(videoUrl)) {
      videoUrl = await env.client.uploadFile(videoUrl, model, { signal: ctx.signal });
    }
    contentArray.push({ type: "video_url", video_url: { url: videoUrl } });
  }

  // Handle images
  for (const img of images) {
    let imageUrl = img;
    if (isLocalFile(img)) {
      imageUrl = await env.client.uploadFile(img, model, { signal: ctx.signal });
    }
    contentArray.push({ type: "image_url", image_url: { url: imageUrl } });
  }

  contentArray.push({ type: "text", text: prompt });

  const body: ChatRequest = {
    model,
    messages: [{ role: "user", content: contentArray }],
  };

  const url = chatPath();
  return await env.client.requestJson<ChatResponse>({
    path: url,
    method: "POST",
    body,
    signal: ctx.signal,
  });
}

// --- image/generate ---

export interface ImageGenerateInput {
  async?: boolean | string;
  "prompt-extend-mode"?: string;
  "force-rgba"?: boolean | string;
  "enable-thinking"?: boolean | string;
  "response-format"?: string;
  prompt?: string;
  model?: string;
  size?: string;
  n?: number;
  seed?: number;
  "negative-prompt"?: string;
  "prompt-extend"?: boolean | string;
  watermark?: boolean | string;
  "out-dir"?: string;
  "out-prefix"?: string;
}

export interface ImageEditInput extends ImageGenerateInput {
  image?: string | string[];
  "consistent-edit"?: boolean | string;
  function?: string;
}

function pipelineImageRequest(env: PipelineEnv, input: ImageEditInput, image?: string[]) {
  const step = image ? "image/edit" : "image/generate";
  const model = input.model || env.settings.defaultImageModel || DEFAULT_IMAGE_MODEL;
  if (model === "auto") {
    throw new PipelineError(
      "invalid_input",
      "Set an explicit image model for Pipeline. / Pipeline 请指定具体图片模型。",
      { step },
    );
  }
  const submitOnly = resolveBooleanFlag(input.async, false, "async");
  const route = image
    ? resolveImageEditApi(model, submitOnly)
    : resolveImageGenerateApi(model, submitOnly);
  if (submitOnly && route.useSync) {
    throw new PipelineError(
      "invalid_input",
      "This model does not support async here. / 当前模型不支持异步提交。",
      { step },
    );
  }
  const options = {
    image,
    async: submitOnly,
    function: input.function,
    negativePrompt: input["negative-prompt"],
    n: input.n ?? 1,
    seed: input.seed,
    size: resolveImageSize(
      input.size ?? (!image && model === "qwen-image-3.5" ? "1:1" : undefined),
      route.sizeProfile,
    ),
    promptExtend: resolveBooleanFlag(
      input["prompt-extend"],
      route.promptExtendDefault,
      "prompt-extend",
    ),
    consistentEdit: resolveBooleanFlag(input["consistent-edit"], undefined, "consistent-edit"),
    forceRgba: resolveBooleanFlag(input["force-rgba"], undefined, "force-rgba"),
    enableThinking: resolveBooleanFlag(input["enable-thinking"], undefined, "enable-thinking"),
    promptExtendMode: input["prompt-extend-mode"],
    responseFormat: input["response-format"],
  };
  const error = imageParameterError(model, options);
  if (error) {
    throw new PipelineError("invalid_input", `${error["en-US"]} / ${error["zh-CN"]}`, { step });
  }
  if (image) {
    assertImageInputs(image, model, (message) =>
      typeof message === "string" ? message : `${message["en-US"]} / ${message["zh-CN"]}`,
    );
  }
  const parameters = {
    ...imageOptionsToParameters(options),
    size: options.size,
    n: options.n,
    seed: options.seed,
    prompt_extend: options.promptExtend,
    watermark: resolveWatermark(input.watermark, env.settings.watermark),
  };
  return { model, route, parameters, submitOnly };
}

async function submitImage(
  env: PipelineEnv,
  ctx: StepContext,
  input: ImageGenerateInput,
  route: ImageApiRoute,
  body: DashScopeImageRequest,
  submitOnly?: boolean,
) {
  if (route.useSync) {
    const response = await env.client.requestJson<DashScopeImageSyncResponse>({
      path: route.path,
      method: "POST",
      body,
      signal: ctx.signal,
    });
    const urls = response.output.choices
      .flatMap((choice) => choice.message?.content || [])
      .map((item) => item.image)
      .filter(Boolean);
    const saved = await maybeDownloadImages(urls, input["out-dir"], input["out-prefix"]);
    return { urls, request_id: response.request_id, ...(saved ? { saved } : {}) };
  }

  const asyncResp = await env.client.requestJson<DashScopeAsyncResponse>({
    path: route.path,
    method: "POST",
    body,
    async: true,
    signal: ctx.signal,
  });
  const taskId = asyncResp.output.task_id;
  if (submitOnly) return { task_id: taskId, request_id: asyncResp.request_id };
  const result = await pollTask(env, taskId, ctx);
  const urls = Array.isArray(result.urls) ? (result.urls as string[]) : [];
  const saved = await maybeDownloadImages(urls, input["out-dir"], input["out-prefix"]);
  if (saved) result.saved = saved;
  return result;
}

export async function imageGenerate(
  env: PipelineEnv,
  input: ImageGenerateInput,
  ctx: StepContext,
): Promise<unknown> {
  if (!input.prompt) {
    throw new PipelineError("missing_input", "image/generate requires 'prompt' input", {
      step: "image/generate",
    });
  }

  if ("consistent-edit" in input) {
    throw new PipelineError(
      "invalid_input",
      "consistent-edit requires image/edit. / consistent-edit 仅适用于 image/edit。",
      { step: "image/generate" },
    );
  }
  const { model, route, parameters, submitOnly } = pipelineImageRequest(env, input);
  const body: DashScopeImageRequest =
    route.inputStyle === "prompt"
      ? {
          model,
          input: {
            prompt: input.prompt,
            negative_prompt: input["negative-prompt"] || undefined,
          },
          parameters,
        }
      : {
          model,
          input: {
            messages: [{ role: "user", content: [{ text: input.prompt }] }],
          },
          parameters: {
            ...parameters,
            negative_prompt: input["negative-prompt"] || undefined,
          },
        };

  return submitImage(env, ctx, input, route, body, submitOnly);
}

// --- image/edit ---

export async function imageEdit(
  env: PipelineEnv,
  input: ImageEditInput,
  ctx: StepContext,
): Promise<unknown> {
  if (!input.prompt) {
    throw new PipelineError("missing_input", "image/edit requires 'prompt' input", {
      step: "image/edit",
    });
  }

  const images = Array.isArray(input.image) ? input.image : input.image ? [input.image] : [];
  const { model, route, parameters, submitOnly } = pipelineImageRequest(env, input, images);
  const resolvedImages: string[] = [];
  for (const image of images) {
    resolvedImages.push(await env.client.resolveImageInput(image, model, { signal: ctx.signal }));
  }

  let body: DashScopeImageRequest;
  if (route.inputStyle === "function-base-image") {
    const baseImageUrl = resolvedImages[0];
    if (!baseImageUrl) {
      throw new PipelineError(
        "missing_input",
        "image/edit with wanx*-imageedit requires at least one image",
        { step: "image/edit" },
      );
    }
    body = {
      model,
      input: {
        function: input.function || "description_edit",
        prompt: input.prompt,
        base_image_url: baseImageUrl,
      },
      parameters,
    };
  } else if (route.inputStyle === "prompt-images") {
    body = {
      model,
      input: {
        prompt: input.prompt,
        images: resolvedImages,
        negative_prompt: input["negative-prompt"] || undefined,
      },
      parameters,
    };
  } else {
    const content: Array<{ text?: string; image?: string }> = resolvedImages.map((imageUrl) => ({
      image: imageUrl,
    }));
    content.push({ text: input.prompt });
    body = {
      model,
      input: {
        messages: [{ role: "user", content }],
      },
      parameters: {
        ...parameters,
        negative_prompt: input["negative-prompt"] || undefined,
      },
    };
  }

  return submitImage(env, ctx, input, route, body, submitOnly);
}

/**
 * If `outDir` is provided, download each URL to disk under `outDir/`.
 * Naming: single image -> `<prefix>.png`; multiple -> `<prefix>_001.png`, ...
 * Default prefix is `image`.
 */
async function maybeDownloadImages(
  urls: string[],
  outDir: string | undefined,
  outPrefix: string | undefined,
): Promise<string[] | undefined> {
  if (!outDir || urls.length === 0) return undefined;
  await mkdir(outDir, { recursive: true });
  const prefix = outPrefix && outPrefix.length > 0 ? outPrefix : "image";
  const items =
    urls.length === 1
      ? [{ url: urls[0], destPath: join(outDir, `${prefix}.png`) }]
      : urls.map((url, index) => ({
          url,
          destPath: join(outDir, `${prefix}_${String(index + 1).padStart(3, "0")}.png`),
        }));
  const saved: string[] = [];
  for (const { url, destPath } of items) {
    await downloadFile(url, destPath, { quiet: true });
    saved.push(destPath);
  }
  return saved;
}

// --- video/generate (async) ---

export interface VideoGenerateInput {
  prompt?: string;
  model?: string;
  image?: string;
  "negative-prompt"?: string;
  resolution?: string;
  ratio?: string;
  duration?: number;
  "prompt-extend"?: boolean | string;
  watermark?: boolean | string;
  seed?: number;
  "poll-interval"?: number;
}

export async function videoGenerate(
  env: PipelineEnv,
  input: VideoGenerateInput,
  ctx: StepContext,
): Promise<unknown> {
  if (!input.prompt) {
    throw new PipelineError("missing_input", "video/generate requires 'prompt' input", {
      step: "video/generate",
    });
  }

  const model = input.model || "wan3.0-video";

  let resolvedImageUrl: string | undefined;
  if (input.image) {
    if (isLocalFile(input.image)) {
      resolvedImageUrl = await env.client.uploadFile(input.image, model, {
        signal: ctx.signal,
      });
    } else {
      resolvedImageUrl = input.image;
    }
  }

  const body: DashScopeVideoRequest = {
    model,
    input: {
      prompt: input.prompt,
      negative_prompt: input["negative-prompt"] || undefined,
      ...(resolvedImageUrl
        ? { media: [{ type: "first_frame" as const, url: resolvedImageUrl }] }
        : {}),
    },
    parameters: {
      resolution: input.resolution || undefined,
      ratio: input.ratio || undefined,
      duration: input.duration,
      prompt_extend: resolveBooleanFlag(input["prompt-extend"], undefined, "prompt-extend"),
      // Step input overrides Profile; omit → use Profile / CLI default (true).
      watermark: resolveWatermark(input.watermark, env.settings.watermark),
      seed: input.seed,
    },
  };
  stripUndefined(body.parameters as Record<string, unknown>);

  const url = videoGeneratePath();
  const asyncResp = await env.client.requestJson<DashScopeAsyncResponse>({
    path: url,
    method: "POST",
    body,
    async: true,
    signal: ctx.signal,
  });
  const taskId = asyncResp.output.task_id;

  const pollIntervalMs = (input["poll-interval"] ?? 10) * 1000;
  const timeoutMs = (ctx.timeoutSeconds ?? 900) * 1000;

  return await pollTaskWithOptions(env, taskId, pollIntervalMs, timeoutMs, ctx);
}

// --- speech/synthesize ---

export interface SpeechSynthesizeInput {
  text?: string;
  "text-file"?: string;
  model?: string;
  voice?: string;
  duration?: number;
  "speaker-timbre"?: string;
  "speaker-prosody"?: string;
  "speech-mode"?: DashScopeTTSRequest["input"]["speech_mode"];
  format?: string;
  "sample-rate"?: number;
  volume?: number;
  rate?: number;
  pitch?: number;
  seed?: number;
  language?: string;
  instruction?: string;
  "enable-ssml"?: boolean;
  out?: string;
}

export async function speechSynthesize(
  env: PipelineEnv,
  input: SpeechSynthesizeInput,
  ctx: StepContext,
): Promise<unknown> {
  let text = input.text;
  if (!text && input["text-file"]) {
    const { readFileSync } = await import("node:fs");
    text = readFileSync(input["text-file"], "utf-8").trim();
  }
  if (!text) {
    throw new PipelineError("missing_input", "speech/synthesize requires 'text' input", {
      step: "speech/synthesize",
    });
  }

  const model = input.model || "qwen-audio-3.1-tts-flash";

  const body: DashScopeTTSRequest = {
    model,
    input: {
      text,
      voice: input.voice,
      duration: input.duration,
      speaker_timbre: input["speaker-timbre"],
      speaker_prosody: input["speaker-prosody"],
      speech_mode: input["speech-mode"],
      format: input.format as DashScopeTTSRequest["input"]["format"],
      sample_rate: input["sample-rate"],
      volume: input.volume,
      rate: input.rate,
      pitch: input.pitch,
      seed: input.seed,
      language_hints: input.language ? [input.language] : undefined,
      instruction: input.instruction,
      enable_ssml: input["enable-ssml"],
    },
  };
  stripUndefined(body.input as Record<string, unknown>);

  const issue = validateQwenAudioModel(model, "tts", env.client) ?? validateTtsOptions(body);
  if (issue)
    throw new PipelineError("invalid_input", issue["en-US"], { step: "speech/synthesize" });
  const url = speechSynthesizePath();
  const response = await env.client.requestJson<DashScopeTTSResponse>({
    path: url,
    method: "POST",
    body,
    signal: ctx.signal,
  });

  return {
    audio_url: response.output.audio.url,
    url_expires_at: response.output.audio.expires_at,
    model,
    voice: input.voice,
    request_id: response.request_id,
  };
}

// --- speech/recognize ---

export interface SpeechRecognizeInput {
  url?: string | string[];
  model?: string;
  language?: string;
  diarization?: boolean;
  "acoustic-scene"?: "near_field" | "far_field";
  "keep-dialect"?: boolean;
  async?: boolean;
  "speaker-count"?: number;
  "vocabulary-id"?: string;
  /** Instant hot words (already structured; no JSON string parse needed). */
  vocabulary?: Record<string, number>;
  /** Context enhancement plain text. */
  context?: string;
  "channel-id"?: number;
  "poll-interval"?: number;
}

export async function speechRecognize(
  env: PipelineEnv,
  input: SpeechRecognizeInput,
  ctx: StepContext,
): Promise<unknown> {
  const rawUrls = Array.isArray(input.url) ? input.url : input.url ? [input.url] : [];
  if (rawUrls.length === 0) {
    throw new PipelineError("missing_input", "speech/recognize requires 'url' input", {
      step: "speech/recognize",
    });
  }

  const model = input.model || "fun-asr";
  const route = resolveAsrApi(model);
  if (route.kind === "unsupported") {
    throw new PipelineError(
      "invalid_input",
      route.unsupportedReason ?? `Unsupported ASR model: ${model}`,
      {
        step: "speech/recognize",
      },
    );
  }

  const isV4 = route.flashFamily === "qwen-audio-4";
  const issue = validateQwenAudioModel(model, "asr", env.client);
  if (issue) throw new PipelineError("invalid_input", issue["en-US"], { step: "speech/recognize" });
  if (isV4) {
    if (
      input["acoustic-scene"] !== undefined &&
      !["near_field", "far_field"].includes(input["acoustic-scene"])
    ) {
      throw new PipelineError("invalid_input", "acoustic-scene must be near_field or far_field", {
        step: "speech/recognize",
      });
    }
  } else if (input["acoustic-scene"] !== undefined || input["keep-dialect"]) {
    throw new PipelineError(
      "invalid_input",
      "acoustic-scene and keep-dialect require qwen-audio-4-asr",
      { step: "speech/recognize" },
    );
  }
  if (route.kind === "sync-flash") {
    if (rawUrls.length !== 1) {
      throw new PipelineError(
        "invalid_input",
        `Model "${model}" accepts exactly one url (got ${rawUrls.length})`,
        { step: "speech/recognize" },
      );
    }
    const unsupportedFlags: string[] = [];
    if (input.diarization && !isV4) unsupportedFlags.push("diarization");
    if (isV4 && input.async) unsupportedFlags.push("async");
    if (isV4 && input["poll-interval"] !== undefined) unsupportedFlags.push("poll-interval");
    if (input["speaker-count"] !== undefined) unsupportedFlags.push("speaker-count");
    // qwen3 sync Flash has no place for vocabulary_id / vocabulary / context in its body shape
    if (route.flashFamily === "qwen3") {
      if (input["vocabulary-id"] !== undefined) unsupportedFlags.push("vocabulary-id");
      if (input.vocabulary !== undefined) unsupportedFlags.push("vocabulary");
      if (input.context !== undefined) unsupportedFlags.push("context");
    }
    if (input["channel-id"] !== undefined) unsupportedFlags.push("channel-id");
    if (unsupportedFlags.length > 0) {
      throw new PipelineError(
        "invalid_input",
        `Model "${model}" uses synchronous ASR and does not support: ${unsupportedFlags.join(", ")}`,
        { step: "speech/recognize" },
      );
    }
  }
  if (
    route.kind === "async-filetrans" &&
    route.asyncInputStyle === "file_url" &&
    rawUrls.length !== 1
  ) {
    throw new PipelineError(
      "invalid_input",
      `Model "${model}" accepts exactly one url (got ${rawUrls.length})`,
      { step: "speech/recognize" },
    );
  }

  // Resolve local files to upload URLs
  const fileUrls: string[] = [];
  for (const audioUrl of rawUrls) {
    if (isLocalFile(audioUrl)) {
      fileUrls.push(
        await env.client.uploadFile(audioUrl, model, {
          signal: ctx.signal,
        }),
      );
    } else {
      fileUrls.push(audioUrl);
    }
  }

  if (route.kind === "sync-flash") {
    const flashFamily = route.flashFamily!;
    const body = buildAsrFlashRequest({
      model,
      audioUrl: fileUrls[0]!,
      audioSource: rawUrls[0],
      diarization: input.diarization,
      acousticScene: input["acoustic-scene"],
      keepDialect: input["keep-dialect"],
      language: input.language,
      vocabularyId: input["vocabulary-id"],
      vocabulary: input.vocabulary,
      context: input.context,
      flashFamily,
    });
    const response = await env.client.requestJson<Record<string, unknown>>({
      path: route.path,
      method: "POST",
      headers: { "X-DashScope-SSE": "disable" },
      body,
      signal: ctx.signal,
    });
    return {
      text: extractAsrFlashText(response, flashFamily),
      model,
      mode: "sync",
      raw: response,
    };
  }

  const languageFields = buildAsyncAsrLanguageFields(
    route.asyncLanguageStyle ?? "language_hints",
    input.language,
  );
  const body: DashScopeASRRequest = {
    model,
    input: {
      ...(route.asyncInputStyle === "file_url"
        ? { file_url: fileUrls[0]! }
        : { file_urls: fileUrls }),
      ...(input.context ? { context: buildAsrContextMessages(input.context) } : {}),
    },
    parameters: {
      channel_id: input["channel-id"] !== undefined ? [input["channel-id"]] : undefined,
      ...languageFields,
      diarization_enabled: input.diarization,
      speaker_count: input["speaker-count"],
      vocabulary_id: input["vocabulary-id"],
      vocabulary: input.vocabulary,
    },
  };
  stripUndefined(body.parameters as Record<string, unknown>);

  const asyncResp = await env.client.requestJson<DashScopeAsyncResponse>({
    path: speechRecognizePath(),
    method: "POST",
    body,
    async: true,
    signal: ctx.signal,
  });
  const taskId = asyncResp.output.task_id;

  const pollIntervalMs = (input["poll-interval"] ?? 2) * 1000;
  const timeoutMs = (ctx.timeoutSeconds ?? 300) * 1000;

  // ASR polling reads original output, avoids generic flatten (avoids transcription_url polluting media urls)
  const asrTask = await pollAsrTaskWithOptions(env, taskId, pollIntervalMs, timeoutMs, ctx);
  const transcriptionItems = collectAsrTranscriptionItems(asrTask.output);

  const base: Record<string, unknown> = {
    task_id: asrTask.output.task_id,
    task_status: asrTask.output.task_status,
    request_id: asrTask.request_id,
    mode: "async",
    model,
  };
  if (asrTask.output.results) base.results = asrTask.output.results;
  if (asrTask.output.result) {
    base.result = asrTask.output.result;
    if (typeof asrTask.output.result.transcription_url === "string") {
      base.transcription_url = asrTask.output.result.transcription_url;
    }
  }
  if (asrTask.output.task_metrics) base.task_metrics = asrTask.output.task_metrics;
  if (asrTask.usage) base.usage = asrTask.usage;

  if (transcriptionItems.length === 0) {
    return base;
  }

  const texts: string[] = [];
  const transcripts: Record<string, unknown>[] = [];
  for (const item of transcriptionItems) {
    if (!item.transcription_url) continue;
    const transRes = await httpTransport.fetch(item.transcription_url, { signal: ctx.signal });
    if (!transRes.ok) {
      throw new PipelineError(
        "async_task_failed",
        `Failed to download transcription: HTTP ${transRes.status}`,
        { step: "speech/recognize", details: { taskId, url: item.transcription_url } },
      );
    }
    const transData = (await transRes.json()) as Record<string, unknown>;
    transcripts.push(transData);
    const transcriptList = transData.transcripts as
      | Array<{ text?: string; sentences?: Array<{ text?: string }> }>
      | undefined;
    if (!transcriptList?.length) continue;
    for (const transcript of transcriptList) {
      if (transcript.sentences?.length) {
        for (const sentence of transcript.sentences) {
          if (sentence.text) texts.push(sentence.text);
        }
      } else if (transcript.text) {
        texts.push(transcript.text);
      }
    }
  }

  return {
    ...base,
    text: texts.join("\n"),
    transcripts,
  };
}

// --- Shared: task polling ---

/**
 * Flatten DashScopeTaskResponse into a top-level object for artifact extraction.
 * The CLI `--output json` used to emit output fields at the top level;
 * we replicate that shape so artifactsFromBlData works correctly.
 */
function flattenTaskResponse(resp: DashScopeTaskResponse): Record<string, unknown> {
  const { output, request_id, usage } = resp;
  const flat: Record<string, unknown> = {
    task_id: output.task_id,
    task_status: output.task_status,
    request_id,
  };
  if (output.video_url) flat.video_url = output.video_url;
  if (output.choices) {
    const urls = output.choices
      .flatMap((c) => c.message?.content || [])
      .map((item) => item.image)
      .filter(Boolean);
    if (urls.length > 0) flat.urls = urls;
  }
  if (output.results) {
    const urls = output.results.map((item) => item.url).filter(Boolean);
    if (urls.length > 0 && !flat.urls) flat.urls = urls;
  }
  if (output.task_metrics) flat.task_metrics = output.task_metrics;
  if (usage) flat.usage = usage;
  return flat;
}

async function pollTask(
  env: PipelineEnv,
  taskId: string,
  ctx?: StepContext,
): Promise<Record<string, unknown>> {
  const pollIntervalMs = 3000;
  const timeoutMs = env.settings.timeout * 1000;
  return await pollTaskWithOptions(env, taskId, pollIntervalMs, timeoutMs, ctx);
}

async function pollUntilSucceeded(
  env: PipelineEnv,
  taskId: string,
  pollIntervalMs: number,
  timeoutMs: number,
  ctx?: StepContext,
): Promise<DashScopeTaskResponse> {
  const started = Date.now();
  let attempt = 0;

  while (true) {
    if (ctx?.signal?.aborted) {
      throw new PipelineError("aborted", "Task polling was aborted", {
        details: { taskId },
      });
    }

    await delay(pollIntervalMs, ctx?.signal);
    attempt++;

    const url = taskPath(taskId);
    const result = await env.client.requestJson<DashScopeTaskResponse>({
      path: url,
      method: "GET",
      signal: ctx?.signal,
    });
    const status = result.output.task_status;

    if (status === "SUCCEEDED") {
      return result;
    }

    if (status === "FAILED") {
      const msg = result.output.message || result.output.code || "Task failed";
      throw new PipelineError("async_task_failed", msg, {
        details: { taskId, data: result },
      });
    }

    const elapsedMs = Date.now() - started;
    await ctx?.emitEvent?.({
      type: "step.polling",
      timestamp: new Date().toISOString(),
      status: "running",
      taskId,
      taskStatus: status,
      elapsedMs,
      pollAttempt: attempt,
    });

    if (elapsedMs > timeoutMs) {
      throw new PipelineError(
        "async_poll_timeout",
        `Task ${taskId} timed out after ${Math.round(timeoutMs / 1000)}s`,
        { details: { taskId, timeoutMs, pollAttempts: attempt } },
      );
    }
  }
}

async function pollTaskWithOptions(
  env: PipelineEnv,
  taskId: string,
  pollIntervalMs: number,
  timeoutMs: number,
  ctx?: StepContext,
): Promise<Record<string, unknown>> {
  return flattenTaskResponse(await pollUntilSucceeded(env, taskId, pollIntervalMs, timeoutMs, ctx));
}

/** ASR task polling: preserve original output (includes results[] / result.transcription_url). */
async function pollAsrTaskWithOptions(
  env: PipelineEnv,
  taskId: string,
  pollIntervalMs: number,
  timeoutMs: number,
  ctx?: StepContext,
): Promise<DashScopeASRTaskResult> {
  return (await pollUntilSucceeded(
    env,
    taskId,
    pollIntervalMs,
    timeoutMs,
    ctx,
  )) as DashScopeASRTaskResult;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const abort = () => {
      cleanup();
      reject(new PipelineError("aborted", "Poll delay was aborted"));
    };
    const cleanup = () => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
    };
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}
