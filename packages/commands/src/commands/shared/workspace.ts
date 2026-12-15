// Workspace scope shared by every command whose API lives on a per-workspace
// host (knowledge admin plane, knowledge search/chat, memory). The console
// credential scope does not apply to these, so the workspace is a per-command
// flag instead.
import {
  formatCommand,
  BailianError,
  ExitCode,
  unwrapConsoleResponse,
  type Client,
  type CommandContext,
  type FlagsDef,
  type LocalizedText,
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

export const LIST_WORKSPACES_API = "zeldaEasy.bailian-dash-workspace.space.listWorkspaces";

/**
 * Paginated workspace list. The plain listWorkspaces zelda service has no
 * pagination inputs (the console frontend pages via the BailianControl POP
 * layer, which the CLI gateway does not expose), while listMyWorkSpaces
 * accepts reqDTO.pageNo/pageSize and returns { list, total }.
 */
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
}

function workspaceTotalCount(value: unknown): number | undefined {
  const total = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof total === "number" && Number.isSafeInteger(total) && total >= 0 ? total : undefined;
}

function workspaceRows(value: unknown): ConsoleWorkspaceInfo[] {
  return Array.isArray(value)
    ? value.filter((workspace) => workspace && typeof workspace === "object")
    : [];
}

/** Legacy single-page read; kept as a fallback when listMyWorkSpaces is unavailable. */
async function listConsoleWorkspacesLegacy(client: Client): Promise<ConsoleWorkspaceInfo[]> {
  const result = await client.console<Record<string, unknown>>(LIST_WORKSPACES_API, {});
  const response = unwrapConsoleResponse(result);
  const pageItems = Array.isArray(response)
    ? response
    : response && typeof response === "object" && "data" in response
      ? response.data
      : undefined;
  return workspaceRows(pageItems);
}

/** 复用 workspace list 的只读接口；按 total 翻页取全量，保留用于查询身份映射的 tenantId。 */
export async function listConsoleWorkspaces(client: Client): Promise<ConsoleWorkspaceInfo[]> {
  const collected: ConsoleWorkspaceInfo[] = [];
  let pageNo = 1;
  for (let page = 0; page < MAX_WORKSPACE_LIST_PAGES; page++) {
    const result = await client.console<Record<string, unknown>>(
      LIST_MY_WORKSPACES_API,
      workspaceListRequest(pageNo),
    );
    const response = unwrapConsoleResponse(result);
    const record =
      response && typeof response === "object" && !Array.isArray(response)
        ? (response as Record<string, unknown>)
        : undefined;
    if (!Array.isArray(record?.list)) {
      // Unrecognized shape (e.g. an older gateway): fall back to the legacy
      // single-page read rather than guessing. Server errors still propagate.
      return await listConsoleWorkspacesLegacy(client);
    }
    const workspaces = workspaceRows(record.list);
    // Keep duplicates: identity resolution must still reject ambiguous mappings.
    collected.push(...workspaces);
    const total = workspaceTotalCount(record.total);
    // An empty page stops early even if total claims more rows.
    if (workspaces.length === 0) return collected;
    if (total === undefined) return await listConsoleWorkspacesLegacy(client);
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
export async function resolveConsoleWorkspaceAgent(
  ctx: Pick<CommandContext, "client" | "settings" | "localize">,
): Promise<number | undefined> {
  const workspaceId = ctx.settings.workspaceId;
  if (!workspaceId) return undefined;
  const workspaces = await listConsoleWorkspaces(ctx.client);
  const matches = workspaces.filter((workspace) => workspace.workspaceId === workspaceId);
  if (matches.length !== 1) {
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
  const switchAgent = workspaceSwitchAgent(matches[0]);
  if (switchAgent === undefined) {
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
  return switchAgent;
}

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
