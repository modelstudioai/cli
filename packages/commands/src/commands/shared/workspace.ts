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

export const WORKSPACE_CONFIG_ARGS = "config set --key workspace_id --value <id>";

export const WORKSPACE_FLAG = {
  workspaceId: {
    type: "string",
    valueHint: "<id>",
    ignoredWarningCode: "MODEL_WORKSPACE_ID_DEPRECATED",
    legacyWorkspace: true,
    description: {
      "en-US":
        "--workspace-id is deprecated and ignored. Use --base-url to select the model endpoint.",
      "zh-CN": "--workspace-id 已废弃，传入的值会被忽略。请用 --base-url 指定模型地址。",
    },
  },
} satisfies FlagsDef;

export const RESOURCE_WORKSPACE_FLAG = {
  workspaceId: {
    type: "string",
    legacyWorkspace: true,
    valueHint: "<id>",
    description: {
      "en-US":
        "Resource workspace ID for tracking local progress when the endpoint does not identify a workspace.",
      "zh-CN": "当模型地址无法确定空间时，用此资源空间 ID 记录本地进度。",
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
  ctx: Pick<CommandContext<typeof RESOURCE_WORKSPACE_FLAG>, "client" | "localize" | "flags">,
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
