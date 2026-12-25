import {
  BailianError,
  ExitCode,
  stripUndefined,
  type Client,
  type Settings,
  type LocalizedText,
} from "bailian-cli-core";

export const HAPPYWAN_VIDEO_MODEL = "happywan";
export const LEGACY_VIDEO_MODEL = "wan3.0-video";

type Localize = (text: LocalizedText) => string;

export const VIDEO_DURATION_DESCRIPTION = {
  "en-US":
    "Video duration in seconds (omit for model API default / HappyWan smart duration; HappyWan: integer -1 or 2–45)",
  "zh-CN":
    "视频时长，单位为秒（省略时使用模型 API 默认值 / HappyWan 智能时长；HappyWan：整数 -1 或 2–45）",
};

/** HappyWan accepts -1 (smart) or an integer second count in [2, 45]. */
export function happyWanDurationError(duration: number | undefined): LocalizedText | undefined {
  if (duration === undefined) return undefined;
  if (!Number.isInteger(duration) || (duration !== -1 && (duration < 2 || duration > 45))) {
    return {
      "en-US": "--duration for HappyWan must be an integer: -1 or 2–45.",
      "zh-CN": "HappyWan 的 --duration 必须是整数：-1 或 2–45。",
    };
  }
  return undefined;
}

/** --image-voice / --video-voice pair by position; extras must fail loudly. */
export function unpairedVoiceError(
  imageCount: number,
  imageVoiceCount: number,
  videoCount: number,
  videoVoiceCount: number,
): LocalizedText | undefined {
  if (imageVoiceCount > imageCount) {
    return {
      "en-US": `--image-voice count (${imageVoiceCount}) cannot exceed --image count (${imageCount}).`,
      "zh-CN": `--image-voice 数量（${imageVoiceCount}）不能超过 --image 数量（${imageCount}）。`,
    };
  }
  if (videoVoiceCount > videoCount) {
    return {
      "en-US": `--video-voice count (${videoVoiceCount}) cannot exceed --ref-video count (${videoCount}).`,
      "zh-CN": `--video-voice 数量（${videoVoiceCount}）不能超过 --ref-video 数量（${videoCount}）。`,
    };
  }
  return undefined;
}

/** Models whose edit API accepts video / reference_image media (not hyphen-inferred). */
const VIDEO_EDIT_MODELS = new Set(["happyhorse-1.0-video-edit", "wan2.7-videoedit"]);

export function isVideoEditModel(model: string): boolean {
  return VIDEO_EDIT_MODELS.has(model.toLowerCase());
}

export const HAPPYWAN_ENDPOINT_NOTE = {
  "en-US":
    "HappyWan uses the selected model base URL. Check the endpoint and model region if the service rejects the request.",
  "zh-CN": "HappyWan 使用当前模型服务地址。若服务端拒绝请求，请核对地址和模型地域。",
};

export const VIDEO_TASK_ENDPOINT_NOTE = {
  "en-US":
    "For HappyWan or Prime async tasks, pass the returned base_url as --base-url and config as --config. Reuse any API key override from the submission.",
  "zh-CN":
    "查询或下载 HappyWan、Prime 异步任务时，将返回的 base_url 传给 --base-url，将 config 传给 --config，并沿用提交时显式指定的 API Key。",
};

/** Standard HappyWan plus regional Prime IDs (e.g. happywan-prime-us). */
export function isHappyWanVideoModel(model: string): boolean {
  return /^happywan(?:-prime(?:-[a-z0-9]+)?)?$/i.test(model);
}

/** Profile / settings default for t2v vs i2v (excludes explicit --model). */
export function videoProfileDefault(
  flags: { image?: string; lastFrame?: string },
  settings: Settings,
): string | undefined {
  return flags.image || flags.lastFrame
    ? settings.defaultImageToVideoModel
    : settings.defaultVideoModel;
}

export function configuredVideoModel(
  flags: { model?: string; image?: string; lastFrame?: string },
  settings: Settings,
) {
  return flags.model || videoProfileDefault(flags, settings);
}

type VideoLegacyOptionFlags = {
  file?: unknown;
  negativePrompt?: unknown;
  promptExtend?: unknown;
  seed?: unknown;
};

/** Treat missing / blank Profile defaults as unset (same as the no-legacy branch). */
function hasConfiguredProfile(profileDefault: string | undefined): profileDefault is string {
  return Boolean(profileDefault?.trim());
}

/**
 * True when a configured Profile default should keep priority over legacy-flag
 * fallback (not unset / blank / HappyWan / auto).
 */
function keepConfiguredProfile(profileDefault: string | undefined): profileDefault is string {
  return (
    hasConfiguredProfile(profileDefault) &&
    !isHappyWanVideoModel(profileDefault) &&
    profileDefault !== "auto"
  );
}

/**
 * Resolve the effective video model.
 * Profile defaults are not treated as an explicit `--model`. Legacy-only flags fall
 * back to wan3.0-video only when the Profile is unset, HappyWan, or `auto` (MCP cannot
 * take those flags); other configured Profile models keep priority.
 */
export function resolveVideoModel(
  explicitModel: string | undefined,
  profileDefault: string | undefined,
  flags: VideoLegacyOptionFlags,
  usesTokenPlan: boolean,
  localize: Localize,
): string {
  const legacyFlags = [
    ...(flags.file ? ["--file"] : []),
    ...(flags.negativePrompt ? ["--negative-prompt"] : []),
    ...(flags.promptExtend != null ? ["--prompt-extend"] : []),
    ...(flags.seed != null ? ["--seed"] : []),
  ];
  if (explicitModel) {
    if (isHappyWanVideoModel(explicitModel) && legacyFlags.length) {
      throw new BailianError(
        localize({
          "en-US": `HappyWan does not support ${legacyFlags.join(", ")}.`,
          "zh-CN": `HappyWan 不支持 ${legacyFlags.join("、")}。`,
        }),
        ExitCode.USAGE,
        localize({
          "en-US": `Use --model ${LEGACY_VIDEO_MODEL} for these options.`,
          "zh-CN": `请使用 --model ${LEGACY_VIDEO_MODEL} 来使用这些参数。`,
        }),
      );
    }
    return explicitModel;
  }
  if (legacyFlags.length) {
    return keepConfiguredProfile(profileDefault) ? profileDefault : LEGACY_VIDEO_MODEL;
  }
  if (hasConfiguredProfile(profileDefault)) {
    return profileDefault;
  }
  return usesTokenPlan ? LEGACY_VIDEO_MODEL : HAPPYWAN_VIDEO_MODEL;
}

export function videoAsyncResult(taskIds: string[], client?: Client) {
  return stripUndefined({
    ...(taskIds.length === 1 ? { task_id: taskIds[0] } : { task_ids: taskIds }),
    base_url: client?.baseUrl,
    config: client?.modelConfigName,
  });
}
