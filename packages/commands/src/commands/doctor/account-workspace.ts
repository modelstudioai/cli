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
  type ConsoleWorkspaceInfo,
} from "../shared/workspace.ts";
import { serverCountLabelText } from "./counting.ts";

type Surface = Pick<CommandContext, "client" | "settings" | "identity" | "localize">;
type Finding = Omit<DoctorCheckResult, "id" | "section" | "scope">;

function workspaceSwitchAgent(workspace: ConsoleWorkspaceInfo): number | undefined {
  const tenantId = workspace.tenantId;
  const value =
    typeof tenantId === "number"
      ? tenantId
      : typeof tenantId === "string" && /^\d+$/.test(tenantId)
        ? Number(tenantId)
        : NaN;
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function inspectConsoleWorkspacePage(raw: unknown): {
  rows: ConsoleWorkspaceInfo[];
  total?: number;
  malformed: boolean;
} {
  const response = unwrapConsoleResponse(raw) as { list?: unknown; total?: unknown } | null;
  if (!response || !Array.isArray(response.list)) {
    return { rows: [], malformed: true };
  }
  const rows: ConsoleWorkspaceInfo[] = [];
  const seen = new Set<string>();
  let malformed = false;
  for (const row of response.list) {
    if (
      typeof row?.workspaceId !== "string" ||
      !row.workspaceId.trim() ||
      seen.has(row.workspaceId)
    ) {
      malformed = true;
      continue;
    }
    seen.add(row.workspaceId);
    rows.push(row);
  }
  let total: number | undefined;
  if (response.total !== undefined) {
    const reported =
      typeof response.total === "string" && /^\d+$/.test(response.total)
        ? Number(response.total)
        : response.total;
    if (typeof reported === "number" && Number.isSafeInteger(reported) && reported >= 0) {
      total = reported;
      if (seen.size > total) malformed = true;
    } else {
      malformed = true;
    }
  }
  const emptyButReported = rows.length === 0 && total !== undefined && total > 0;
  return {
    rows,
    total,
    // An empty page beside a positive total contradicts itself, and deciding that
    // inside the inspector is what makes the rule shared: the account row applies
    // it and the Console probe only reads `malformed`
    // (docs/agents/doctor-change.md §D). A short later page counts too — stopping at
    // zero rows while the server still claims more cannot support a total either.
    malformed: malformed || emptyButReported,
  };
}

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
    const inspected = inspectConsoleWorkspacePage(
      await client.console<Record<string, unknown>>(
        LIST_MY_WORKSPACES_API,
        workspaceListRequest(page),
      ),
    );
    if (inspected.total !== undefined) {
      if (total !== undefined && total !== inspected.total) {
        malformed = true;
        break;
      }
      total = inspected.total;
    }
    for (const row of inspected.rows) {
      if (seen.has(row.workspaceId)) {
        malformed = true;
        break;
      }
      seen.add(row.workspaceId);
      if (row.defaultAgent) primary = row.workspaceId;
      if (row.workspaceId === target) match = row;
    }
    malformed ||= inspected.malformed;
    if (total !== undefined && seen.size > total) malformed = true;
    if (malformed) break;
    complete = total !== undefined && seen.size === total;
    if (complete || inspected.rows.length === 0 || total === undefined) break;
  }
  const visible = match && !malformed ? true : complete && !malformed ? false : null;
  const incomplete = malformed || (target ? visible === null : !seen.size && !complete);
  const safeTotal = malformed ? undefined : total;
  const labelText = serverCountLabelText(safeTotal, seen.size);
  const labelEn = typeof labelText === "string" ? labelText : labelText["en-US"];
  const labelZh = typeof labelText === "string" ? labelText : labelText["zh-CN"];
  const headlineText = target
    ? visible === true
      ? { "en-US": target, "zh-CN": target }
      : {
          "en-US": `Target ${target}: ${visible === false ? "not visible" : "visibility unverified"}`,
          "zh-CN": `目标空间 ${target}：${visible === false ? "不可见" : "可见性未核验"}`,
        }
    : { "en-US": `${labelEn} workspace(s) visible`, "zh-CN": `可见空间 ${labelZh} 个` };
  const headline = localize(headlineText);
  return {
    // A target row is sufficient to identify its switch agent. Requiring a
    // complete pagination pass made telemetry disappear when `total` was omitted
    // or the account had more than the safety page limit.
    switchAgent: match && !malformed ? workspaceSwitchAgent(match) : undefined,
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
        ...(malformed
          ? [
              localize({
                "en-US":
                  "Workspace page data was incomplete or contradictory; the exact total and target visibility were not inferred",
                "zh-CN": "工作空间分页数据不完整或相互矛盾，未据此推断精确总数或目标可见性",
              }),
            ]
          : []),
      ],
      structured: {
        site,
        region,
        total: safeTotal ?? null,
        page_rows: seen.size,
        complete: complete && !malformed,
        ...(target ? { target, visible } : {}),
      },
      suggestion: formatCommand(identity, "workspace list"),
      suggestionRisk: "read",
    },
  };
}
