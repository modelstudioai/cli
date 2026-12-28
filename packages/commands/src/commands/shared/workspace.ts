// Resource IDs remain supported. Only endpoint selection via this flag is deprecated.
import {
  classifyModelHost,
  classifyWorkspaceRegion,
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
        "工作空间 ID。通过此参数选择网关的用法已废弃，请改用 --base-url。仍可用此参数指定业务资源所属的空间。",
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

/** Resumable workflows use the resolved workspace as part of their checkpoint identity. */
export function resolveWorkspaceId(
  ctx: Pick<CommandContext<typeof WORKSPACE_FLAG>, "client" | "localize" | "flags">,
): string {
  const workspaceId = ctx.client.modelWorkspaceId ?? ctx.flags.workspaceId?.trim();
  if (!workspaceId)
    throw new BailianError(
      ctx.localize({
        "en-US": "A workspace ID is required to track local progress.",
        "zh-CN": "记录本地进度需要工作空间 ID。",
      }),
      ExitCode.USAGE,
      ctx.localize({
        "en-US":
          "Pass the workspace endpoint with --base-url. For a proxy, specify the resource workspace with --workspace-id.",
        "zh-CN":
          "请用 --base-url 指定工作空间专属地址。使用代理时，请通过 --workspace-id 指定资源所属的工作空间。",
      }),
    );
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
