import { contract, check } from "../diagnostics.ts";
import { fields, translator } from "../presentation.ts";
import { queryPreview } from "../query-preview.ts";
import { roleName } from "../query-source.ts";
import { billingTarget } from "../bss-summary.ts";
import { BailianError, defineCommand, type Client, type LocalizedText } from "bailian-cli-core";
import {
  callTokenPlanApi,
  prepareTokenPlanRequest,
  TOKEN_PLAN_OPENAPI_AUTH_NOTES,
} from "../utils.ts";

const action = "GetTokenPlanAccountDetail";
const path = "/tokenplan/account";

interface Membership {
  MemberStatus?: string;
  RoleCode?: string;
  RoleId?: string;
}
interface Account {
  AccountId: string;
  AccountType?: string;
  AliyunUid?: string;
  Name?: string;
  IsDeleted?: boolean;
  OrgMemberships?: (Membership & {
    OrgId: string;
    Workspaces?: (Membership & { WorkspaceId: string })[];
  })[];
}
function role(item: Membership) {
  return {
    memberStatus: item.MemberStatus ?? null,
    roleCode: item.RoleCode ?? null,
    roleId: item.RoleId ?? null,
  };
}
function accountReport(data: Account | undefined) {
  if (!data?.AccountId)
    throw new BailianError("Missing Token Plan account ID. / 未返回 Token Plan 账号 ID。");
  const organizations =
    data.OrgMemberships?.map((org) => ({
      orgId: org.OrgId,
      ...role(org),
      workspaces:
        org.Workspaces?.map((ws) => ({ workspaceId: ws.WorkspaceId, ...role(ws) })) ?? null,
    })) ?? null;
  return {
    schemaVersion: 1,
    edition: "team",
    scope: "self",
    queriedAt: new Date().toISOString(),
    accountId: data.AccountId,
    accountType: data.AccountType ?? null,
    aliyunUid: data.AliyunUid ?? null,
    name: data.Name ?? null,
    isDeleted: data.IsDeleted ?? null,
    organizations,
    partial: organizations === null || organizations.some((org) => org.workspaces === null),
  };
}
export function renderAccount(
  report: ReturnType<typeof accountReport>,
  localize: (t: LocalizedText) => string,
) {
  const translate = translator({ localize });
  function membership(item: ReturnType<typeof role>) {
    const name = item.roleCode
      ? roleName(item.roleCode, localize)
      : item.roleId
        ? translate("Role ID", "角色 ID") + " " + item.roleId
        : translate("Role not reported", "未返回角色");
    if (!item.memberStatus) return name;
    const status = ["ACTIVE", "ENABLE", "ENABLED", "NORMAL"].includes(item.memberStatus)
      ? translate("Active", "正常")
      : item.memberStatus;
    return name + " · " + status;
  }
  const details: [string, string | null][] = [
    [translate("Account name", "账号名称"), report.name],
    [translate("Account ID", "账号 ID"), report.accountId],
    [
      translate("Account type", "账号类型"),
      report.accountType === "RAM" ? translate("RAM user", "RAM 子账号") : report.accountType,
    ],
  ];
  if (report.aliyunUid)
    details.push([translate("Alibaba Cloud UID", "阿里云 UID"), report.aliyunUid]);
  if (report.isDeleted !== null)
    details.push([
      translate("Account status", "账号状态"),
      report.isDeleted ? translate("Frozen", "已冻结") : translate("Active", "正常"),
    ]);
  const orgs = report.organizations;
  const lines = [
    translate("Token Plan account", "Token Plan 账号"),
    fields(details),
    "",
    translate("Organization and workspace roles", "组织与工作空间角色"),
  ];
  if (!orgs) lines.push("  " + translate("Memberships not reported", "未返回组织成员关系"));
  else if (!orgs.length)
    lines.push("  " + translate("No organization memberships", "暂无所属组织"));
  for (const org of orgs ?? []) {
    lines.push(
      "  " + translate("Organization", "组织") + " " + org.orgId + " · " + membership(org),
    );
    if (!org.workspaces)
      lines.push("    " + translate("Workspaces not reported", "未返回工作空间信息"));
    else if (!org.workspaces.length)
      lines.push("    " + translate("No workspace memberships", "暂无已加入的工作空间"));
    for (const workspace of org.workspaces ?? [])
      lines.push(
        "    " +
          translate("Workspace", "工作空间") +
          " " +
          workspace.workspaceId +
          " · " +
          membership(workspace),
      );
  }
  return lines.join("\n");
}
export function accountPreview(client: Client) {
  return {
    requests: [
      {
        action,
        method: "GET",
        endpoint: prepareTokenPlanRequest(client, path, {}).endpoint,
      },
    ] as const,
  };
}
export async function loadAccount(client: Client) {
  const result = await callTokenPlanApi<{ Success?: boolean; Data?: Account }>({
    client,
    action,
    path,
    method: "GET",
    queryParams: {},
  });
  const data = accountReport(result.Data);
  return {
    ...contract(
      "team",
      "self",
      billingTarget(client).international ? "ap-southeast-1" : "cn-beijing",
      [
        check(
          action,
          data.partial ? "unknown" : "ok",
          data.partial ? "MEMBERSHIP_INCOMPLETE" : "REPORTED",
          { organizations: data.organizations?.length ?? null },
          data.partial ? "Check organization / 核对组织" : "",
        ),
      ],
    ),
    ...data,
  };
}
export default defineCommand({
  auth: "openapi",
  description: {
    "en-US": "Show your Token Plan account, organization roles and workspace memberships",
    "zh-CN": "查看当前 Token Plan 账号、组织角色及工作空间成员关系",
  },
  usageArgs: "",
  flags: {},
  exampleArgs: ["", "--output json", "--dry-run"],
  notes: TOKEN_PLAN_OPENAPI_AUTH_NOTES,
  async run(ctx) {
    if (ctx.settings.dryRun) {
      const translate = translator(ctx);
      queryPreview(
        ctx,
        accountPreview(ctx.client),
        translate("Account · Preview", "账号 · 查询预览"),
        [
          translate("Current account details and status", "当前账号信息和状态"),
          translate("Organizations, workspaces and roles", "所属组织、工作空间及角色"),
        ],
      );
      return;
    }
    const report = await loadAccount(ctx.client);
    ctx.output.result(
      report,
      ctx.settings.output === "text" ? { text: renderAccount(report, ctx.localize) } : undefined,
    );
  },
});
