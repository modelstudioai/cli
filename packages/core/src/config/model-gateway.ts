import { UsageError } from "../errors/base.ts";
import { workspaceMaaSOrigin } from "./control-plane.ts";
import { normalizeModelBaseUrl } from "./model-base-url.ts";
import { ORDINARY_WORKSPACE_REGIONS } from "./model-endpoints.ts";
export { modelGateway, type ModelGateway } from "./model-endpoints.ts";

/** A missing regional default does not invalidate a user-supplied endpoint. */
export class UnsupportedModelRegionError extends UsageError {
  constructor() {
    super("Unsupported model region. Set --base-url. / 模型地域不支持，请指定 --base-url。");
  }
}

export function validateModelWorkspaceId(workspaceId: string): void {
  if (!/^[a-zA-Z0-9_-]+$/.test(workspaceId) || /^(trial|token-plan)$/i.test(workspaceId))
    throw new UsageError("Invalid Workspace ID. / 工作空间 ID 无效。");
}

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
    throw new UnsupportedModelRegionError();
  if (workspaceId) {
    validateModelWorkspaceId(workspaceId);
    return workspaceMaaSOrigin(workspaceId, region);
  }
  return workspaceMaaSOrigin("trial", region);
}
