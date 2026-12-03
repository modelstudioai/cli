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
      "For first interactive use, prefer `auth login --oauth`. The AK/SK authentication label means OpenAPI signing credentials are required; it does not require creating a long-lived AccessKey. See `auth login --help` Notes.",
    "zh-CN":
      "首次交互式使用优先 `auth login --oauth`。鉴权标签 AK/SK 表示需要可用于 OpenAPI 签名的凭证，并不要求必须创建长期 AccessKey。详见 `auth login --help` 的说明。",
  },
  {
    "en-US":
      "For unattended CI with temporary STS, supply AccessKey ID, AccessKey Secret, and Security Token from the same session: BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN, or ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET / ALIBABA_CLOUD_SECURITY_TOKEN. Ensure they remain valid when the job runs.",
    "zh-CN":
      "无人值守 CI 使用临时 STS 时，需注入同一会话的 AccessKey ID、AccessKey Secret 与 Security Token：BAILIAN_ACCESS_KEY_ID / BAILIAN_ACCESS_KEY_SECRET / BAILIAN_SECURITY_TOKEN，或 ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET / ALIBABA_CLOUD_SECURITY_TOKEN，并确保任务运行时仍有效。",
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

function resolveRegion(baseUrl: string): Region {
  for (const [region, url] of Object.entries(REGIONS) as Array<[Region, string]>) {
    if (baseUrl === url || baseUrl.startsWith(`${url}/`)) return region;
  }
  // OAuth login persists the ModelStudio host as the base URL; pre-release
  // hosts are not REGIONS presets, so recognize the intl site explicitly.
  const hostname = URL.canParse(baseUrl) ? new URL(baseUrl).hostname : baseUrl;
  if (
    hostname === "modelstudio.ap-southeast-1.aliyuncs.com" ||
    (PRE_INTL_MODEL_STUDIO_HOST !== undefined && hostname === PRE_INTL_MODEL_STUDIO_HOST)
  )
    return "intl";
  return "cn";
}

/** ModelStudio OpenAPI host for the given DashScope base URL preset. */
function modelStudioHost(baseUrl: string): string {
  const region = resolveRegion(baseUrl);
  return MODEL_STUDIO_HOSTS[region] ?? MODEL_STUDIO_HOSTS.cn!;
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
