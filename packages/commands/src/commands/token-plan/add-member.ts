import { seatContext, seatInventory, capacity } from "./seat-actions.ts";
import { submitOnce, risk, plan, label, report, usage } from "./execution.ts";
import { defineCommand, type FlagsDef, type ParsedFlags } from "bailian-cli-core";

import type { AddOrganizationMemberResponse } from "./types.ts";
import {
  TOKEN_PLAN_COMMON_QUERY_FLAGS,
  appendCommonQueryParams,
  callTokenPlanApi,
  TOKEN_PLAN_WORKSPACE_FLAG,
  TOKEN_PLAN_OPENAPI_AUTH_NOTES,
  type TokenPlanQueryParams,
} from "./utils.ts";

const API_ACTION = "AddOrganizationMember";
const API_PATH = "/tokenplan/organization/member-additions";

const DEFAULT_ORG_ROLE = "ORG_MEMBER";

const ADD_MEMBER_FLAGS = {
  accountName: {
    type: "string",
    valueHint: "<name>",
    description: { "en-US": "Member display name", "zh-CN": "成员显示名称" },
    required: true,
  },
  orgId: {
    type: "string",
    valueHint: "<id>",
    description: { "en-US": "Organization ID", "zh-CN": "组织 ID" },
    required: true,
  },
  orgRoleCode: {
    type: "string",
    choices: ["ORG_ADMIN", "ORG_MEMBER"] as const,
    valueHint: "<code>",
    description: {
      "en-US": "Organization role: ORG_ADMIN or ORG_MEMBER (default: ORG_MEMBER)",
      "zh-CN": "组织角色：ORG_ADMIN 或 ORG_MEMBER（默认：ORG_MEMBER）",
    },
  },
  specType: {
    type: "string",
    valueHint: "<type>",
    description: {
      "en-US": "Seat tier to assign on creation: standard, pro, or max",
      "zh-CN": "创建时分配的席位档位：standard、pro 或 max",
    },
  },
  ...TOKEN_PLAN_COMMON_QUERY_FLAGS,
  ...TOKEN_PLAN_WORKSPACE_FLAG,
} satisfies FlagsDef;
type AddMemberFlags = ParsedFlags<typeof ADD_MEMBER_FLAGS>;

export default defineCommand({
  description: {
    "en-US": "Add a member to a Token Plan organization",
    "zh-CN": "向 Token Plan 组织添加成员",
  },
  auth: "openapi",
  risk: risk(label("Add the named account with the displayed role", "按展示的角色添加指定账号")),
  usageArgs: "--account-name <name> --org-id <id> [flags]",
  flags: ADD_MEMBER_FLAGS,
  exampleArgs: [
    "--account-name dev_user --org-id org_123",
    "--account-name admin_user --org-id org_123 --org-role-code ORG_ADMIN",
    "--account-name member1 --org-id org_123 --spec-type standard",
  ],
  notes: TOKEN_PLAN_OPENAPI_AUTH_NOTES,
  async prepare({ client, flags, settings }) {
    const common: TokenPlanQueryParams = {};
    appendCommonQueryParams(common, flags);
    if (
      !flags.accountName.trim() ||
      flags.accountName.trim() !== flags.accountName ||
      /[\r\n]/.test(flags.accountName)
    )
      usage("Invalid --account-name / 账号名称无效");
    const context = await seatContext(
      client,
      flags.workspaceId ?? settings.workspaceId,
      flags.orgId,
      common,
    );
    const matches = context.seats.filter((row) => row.AccountName === flags.accountName);
    if (matches.length)
      usage("Name already present. Verify AccountId in list-seats / 名称已存在，请核对席位账号 ID");
    if (flags.specType) capacity(context, flags.specType, [flags.accountName]);
    const preview = {
      orgId: context.orgId,
      workspaceId: context.workspaceId,
      accountName: flags.accountName,
      role: flags.orgRoleCode ?? DEFAULT_ORG_ROLE,
      tier: flags.specType ?? null,
      tiers: context.tiers,
    };
    return plan(
      { common, preview },
      preview,
      risk(label("Add the named account with the displayed role", "按展示的角色添加指定账号")),
    );
  },
  async run(ctx) {
    const { common, preview } = ctx.prepared!;
    const fresh = await seatContext(ctx.client, preview.workspaceId, preview.orgId, common);
    if (fresh.seats.some((row) => row.AccountName === preview.accountName))
      usage("Name already present. Verify AccountId in list-seats / 名称已存在，请核对席位账号 ID");
    if (preview.tier) capacity(fresh, preview.tier, [preview.accountName]);
    const queryParams = buildQueryParams(ctx.flags);
    const data = await submitOnce(
      ctx,
      "team",
      API_ACTION,
      "list-seats",
      () =>
        callTokenPlanApi<AddOrganizationMemberResponse>({
          client: ctx.client,
          action: API_ACTION,
          path: API_PATH,
          method: "POST",
          queryParams,
        }),
      preview,
    );
    const id = data.Data?.AccountId;
    const after = id ? await seatInventory(ctx.client, common).catch(() => null) : null;
    const assigned =
      data.Data?.SeatAssigned === true &&
      after?.some(
        (row) =>
          row.AccountId === id &&
          row.AssignedStatus === "ASSIGNED" &&
          row.Status === "NORMAL" &&
          (!row.WorkspaceId || row.WorkspaceId === preview.workspaceId) &&
          (!preview.tier || row.SpecType?.toLowerCase() === preview.tier.toLowerCase()),
      );
    const verified = Boolean(
      id &&
      data.Success === true &&
      ((!preview.tier && data.Data?.SeatAssigned !== true) || assigned),
    );
    report(
      ctx,
      "team",
      API_ACTION,
      {
        ...preview,
        accountId: id ?? null,
        memberAdded: id && data.Success === true ? true : null,
        seatAssigned: assigned ? true : data.Data?.SeatAssigned === false ? false : null,
      },
      verified ? "ok" : "pending",
      verified ? "" : "Check membership and list-seats before retry / 请核对成员及席位后再重试",
      true,
    );
  },
});

function buildQueryParams(flags: AddMemberFlags): TokenPlanQueryParams {
  const params: TokenPlanQueryParams = {};

  if (flags.accountName) params.AccountName = flags.accountName;
  if (flags.orgId) params.OrgId = flags.orgId;
  params.OrgRoleCode = flags.orgRoleCode || DEFAULT_ORG_ROLE;
  if (flags.specType) params.SpecType = flags.specType;
  appendCommonQueryParams(params, flags);

  return params;
}
