import { createManagedApiContext, resolveBailianApiBaseUrl, UserError } from "@openagentpack/sdk";
import {
  BailianError,
  type Client,
  ExitCode,
  modelGateway,
  requireWorkspaceGateway,
  UsageError,
} from "bailian-cli-core";
import { type HostContext, installSdkTransport } from "./transport.ts";

export interface ManagedApiHost extends HostContext {
  client: Client;
  flags: { workspaceId?: string };
}

function workspaceEndpointOverride(baseUrl: string, workspaceId?: string) {
  const endpointWorkspaceId = modelGateway(requireWorkspaceGateway(baseUrl)).workspaceId;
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
  const configuredBaseUrl = host.client.baseUrl;
  const workspaceId = host.flags.workspaceId ?? host.client.modelWorkspaceId;
  const baseUrl = workspaceScoped
    ? workspaceEndpointOverride(configuredBaseUrl, workspaceId)
    : configuredBaseUrl;
  try {
    return resolveBailianApiBaseUrl({ baseUrl });
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    throw new BailianError(
      "The configured API base URL is invalid. / 配置的 API Base URL 无效。",
      ExitCode.USAGE,
      "Configure a valid HTTP or HTTPS API base URL. / 请配置有效的 HTTP 或 HTTPS API Base URL。",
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
      "Pass --api-key with --base-url, set DASHSCOPE_API_KEY and DASHSCOPE_BASE_URL, or log in with auth login --api-key <key> --base-url <url>. / 请同时传入 --api-key 和 --base-url，设置 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL，或使用 auth login --api-key <key> --base-url <url> 登录。",
    );
  }
  const endpoint = baseUrl ?? resolveManagedApiBaseUrl(host);
  installSdkTransport();
  return createManagedApiContext({
    providers: {
      bailian: {
        api_key: credential.token,
        base_url: endpoint,
        workspace_id: host.flags.workspaceId ?? host.client.modelWorkspaceId,
      },
    },
  });
}
