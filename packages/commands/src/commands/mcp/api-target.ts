import {
  BailianError,
  ExitCode,
  classifyModelHost,
  isBeijingWorkspaceEndpoint,
  mcpBaseUrl,
  type CommandContext,
  type ModelHostClass,
} from "bailian-cli-core";
import { workspaceApiSite, type WorkspaceApiTarget } from "../shared/workspace.ts";

function workspaceRequired(localize: CommandContext["localize"]) {
  return new BailianError(
    localize({
      "en-US":
        "MCP OpenAPI requires a Beijing workspace endpoint. Pass --workspace-id, set BAILIAN_WORKSPACE_ID or workspace_id, or pass the workspace API Host as --base-url.",
      "zh-CN":
        "MCP OpenAPI 需要北京工作空间专属地址。请传入 --workspace-id，配置 BAILIAN_WORKSPACE_ID 或 workspace_id，或用 --base-url 指定工作空间 API Host。",
    }),
    ExitCode.USAGE,
  );
}

function checkMcpSite(site: ModelHostClass, localize: CommandContext["localize"]) {
  if (site === "international") {
    throw new BailianError(
      localize({
        "en-US":
          "MCP OpenAPI is unavailable on international sites. Use a Beijing workspace and its API key.",
        "zh-CN": "国际站暂不支持 MCP OpenAPI。请使用北京工作空间及其 API Key。",
      }),
      ExitCode.USAGE,
    );
  }
}

export function resolveMcpApiTarget(target: WorkspaceApiTarget) {
  const site = workspaceApiSite(target);
  if (site === "unknown") return;
  checkMcpSite(site, target.localize);
  return {
    resolveBaseUrl() {
      const id = target.flags.workspaceId ?? target.workspaceId;
      if (id !== undefined) return mcpBaseUrl(id);
      if (isBeijingWorkspaceEndpoint(target.baseUrl)) return target.baseUrl;
      if (!target.settings.dryRun) throw workspaceRequired(target.localize);
    },
  };
}

// Local previews and OSS installs defer the workspace requirement until a real MCP request.
export function requireMcpEndpoint({
  client,
  localize,
}: Pick<CommandContext, "client" | "localize">) {
  const site = classifyModelHost(client.baseUrl);
  checkMcpSite(site, localize);
  if (site === "domestic" && !isBeijingWorkspaceEndpoint(client.baseUrl))
    throw workspaceRequired(localize);
}
