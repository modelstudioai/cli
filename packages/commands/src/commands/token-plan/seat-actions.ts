import { safeMessage } from "./privacy.ts";
import { checkCaller, seatAccess } from "./access.ts";
import { BailianError, defineCommand, type Client, type AcsQueryParams } from "bailian-cli-core";
import { loadAccount } from "./account/get.ts";
import { loadBillingStats, summaryRequests } from "./bss-summary.ts";
import { renderBoxTable } from "bailian-cli-runtime";
import { plan, label, present, report, risk, usage, validId } from "./execution.ts";
import { fields, lines, translator } from "./presentation.ts";
import { organization } from "./invite.ts";
import { pages } from "./team-status.ts";
import type { TokenPlanSeatDetail } from "./types.ts";
import {
  callTokenPlanApi,
  TOKEN_PLAN_COMMON_QUERY_FLAGS,
  TOKEN_PLAN_WORKSPACE_FLAG,
  TOKEN_PLAN_OPENAPI_AUTH_NOTES,
  appendCommonQueryParams,
} from "./utils.ts";

export async function seatInventory(client: Client, common: AcsQueryParams = {}) {
  const result = await pages<TokenPlanSeatDetail>(
    client,
    "GetSubscriptionSeatDetails",
    "/tokenplan/subscription/seat-detail",
    (page) => ({
      ...common,
      PageNo: page,
      PageSize: 20,
      StatusList: ["NORMAL", "CREATING", "LIMIT"],
    }),
    (row) => row.SeatId,
  );
  if (
    result.items.some(
      (row) =>
        !row.SpecType ||
        !["ASSIGNED", "UNASSIGNED"].includes(row.AssignedStatus ?? "") ||
        (row.AssignedStatus === "ASSIGNED" && !row.AccountId) ||
        (row.AssignedStatus === "UNASSIGNED" && row.AccountId),
    )
  )
    throw new BailianError("Incomplete seat ownership / 席位归属不完整");
  return result.items;
}
export async function seatContext(
  client: Client,
  workspaceId?: string,
  orgId?: string,
  common: AcsQueryParams = {},
) {
  const org = await organization(client, orgId);
  const account = await loadAccount(client);
  checkCaller(account, common.CallerUacAccountId);
  const access = await seatAccess(client, account, org);
  if (!access.organizationWide) usage("Verify administrator role / 请核对当前组织管理员角色");
  const spaces = access.membership?.workspaces;
  const workspace = workspaceId ?? (spaces?.length === 1 ? spaces[0]?.workspaceId : undefined);
  if (!validId(workspace) || !spaces?.some((row) => row.workspaceId === workspace))
    usage("Select one verified --workspace-id / 请指定已核验的工作空间");
  const [seats, summary] = await Promise.all([
    seatInventory(client, common),
    loadBillingStats(client, summaryRequests(client).tiers),
  ]);
  const tiers = summary.tiers.map((row) => ({ ...row, remaining: row.total - row.assigned }));
  return { orgId: org, workspaceId: workspace, tiers, seats };
}
export function capacity(
  context: Awaited<ReturnType<typeof seatContext>>,
  tier: string,
  targets: string[],
) {
  const rows = context.tiers.filter((row) => row.tier.toLowerCase() === tier.toLowerCase());
  const selected = rows[0];
  const inventory = context.seats.filter(
    (row) => row.SpecType?.toLowerCase() === tier.toLowerCase(),
  );
  const available = inventory.filter(
    (row) => row.AssignedStatus === "UNASSIGNED" && row.Status === "NORMAL",
  ).length;
  if (
    !selected ||
    rows.length !== 1 ||
    selected.total !== inventory.length ||
    selected.assigned !== inventory.filter((row) => row.AssignedStatus === "ASSIGNED").length ||
    Math.min(available, selected.remaining) < targets.length
  )
    usage(
      "Insufficient or inconsistent capacity. No accounts submitted / 席位不足或不一致，整批未受理 " +
        targets.join(", "),
    );
  return selected;
}
export function seatAction(revoke: boolean) {
  const action = revoke ? "BatchRevokeSeats" : "BatchAssignSeats";
  const path = "/tokenplan/subscription/" + (revoke ? "seat-revocations" : "seat-assignments");
  const description = revoke
    ? label(
        "Revoke seats only. Membership remains and key invalidation is not guaranteed.",
        "仅回收席位，保留成员，无法保证现有密钥失效。",
      )
    : label("Assign seats after checking the entire batch", "核对整批容量后分配席位");
  return defineCommand({
    auth: "openapi",
    description,
    risk: risk(description),
    notes: TOKEN_PLAN_OPENAPI_AUTH_NOTES,
    usageArgs:
      "--workspace-id <id> --account-id <id> " + (revoke ? "" : "--seat-type <type> ") + "[flags]",
    exampleArgs: [
      "--workspace-id ws_456 --account-id acc_1 --account-id acc_2 " +
        (revoke ? "" : "--seat-type pro ") +
        "--dry-run",
    ],
    flags: {
      ...TOKEN_PLAN_WORKSPACE_FLAG,
      ...TOKEN_PLAN_COMMON_QUERY_FLAGS,
      accountId: {
        type: "array",
        required: true,
        valueHint: "<id>",
        description: label("Member account ID (repeatable)", "成员账号 ID（可重复）"),
      },
      seatType: {
        type: "string",
        required: !revoke,
        valueHint: "<type>",
        description: label("Seat tier", "席位档位"),
      },
      locale: {
        type: "string",
        valueHint: "<locale>",
        description: label("API locale", "接口语言"),
      },
    },
    validate: (flags) =>
      !flags.accountId?.length || !flags.accountId.every(validId)
        ? "Invalid --account-id / 需指定有效账号"
        : undefined,
    async prepare(ctx) {
      const { client, flags, settings } = ctx;
      const common: AcsQueryParams = {};
      appendCommonQueryParams(common, flags);
      const context = await seatContext(
        client,
        flags.workspaceId ?? settings.workspaceId,
        undefined,
        common,
      );
      const targets = [...new Set(flags.accountId)];
      const current = targets.map((accountId) => {
        const matches = context.seats.filter((seat) => seat.AccountId === accountId);
        const seat = matches[0];
        if (
          matches.length > 1 ||
          (seat?.WorkspaceId && seat.WorkspaceId !== context.workspaceId) ||
          (seat && flags.seatType && seat.SpecType?.toLowerCase() !== flags.seatType.toLowerCase())
        )
          usage("Ambiguous workspace or tier / 工作空间或档位冲突 " + accountId);
        return { accountId, seatId: seat?.SeatId ?? null, tier: seat?.SpecType ?? null };
      });
      const submit = current
        .filter((row) => Boolean(row.seatId) === revoke)
        .map((row) => row.accountId);
      if (!revoke && submit.length) capacity(context, flags.seatType!, submit);
      const unchanged = targets.filter((id) => !submit.includes(id));
      const preview = {
        orgId: context.orgId,
        workspaceId: context.workspaceId,
        current,
        tiers: context.tiers,
        requestedTier: flags.seatType,
        submit,
        unchanged,
      };
      const render = (verified?: string[], failure?: unknown) => {
        const translate = translator(ctx);
        const done = new Set(verified);
        const pending = submit.length - done.size;
        const title = !verified
          ? translate("Seat revocation preview", "席位回收预览")
          : !submit.length
            ? translate("No seats to revoke", "无需回收席位")
            : failure || pending
              ? translate("Seat revocation · review required", "席位回收 · 待核验")
              : translate("Seat revocation verified", "席位回收已核验");
        return lines(
          title,
          fields([
            [translate("Organization", "所属组织"), preview.orgId],
            [translate("Workspace", "工作空间"), preview.workspaceId],
            [translate("Members", "目标成员"), current.length],
            [translate("No seat", "无席位"), unchanged.length],
            [
              verified ? translate("Revoked", "已回收") : translate("To revoke", "拟回收"),
              verified ? done.size : submit.length,
            ],
          ]),
          verified && pending > 0 && translate("Pending verification", "待核验") + "  " + pending,
          "",
          ...renderBoxTable({
            headers: [
              translate("Account ID", "成员账号 ID"),
              translate("Tier", "档位"),
              translate("Status", "状态"),
            ],
            rows: current.map(({ accountId, tier, seatId }) => [
              accountId,
              tier ?? "—",
              !seatId
                ? translate("No seat", "无席位，无需操作")
                : !verified
                  ? translate("To revoke", "拟回收")
                  : done.has(accountId)
                    ? translate("Revoked", "已回收")
                    : translate("Unverified", "待核验"),
            ]),
          }),
          !verified && translate("Preview only. No seats revoked.", "仅预览，尚未回收席位。"),
          ctx.localize(description),
          Boolean(failure) &&
            (failure instanceof Error
              ? safeMessage(failure)
              : translate("Unknown failure", "未知错误")),
        );
      };
      return plan(
        { preview, common, render },
        preview,
        submit.length ? risk(description) : null,
        ctx,
        revoke ? render : undefined,
      );
    },
    async run(ctx) {
      const { preview, common, render } = ctx.prepared!;
      const { submit, workspaceId } = preview;
      if (!submit.length)
        return report(
          revoke ? present(ctx, render([])) : ctx,
          "team",
          action,
          preview,
          "unchanged",
        );
      const fresh = await seatContext(ctx.client, workspaceId, preview.orgId, common);
      for (const expected of preview.current) {
        const rows = fresh.seats.filter((row) => row.AccountId === expected.accountId);
        const live = rows[0];
        if (
          rows.length > 1 ||
          (live?.SeatId ?? null) !== expected.seatId ||
          (live?.SpecType ?? null) !== expected.tier ||
          (live?.WorkspaceId && live.WorkspaceId !== workspaceId)
        )
          usage("Seat ownership changed. Preview again / 席位归属已变化，请重新预览");
      }
      if (!revoke) capacity(fresh, ctx.flags.seatType!, submit);
      const queryParams: AcsQueryParams = {
        ...common,
        ...(revoke
          ? {
              Items: JSON.stringify(
                submit.map((AccountId) => ({ AccountId, WorkspaceId: workspaceId })),
              ),
            }
          : { WorkspaceId: workspaceId, SeatType: ctx.flags.seatType, AccountIds: submit }),
      };
      if (ctx.flags.locale) queryParams.Locale = ctx.flags.locale;
      let failure: unknown;
      try {
        await callTokenPlanApi({ client: ctx.client, method: "POST", path, action, queryParams });
      } catch (error) {
        failure = error;
      }
      const after = await seatInventory(ctx.client, common).catch(() => null);
      const verified = submit.filter((id) => {
        if (!after) return false;
        const rows = after.filter((row) => row.AccountId === id);
        return revoke
          ? rows.length === 0 &&
              after.some(
                (row) =>
                  row.SeatId === preview.current.find((item) => item.accountId === id)?.seatId &&
                  row.AssignedStatus === "UNASSIGNED",
              )
          : rows.length === 1 &&
              rows[0]?.AssignedStatus === "ASSIGNED" &&
              rows[0]?.Status === "NORMAL" &&
              rows[0]?.SpecType?.toLowerCase() === ctx.flags.seatType?.toLowerCase() &&
              (!rows[0]?.WorkspaceId || rows[0].WorkspaceId === workspaceId);
      });
      const unresolved = submit.filter((id) => !verified.includes(id));
      report(
        revoke ? present(ctx, render(verified, failure)) : ctx,
        "team",
        action,
        {
          ...preview,
          verified,
          unresolved,
          retryAfterReadback: unresolved,
          automaticRetry: false,
          ...(failure
            ? {
                error:
                  failure instanceof Error ? safeMessage(failure) : "Unknown failure / 未知错误",
              }
            : {}),
        },
        unresolved.length || failure ? "pending" : "ok",
        unresolved.length || failure ? "Check list-seats before retry / 重试前请回查席位归属" : "",
        true,
        failure,
      );
    },
  });
}
