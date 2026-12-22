import { replaceModels } from "./model-names.ts";
import { invalid } from "./period.ts";
import type { UsageTimePeriod } from "../usage/model-usage-query.ts";

type Group = { key: string; amount: number | string };
export type BillTrend = {
  costTotals?: { currency?: string; amount?: string | number };
  groupByTotal?: Group[];
};
const remainder = "DIMENSION_GROUP_OTHERS_VALUE";
const limit = 10;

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
    const groups = bill.groupByTotal!;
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
      // The original total and daily points remain authoritative. Split
      // recovered groups out of Other exactly once, never synthesize zeroes.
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
