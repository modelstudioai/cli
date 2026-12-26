import { createManagedApiContext, resolveBailianApiBaseUrl, UserError } from "@openagentpack/sdk";
import {
  BailianError,
  type Client,
  ExitCode,
  hostnameOf,
  KNOWN_MODEL_BASE_URLS,
  PRE_DASHSCOPE_HOST,
  rewriteUrlForPre,
  UsageError,
} from "bailian-cli-core";
import { type HostContext, installSdkTransport } from "./transport.ts";

export interface ManagedApiHost extends HostContext {
  client: Client;
  flags: { workspaceId?: string };
}

const MODEL_GATEWAY_HOSTS = new Set([
  ...KNOWN_MODEL_BASE_URLS.ordinary.map((baseUrl) => new URL(baseUrl).hostname),
  PRE_DASHSCOPE_HOST,
]);
const WORKSPACE_HOST = /^([a-z0-9-]+)\.[a-z0-9-]+\.(?:pre-)?maas\.aliyuncs\.com$/;

function workspaceEndpointOverride(baseUrl: string | undefined, workspaceId: string | undefined) {
  const hostname = hostnameOf(baseUrl)?.replace(/\.$/, "");
  if (!hostname) return baseUrl;
  const endpointWorkspaceId = WORKSPACE_HOST.exec(hostname)?.[1];
  if (MODEL_GATEWAY_HOSTS.has(hostname) || endpointWorkspaceId === "token-plan") return undefined;
  if (endpointWorkspaceId && workspaceId && endpointWorkspaceId !== workspaceId.toLowerCase()) {
    throw new UsageError(
      "The AgentStudio Base URL does not match the workspace ID. / AgentStudio Base URL 与工作空间 ID 不一致。",
      "Pass a matching --base-url and --workspace-id, or select a matching Profile. / 请传入同一工作空间的 --base-url 和 --workspace-id，或选择匹配的 Profile。",
    );
  }
  return baseUrl;
}

/** Resolve the CLI connection without loading project files or credentials. */
export function resolveManagedApiBaseUrl(
  host: ManagedApiHost,
  { workspaceScoped = false } = {},
): string {
  const configuredBaseUrl = host.client.url("", () => "") || undefined;
  const workspaceId = host.flags.workspaceId ?? host.settings.workspaceId;
  const baseUrl = workspaceScoped
    ? workspaceEndpointOverride(configuredBaseUrl, workspaceId)
    : configuredBaseUrl;
  if (!baseUrl && !workspaceId?.trim()) {
    throw new BailianError(
      workspaceScoped
        ? "Usage queries require a workspace ID or an AgentStudio Base URL. / 用量查询需要工作空间 ID 或 AgentStudio Base URL。"
        : "Workspace ID is required when no base URL is configured. / 未配置 Base URL 时必须提供 Workspace ID。",
      ExitCode.USAGE,
      "Pass --workspace-id, set BAILIAN_WORKSPACE_ID, configure workspace_id, or set --base-url. / 请传入 --workspace-id、设置 BAILIAN_WORKSPACE_ID 或 workspace_id 配置，或通过 --base-url 指定地址。",
    );
  }
  try {
    const endpoint = resolveBailianApiBaseUrl({ baseUrl, workspaceId });
    return workspaceScoped && host.settings.preControlPlane ? rewriteUrlForPre(endpoint) : endpoint;
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    throw new BailianError(
      baseUrl
        ? "The configured API base URL is invalid. / 配置的 API Base URL 无效。"
        : "Workspace ID must be a valid hostname label. / Workspace ID 必须是有效的主机名标签。",
      ExitCode.USAGE,
      baseUrl
        ? "Configure a valid HTTP or HTTPS API base URL. / 请配置有效的 HTTP 或 HTTPS API Base URL。"
        : "Use a workspace ID such as workspace-example, or set --base-url. / 请使用 workspace-example 这样的有效 Workspace ID，或设置 --base-url。",
    );
  }
}

/** Delegate the authStage-resolved credential to the SDK in memory only. */
export function buildManagedApiContext(host: ManagedApiHost, baseUrl?: string) {
  const credential = host.client.exportApiCredential();
  if (!credential?.token.trim()) {
    throw new BailianError(
      "A Bailian API key is required. / 必须提供百炼 API Key。",
      ExitCode.AUTH,
      "Pass --api-key, set DASHSCOPE_API_KEY, or log in with auth login --api-key <key>. / 请传入 --api-key、设置 DASHSCOPE_API_KEY，或使用 auth login --api-key <key> 登录。",
    );
  }
  const endpoint = baseUrl ?? resolveManagedApiBaseUrl(host);
  installSdkTransport();
  return createManagedApiContext({
    providers: {
      bailian: {
        api_key: credential.token,
        base_url: endpoint,
        workspace_id: host.flags.workspaceId ?? host.settings.workspaceId,
      },
    },
  });
}
