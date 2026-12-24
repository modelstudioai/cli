import { replaceModels } from "./model-names.ts";
import { invalid } from "./period.ts";
import type { UsageTimePeriod } from "../usage/model-usage-query.ts";

type Group = { key: string; amount: number | string };
type Day = {
  period: string;
  periodDetails?: Group[];
  total?: { amount?: number | string; currency?: string };
};
export type BillTrend = {
  resultByTime?: Day[];
  costTotals?: { currency?: string; amount?: string | number };
  groupByTotal?: Group[];
};
const remainder = "DIMENSION_GROUP_OTHERS_VALUE";
const limit = 10;

// Supplementary queries can omit zero days or return dates in a different
// order. Reconcile each recovered model before using it for peak attribution.
function splitDaily(bill: BillTrend, detail: BillTrend, extra: Group[]) {
  if (!extra.length || !Array.isArray(bill.resultByTime) || !bill.resultByTime.length) return;
  const days = new Map(
    bill.resultByTime.map((day) => [String(day?.period).replaceAll("-", ""), day]),
  );
  const remaining = new Map(extra.map((item) => [item.key, Number(item.amount)]));
  const reconcile = () => {
    if (!Array.isArray(detail.resultByTime)) return false;
    for (const point of detail.resultByTime) {
      const date = String(point?.period).replaceAll("-", "");
      const day = days.get(date);
      if (!day || !Array.isArray(day.periodDetails) || !Array.isArray(point?.periodDetails))
        return false;
      days.delete(date);
      const groups = day.periodDetails.map((row) => ({ ...row }));
      let added = 0;
      const other = groups.find((row) => row.key === remainder);
      const seen = new Set<string>();
      for (const item of point.periodDetails) {
        if (item?.amount == null || seen.has(item.key)) return false;
        seen.add(item.key);
        const amount = Number(item.amount);
        const balance = remaining.get(item.key);
        if (balance === undefined || !Number.isFinite(amount) || amount < 0) return false;
        remaining.set(item.key, balance - amount);
        added += amount;
        const existing = groups.find((row) => row.key === item.key);
        if (existing) {
          if (Math.abs(Number(existing.amount) - amount) > 1e-6) return false;
        } else if (amount) {
          if (!other || Number(other.amount) < amount - 1e-6) return false;
          other.amount = Number(Math.max(0, Number(other.amount) - amount).toFixed(12));
          groups.push(item);
        }
      }
      if (point.total?.currency && point.total.currency !== bill.costTotals?.currency) return false;
      if (point.total?.amount != null && !(Math.abs(added - Number(point.total.amount)) <= 1e-6))
        return false;
      day.periodDetails = groups.filter((row) => row.key !== remainder || Number(row.amount) !== 0);
    }
    // A missing supplemental date can only stand for a zero day. Check
    // the original rows too, since daily top models can differ from the period.
    for (const day of days.values()) {
      if (day.periodDetails?.some((row) => remaining.has(row.key) && Number(row.amount) !== 0))
        return false;
    }
    return [...remaining.values()].every((value) => Math.abs(value) <= 1e-6);
  };
  // Preserve original daily totals and the peak date even when the group
  // breakdown can no longer be proved consistent with the period breakdown.
  if (!reconcile()) for (const day of bill.resultByTime) delete day?.periodDetails;
}

export async function includeRequestedModels(
  question: string,
  bills: (BillTrend & { period: UsageTimePeriod })[],
  known: Set<string>,
  candidates: (range: UsageTimePeriod) => Promise<string[]>,
  query: (range: UsageTimePeriod, baseModel: string) => Promise<BillTrend>,
) {
  const truncated = bills.filter(
    ({ groupByTotal: groups }) =>
      Array.isArray(groups) &&
      (groups.length >= limit || groups.some((row) => row.key === remainder)),
  );
  if (!truncated.length) return;
  for (const bill of bills)
    for (const row of bill.groupByTotal ?? []) {
      if (row.key !== remainder && typeof row.key === "string" && row.key) known.add(row.key);
    }
  // A billed base model may have no online inference row. Resolve codes
  // locally against billing candidates, never send the question to OpenAPI.
  const requested = new Set<string>();
  const remaining = replaceModels(question, known, (name) => {
    requested.add(name);
    return "";
  });
  if (/[a-z]/i.test(remaining)) {
    for (const bill of truncated) {
      for (const name of await candidates(bill.period)) known.add(name);
    }
    requested.clear();
    replaceModels(question, known, (name) => {
      requested.add(name);
      return "";
    });
  }
  for (const bill of truncated) {
    const groups = bill.groupByTotal!.map((group) => ({ ...group }));
    const missing = [...requested].filter(
      (name) => !groups.some((row) => row.key === name) && !name.includes(","),
    );
    for (let offset = 0; offset < missing.length; offset += limit) {
      const batch = missing.slice(offset, offset + limit);
      const detail = await query(bill.period, batch.join(","));
      if (
        !Array.isArray(detail.groupByTotal) ||
        bill.costTotals?.currency !== detail.costTotals?.currency
      )
        invalid();
      const extra = detail.groupByTotal;
      if (extra.some((row) => !batch.includes(row.key))) invalid();
      const added = extra.reduce((sum, row) => sum + Number(row.amount), 0);
      if (
        !Number.isFinite(added) ||
        !Number.isFinite(Number(detail.costTotals?.amount)) ||
        Math.abs(added - Number(detail.costTotals?.amount)) > 1e-6
      )
        invalid();
      splitDaily(bill, detail, extra);
      // Split recovered groups out of Other exactly once, never synthesize zeroes.
      const other = groups.find((row) => row.key === remainder);
      if (other) {
        const balance = Number(other.amount) - added;
        if (balance < -1e-6) invalid();
        other.amount = Number(Math.max(0, balance).toFixed(12));
      } else if (
        groups.reduce((sum, row) => sum + Number(row.amount), added) >
        Number(bill.costTotals?.amount) + 1e-6
      )
        invalid();
      groups.push(...extra);
    }
    bill.groupByTotal = groups.filter((row) => row.key !== remainder || Number(row.amount) !== 0);
  }
}
