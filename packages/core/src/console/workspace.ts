import type { Client } from "../client/client.ts";
import type { Command, CommandContext, FlagsDef, LocalizedText } from "../types/command.ts";
import { BailianError } from "../errors/base.ts";
import { ExitCode } from "../errors/codes.ts";
import { unwrapConsoleResponse } from "./response.ts";

export const LIST_MY_WORKSPACES_API = "zeldaEasy.bailian-dash-workspace.space.listMyWorkSpaces";

export const WORKSPACE_LIST_PAGE_SIZE = 100;
/** Hard stop so a server that ignores pageNo/total cannot loop forever. */
export const MAX_WORKSPACE_LIST_PAGES = 100;

/** listMyWorkSpaces contract: pagination lives inside reqDTO. */
export function workspaceListRequest(pageNo: number): Record<string, unknown> {
  return { reqDTO: { pageNo, pageSize: WORKSPACE_LIST_PAGE_SIZE } };
}

export interface ConsoleWorkspaceInfo {
  workspaceId: string;
  agentName: string;
  defaultAgent: boolean;
  tenantId?: unknown;
  endpoint?: unknown;
}

function workspaceTotalCount(value: unknown): number | undefined {
  const total = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof total === "number" && Number.isSafeInteger(total) && total >= 0 ? total : undefined;
}

/** 复用 workspace list 的只读接口；按 total 翻页取全量，保留用于查询身份映射的 tenantId。 */
export async function listConsoleWorkspaces(client: Client): Promise<ConsoleWorkspaceInfo[]> {
  const collected: ConsoleWorkspaceInfo[] = [];
  let pageNo = 1;
  for (let page = 0; page < MAX_WORKSPACE_LIST_PAGES; page++) {
    const result = await client.console<Record<string, unknown>>(
      LIST_MY_WORKSPACES_API,
      workspaceListRequest(pageNo),
      { readOnly: true },
    );
    const response = unwrapConsoleResponse(result);
    const record =
      response && typeof response === "object" && !Array.isArray(response)
        ? (response as Record<string, unknown>)
        : undefined;
    const total = workspaceTotalCount(record?.total);
    if (
      !Array.isArray(record?.list) ||
      total === undefined ||
      record.list.some((row) => !row || typeof row !== "object" || Array.isArray(row))
    )
      throw new BailianError(
        "Invalid workspace list response. / 工作空间列表响应异常。",
        ExitCode.GENERAL,
      );
    // Preserve duplicates so the caller can reject ambiguous workspace mappings.
    collected.push(...record.list);
    if (!record.list.length) return collected;
    if (collected.length >= total) return collected;
    pageNo += 1;
  }
  throw new BailianError(
    "Workspace list pagination did not reach total. / 工作空间列表分页未达到 total。",
    ExitCode.GENERAL,
    "Retry the command; use --verbose to inspect the workspace list responses.",
  );
}

/** Hint only lists the first few accessible IDs so a large tenant cannot flood stderr. */
const WORKSPACE_HINT_LIST_LIMIT = 10;

/** 把请求的 workspaceId、命中数和可见空间一并写进 hint，避免用户只看到一句笼统的失败。 */
function workspaceMismatchHint(detail: {
  workspaceId: string;
  matches: number;
  workspaces: ConsoleWorkspaceInfo[];
}): LocalizedText {
  const listed = detail.workspaces
    .slice(0, WORKSPACE_HINT_LIST_LIMIT)
    .map((workspace) => workspace.workspaceId);
  const overflow = detail.workspaces.length - listed.length;
  const visible =
    listed.length === 0
      ? "(none)"
      : `${listed.join(", ")}${overflow > 0 ? `, ... (+${overflow} more)` : ""}`;
  return {
    "en-US": `Requested workspace: ${detail.workspaceId}; matched ${detail.matches} of ${detail.workspaces.length} accessible workspace(s): ${visible}. Check --workspace-id and access permissions (console account, --console-region/--console-site). No business request was sent.`,
    "zh-CN": `请求的工作空间：${detail.workspaceId}；命中 ${detail.matches} 个，可访问 ${detail.workspaces.length} 个：${visible}。请核对 --workspace-id 以及访问权限（Console 登录账号、--console-region/--console-site）。未发送业务请求。`,
  };
}

/** workspaceId 是资源标识，tenantId 是同一空间的 Console switchAgent；只覆盖本次请求。 */
export async function resolveConsoleWorkspace(
  ctx: Pick<CommandContext, "client" | "settings" | "localize">,
): Promise<{ workspaceId: string; switchAgent: number; endpoint: unknown }> {
  const workspaceId = ctx.settings.workspaceId;
  const workspaces = await listConsoleWorkspaces(ctx.client);
  const matches = workspaces.filter((workspace) =>
    workspaceId ? workspace.workspaceId === workspaceId : workspace.defaultAgent === true,
  );
  if (!workspaceId && matches.length !== 1)
    throw new BailianError(
      ctx.localize({
        "en-US":
          "Cannot identify a unique default workspace. Set BAILIAN_WORKSPACE_ID to create a model API Key.",
        "zh-CN": "未找到唯一的默认工作空间。请设置 BAILIAN_WORKSPACE_ID 后再创建模型 API Key。",
      }),
      ExitCode.GENERAL,
    );
  if (workspaceId && matches.length !== 1) {
    throw new BailianError(
      ctx.localize({
        "en-US":
          "Cannot uniquely resolve the requested workspace from the accessible workspace list.",
        "zh-CN": "无法从可访问的工作空间列表中唯一解析请求的工作空间。",
      }),
      ExitCode.GENERAL,
      ctx.localize(workspaceMismatchHint({ workspaceId, matches: matches.length, workspaces })),
    );
  }
  const tenantId = matches[0].tenantId;
  const switchAgent =
    typeof tenantId === "number"
      ? tenantId
      : typeof tenantId === "string" && /^\d+$/.test(tenantId)
        ? Number(tenantId)
        : NaN;
  if (!Number.isSafeInteger(switchAgent) || switchAgent <= 0) {
    throw new BailianError(
      ctx.localize({
        "en-US": "The requested workspace has no valid tenantId for its query identity.",
        "zh-CN": "请求的工作空间未返回有效的 tenantId，无法确定查询身份。",
      }),
      ExitCode.GENERAL,
      ctx.localize({
        "en-US":
          "Check the workspace list response. No business request was sent and the default identity was not used.",
        "zh-CN": "请检查工作空间列表响应。未发送业务请求，也未回退使用默认身份。",
      }),
    );
  }
  return { workspaceId: matches[0].workspaceId, switchAgent, endpoint: matches[0].endpoint };
}

/**
 * Bind an entire command (including polling and follow-up calls) to the
 * selected workspace. Filtering by a workspace ID alone does not use this.
 */
export function defineWorkspaceConsoleCommand<F extends FlagsDef>(
  spec: Omit<Command<F>, "auth">,
  checkRegion?: (settings: CommandContext["settings"]) => void,
): Command<F> {
  return {
    ...spec,
    auth: "console",
    async run(ctx) {
      if (ctx.settings.dryRun) return spec.run(ctx);
      checkRegion?.(ctx.settings);
      if (!ctx.settings.workspaceId) return spec.run(ctx);
      const target = await resolveConsoleWorkspace(ctx);
      return spec.run({ ...ctx, client: ctx.client.withConsoleSwitchAgent(target.switchAgent) });
    },
  };
}
