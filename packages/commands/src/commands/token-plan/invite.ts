import { defineCommand, BailianError, type Client, type AcsQueryParams } from "bailian-cli-core";
import {
  submitOnce,
  secretPreview,
  sensitiveRead,
  deliver,
  label,
  present,
  report,
  risk,
  secretFlag,
  usage,
  validId,
} from "./execution.ts";
import { billingTarget } from "./bss-summary.ts";
import { callTokenPlanApi, modelStudioHost, TOKEN_PLAN_API_VERSION } from "./utils.ts";
import { safeMessage } from "./privacy.ts";
import { fields, lines, translator } from "./presentation.ts";
import { formatDateTime } from "../shared/format.ts";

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
      const translate = translator(ctx);
      const details: [string, string][] = [[translate("Organization", "所属组织"), flags.orgId]];
      if (op === "create" && flags.expireType) {
        const duration: Record<string, string> = {
          DAYS_7: translate("7 days", "7 天"),
          DAYS_30: translate("30 days", "30 天"),
          MONTHS_6: translate("6 months", "6 个月"),
          YEAR_1: translate("1 year", "1 年"),
        };
        details.push(
          [
            translate("Sign-in", "登录方式"),
            flags.ssoSource === "DINGTALK"
              ? translate("DingTalk", "钉钉")
              : translate("SAML SSO", "SAML 单点登录"),
          ],
          [translate("Lifetime", "有效期"), duration[flags.expireType] ?? flags.expireType],
        );
      }
      const expiration = (timestamp?: number) =>
        typeof timestamp === "number" &&
        timestamp > 0 &&
        Number.isFinite(new Date(timestamp).getTime())
          ? formatDateTime(timestamp)
          : translate("Unknown", "未知");
      const expiresLabel = translate("Expires (local time)", "到期时间（本地）");
      if (ctx.settings.dryRun) {
        const file = flags.secretFile ? secretPreview(flags.secretFile) : undefined;
        const preview = {
          action,
          orgId: flags.orgId,
          file,
          remote: "not_checked",
          preflight: ["GetOrganization", actions.get],
        };
        const title = {
          get: translate("Team invitation · Query preview", "团队邀请链接 · 查询预览"),
          create: translate("Team invitation · Creation preview", "团队邀请链接 · 创建预览"),
          revoke: translate("Team invitation · Revocation preview", "团队邀请链接 · 作废预览"),
        };
        if (flags.secretFile) {
          details.push(
            [translate("Save to", "保存位置"), flags.secretFile],
            [
              translate("File check", "文件检查"),
              translate("New path, directory writable", "文件不存在且目录可写"),
            ],
          );
        }
        ctx.output.debug({
          message: label("Planned invitation requests", "计划调用的邀请接口"),
          details: preview,
        });
        ctx.output.result(preview, {
          text: lines(
            title[op],
            fields(details),
            op === "revoke" &&
              translate(
                "Revocation will invalidate the current link.",
                "正式作废后，原链接将失效。",
              ),
            translate(
              "Preview only. No remote checks or changes made.",
              "仅预览，尚未核验远端状态或执行变更。",
            ),
          ),
        });
        return;
      }
      const orgId = await organization(client, flags.orgId);
      const before = await invite(client, "get");
      const data = { orgId, exists: Boolean(before?.Token), expiresAt: before?.ExpireTime ?? null };
      if (op === "revoke") {
        if (!before?.Token) {
          const title = translate("No invitation link to revoke.", "当前没有可作废的邀请链接。");
          return report(
            present(ctx, lines(title, fields(details))),
            "team",
            action,
            data,
            "unchanged",
          );
        }
        const pending = lines(
          translate("Team invitation · Revocation unverified", "团队邀请链接 · 作废待核验"),
          fields(details),
        );
        await submitOnce(
          present(ctx, pending),
          "team",
          action,
          "invite link get",
          () => invite(client, op),
          {
            orgId,
          },
        );
        const after = await invite(client, "get").then(
          (row) => !row?.Token,
          () => false,
        );
        const revoked = lines(
          translate("✓ Team invitation link revoked", "✓ 团队邀请链接已作废"),
          fields(details),
          translate(
            "Create a new link to invite more members.",
            "原链接已失效。如需继续邀请成员，请创建新链接。",
          ),
        );
        return report(
          present(ctx, after ? revoked : pending),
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
      if (op === "get" && (!before?.Token || !flags.secretFile)) {
        if (data.exists) details.push([expiresLabel, expiration(before?.ExpireTime)]);
        const summary = lines(
          data.exists
            ? translate("Team invitation · Link exists", "团队邀请链接 · 已创建")
            : translate("Team invitation · No link", "团队邀请链接 · 未创建"),
          fields(details),
          data.exists &&
            translate(
              "Add --secret-file ./invite.txt to save the link.",
              "添加 --secret-file ./invite.txt 将完整链接保存到本地。",
            ),
        );
        return report(present(ctx, summary), "team", action, data);
      }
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
      const pending = translate(
        "Team invitation · Creation unverified",
        "团队邀请链接 · 创建待核验",
      );
      const token =
        op === "get"
          ? await save()
          : await submitOnce(
              present(ctx, lines(pending, fields(details))),
              "team",
              action,
              "invite link get",
              save,
              { orgId },
            );
      const after = op === "get" ? before : await invite(client, "get").catch(() => null);
      const verified = after?.Token === token;
      if (verified) details.push([expiresLabel, expiration(after?.ExpireTime)]);
      if (flags.secretFile) details.push([translate("Saved to", "保存位置"), flags.secretFile]);
      const title =
        op === "get"
          ? translate("✓ Team invitation link saved", "✓ 团队邀请链接已保存")
          : translate("✓ Team invitation link created", "✓ 团队邀请链接已创建");
      const summary = lines(
        verified ? title : pending,
        fields(details),
        verified
          ? translate(
              "Share this link only with intended recipients.",
              "请仅将链接分享给受邀成员。",
            )
          : translate(
              "Verify the saved link before sharing it.",
              "请先核对已保存的链接，再分享给受邀成员。",
            ),
      );
      report(
        present(ctx, summary),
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
