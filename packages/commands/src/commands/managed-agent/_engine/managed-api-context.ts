import { createManagedApiContext, resolveBailianApiBaseUrl, UserError } from "@openagentpack/sdk";
import { BailianError, CredentialError, type Client, ExitCode } from "bailian-cli-core";
import { type HostContext, installSdkTransport } from "./transport.ts";

export interface ManagedApiHost extends HostContext {
  client: Client;
}

/** Use the same resolved endpoint and workspace as the other model commands. */
export function resolveManagedApiBaseUrl(host: Pick<ManagedApiHost, "client">): string {
  const baseUrl = host.client.baseUrl;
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
    throw new CredentialError(
      "missing-api-key",
      "A Bailian API key is required. / 必须提供百炼 API Key。",
    );
  }
  const endpoint = baseUrl ?? resolveManagedApiBaseUrl(host);
  installSdkTransport();
  return createManagedApiContext({
    providers: {
      bailian: {
        api_key: credential.token,
        base_url: endpoint,
        workspace_id: host.client.modelWorkspaceId,
      },
    },
  });
}
