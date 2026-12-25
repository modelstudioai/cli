// Workspace scope shared by every command whose API lives on a per-workspace
// host (knowledge admin plane, knowledge search/chat, memory). The console
// credential scope does not apply to these, so the workspace is a per-command
// flag instead.
import {
  classifyModelHost,
  classifyWorkspaceRegion,
  formatCommand,
  BailianError,
  ExitCode,
  LIST_MY_WORKSPACES_API,
  type ConsoleWorkspaceInfo,
  type Command,
  type CommandContext,
  type FlagsDef,
  type Settings,
} from "bailian-cli-core";

export const WORKSPACE_FLAG = {
  workspaceId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Workspace ID for API endpoint URL (or set BAILIAN_WORKSPACE_ID)",
      "zh-CN": "API Endpoint URL 使用的 Workspace ID（也可设置 BAILIAN_WORKSPACE_ID）",
    },
  },
} satisfies FlagsDef;

export type WorkspaceApiTarget = Parameters<
  NonNullable<Command<typeof WORKSPACE_FLAG>["resolveApiTarget"]>
>[0];

/** An explicit host (including a proxy) or a key-bound workspace takes precedence over Console. */
export function workspaceApiSite(
  target: Pick<
    WorkspaceApiTarget,
    "baseUrl" | "baseUrlIsDefault" | "consoleSite" | "consoleRegion"
  >,
) {
  const host = classifyModelHost(target.baseUrl);
  if (
    host === "domestic" &&
    target.baseUrlIsDefault &&
    (target.consoleSite === "international" ||
      (target.consoleRegion && classifyWorkspaceRegion(target.consoleRegion) === "international"))
  )
    return "international";
  return host;
}

/** Three-level fallback: flag > BAILIAN_WORKSPACE_ID env > config (env/config are merged into settings); missing → USAGE. */
export function resolveWorkspaceId(ctx: {
  flags: { workspaceId?: string };
  settings: { workspaceId?: string };
  identity: { binName: string };
  localize?: CommandContext["localize"];
}): string {
  const workspaceId = ctx.flags.workspaceId || ctx.settings.workspaceId;
  if (!workspaceId) {
    const configCommand = formatCommand(ctx.identity, "config set workspace_id <id>");
    const hint = {
      "en-US": `Pass --workspace-id, set BAILIAN_WORKSPACE_ID env, or configure: ${configCommand}`,
      "zh-CN": `传入 --workspace-id、设置 BAILIAN_WORKSPACE_ID 环境变量，或运行 ${configCommand}。`,
    };
    throw new BailianError(
      ctx.localize?.({ "en-US": "Workspace ID is required.", "zh-CN": "请指定工作空间 ID。" }) ??
        "Workspace ID is required.",
      ExitCode.USAGE,
      ctx.localize?.(hint) ?? hint["en-US"],
    );
  }
  return workspaceId;
}

export {
  LIST_MY_WORKSPACES_API,
  WORKSPACE_LIST_PAGE_SIZE,
  MAX_WORKSPACE_LIST_PAGES,
  workspaceListRequest,
  listConsoleWorkspaces,
  type ConsoleWorkspaceInfo,
} from "bailian-cli-core";

export function workspaceSwitchAgent(workspace: ConsoleWorkspaceInfo): number | undefined {
  const tenantId = workspace.tenantId;
  const value =
    typeof tenantId === "number"
      ? tenantId
      : typeof tenantId === "string" && /^\d+$/.test(tenantId)
        ? Number(tenantId)
        : NaN;
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** dry-run 仅展示解析计划，不联网，也不把配置中的旧身份当成解析结果。 */
export function consoleWorkspaceIdentityPreview(settings: Pick<Settings, "workspaceId">) {
  return settings.workspaceId
    ? {
        workspaceIdentity: {
          api: LIST_MY_WORKSPACES_API,
          workspaceId: settings.workspaceId,
          switchAgentFrom: "tenantId",
        },
      }
    : {};
}
