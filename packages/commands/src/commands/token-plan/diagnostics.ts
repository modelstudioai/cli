import { BailianError, ExitCode, type LocalizedText } from "bailian-cli-core";
import type { PersonalStatus } from "./personal-status.ts";
import type { PromoCredits } from "./promo-credits.ts";
import type { loadTeamStatus } from "./team-status.ts";

export type Translate = (label: LocalizedText) => string;
export function failureCode(error: unknown) {
  if (error instanceof BailianError) {
    if (error.exitCode === ExitCode.AUTH || error.api?.httpStatus === 401) return "AUTH_REQUIRED";
    if (error.api?.httpStatus === 403) return "FORBIDDEN";
  }
  return "QUERY_FAILED";
}
export function check(
  source: string,
  status: string,
  reasonCode: string,
  evidence: object,
  nextAction: string,
) {
  return { source, status, reasonCode, evidence, nextAction };
}
export function contract(
  edition: string,
  scope: string,
  region: string,
  checks: ReturnType<typeof check>[],
  partial = false,
) {
  const warnings = checks
    .filter((item) =>
      ["unknown", "failed", "forbidden", "unavailable", "not_run"].includes(item.status),
    )
    .map((item) => ({
      source: item.source,
      reasonCode: item.reasonCode,
      nextAction: item.nextAction,
    }));
  const incomplete = partial || warnings.length > 0;
  return {
    schemaVersion: 1,
    edition,
    scope,
    region,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    queriedAt: new Date().toISOString(),
    timestampUnit: "ms",
    checks,
    completeness: incomplete ? "partial" : "complete",
    partial: incomplete,
    warnings,
  };
}
export function failureCheck(
  error: { source: string; message: string; reasonCode?: string },
  localize: Translate,
) {
  const auth = error.reasonCode === "AUTH_REQUIRED";
  const denied = error.reasonCode === "FORBIDDEN";
  return check(
    error.source,
    auth ? "not_run" : denied ? "forbidden" : "failed",
    error.reasonCode ?? "QUERY_FAILED",
    { message: error.message },
    localize(
      auth
        ? { "zh-CN": "请登录后重试", "en-US": "Sign in and retry" }
        : denied
          ? { "zh-CN": "请管理员核对只读权限", "en-US": "Check read access with an administrator" }
          : { "zh-CN": "稍后重试", "en-US": "Retry later" },
    ),
  );
}
export function promoCheck(promo: PromoCredits, localize: Translate) {
  const reported = promo.promoStatus === "reported";
  const absent = promo.promoStatus === "not_reported";
  return check(
    "personal.usage.promoCredits",
    reported ? "ok" : absent ? "no_data" : "unknown",
    "PROMO_" + promo.promoStatus.toUpperCase(),
    { remainingCredits: promo.promoRemainingCredits ?? null },
    reported || absent
      ? ""
      : localize({
          "en-US": "Verify promotional Credits in the subscription console.",
          "zh-CN": "请在订阅控制台核对赠送额度。",
        }),
  );
}
export function diagnose(
  personal: PersonalStatus | null | undefined,
  team: Awaited<ReturnType<typeof loadTeamStatus>> | null | undefined,
  localize: Translate,
  now = Date.now(),
) {
  const label = (english: string, chinese: string) =>
    localize({ "en-US": english, "zh-CN": chinese });
  const checks: ReturnType<typeof check>[] = [];
  const unknown = label(
    "Cannot confirm. Check subscription and quota in the console.",
    "无法判断，请在控制台核对订阅和额度。",
  );
  const active = label("Quota available. No model call was made.", "额度可用，未发起模型调用。");
  if (personal !== undefined) {
    const plan = personal?.subscription;
    const usage = personal?.usage;
    const balance = usage?.per1MonthRemainingCredits;
    const windows = usage?.windows ?? [];
    const exhausted = windows.filter((row) => row.percentage !== undefined && row.percentage >= 1);
    const promo = usage?.promoRemainingCredits;
    const extra = personal?.addons;
    const evidence = {
      subscription: plan?.status ?? null,
      expiresAt: plan?.endTime ?? null,
      remainingCredits: balance ?? null,
      windows,
      addonCredits: extra?.remainingCredits ?? null,
      promoRemainingCredits: promo ?? null,
    };
    function add(status: string, code: string, action: string) {
      checks.push(check("personal", status, code, evidence, action));
    }
    if (plan?.endTime && plan.endTime <= now)
      add(
        "expired",
        "SUBSCRIPTION_EXPIRED",
        label("Expired. Renew to restore access.", "订阅已到期，请续费。"),
      );
    else if (plan?.status === "INVALID" && !plan.specCode && !plan.endTime)
      add(
        "unsubscribed",
        "NO_ACTIVE_SUBSCRIPTION",
        label("No active subscription. Check available plans.", "无有效订阅，请查看套餐目录。"),
      );
    else if (plan?.status !== "VALID" || !plan.endTime || (plan.startTime ?? 0) > now)
      add("unknown", "SUBSCRIPTION_UNVERIFIED", unknown);
    else if (exhausted.length || balance === 0) {
      if (promo !== undefined && promo > 0) {
        // A promotional balance does not prove that a separate rolling limit can be bypassed.
        const limited = windows.some(
          (row) =>
            (row.key !== "per1Month" &&
              (row.percentage === undefined || row.percentage < 0 || row.percentage >= 1)) ||
            (row.resetTime !== undefined && row.resetTime <= now),
        );
        if (limited)
          add(
            "unknown",
            "PROMO_COVERAGE_UNVERIFIED",
            label(
              "Promotional Credits remain. Check quota windows and reset times.",
              "赠送额度仍有余额，请核对各周期的限额和重置时间。",
            ),
          );
        else
          add(
            "available",
            "PROMO_AVAILABLE",
            label(
              "Base quota depleted. Promotional Credits remain and apply before add-ons.",
              "套餐内额度已用完，仍有赠送额度，优先于额外用量包抵扣。",
            ),
          );
      } else if (
        extra?.activeCount &&
        extra.remainingCredits &&
        extra.remainingCredits > 0 &&
        (!extra.nearestExpireTime || extra.nearestExpireTime > now)
      )
        add(
          "unknown",
          "ADDON_AVAILABLE",
          label(
            "Base quota depleted. Check add-on coverage.",
            "基础额度耗尽，额外包有余额，请核对适用范围。",
          ),
        );
      else if (extra?.activeCount !== 0 && extra?.remainingCredits !== 0)
        add("unknown", "ADDON_UNVERIFIED", unknown);
      else if (promo === undefined)
        add(
          "unknown",
          "PROMO_UNVERIFIED",
          label(
            "Base quota depleted. Promotional balance unknown, check the subscription console.",
            "套餐内额度已用完，赠送余额未知，请到订阅控制台核对。",
          ),
        );
      else
        add(
          "exhausted",
          "QUOTA_EXHAUSTED",
          label(
            "Quota depleted. Check reset times or add-on options.",
            "额度耗尽，请查看各窗口重置时间或加购额外包。",
          ),
        );
    } else if (
      ((balance !== undefined && balance > 0) ||
        windows.some(
          (row) => row.percentage !== undefined && row.percentage >= 0 && row.percentage < 1,
        )) &&
      windows.every(
        (row) =>
          row.percentage !== undefined &&
          row.percentage >= 0 &&
          (!row.resetTime || row.resetTime > now),
      )
    )
      add("available", "QUOTA_REMAINING", active);
    else add("unknown", "QUOTA_UNVERIFIED", unknown);
  }
  if (team !== undefined) {
    const own =
      team?.seats.filter((seat) => seat.mine === true && seat.assignedStatus === "ASSIGNED") ?? [];
    const current = own.filter(
      (seat) =>
        seat.status === "NORMAL" &&
        seat.endTime &&
        seat.endTime > now &&
        (!seat.startTime || seat.startTime <= now) &&
        seat.cycleEndTime &&
        seat.cycleEndTime > now,
    );
    const packs = team?.sharedPackages;
    const evidence = {
      visible: team?.summary.total ?? null,
      seatIds: own.map((seat) => seat.seatId),
      balances: own.map(({ seatId, remainingCredits, cycleEndTime, endTime }) => ({
        seatId,
        remainingCredits,
        cycleEndTime,
        endTime,
      })),
      sharedCredits: packs?.remainingCredits ?? null,
      expiresAt: team?.subscriptionStats?.endTime ?? null,
    };
    function add(status: string, code: string, action: string) {
      checks.push(check("team", status, code, evidence, action));
    }
    if (current.some((seat) => (seat.remainingCredits ?? 0) > 0))
      add("available", "OWN_SEAT_REMAINING", active);
    else if (
      (own.length && own.every((seat) => seat.endTime && seat.endTime <= now)) ||
      (!own.length && evidence.expiresAt && evidence.expiresAt <= now)
    )
      add(
        "expired",
        "SEAT_EXPIRED",
        label("Expired. Ask an administrator to renew.", "已到期，请联系管理员续费。"),
      );
    else if (
      current.length &&
      current.length === own.length &&
      current.every((seat) => seat.remainingCredits === 0)
    ) {
      if (packs?.total === 0 || packs?.remainingCredits === 0)
        add(
          "exhausted",
          "TEAM_EXHAUSTED",
          label(
            "Quota depleted. Wait for reset or contact an administrator.",
            "额度耗尽，请等待刷新或联系管理员。",
          ),
        );
      else
        add(
          "unknown",
          "SHARED_COVERAGE_UNVERIFIED",
          label(
            "Check shared package coverage with an administrator.",
            "席位额度耗尽，请联系管理员核对共享包适用范围。",
          ),
        );
    } else if (team?.summary.total && team.summary.total === team.summary.unassigned)
      add(
        "unassigned",
        "VISIBLE_SEATS_UNASSIGNED",
        label(
          "Visible seats are unassigned. Contact an administrator.",
          "可见席位未分配，请联系管理员。",
        ),
      );
    else if (
      team?.summary.total === 0 &&
      team.subscriptionStats?.tiers.length === 0 &&
      !team.filters
    )
      add(
        "no_data",
        "NO_VISIBLE_SEATS",
        label(
          "No visible seats. Ask an administrator to verify access.",
          "未查到可见席位，请联系管理员核实。",
        ),
      );
    else
      add(
        "unknown",
        "OWN_SEAT_UNVERIFIED",
        label(
          "Cannot confirm your seat and balance. Contact an administrator.",
          "无法确认本人席位及可用额度，请联系管理员。",
        ),
      );
  }
  return checks;
}
