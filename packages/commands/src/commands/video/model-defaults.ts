import {
  BailianError,
  ExitCode,
  hostnameOf,
  stripUndefined,
  workspaceMaaSBaseUrl,
  type Client,
  type DashScopeTaskResponse,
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
    "HappyWan requires a workspace endpoint in the API key's region (Token Plan allows standard happywan). The old shared DashScope endpoint does not support it. Pass --base-url, or set BAILIAN_WORKSPACE_ID for Beijing when no base URL is configured.",
  "zh-CN":
    "HappyWan 需要与 API Key 地域一致的业务空间域名（Token Plan 支持标准版 happywan）。旧版 DashScope 公共域名不支持该模型。请传入 --base-url；北京地域未配置 base URL 时，也可设置 BAILIAN_WORKSPACE_ID。",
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

export function isHappyWanPrimeModel(model: string): boolean {
  return /^happywan-prime(?:-[a-z0-9]+)?$/i.test(model);
}

/** Regional HappyWan IDs that must run on a fixed MaaS cloud region. */
const HAPPYWAN_MODEL_REGIONS: Readonly<Record<string, string>> = {
  "happywan-prime-us": "us-east-1",
};

/** Required `*.{region}.maas.aliyuncs.com` region for a HappyWan model, if any. */
export function requiredHappyWanRegion(model: string): string | undefined {
  return HAPPYWAN_MODEL_REGIONS[model.toLowerCase()];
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

/** Resolve and check HappyWan's endpoint before uploading media or creating a task. */
export function happyWanClient(
  client: Client,
  localize: Localize,
  options: { model: string; workspaceId?: string },
): Client {
  const workspaceId = options.workspaceId ?? client.modelWorkspaceId;
  const resolved = client.withDefaultBaseUrl(() =>
    workspaceId ? workspaceMaaSBaseUrl(workspaceId) : undefined,
  );
  const hostname = hostnameOf(resolved.baseUrl) ?? "";
  const sharedGateway =
    /^(?:[a-z0-9-]+\.)?(?:pre-)?dashscope(?:-[a-z0-9-]+)?\.aliyuncs\.com$/i.test(hostname);
  // Token Plan supports standard happywan; keep blocking shared DashScope and Prime.
  if (sharedGateway) {
    throw new BailianError(
      localize({
        "en-US": "The old shared DashScope base URL does not support HappyWan.",
        "zh-CN": "旧版 DashScope 公共 base URL 不支持 HappyWan。",
      }),
      ExitCode.USAGE,
      localize({
        "en-US": `Use the new workspace endpoint for the API key's region via --base-url https://<workspace-id>.<region>.maas.aliyuncs.com, or keep the current endpoint with --model ${LEGACY_VIDEO_MODEL}.`,
        "zh-CN": `请通过 --base-url https://<workspace-id>.<region>.maas.aliyuncs.com 指定与 API Key 地域一致的新业务空间域名，或使用 --model ${LEGACY_VIDEO_MODEL} 继续调用当前域名。`,
      }),
    );
  }
  if (resolved.usesTokenPlanEndpoint() && isHappyWanPrimeModel(options.model)) {
    throw new BailianError(
      localize({
        "en-US": "The Token Plan base URL does not support HappyWan Prime.",
        "zh-CN": "Token Plan 的 base URL 不支持 HappyWan Prime。",
      }),
      ExitCode.USAGE,
      localize({
        "en-US": `Use --model ${HAPPYWAN_VIDEO_MODEL} on Token Plan, or a workspace endpoint via --base-url for Prime models.`,
        "zh-CN": `Token Plan 请使用 --model ${HAPPYWAN_VIDEO_MODEL}；Prime 型号请通过 --base-url 使用业务空间域名。`,
      }),
    );
  }
  const requiredRegion = requiredHappyWanRegion(options.model);
  if (requiredRegion) {
    const maasMatch = /^[^.]+\.([a-z0-9-]+)\.(?:pre-)?maas\.aliyuncs\.com$/i.exec(hostname);
    const cloudRegion = maasMatch?.[1]?.toLowerCase();
    // Only gate known workspace MaaS hosts; custom proxies stay user-owned.
    if (cloudRegion && cloudRegion !== requiredRegion) {
      throw new BailianError(
        localize({
          "en-US": `Model ${options.model} requires the ${requiredRegion} workspace endpoint.`,
          "zh-CN": `模型 ${options.model} 需要 ${requiredRegion} 业务空间域名。`,
        }),
        ExitCode.USAGE,
        localize({
          "en-US": `Pass --base-url https://<workspace-id>.${requiredRegion}.maas.aliyuncs.com. BAILIAN_WORKSPACE_ID alone defaults to cn-beijing and cannot select this region.`,
          "zh-CN": `请传入 --base-url https://<workspace-id>.${requiredRegion}.maas.aliyuncs.com。仅设置 BAILIAN_WORKSPACE_ID 时默认解析为 cn-beijing，无法选择该地域。`,
        }),
      );
    }
  }
  return resolved;
}

/** Top-level video fields with output_video_url before video_url. */
export function orderedVideoFields(
  output: DashScopeTaskResponse["output"],
): Array<string | undefined> {
  return [output.output_video_url, output.video_url];
}

/** All distinct video URLs on a task snapshot, with output_video_url first (O7). */
export function taskVideoUrls(output: DashScopeTaskResponse["output"]): string[] {
  const urls = [
    ...orderedVideoFields(output),
    ...(output.results ?? []).map((result) => result.url),
  ].filter((url): url is string => typeof url === "string" && url.length > 0);
  return [...new Set(urls)];
}

export function videoAsyncResult(taskIds: string[], client?: Client) {
  return stripUndefined({
    ...(taskIds.length === 1 ? { task_id: taskIds[0] } : { task_ids: taskIds }),
    base_url: client?.baseUrl,
    config: client?.modelConfigName,
  });
}
