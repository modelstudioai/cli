import { BailianError, type Client, type LocalizedText } from "bailian-cli-core";
import { renderGauge } from "bailian-cli-runtime";
import { formatDateTime, formatNumber } from "../shared/format.ts";
import type { TokenPlanSeatDetail } from "./types.ts";
import { callTokenPlanApi, prepareTokenPlanRequest } from "./utils.ts";

const action = "GetSubscriptionSeatDetails";
const path = "/tokenplan/subscription/seat-detail";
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
function parseSeat(item: TokenPlanSeatDetail) {
  return {
    seatId: item.SeatId!,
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
type PageItem = Pick<TokenPlanSeatDetail, "InstanceCode" | "EquityList" | "Status">;
async function pages<T extends PageItem>(
  client: Client,
  api: string,
  route: string,
  params: (page: number) => ReturnType<typeof query> | ReturnType<typeof packageQuery>,
  key: (item: T) => string | undefined,
) {
  const byId = new Map<string, T>();
  const invalidPage = () =>
    new BailianError(`${api}: Inconsistent page data. / 分页数据不完整或不一致。`);
  let total: number | undefined;
  for (let page = 1; ; page++) {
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
  return [...byId.values()];
}
async function loadPackages(client: Client) {
  const records = await pages<PageItem>(
    client,
    packagesAction,
    packagesPath,
    packageQuery,
    (item) => item.InstanceCode,
  );
  const items = records.filter((item) => item.Status === "NORMAL").map((item) => cycle(item));
  if (records.some((item) => !item.Status))
    throw new BailianError("Missing shared package status. / 未返回共享包状态。");
  const remainingCredits = sum(items, "remainingCredits");
  const totalCredits = sum(items, "totalCredits");
  const ends = items.flatMap((item) => (item.cycleEndTime === null ? [] : [item.cycleEndTime]));
  return {
    total: items.length,
    remainingCredits,
    totalCredits,
    remainingPercent: percent(remainingCredits, totalCredits),
    nearestCycleEndTime: ends.length && ends.length === items.length ? Math.min(...ends) : null,
    items,
  };
}
export async function loadTeamStatus(client: Client, seatId?: string) {
  const [records, packages] = await Promise.all([
    pages<TokenPlanSeatDetail>(
      client,
      action,
      path,
      (page) => query(page, seatId),
      (item) => (seatId && item.SeatId !== seatId ? undefined : item.SeatId),
    ),
    seatId
      ? undefined
      : loadPackages(client)
          .then((value) => ({ value, errors: [] }))
          .catch((error: unknown) => ({
            value: null,
            errors: [
              {
                source: "sharedPackages",
                message: error instanceof Error ? error.message : String(error),
              },
            ],
          })),
  ]);
  const seats = records.map(parseSeat);
  const sharedPackages = packages?.value;
  const errors = packages?.errors ?? [];
  const incomplete =
    sharedPackages?.items.some(
      (item) =>
        item.remainingCredits === null || item.totalCredits === null || item.cycleEndTime === null,
    ) ?? false;
  const assigned = seats.filter((s) => s.assignedStatus === "ASSIGNED").length;
  const unassigned = seats.filter((s) => s.assignedStatus === "UNASSIGNED").length;
  const remainingCredits = sum(seats, "remainingCredits");
  const totalCredits = sum(seats, "totalCredits");
  const missing = seats.filter(
    (s) => s.remainingCredits === null || s.totalCredits === null,
  ).length;
  return {
    edition: "team" as const,
    generatedAt: Date.now(),
    scope: seatId ? "seat" : "visible",
    partial: missing > 0 || incomplete || errors.length > 0,
    ...(packages ? { sharedPackages, errors } : {}),
    summary: {
      total: seats.length,
      assigned,
      unassigned,
      unknownAssignment: seats.length - assigned - unassigned,
      missingCredits: missing,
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
  if (!s.total)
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
    lines.push("", l("Shared packages", "团队共享用量包"));
    if (!packs)
      lines.push("  " + l("Query failed", "查询失败") + " · " + report.errors?.[0]?.message);
    else if (!packs.total)
      lines.push("  " + l("No active shared packages", "暂无生效的共享用量包"));
    else {
      lines.push(
        "  " + l("Active packages", "生效包数") + "  " + packs.total,
        "  " + quota(packs),
        "  " + l("Earliest cycle end", "最近周期结束") + "  " + time(packs.nearestCycleEndTime),
      );
      if (packs.total > 1)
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
      [seat.seatId, seat.tier, seat.status, state].filter(Boolean).join(" · "),
      "  " + quota(seat),
      "  " + l("Cycle ends", "本周期结束") + "  " + time(seat.cycleEndTime),
      "  " + l("Expires", "订阅到期") + "  " + time(seat.endTime),
    );
  }
  return lines.join("\n");
}
