// Resource IDs remain supported. Only endpoint selection via this flag is deprecated.
import {
  classifyModelHost,
  classifyWorkspaceRegion,
  formatCommand,
  BailianError,
  ExitCode,
  LIST_MY_WORKSPACES_API,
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
      "en-US":
        "Workspace ID. Deprecated for endpoint selection only. Use --base-url to set the gateway.",
      "zh-CN":
        "工作空间 ID。仅用于选择网关的用法已废弃，请改用 --base-url。业务资源仍可指定空间 ID。",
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
  client?: Pick<CommandContext["client"], "modelWorkspaceId">;
  localize?: CommandContext["localize"];
}): string {
  const workspaceId =
    ctx.client?.modelWorkspaceId || ctx.flags.workspaceId || ctx.settings.workspaceId;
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
