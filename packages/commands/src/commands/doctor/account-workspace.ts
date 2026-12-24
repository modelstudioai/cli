import {
  DoctorReason,
  DoctorStatus,
  formatCommand,
  unwrapConsoleResponse,
  type CommandContext,
  type DoctorCheckResult,
} from "bailian-cli-core";
import {
  LIST_MY_WORKSPACES_API,
  workspaceListRequest,
  workspaceSwitchAgent,
  type ConsoleWorkspaceInfo,
} from "../shared/workspace.ts";
import { serverCountLabelText } from "./counting.ts";

type Surface = Pick<CommandContext, "client" | "settings" | "identity" | "localize">;
type Finding = Omit<DoctorCheckResult, "id" | "section" | "scope">;

/** With no target only sample the first page. Never infer absence from a partial list. */
export async function readAccountWorkspace({
  client,
  settings,
  identity,
  localize,
}: Surface): Promise<{ finding: Finding; switchAgent?: number }> {
  const { region, site } = client.consoleTarget;
  const target = settings.workspaceId;
  const seen = new Set<string>();
  let primary: string | undefined;
  let match: ConsoleWorkspaceInfo | undefined;
  let total: number | undefined;
  let complete = false;
  let malformed = false;
  for (let page = 1; page <= (target ? 10 : 1); page++) {
    const response = unwrapConsoleResponse(
      await client.console<Record<string, unknown>>(
        LIST_MY_WORKSPACES_API,
        workspaceListRequest(page),
      ),
    ) as { list?: ConsoleWorkspaceInfo[]; total?: unknown } | null;
    if (!Array.isArray(response?.list)) {
      malformed = true;
      break;
    }
    const reported =
      typeof response.total === "string" && /^\d+$/.test(response.total)
        ? Number(response.total)
        : response.total;
    if (typeof reported === "number" && Number.isSafeInteger(reported) && reported >= 0) {
      if (total !== undefined && total !== reported) {
        malformed = true;
        break;
      }
      total = reported;
    }
    for (const row of response.list) {
      if (typeof row?.workspaceId !== "string" || !row.workspaceId || seen.has(row.workspaceId)) {
        malformed = true;
        break;
      }
      seen.add(row.workspaceId);
      if (row.defaultAgent) primary = row.workspaceId;
      if (row.workspaceId === target) match = row;
    }
    if (total !== undefined && seen.size > total) malformed = true;
    if (malformed) break;
    complete = total !== undefined && seen.size === total;
    if (complete || response.list.length === 0 || total === undefined) break;
  }
  const visible = match && !malformed ? true : complete && !malformed ? false : null;
  const incomplete = malformed || (target ? visible === null : !seen.size && !complete);
  const labelText = serverCountLabelText(total, seen.size);
  const labelEn = typeof labelText === "string" ? labelText : labelText["en-US"];
  const labelZh = typeof labelText === "string" ? labelText : labelText["zh-CN"];
  const headlineText = target
    ? {
        "en-US": `Target ${target}: ${visible === true ? "visible" : visible === false ? "not visible" : "visibility unverified"}`,
        "zh-CN": `目标空间 ${target}：${visible === true ? "可见" : visible === false ? "不可见" : "可见性未核验"}`,
      }
    : { "en-US": `${labelEn} workspace(s) visible`, "zh-CN": `可见空间 ${labelZh} 个` };
  const headline = localize(headlineText);
  return {
    switchAgent: match && complete && !malformed ? workspaceSwitchAgent(match) : undefined,
    finding: {
      status: incomplete
        ? DoctorStatus.Unknown
        : (target && !visible) || total === 0
          ? DoctorStatus.Warn
          : DoctorStatus.Pass,
      reason: incomplete ? DoctorReason.Inconclusive : null,
      headline,
      headlineI18n: headlineText,
      evidence: [
        localize({
          "en-US": `Console site: ${site}; region: ${region}; rows read: ${seen.size}`,
          "zh-CN": `控制台站点：${site}；地域：${region}；读取空间数：${seen.size}`,
        }),
        ...(primary
          ? [
              localize({
                "en-US": `Default workspace: ${primary}`,
                "zh-CN": `默认空间：${primary}`,
              }),
            ]
          : []),
      ],
      structured: {
        site,
        region,
        total,
        page_rows: seen.size,
        complete,
        ...(target ? { target, visible } : {}),
      },
      suggestion: formatCommand(identity, "workspace list"),
    },
  };
}
