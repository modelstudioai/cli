import { UsageError } from "../errors/base.ts";
import { workspaceMaaSOrigin } from "./control-plane.ts";
import { normalizeModelBaseUrl } from "./model-base-url.ts";
import { modelGateway, ORDINARY_WORKSPACE_REGIONS } from "./model-endpoints.ts";
export { modelGateway, type ModelGateway } from "./model-endpoints.ts";

export function resolveGatewayOrigin({
  configured,
  workspaceId,
  region = "cn-beijing",
}: {
  configured?: string;
  workspaceId?: string;
  region?: string;
}): string {
  if (configured) return normalizeModelBaseUrl(configured);
  if (!ORDINARY_WORKSPACE_REGIONS.some((candidate) => candidate === region))
    throw new UsageError(
      "Unsupported model region. Set --base-url. / 模型地域不支持，请指定 --base-url。",
    );
  if (workspaceId) {
    if (!/^[a-zA-Z0-9_-]+$/.test(workspaceId) || /^(trial|token-plan)$/i.test(workspaceId))
      throw new UsageError("Invalid Workspace ID. / 工作空间 ID 无效。");
    return workspaceMaaSOrigin(workspaceId, region);
  }
  if (!["cn-beijing", "ap-southeast-1", "cn-hongkong"].includes(region))
    throw new UsageError(
      "Trial is unavailable in this region. Set --base-url to your workspace endpoint. / 当前地域没有试用入口，请用 --base-url 指定空间专属地址。",
    );
  return workspaceMaaSOrigin("trial", region);
}

/** Prime and speech require a workspace when the caller did not supply an endpoint. */
export function requireModelEndpoint(client: {
  baseUrl: string;
  baseUrlIsDefault?: boolean;
}): string {
  return client.baseUrlIsDefault ? requireWorkspaceGateway(client.baseUrl) : client.baseUrl;
}

/** Use before uploads and submission. Do not retry against a different gateway. */
export function requireWorkspaceGateway(
  baseUrl: string,
  requiredRegion?: string,
  options?: { allowLegacy: boolean },
): string {
  const gateway = modelGateway(baseUrl);
  if (gateway.kind === "custom" || (options?.allowLegacy && gateway.kind === "legacy"))
    return baseUrl;
  if (requiredRegion && gateway.region !== requiredRegion) {
    throw new UsageError(
      `This service requires ${requiredRegion}, not ${gateway.region}. Set --base-url to a matching workspace endpoint. / 当前地域 ${gateway.region} 不支持该服务，请用 --base-url 指定 ${requiredRegion} 工作空间专属地址。`,
    );
  }
  if (gateway.kind !== "workspace")
    throw new UsageError(
      "A workspace endpoint is required. Set --base-url or DASHSCOPE_BASE_URL, or specify a Workspace ID. / 此服务需要工作空间专属地址，请设置 --base-url 或 DASHSCOPE_BASE_URL，或指定工作空间 ID。",
    );
  return baseUrl;
}
