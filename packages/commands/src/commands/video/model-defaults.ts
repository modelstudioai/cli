import {
  BailianError,
  ExitCode,
  hostnameOf,
  stripUndefined,
  workspaceMaaSBaseUrl,
  type Client,
  type LocalizedText,
} from "bailian-cli-core";

export const HAPPYWAN_VIDEO_MODEL = "happywan";
export const LEGACY_VIDEO_MODEL = "wan3.0-video";

type Localize = (text: LocalizedText) => string;

export const VIDEO_DURATION_DESCRIPTION = {
  "en-US": "Video duration in seconds (model API default when omitted)",
  "zh-CN": "视频时长，单位为秒（省略时使用模型 API 的默认值）",
};

export const HAPPYWAN_ENDPOINT_NOTE = {
  "en-US":
    "HappyWan requires a workspace endpoint in the API key's region. The old shared DashScope endpoint does not support it. Pass --base-url, or set BAILIAN_WORKSPACE_ID for Beijing when no base URL is configured.",
  "zh-CN":
    "HappyWan 需要与 API Key 地域一致的业务空间域名，旧版 DashScope 公共域名不支持该模型。请传入 --base-url；北京地域未配置 base URL 时，也可设置 BAILIAN_WORKSPACE_ID。",
};

export const VIDEO_TASK_ENDPOINT_NOTE = {
  "en-US":
    "For HappyWan or Prime async tasks, pass the returned base_url as --base-url and config as --config. Reuse any API key override from the submission.",
  "zh-CN":
    "查询或下载 HappyWan、Prime 异步任务时，将返回的 base_url 传给 --base-url，将 config 传给 --config，并沿用提交时显式指定的 API Key。",
};

export function isHappyWanVideoModel(model: string): boolean {
  return /^(happywan|happywan-prime)$/i.test(model);
}

export function resolveVideoModel(
  configuredModel: string | undefined,
  legacyFlags: string[],
  usesTokenPlan: boolean,
  localize: Localize,
): string {
  if (configuredModel) {
    if (isHappyWanVideoModel(configuredModel) && legacyFlags.length) {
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
    return configuredModel;
  }
  return legacyFlags.length || usesTokenPlan ? LEGACY_VIDEO_MODEL : HAPPYWAN_VIDEO_MODEL;
}

/** Resolve and check HappyWan's endpoint before uploading media or creating a task. */
export function happyWanClient(
  client: Client,
  localize: Localize,
  workspaceId = client.modelWorkspaceId,
): Client {
  const resolved = client.withDefaultBaseUrl(() =>
    workspaceId ? workspaceMaaSBaseUrl(workspaceId) : undefined,
  );
  const hostname = hostnameOf(resolved.baseUrl) ?? "";
  const sharedGateway =
    /^(?:[a-z0-9-]+\.)?(?:pre-)?dashscope(?:-[a-z0-9-]+)?\.aliyuncs\.com$/i.test(hostname);
  if (sharedGateway || resolved.usesTokenPlanEndpoint()) {
    throw new BailianError(
      localize(
        sharedGateway
          ? {
              "en-US": "The old shared DashScope base URL does not support HappyWan.",
              "zh-CN": "旧版 DashScope 公共 base URL 不支持 HappyWan。",
            }
          : {
              "en-US": "The Token Plan base URL does not support HappyWan.",
              "zh-CN": "Token Plan 的 base URL 不支持 HappyWan。",
            },
      ),
      ExitCode.USAGE,
      localize({
        "en-US": `Use the new workspace endpoint for the API key's region via --base-url https://<workspace-id>.<region>.maas.aliyuncs.com, or keep the current endpoint with --model ${LEGACY_VIDEO_MODEL}.`,
        "zh-CN": `请通过 --base-url https://<workspace-id>.<region>.maas.aliyuncs.com 指定与 API Key 地域一致的新业务空间域名，或使用 --model ${LEGACY_VIDEO_MODEL} 继续调用当前域名。`,
      }),
    );
  }
  return resolved;
}

export function videoAsyncResult(taskIds: string[], client?: Client) {
  return stripUndefined({
    ...(taskIds.length === 1 ? { task_id: taskIds[0] } : { task_ids: taskIds }),
    base_url: client?.baseUrl,
    config: client?.modelConfigName,
  });
}
