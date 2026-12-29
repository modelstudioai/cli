import {
  BailianError,
  ExitCode,
  getApiKeyLoginKind,
  getModelProfilePreset,
  isApiKeyCapability,
  KNOWN_MODEL_BASE_URLS,
  normalizeModelBaseUrl,
  parseBooleanValue,
  SUPPORTED_LANGUAGES,
  type ConfigFile,
} from "bailian-cli-core";
import { HAPPYWAN_VIDEO_MODEL } from "../video/model-defaults.ts";

export function visibleConfig({
  _telemetry_account: _account,
  _telemetry_openapi: _openapiAccount,
  _console_token_signer: _consoleSigner,
  _rejected_console_tokens: _rejectedConsoleTokens,
  _auth_exchange_cooldowns: _authExchangeCooldowns,
  _model_key_origin: _keyOrigin,
  ...file
}: ConfigFile): Omit<
  ConfigFile,
  | "_telemetry_account"
  | "_telemetry_openapi"
  | "_console_token_signer"
  | "_rejected_console_tokens"
  | "_auth_exchange_cooldowns"
  | "_model_key_origin"
> {
  return file;
}

/** Config keys that `config set` / `config ui` accept for read/write. */
export const VALID_KEYS = [
  "language",
  "base_url",
  "output",
  "output_dir",
  "timeout",
  "watermark",
  "api_key",
  "access_token",
  "access_key_id",
  "access_key_secret",
  "security_token",
  "default_text_model",
  "default_video_model",
  "default_image_to_video_model",
  "default_reference_to_video_model",
  "default_image_model",
  "default_speech_model",
  "default_speech_recognition_model",
  "default_omni_model",
  "api_key_capabilities",
  "workspace_id",
  "skill_fanout",
] as const;

// Keys whose values are secrets. `config set` / `config show` mask these; the
// web UI renders them as password fields (values are still sent in cleartext
// over the token-gated localhost socket).
export const SECRET_KEYS = new Set<string>([
  "api_key",
  "access_token",
  "access_key_id",
  "access_key_secret",
  "security_token",
]);

// The web UI edits the full ConfigFile, so it exposes these extra keys on top
// of VALID_KEYS (which `config set` keeps as its narrower, documented surface).
// This lets `config ui` surface and edit every field that lives in config.json
// rather than silently hiding console/telemetry settings.
export const UI_EXTRA_KEYS = [
  "console_site",
  "console_region",
  "console_switch_agent",
  "telemetry",
] as const;

export const UI_VALID_KEYS = [...VALID_KEYS, ...UI_EXTRA_KEYS] as const;

// Keys the UI renders as a fixed-choice dropdown instead of a free-text input.
export const UI_ENUM_KEYS: Record<string, string[]> = {
  language: [...SUPPORTED_LANGUAGES],
  output: ["text", "json"],
  console_site: ["domestic", "international"],
};

// Keys the UI renders as a true/false dropdown and stores as a boolean.
export const UI_BOOLEAN_KEYS = new Set<string>(["telemetry", "watermark", "skill_fanout"]);

// Default model each `default_*_model` key falls back to when left unset. These
// mirror the inline `|| "<model>"` fallbacks in the generation commands
// (text/chat, image/generate, video/generate, speech/synthesize,
// speech/recognize, omni/chat) and
// are surfaced as input placeholders so users can see the effective default
// without persisting a value that would pin the model.
export const UI_MODEL_DEFAULTS: Record<string, string> = {
  default_text_model: "qwen4-max",
  default_image_model: "qwen-image-3.0",
  default_video_model: HAPPYWAN_VIDEO_MODEL,
  default_image_to_video_model: HAPPYWAN_VIDEO_MODEL,
  default_reference_to_video_model: HAPPYWAN_VIDEO_MODEL,
  default_speech_model: "qwen-audio-3.1-tts-flash",
  default_speech_recognition_model: "fun-asr",
  default_omni_model: "qwen3.8-omni-flash",
};

/** One selectable model plus a short note on where the CLI uses it. */
export interface ModelOption {
  id: string;
  role: string;
}

// A per-category catalog of the model names the `bl` pipeline actually
// references (packages/runtime/src/pipeline/steps/bl-api.ts, plus the advisor
// and agent-writer helpers). The UI groups these under each `default_*_model`
// field as click-to-fill suggestions; the first entry is the fallback default.
// Only names present in the codebase are listed here — no invented models.
export const UI_MODEL_CATALOG: Record<string, ModelOption[]> = {
  default_text_model: [
    { id: "qwen4-max", role: "text/chat default" },
    { id: "qwen3.8-max", role: "text/chat · previous default" },
    { id: "qwen3-coder-plus", role: "coding-oriented (agent config)" },
    { id: "qwen-flash", role: "fast · advisor ranking" },
    { id: "qwen3.6-flash", role: "fast · advisor intent" },
  ],
  default_image_model: [
    { id: "qwen-image-3.0", role: "image/generate default · sync" },
    { id: "qwen-image-2.0", role: "image/generate · sync" },
    { id: "qwen-image-max", role: "image/generate · sync" },
    { id: "qwen-image-edit-2.0", role: "image/edit · sync" },
    { id: "wanx2.x", role: "image/generate · async series" },
  ],
  default_video_model: [
    { id: HAPPYWAN_VIDEO_MODEL, role: "video/generate default · text-to-video" },
    { id: "wan3.0-video", role: "video/generate · t2v / i2v / r2v" },
    { id: "happyhorse-1.1-t2v", role: "video/generate · text-to-video" },
  ],
  default_image_to_video_model: [
    { id: HAPPYWAN_VIDEO_MODEL, role: "video/generate default · image-to-video" },
    { id: "wan3.0-video", role: "video/generate · image-to-video" },
    { id: "happyhorse-1.1-i2v", role: "video/generate · image-to-video" },
  ],
  default_reference_to_video_model: [
    { id: HAPPYWAN_VIDEO_MODEL, role: "video/ref default · reference-to-video" },
    { id: "wan3.0-video", role: "video/ref · reference-to-video" },
    { id: "happyhorse-1.1-r2v", role: "video/ref · reference-to-video" },
  ],
  default_speech_model: [
    { id: "qwen-audio-3.1-tts-flash", role: "speech/synthesize (TTS) default · not Token Plan" },
    { id: "qwen-audio-3.1-tts-plus", role: "speech/synthesize (TTS) · not Token Plan" },
    { id: "cosyvoice-v3-flash", role: "speech/synthesize (TTS) · not Token Plan" },
    { id: "qwen-audio-3.0-tts-plus", role: "Token Plan speech/synthesize (TTS) only" },
  ],
  default_speech_recognition_model: [
    { id: "fun-asr", role: "speech/recognize (ASR) default" },
    { id: "qwen-audio-3.0-asr-flash", role: "Token Plan speech/recognize (ASR)" },
  ],
  default_omni_model: [
    { id: "qwen3.8-omni-flash", role: "omni/chat default · --text-only" },
    { id: "qwen3.5-omni-plus", role: "omni/chat · audio output path (without --text-only)" },
    { id: "qwen3-vl-plus", role: "vision/describe · multimodal input" },
  ],
};

// Allow hyphen-style keys (e.g. default-text-model → default_text_model).
export const KEY_ALIASES: Record<string, string> = {
  "base-url": "base_url",
  "output-dir": "output_dir",
  "api-key": "api_key",
  "access-token": "access_token",
  "access-key-id": "access_key_id",
  "access-key-secret": "access_key_secret",
  "security-token": "security_token",
  "default-text-model": "default_text_model",
  "default-video-model": "default_video_model",
  "default-image-to-video-model": "default_image_to_video_model",
  "default-reference-to-video-model": "default_reference_to_video_model",
  "default-image-model": "default_image_model",
  "default-speech-model": "default_speech_model",
  "default-speech-recognition-model": "default_speech_recognition_model",
  "default-omni-model": "default_omni_model",
  "api-key-capabilities": "api_key_capabilities",
  "workspace-id": "workspace_id",
  "skill-fanout": "skill_fanout",
};

/** Resolve a hyphen alias to its underscore config key. */
export function resolveKey(key: string): string {
  return KEY_ALIASES[key] || key;
}

/** Only a known Token Plan origin can be reused when rotating a subscription key. */
export function configKeyBaseUrl(apiKey: string, baseUrl?: string, savedUrl?: string): string {
  if (!apiKey.trim())
    throw new BailianError("API Key cannot be empty. / API Key 不能为空。", ExitCode.USAGE);
  if (baseUrl !== undefined) return normalizeModelBaseUrl(baseUrl);
  if (getApiKeyLoginKind(apiKey) === "token-plan") {
    if (savedUrl && KNOWN_MODEL_BASE_URLS["token-plan"].includes(savedUrl)) return savedUrl;
    const preset = getModelProfilePreset("token-plan");
    if (preset) return preset.baseUrl;
  }
  throw new BailianError(
    "Provide a Base URL with the new API Key (--base-url). / 设置普通 API Key 时请同时提供 Base URL（--base-url）。",
    ExitCode.USAGE,
  );
}

/**
 * Validate a single config entry and coerce its value to the stored type.
 * Throws BailianError(USAGE) for unknown keys or invalid values.
 */
export function validateAndCoerce(
  key: string,
  value: string,
): string | number | boolean | string[] {
  const resolvedKey = resolveKey(key);

  if (!(VALID_KEYS as readonly string[]).includes(resolvedKey)) {
    throw new BailianError(
      `Invalid config key "${key}". Valid keys: ${VALID_KEYS.join(", ")}`,
      ExitCode.USAGE,
    );
  }

  if (resolvedKey === "language" && !(SUPPORTED_LANGUAGES as readonly string[]).includes(value)) {
    throw new BailianError(
      `Invalid language "${value}". Valid values: ${SUPPORTED_LANGUAGES.join(", ")}`,
      ExitCode.USAGE,
    );
  }

  if (resolvedKey === "output" && !["text", "json"].includes(value)) {
    throw new BailianError(
      `Invalid output format "${value}". Valid values: text, json`,
      ExitCode.USAGE,
    );
  }

  if (resolvedKey === "timeout") {
    const num = Number(value);
    if (isNaN(num) || num <= 0) {
      throw new BailianError(
        `Invalid timeout "${value}". Must be a positive number.`,
        ExitCode.USAGE,
      );
    }
    return num;
  }

  if (resolvedKey === "base_url") return normalizeModelBaseUrl(value);

  if (resolvedKey === "watermark") return parseBooleanValue(value, "watermark");
  if (resolvedKey === "skill_fanout") return parseBooleanValue(value, "skill_fanout");

  if (resolvedKey === "api_key_capabilities") {
    let rawCapabilities: unknown;
    if (value.trim().startsWith("[")) {
      try {
        rawCapabilities = JSON.parse(value) as unknown;
      } catch {
        throw new BailianError(
          `Invalid API Key capability list "${value}". Use comma-separated values or a JSON array.`,
          ExitCode.USAGE,
        );
      }
    } else {
      rawCapabilities = value.split(",").map((capability) => capability.trim());
    }

    if (!Array.isArray(rawCapabilities)) {
      throw new BailianError("Invalid API Key capability list. Expected an array.", ExitCode.USAGE);
    }
    const capabilities: string[] = [];
    for (const rawCapability of rawCapabilities) {
      if (typeof rawCapability !== "string" || !isApiKeyCapability(rawCapability.trim())) {
        throw new BailianError(
          `Invalid API Key capability "${String(rawCapability)}".`,
          ExitCode.USAGE,
          "Use lowercase alphanumeric segments separated by '.' or '-'.",
        );
      }
      const capability = rawCapability.trim();
      if (!capabilities.includes(capability)) capabilities.push(capability);
    }
    return capabilities;
  }

  return value;
}

/**
 * Validate/coerce a value for the wider set of keys the web UI can edit
 * (UI_VALID_KEYS). Standard keys delegate to `validateAndCoerce`; the UI-only
 * extras (console_*, telemetry) are validated here. Booleans are returned as
 * real booleans so they persist correctly in config.json.
 */
export function validateAndCoerceUi(
  key: string,
  value: string,
): string | number | boolean | string[] {
  const resolvedKey = resolveKey(key);

  if ((VALID_KEYS as readonly string[]).includes(resolvedKey)) {
    return validateAndCoerce(key, value);
  }

  if (resolvedKey === "console_site") {
    if (!["domestic", "international"].includes(value)) {
      throw new BailianError(
        `Invalid console_site "${value}". Valid values: domestic, international`,
        ExitCode.USAGE,
      );
    }
    return value;
  }

  if (resolvedKey === "console_region") return value;

  if (resolvedKey === "console_switch_agent") {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) {
      throw new BailianError(
        `Invalid console_switch_agent "${value}". Must be a positive number.`,
        ExitCode.USAGE,
      );
    }
    return num;
  }

  if (resolvedKey === "telemetry") {
    if (value !== "true" && value !== "false") {
      throw new BailianError(
        `Invalid telemetry "${value}". Valid values: true, false`,
        ExitCode.USAGE,
      );
    }
    return value === "true";
  }

  throw new BailianError(
    `Invalid config key "${key}". Valid keys: ${UI_VALID_KEYS.join(", ")}`,
    ExitCode.USAGE,
  );
}
