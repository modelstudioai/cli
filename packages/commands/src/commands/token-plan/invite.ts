import { defineCommand, BailianError, type Client, type AcsQueryParams } from "bailian-cli-core";
import {
  submitOnce,
  secretPreview,
  sensitiveRead,
  deliver,
  label,
  report,
  risk,
  secretFlag,
  usage,
  validId,
} from "./execution.ts";
import { billingTarget } from "./bss-summary.ts";
import { callTokenPlanApi, modelStudioHost, TOKEN_PLAN_API_VERSION } from "./utils.ts";
import { safeMessage } from "./privacy.ts";

const actions = {
  get: "GetTokenPlanInviteLink",
  create: "CreateTokenPlanInviteLink",
  revoke: "RevokeTokenPlanInviteLink",
};
type Operation = keyof typeof actions;
async function invite(client: Client, op: Operation, queryParams: AcsQueryParams = {}) {
  return sensitiveRead(async () => {
    // Keep the private response available for redaction before business errors are thrown.
    const result = await client.openApiQueryJson<{
      Success?: boolean;
      Data?: { Token?: string; ExpireTime?: number } | null;
      Message?: string;
    }>({
      host: modelStudioHost(client.baseUrl),
      version: TOKEN_PLAN_API_VERSION,
      sensitiveResponseFields: [["Data", "Token"]],
      action: actions[op],
      method: op === "get" ? "GET" : "POST",
      path: "/tokenplan/invite/link/" + op,
      queryParams,
    });
    if (
      result?.Success !== true ||
      (op !== "revoke" &&
        result.Data != null &&
        (typeof result.Data.Token !== "string" || !result.Data.Token))
    )
      throw new BailianError(
        typeof result?.Message === "string"
          ? safeMessage(
              result.Message,
              typeof result.Data?.Token === "string" ? result.Data.Token : undefined,
            )
          : "Invalid invite response / 邀请接口响应无效",
      );
    return result.Data;
  });
}
export async function organization(client: Client, orgId?: string) {
  const result = await callTokenPlanApi<{ Success?: boolean; Data?: { OrgId?: string } }>({
    client,
    action: "GetOrganization",
    path: "/tokenplan/organization",
    method: "GET",
    queryParams: {},
  });
  const current = result.Data?.OrgId;
  if (!validId(current) || (orgId !== undefined && orgId !== current))
    usage("Verify the organization ID / 请核对当前组织 ID");
  return current;
}
export function inviteLink(op: Operation) {
  const description =
    op === "create"
      ? label("Create a private invitation link", "生成私密邀请链接")
      : op === "revoke"
        ? label("Permanently revoke the current invitation link", "作废当前邀请链接，无法撤销")
        : label("Check invitation, optionally save privately", "查看邀请状态，可保存到私有文件");
  return defineCommand({
    auth: "openapi",
    description,
    risk: op === "get" ? undefined : risk(description),
    flags: {
      orgId: {
        type: "string",
        required: true,
        valueHint: "<id>",
        description: label("Expected organization", "目标组织"),
      },
      ...(op === "revoke"
        ? {}
        : { secretFile: { ...secretFlag.secretFile, required: op === "create" } }),
      ...(op === "create"
        ? {
            ssoSource: {
              type: "string" as const,
              choices: ["DINGTALK", "SAML"] as const,
              required: true,
              valueHint: "<source>",
              description: label("Authentication source", "认证来源"),
            },
            expireType: {
              type: "string" as const,
              choices: ["DAYS_7", "DAYS_30", "MONTHS_6", "YEAR_1"] as const,
              required: true,
              valueHint: "<type>",
              description: label("Link lifetime", "有效期"),
            },
          }
        : {}),
    },
    usageArgs:
      "--org-id <id>" +
      (op === "create"
        ? " --sso-source <source> --expire-type <type> --secret-file <path>"
        : op === "get"
          ? " [--secret-file <path>]"
          : " [--yes]"),
    exampleArgs: [
      "--org-id org_example" +
        (op === "create"
          ? " --sso-source SAML --expire-type DAYS_7 --secret-file ./invite.txt"
          : "") +
        " --dry-run",
    ],
    async run(ctx) {
      const { client, flags } = ctx;
      const action = actions[op];
      if (ctx.settings.dryRun) {
        const file = flags.secretFile ? secretPreview(flags.secretFile) : undefined;
        ctx.output.result({
          action,
          orgId: flags.orgId,
          file,
          remote: "not_checked",
          preflight: ["GetOrganization", actions.get],
        });
        return;
      }
      const orgId = await organization(client, flags.orgId);
      const before = await invite(client, "get");
      const data = { orgId, exists: Boolean(before?.Token), expiresAt: before?.ExpireTime ?? null };
      if (op === "revoke") {
        if (!before?.Token) return report(ctx, "team", action, data, "unchanged");
        await submitOnce(ctx, "team", action, "invite link get", () => invite(client, op), {
          orgId,
        });
        const after = await invite(client, "get").then(
          (row) => !row?.Token,
          () => false,
        );
        return report(
          ctx,
          "team",
          action,
          { orgId, revoked: after || null },
          after ? "ok" : "pending",
          after ? "" : "Check invite link get / 请回查邀请链接",
          true,
        );
      }
      if (op === "create" && before?.Token)
        usage("Revoke the existing link first / 请先作废已有链接");
      if (op === "get" && (!before?.Token || !flags.secretFile))
        return report(ctx, "team", action, data);
      secretPreview(flags.secretFile);
      const site = billingTarget(client).international ? "modelstudio" : "bailian";
      const save = () =>
        deliver(flags.secretFile, async () => {
          const row =
            op === "get"
              ? before
              : await invite(client, "create", {
                  SsoSource: flags.ssoSource,
                  ExpireType: flags.expireType,
                });
          if (typeof row?.Token !== "string" || !row.Token)
            throw new BailianError("Missing invitation / 未返回邀请");
          const url = new URL(
            "https://" +
              (ctx.settings.preControlPlane ? "pre-" : "") +
              "tokenplan-enterprise." +
              site +
              ".aliyunportal.com/accept-invite",
          );
          url.searchParams.set("token", row.Token);
          url.searchParams.set("orgId", orgId);
          return { secret: url.href, result: row.Token };
        });
      const token =
        op === "get"
          ? await save()
          : await submitOnce(ctx, "team", action, "invite link get", save, { orgId });
      const after = op === "get" ? before : await invite(client, "get").catch(() => null);
      const verified = after?.Token === token;
      report(
        ctx,
        "team",
        action,
        { orgId, delivered: true, expiresAt: after?.ExpireTime ?? null },
        verified ? "ok" : "pending",
        verified ? "" : "Check invite link get / 请回查邀请链接",
        op === "create",
      );
    },
  });
}
