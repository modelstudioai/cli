import { BailianError, ExitCode } from "bailian-cli-core";
import type { UsageTimePeriod as Period } from "../usage/model-usage-query.ts";

const DAY = 86_400_000;
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
export type Kind = "usage" | "billing";

export function invalid(): never {
  throw new BailianError(
    "Incomplete, invalid or inconsistent analysis data. Use full daily query results with matching dates and units. / 分析数据不完整或口径不一致，请使用日期、单位匹配的完整日粒度查询结果。",
    ExitCode.USAGE,
  );
}

export function checkPeriod(raw: unknown): Period {
  if (!raw || typeof raw !== "object" || !("start" in raw) || !("end" in raw)) invalid();
  const { start, end } = raw;
  const valid = (day: unknown): day is string =>
    typeof day === "string" &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    iso(Date.parse(day)) === day;
  if (
    !valid(start) ||
    !valid(end) ||
    start > end ||
    Date.parse(end) - Date.parse(start) >= 31 * DAY
  )
    invalid();
  return { start, end };
}

export function periods(
  flags: { start?: string; end?: string; days?: number | string },
  now = new Date(),
) {
  const today = Date.parse(iso(now.getTime() + 8 * 3600_000));
  const period = checkPeriod(
    flags.start !== undefined
      ? flags
      : { start: iso(today - Number(flags.days ?? 7) * DAY), end: iso(today - DAY) },
  );
  const start = Date.parse(period.start);
  return {
    period,
    previousPeriod: {
      start: iso(start - (Date.parse(period.end) - start) - DAY),
      end: iso(start - DAY),
    },
  };
}
