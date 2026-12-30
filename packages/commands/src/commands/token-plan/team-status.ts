import { safeMessage } from "./privacy.ts";
import { querySource, roleName } from "./query-source.ts";
import { seatAccess } from "./access.ts";
import type { loadAccount } from "./account/get.ts";
import { summaryRequests, loadBillingStats, loadBillingQuota } from "./bss-summary.ts";
import { failureCode } from "./diagnostics.ts";
import { BailianError, type Client, type LocalizedText } from "bailian-cli-core";
import { renderGauge } from "bailian-cli-runtime";
import { formatDateTime, formatNumber } from "../shared/format.ts";
import type { TokenPlanSeatDetail } from "./types.ts";
import { callTokenPlanApi, prepareTokenPlanRequest } from "./utils.ts";

const action = "GetSubscriptionSeatDetails";
const path = "/tokenplan/subscription/seat-detail";
const statsAction = "GetSubscriptionStats";
const statsPath = "/tokenplan/subscription/stats";
interface Stats {
  SubscriptionStartTime?: number;
  SubscriptionEndTime?: number;
  Items?: {
    SeatType?: string;
    TotalSeats?: number;
    AssignedSeats?: number;
    SeatCredits?: number;
    SeatRemainingCredits?: number;
    SeatRefreshTime?: number;
  }[];
}
async function loadStats(client: Client) {
  const response = await callTokenPlanApi<{ Success?: boolean; Data?: Stats; Message?: string }>({
    client,
    action: statsAction,
    path: statsPath,
    method: "GET",
    queryParams: {},
  });
  const data = response.Data;
  if (response.Success === false || !Array.isArray(data?.Items))
    throw new BailianError(
      response.Message || "Missing subscription statistics. / 未返回订阅汇总。",
    );
  return {
    startTime: timestamp(data.SubscriptionStartTime),
    endTime: timestamp(data.SubscriptionEndTime),
    tiers: data.Items.map((row) => ({
      tier: row.SeatType ?? null,
      total: amount(row.TotalSeats),
      assigned: amount(row.AssignedSeats),
      remainingCredits: amount(row.SeatRemainingCredits),
      totalCredits: amount(row.SeatCredits),
      resetTime: timestamp(row.SeatRefreshTime),
    })),
  };
}
const packagesAction = "ListSubscriptionSharedPackages";
const packagesPath = "/tokenplan/subscription/shared-packages";
function packageQuery(page: number) {
  return { PageNo: String(page), PageSize: "20", StatusList: ["NORMAL"] };
}
function query(page: number, seatId?: string) {
  return {
    PageNo: String(page),
    PageSize: "20",
    StatusListStr: JSON.stringify(["CREATING", "NORMAL", "LIMIT"]),
    ...(seatId ? { SeatId: seatId } : {}),
  };
}
export function teamPreview(client: Client, seatId?: string) {
  const params = query(1, seatId);
  return {
    requests: [
      {
        action,
        method: "GET",
        endpoint: prepareTokenPlanRequest(client, path, params).endpoint,
        query: params,
      },
      ...(seatId
        ? []
        : [
            {
              action: packagesAction,
              method: "GET",
              endpoint: prepareTokenPlanRequest(client, packagesPath, packageQuery(1)).endpoint,
              query: packageQuery(1),
            },
            {
              action: statsAction,
              when: "GetSeatSubscriptionSummary failed",
              method: "GET",
              endpoint: prepareTokenPlanRequest(client, statsPath, {}).endpoint,
            },
            ...Object.values(summaryRequests(client)).map(
              ({ host, path, queryParams, ...request }) => ({
                ...request,
                endpoint: "https://" + client.resolveOpenApiHost(host) + path,
                query: queryParams,
              }),
            ),
          ]),
    ],
  };
}
function amount(n: unknown) {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
}
function timestamp(n: unknown) {
  return typeof n === "number" && n > 0 && Number.isFinite(new Date(n).getTime()) ? n : null;
}
function percent(remaining: number | null, total: number | null) {
  return remaining !== null && total !== null && total > 0 && remaining <= total
    ? Math.round((remaining / total) * 1000) / 10
    : null;
}
function cycle(item: Pick<TokenPlanSeatDetail, "EquityList">) {
  const credits = item.EquityList?.find((e) => e.EquityType === "CREDITS");
  const remainingCredits = amount(credits?.CycleSurplusValue);
  const totalCredits = amount(credits?.CycleTotalValue);
  return {
    remainingCredits,
    totalCredits,
    remainingPercent: percent(remainingCredits, totalCredits),
    cycleEndTime: timestamp(credits?.CycleEndTime),
  };
}
export function equities(item: Pick<TokenPlanSeatDetail, "EquityList">) {
  return (
    item.EquityList?.map((row) => ({
      type: row.EquityType ?? null,
      unit: row.EquityUnit ?? row.EquityType ?? null,
      cycleId: row.CycleInstanceId ?? null,
      start: timestamp(row.CycleStartTime),
      end: timestamp(row.CycleEndTime),
      total: amount(row.CycleTotalValue),
      remaining: amount(row.CycleSurplusValue),
    })) ?? null
  );
}
function parseSeat(item: TokenPlanSeatDetail, accountId?: string) {
  return {
    seatId: item.SeatId!,
    equities: equities(item),
    mine:
      item.AssignedStatus === "UNASSIGNED"
        ? false
        : accountId && item.AccountId
          ? item.AccountId === accountId
          : null,
    startTime: timestamp(item.StartTime),
    tier: item.SpecType ?? null,
    status: item.Status ?? null,
    assignedStatus: item.AssignedStatus ?? null,
    ...cycle(item),
    endTime: timestamp(item.EndTime),
  };
}
type Seat = ReturnType<typeof parseSeat>;
function sum(seats: ReturnType<typeof cycle>[], key: "remainingCredits" | "totalCredits") {
  if (!seats.length) return null;
  let value = 0;
  for (const seat of seats) {
    const n = seat[key];
    if (n === null) return null;
    value += n;
  }
  return value;
}
type PageItem = Pick<
  TokenPlanSeatDetail,
  "InstanceCode" | "EquityList" | "Status" | "EndTime" | "StartTime"
>;
export async function pages<T extends PageItem>(
  client: Client,
  api: string,
  route: string,
  params: (page: number) => import("bailian-cli-core").AcsQueryParams,
  key: (item: T) => string | undefined,
) {
  const byId = new Map<string, T>();
  const invalidPage = () =>
    new BailianError(`${api}: Inconsistent page data. / 分页数据不完整或不一致。`);
  let total: number | undefined;
  let page = 1;
  for (; ; page++) {
    const response = await callTokenPlanApi<{
      Success?: boolean;
      Message?: string;
      Code?: string;
      Data?: { Items?: T[]; Total?: number; PageNo?: number };
    }>({ client, action: api, path: route, method: "GET", queryParams: params(page) });
    if (response.Success === false)
      throw new BailianError(response.Message || response.Code || action);
    const data = response.Data;
    if (
      !data ||
      !Array.isArray(data.Items) ||
      typeof data.Total !== "number" ||
      !Number.isSafeInteger(data.Total) ||
      data.Total < 0 ||
      (data.PageNo !== undefined && data.PageNo !== page) ||
      (total !== undefined && data.Total !== total)
    )
      throw invalidPage();
    total = data.Total;
    for (const item of data.Items) {
      const id = item && key(item);
      if (!id || byId.has(id)) throw invalidPage();
      byId.set(id, item);
    }
    if (byId.size === total) break;
    if (!data.Items.length || byId.size > total) throw invalidPage();
  }
  return { items: [...byId.values()], pages: page };
}
async function loadPackages(client: Client) {
  const { items: records, pages: pageCount } = await pages<PageItem>(
    client,
    packagesAction,
    packagesPath,
    packageQuery,
    (item) => item.InstanceCode,
  );
  const items = records
    .filter((item) => item.Status === "NORMAL")
    .map((item) => ({
      status: item.Status,
      equities: equities(item),
      ...cycle(item),
      startTime: timestamp(item.StartTime),
      endTime: timestamp(item.EndTime),
    }));
  if (records.some((item) => !item.Status))
    throw new BailianError("Missing shared package status. / 未返回共享包状态。");
  const remainingCredits = sum(items, "remainingCredits");
  const totalCredits = sum(items, "totalCredits");
  const ends = items.flatMap((item) => (item.cycleEndTime === null ? [] : [item.cycleEndTime]));
  return {
    total: items.length,
    pages: pageCount,
    nearestExpireTime: nearest(items),
    remainingCredits,
    totalCredits,
    remainingPercent: percent(remainingCredits, totalCredits),
    nearestCycleEndTime: ends.length && ends.length === items.length ? Math.min(...ends) : null,
    items,
  };
}
function nearest(items: { endTime: number | null }[]) {
  return items.length && items.every((item) => item.endTime !== null)
    ? Math.min(...items.map((item) => item.endTime!))
    : null;
}
export async function loadTeamStatus(
  client: Client,
  seatId?: string,
  identity?: ReturnType<typeof loadAccount>,
  filters?: { tier?: string; assignment?: string },
) {
  const billing = seatId ? undefined : summaryRequests(client);
  const [details, packs, groups, account, seatBalance, packBalance] = await Promise.allSettled([
    pages<TokenPlanSeatDetail>(
      client,
      action,
      path,
      (page) => query(page, seatId),
      (item) => (seatId && item.SeatId !== seatId ? undefined : item.SeatId),
    ),
    seatId ? undefined : loadPackages(client),
    billing ? loadBillingStats(client, billing.tiers) : undefined,
    identity,
    billing ? loadBillingQuota(client, billing.seats) : undefined,
    billing ? loadBillingQuota(client, billing.packages) : undefined,
  ]);
  const [stats] =
    groups.status === "rejected" ? await Promise.allSettled([loadStats(client)]) : [groups];
  const seatQuota = seatBalance.status === "fulfilled" ? seatBalance.value : null;
  const packQuota = packBalance.status === "fulfilled" ? packBalance.value : null;
  if (
    details.status === "rejected" &&
    (seatId ||
      (packs.status === "rejected" && stats.status === "rejected" && !seatQuota && !packQuota))
  )
    throw details.reason;
  const errors = [
    ["seats", details],
    ["sharedPackages", packs],
    ["subscriptionStats", stats],
    ["GetSeatSubscriptionSummary", groups],
    ["GetSubscriptionSummary.seats", seatBalance],
    ["GetSubscriptionSummary.sharedPackages", packBalance],
  ] as const;
  const failures: { source: string; message: string; reasonCode: string }[] = errors.flatMap(
    ([source, result]) =>
      result.status === "rejected"
        ? [
            {
              source,
              reasonCode: failureCode(result.reason),
              message: safeMessage(result.reason),
            },
          ]
        : [],
  );
  if (account.status === "rejected")
    failures.push({
      source: "account",
      reasonCode: failureCode(account.reason),
      message: safeMessage(account.reason),
    });
  const access = await seatAccess(
    client,
    account.status === "fulfilled" ? account.value : undefined,
  );
  const role = access.role;
  const member = !access.organizationWide;
  if (member && role !== "ORG_MEMBER" && account.status !== "rejected")
    failures.push({
      source: "account",
      reasonCode: "ROLE_UNVERIFIED",
      message: "Cannot verify organization access / 无法核验组织权限",
    });
  const visibleFailures = failures.filter(
    (row) =>
      !(
        member &&
        row.reasonCode === "FORBIDDEN" &&
        row.source !== "account" &&
        row.source !== "seats"
      ),
  );
  const restricted = failures
    .filter((row) => !visibleFailures.includes(row))
    .map((row) => row.source);
  if (member && !restricted.includes("sharedPackages")) restricted.push("sharedPackages");
  const records = details.status === "fulfilled" ? details.value.items : [];
  const visibleSeats = records
    .filter(
      (row) =>
        !member ||
        (!!access.self && row.AccountId === access.self && row.AssignedStatus === "ASSIGNED"),
    )
    .map((item) =>
      parseSeat(item, account.status === "fulfilled" ? account.value?.accountId : undefined),
    );
  const fallbackQuota =
    details.status === "fulfilled" && !seatId && !seatQuota
      ? {
          total: visibleSeats.length,
          remainingCredits: sum(visibleSeats, "remainingCredits"),
          totalCredits: sum(visibleSeats, "totalCredits"),
          nearestExpireTime: nearest(visibleSeats),
        }
      : null;
  const seats = visibleSeats.filter(
    (item) =>
      (!filters?.tier || item.tier === filters.tier) &&
      (!filters?.assignment || item.assignedStatus === filters.assignment),
  );
  const packageDetails = packs.status === "fulfilled" ? packs.value : null;
  const sharedPackages = member
    ? null
    : packQuota
      ? {
          pages: packageDetails?.pages ?? null,
          items: packageDetails?.items ?? [],
          nearestCycleEndTime: packageDetails?.nearestCycleEndTime ?? null,
          ...packQuota,
          remainingPercent: percent(packQuota.remainingCredits, packQuota.totalCredits),
        }
      : packageDetails;
  const sharedPackageDetails =
    member || seatId
      ? undefined
      : {
          source: packagesAction,
          status: !packageDetails
            ? "unavailable"
            : packQuota && packQuota.total !== packageDetails.total
              ? "count_mismatch"
              : "reported",
          activeCount: packageDetails?.total ?? null,
          summaryCount: packQuota?.total ?? null,
        };
  const subscriptionStats = stats.status === "fulfilled" ? stats.value : null;
  const incomplete =
    sharedPackages?.items.some(
      (item) =>
        item.remainingCredits === null || item.totalCredits === null || item.cycleEndTime === null,
    ) ?? false;
  const assigned = seats.filter((s) => s.assignedStatus === "ASSIGNED").length;
  const unassigned = seats.filter((s) => s.assignedStatus === "UNASSIGNED").length;
  // A product-wide BSS balance never describes a filtered set or an individual seat.
  const useBilling =
    seatQuota &&
    !member &&
    !filters &&
    (details.status === "rejected" || seatQuota.total === seats.length);
  const remainingCredits = useBilling ? seatQuota.remainingCredits : sum(seats, "remainingCredits");
  const totalCredits = useBilling ? seatQuota.totalCredits : sum(seats, "totalCredits");
  const sources =
    seatId || member
      ? undefined
      : {
          subscriptionStats: subscriptionStats
            ? groups.status === "fulfilled"
              ? "GetSeatSubscriptionSummary"
              : statsAction
            : null,
          seatQuota: seatQuota ? "GetSubscriptionSummary" : fallbackQuota ? action : null,
          sharedPackages: packQuota
            ? "GetSubscriptionSummary"
            : packageDetails
              ? packagesAction
              : null,
        };
  const missing = seats.filter(
    (s) => s.remainingCredits === null || s.totalCredits === null,
  ).length;
  return {
    edition: "team" as const,
    generatedAt: Date.now(),
    scope: seatId ? "seat" : "visible",
    restricted,
    visibility: member ? "self" : "organization",
    role: role ?? "unknown",
    partial:
      missing > 0 ||
      incomplete ||
      sharedPackageDetails?.status === "count_mismatch" ||
      visibleFailures.length > 0,
    seatPages: !member && details.status === "fulfilled" ? details.value.pages : null,
    errors: visibleFailures,
    ...(seatId
      ? {}
      : {
          sharedPackages,
          sharedPackageDetails,
          subscriptionStats: member ? null : subscriptionStats,
          sources,
          seatQuota: member ? null : (seatQuota ?? fallbackQuota),
        }),
    harness: { status: "not_applicable" },
    filters,
    summary: {
      source: useBilling
        ? "GetSubscriptionSummary"
        : details.status === "fulfilled"
          ? action
          : null,
      nearestExpireTime: useBilling ? seatQuota.nearestExpireTime : nearest(seats),
      total: details.status === "fulfilled" ? seats.length : useBilling ? seatQuota.total : null,
      assigned: details.status === "fulfilled" ? assigned : null,
      unassigned: details.status === "fulfilled" ? unassigned : null,
      unknownAssignment:
        details.status === "fulfilled" ? seats.length - assigned - unassigned : null,
      missingCredits: details.status === "fulfilled" ? missing : null,
      remainingCredits,
      totalCredits,
      remainingPercent: percent(remainingCredits, totalCredits),
    },
    seats,
  };
}
export function renderTeamStatus(
  report: Awaited<ReturnType<typeof loadTeamStatus>>,
  localize: (t: LocalizedText) => string,
) {
  const l = (en: string, zh: string) => localize({ "en-US": en, "zh-CN": zh });
  const time = (n: number | null) => (n === null ? "—" : formatDateTime(n));
  const number = (n: number | null) => (n === null ? "—" : formatNumber(n));
  const quota = (s: Pick<Seat, "remainingCredits" | "totalCredits" | "remainingPercent">) => {
    const p = s.remainingPercent;
    return [
      l("Credits remaining / total", "Credits 剩余 / 总量"),
      number(s.remainingCredits) + " / " + number(s.totalCredits),
      p === null ? "" : renderGauge(p, l(`${p}% remaining`, `剩余 ${p}%`)).colored,
    ]
      .filter(Boolean)
      .join("  ");
  };
  const lines = [l("Token Plan Team", "Token Plan 团队版") + " · " + time(report.generatedAt)];
  const s = report.summary;
  const stats = report.subscriptionStats;
  if (report.sources) {
    const sources = report.sources;
    lines.push(
      l("Sources (tiers / seats / shared)", "来源（档位 / 席位总额 / 共享包）") +
        "  " +
        [sources.subscriptionStats, sources.seatQuota, sources.sharedPackages]
          .map((source) => (source ? querySource(source, localize) : "—"))
          .join(" / "),
    );
    if (report.errors.some((error) => error.source.startsWith("Get")))
      lines.push(
        l(
          "BSS summary incomplete. Available fallback data is shown.",
          "BSS 汇总不完整，已尝试降级查询。",
        ),
      );
    if (
      report.seatQuota &&
      (report.filters || s.source !== sources.seatQuota || report.seatPages === null)
    ) {
      const balance = report.seatQuota;
      lines.push(
        (sources.seatQuota === action
          ? l("All visible seat Credits remaining / total", "全部可见席位 Credits 剩余 / 总量")
          : l("Team seat Credits remaining / total", "团队席位 Credits 剩余 / 总量")) +
          "  " +
          number(balance.remainingCredits) +
          " / " +
          number(balance.totalCredits),
      );
    }
  }
  if (stats) {
    lines.push(l("Subscription expires", "订阅到期") + "  " + time(stats.endTime));
    for (const tier of stats.tiers)
      lines.push(
        [
          tier.tier,
          l("Assigned / total", "已分配 / 总席位") +
            " " +
            number(tier.assigned) +
            " / " +
            number(tier.total),
          l("Credits remaining", "剩余 Credits") + " " + number(tier.remainingCredits),
          l("Resets", "刷新") + " " + time(tier.resetTime),
        ].join(" · "),
      );
  }
  lines.push(
    l("Visibility", "可见范围") +
      "  " +
      (report.visibility === "self"
        ? l("Only me", "仅本人")
        : l("Entire organization", "整个组织")) +
      " · " +
      roleName(report.role, localize),
    l("Personal tool benefits do not apply to teams.", "个人附赠工具权益不适用于团队版。"),
  );
  if (s.nearestExpireTime)
    lines.push(l("Nearest seat expiration", "席位最近到期") + " " + time(s.nearestExpireTime));
  for (const error of report.errors ?? [])
    if (error.source !== "sharedPackages" || report.sharedPackages)
      lines.push(querySource(error.source, localize) + " · " + error.message);
  if (report.errors.some((error) => error.source === "seats"))
    lines.push(l("Seat query failed", "席位查询失败"));
  else if (!s.total)
    lines.push(l("No matching active seats visible.", "未查到可见且符合条件的有效席位。"));
  else if (report.scope === "visible") {
    lines.push(
      "",
      l(
        `Visible seats: ${s.total} · Assigned: ${s.assigned} · Unassigned: ${s.unassigned}`,
        `可见席位 ${s.total} · 已分配 ${s.assigned} · 未分配 ${s.unassigned}`,
      ),
    );
    if (s.unknownAssignment)
      lines.push(l("Assignment unknown", "分配状态未知") + " " + s.unknownAssignment);
    lines.push(quota(s));
  }
  if (s.missingCredits)
    lines.push(
      l(
        "Some seat quotas are missing. Dashes indicate missing data.",
        "部分席位额度未返回，缺失值以 — 表示。",
      ),
    );
  if (report.scope === "visible") {
    const packs = report.sharedPackages;
    if (report.sharedPackageDetails?.status === "count_mismatch")
      lines.push(
        l("Shared package details and billing counts differ.", "共享包明细与账务汇总数量不一致。"),
      );
    lines.push("", l("Shared packages", "团队共享用量包"));
    if (!packs && report.restricted.includes("sharedPackages"))
      lines.push(l("Outside member scope", "当前成员不可见"));
    else if (!packs)
      lines.push(
        "  " +
          l("Query failed", "查询失败") +
          " · " +
          report.errors?.find((item) => item.source === "sharedPackages")?.message,
      );
    else if (!packs.total && !packs.items.length)
      lines.push("  " + l("No active shared packages", "暂无生效的共享用量包"));
    else {
      lines.push(
        "  " + l("Pages read", "已读页数") + "  " + (packs.pages ?? "—"),
        "  " + l("Active packages", "生效包数") + "  " + packs.total,
        "  " + quota(packs),
        "  " + l("Earliest cycle end", "最近周期结束") + "  " + time(packs.nearestCycleEndTime),
      );
      if (packs.nearestExpireTime)
        lines.push(l("Next expiration", "最近到期") + " " + time(packs.nearestExpireTime));
      packs.items.forEach((item, index) =>
        lines.push(
          "  #" + (index + 1) + "  " + quota(item),
          "    " + l("Cycle ends", "本周期结束") + "  " + time(item.cycleEndTime),
        ),
      );
    }
  }
  for (const seat of report.seats) {
    const state =
      seat.assignedStatus === "ASSIGNED"
        ? l("Assigned", "已分配")
        : seat.assignedStatus === "UNASSIGNED"
          ? l("Unassigned", "未分配")
          : l("Unknown assignment", "分配状态未知");
    lines.push(
      "",
      [
        seat.seatId,
        seat.tier,
        seat.status === "NORMAL" ? l("Active", "正常") : seat.status,
        state,
        seat.assignedStatus === "ASSIGNED"
          ? seat.mine === null
            ? l("Unknown owner", "归属未知")
            : seat.mine
              ? l("My seat", "本人")
              : l("Other", "非本人")
          : "",
      ]
        .filter(Boolean)
        .join(" · "),
      "  " + quota(seat),
      "  " + l("Cycle ends", "本周期结束") + "  " + time(seat.cycleEndTime),
      "  " + l("Expires", "订阅到期") + "  " + time(seat.endTime),
    );
  }
  return lines.join("\n");
}
