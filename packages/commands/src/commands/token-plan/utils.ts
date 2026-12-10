import {
  formatCommand,
  REGIONS,
  PRE_INTL_MODEL_STUDIO_HOST,
  buildAcsCanonicalQuery,
  type Client,
  type AcsQueryParams,
  type FlagsDef,
  type LocalizedText,
  type ParsedFlags,
  type Region,
  type Settings,
  BailianError,
  ExitCode,
} from "bailian-cli-core";

export const TOKEN_PLAN_API_VERSION = "2026-02-10";

/** Shared auth notes for Token Plan OpenAPI-domain commands. */
export const TOKEN_PLAN_OPENAPI_AUTH_NOTES: LocalizedText[] = [
  {
    "en-US":
      "Interactive use: prefer `auth login --oauth`. The AK/SK auth label means OpenAPI credentials are needed; OAuth STS counts — you do not have to create a permanent AccessKey. See `auth login --help`.",
    "zh-CN":
      "交互使用优先 `auth login --oauth`。鉴权标成 AK/SK，表示需要 OpenAPI 凭证；OAuth 换来的 STS 即可，不必专门申请长期 AccessKey。详见 `auth login --help`。",
  },
  {
    "en-US":
      "CI with STS: set AccessKey ID, Secret, and Security Token together — BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or the ALIBABA_CLOUD_* equivalents. Keep them valid for the whole job.",
    "zh-CN":
      "CI 使用 STS：AccessKey ID、Secret、Security Token 要成套设置（BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN，或对应的 ALIBABA_CLOUD_*），并保证任务跑完前仍然有效。",
  },
];

export const TOKEN_PLAN_COMMON_QUERY_FLAGS = {
  callerUacAccountId: {
    type: "string",
    valueHint: "<id>",
    description: { "en-US": "Caller UAC account ID", "zh-CN": "调用方 UAC 账号 ID" },
  },
  namespaceId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Product namespace ID (Token Plan default: namespace-1)",
      "zh-CN": "产品 Namespace ID（Token Plan 默认：namespace-1）",
    },
  },
} satisfies FlagsDef;

export const TOKEN_PLAN_WORKSPACE_FLAG = {
  workspaceId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Workspace ID (env: BAILIAN_WORKSPACE_ID, config: workspace_id)",
      "zh-CN": "Workspace ID（环境变量：BAILIAN_WORKSPACE_ID，配置项：workspace_id）",
    },
  },
} satisfies FlagsDef;

type TokenPlanCommonQueryFlags = ParsedFlags<typeof TOKEN_PLAN_COMMON_QUERY_FLAGS>;

const MODEL_STUDIO_HOSTS: Partial<Record<Region, string>> = {
  cn: "modelstudio.cn-beijing.aliyuncs.com",
  intl: "modelstudio.ap-southeast-1.aliyuncs.com",
};

/**
 * Resolve the ModelStudio region from a model-domain base URL.
 * Returns undefined when the host cannot be attributed safely — callers that
 * must not guess (doctor) should skip conclusions instead of defaulting to cn.
 */
export function resolveModelStudioRegion(baseUrl: string): Region | undefined {
  for (const [region, url] of Object.entries(REGIONS) as Array<[Region, string]>) {
    if (baseUrl === url || baseUrl.startsWith(`${url}/`)) return region;
  }
  // OAuth login persists the ModelStudio host as the base URL; pre-release
  // hosts are not REGIONS presets, so recognize known intl / cn hosts explicitly.
  const hostname = URL.canParse(baseUrl) ? new URL(baseUrl).hostname : baseUrl;
  if (
    hostname === "modelstudio.ap-southeast-1.aliyuncs.com" ||
    (PRE_INTL_MODEL_STUDIO_HOST !== undefined && hostname === PRE_INTL_MODEL_STUDIO_HOST) ||
    /\.ap-southeast-1\.(?:pre-)?maas\.aliyuncs\.com$/i.test(hostname) ||
    /^token-plan\.ap-southeast-1\./i.test(hostname)
  ) {
    return "intl";
  }
  if (
    hostname === "modelstudio.cn-beijing.aliyuncs.com" ||
    /\.cn-beijing\.(?:pre-)?maas\.aliyuncs\.com$/i.test(hostname) ||
    /^token-plan\.cn-beijing\./i.test(hostname) ||
    hostname === "dashscope.aliyuncs.com"
  ) {
    return "cn";
  }
  return undefined;
}

function resolveRegion(baseUrl: string): Region {
  return resolveModelStudioRegion(baseUrl) ?? "cn";
}

/** ModelStudio OpenAPI host for the given DashScope base URL preset. */
export function modelStudioHost(baseUrl: string): string {
  const region = resolveRegion(baseUrl);
  return MODEL_STUDIO_HOSTS[region] ?? MODEL_STUDIO_HOSTS.cn!;
}

/** Like {@link modelStudioHost}, but undefined when the site cannot be attributed. */
export function tryModelStudioHost(baseUrl: string): string | undefined {
  const region = resolveModelStudioRegion(baseUrl);
  return region ? MODEL_STUDIO_HOSTS[region] : undefined;
}

export interface TokenPlanApiResponse {
  Success?: boolean;
  Code?: string;
  Message?: string;
}

export type TokenPlanQueryParams = AcsQueryParams;

export function requireWorkspaceId(
  settings: Settings,
  flags: { workspaceId?: string },
  commandPrefix: string,
): string {
  const workspaceId = flags.workspaceId || settings.workspaceId;
  if (!workspaceId) {
    throw new BailianError(
      "Missing workspace ID.\n" +
        `Set via: --workspace-id flag, env: BAILIAN_WORKSPACE_ID, or config: ${formatCommand(commandPrefix, "config set workspace_id <id>")}`,
      ExitCode.USAGE,
    );
  }
  return workspaceId;
}

export function appendCommonQueryParams(
  params: TokenPlanQueryParams,
  flags: TokenPlanCommonQueryFlags,
): void {
  if (flags.callerUacAccountId) params.CallerUacAccountId = flags.callerUacAccountId;
  if (flags.namespaceId) params.NamespaceId = flags.namespaceId;
}

export function prepareTokenPlanRequest(
  client: Client,
  path: string,
  queryParams: TokenPlanQueryParams,
): { host: string; endpoint: string; queryString: string; queryParams: TokenPlanQueryParams } {
  const queryString = buildAcsCanonicalQuery(queryParams);
  const host = client.resolveOpenApiHost(modelStudioHost(client.baseUrl));
  const endpoint = `https://${host}${path}${queryString ? `?${queryString}` : ""}`;
  return { host, endpoint, queryString, queryParams };
}

export async function callTokenPlanApi<T extends TokenPlanApiResponse>(opts: {
  client: Client;
  action: string;
  path: string;
  method: "GET" | "POST";
  queryParams: TokenPlanQueryParams;
}): Promise<T> {
  const { client, action, path, method, queryParams } = opts;
  const host = modelStudioHost(client.baseUrl);
  return client.openApiQueryJson<T>({
    host,
    path,
    action,
    version: TOKEN_PLAN_API_VERSION,
    method,
    queryParams,
  });
}
