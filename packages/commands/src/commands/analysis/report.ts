import type { Facts } from "./facts.ts";

type Comparison = { current: number; previous?: number; delta?: number; changePercent?: number };
export const format = (value: number) =>
  value.toLocaleString("en-US", { maximumFractionDigits: Math.abs(value) < 0.01 ? 12 : 2 });
const share = (value?: number) => (value === undefined ? "" : " (" + format(value) + "%)");
function movement(item: Comparison, unit: string) {
  const prior = item.previous === undefined ? "" : format(item.previous) + " → ";
  const diff =
    item.delta === undefined
      ? ""
      : " · " + (item.delta > 0 ? "+" : "") + format(item.delta) + share(item.changePercent);
  return prior + format(item.current) + " " + unit + diff;
}

// The terminal and JSON use the same locally computed evidence. A peak day's
// overall share must not be attributed to a single model within that day.
export function evidenceLines(facts: Facts, zh: boolean) {
  const lines: string[] = [];
  const bill = facts.billing;
  const usage = facts.usage;
  const unit = (code: string, raw: string) =>
    zh
      ? ((
          {
            MODEL_USAGE_CALL_COUNT: "次调用",
            TOKEN: "Tokens",
            MEDIA_DURATION: "秒",
            IMAGE_COUNT: "张",
          } as Record<string, string>
        )[code] ?? raw)
      : raw;
  if (bill) {
    const { currency, peak } = bill;
    const money = (amount: number) => format(amount) + " " + currency;
    lines.push((zh ? "账单金额" : "Bill") + "  " + movement(bill, currency));
    const highest = bill.groups[0];
    const change = (bill.delta ?? 0) < 0 ? bill.drivers?.decrease : bill.drivers?.increase;
    const top = bill.groups.find((item) => item.name === change?.name) ?? highest;
    if (highest && top !== highest)
      lines.push(
        (zh ? "本期金额最高  " : "Largest amount  ") +
          highest.name +
          "  " +
          money(highest.current) +
          share(highest.sharePercent),
      );
    for (const driver of [bill.drivers?.increase, bill.drivers?.decrease]) {
      if (!driver) continue;
      lines.push(
        (driver.delta > 0
          ? zh
            ? "可比分组中增加最多  "
            : "Largest comparable increase  "
          : zh
            ? "可比分组中减少最多  "
            : "Largest comparable decrease  ") +
          driver.name +
          "  " +
          (driver.delta > 0 ? "+" : "") +
          money(driver.delta),
      );
    }
    if (top) {
      lines.push(
        top.name +
          "  " +
          movement(top, currency) +
          " · " +
          (zh ? "占本期" : "Period share") +
          share(top.sharePercent),
      );
      if (bill.delta !== undefined && top.delta !== undefined) {
        const remaining = bill.delta - top.delta;
        lines.push(
          (zh ? "其余分组合计变化" : "Net change in all other groups") +
            "  " +
            (remaining > 0 ? "+" : "") +
            money(remaining),
        );
      }
      const matched =
        bill.dimension === "BASE_MODEL"
          ? usage?.models.find((item) => item.name === top.name)
          : undefined;
      if (matched) {
        lines.push(
          (zh ? "同名模型用量" : "Usage for the same model") +
            "  " +
            matched.metrics
              .map((entry) => movement(entry, unit(entry.code, entry.unit)))
              .join("   "),
        );
        for (const metric of matched.metrics) {
          if (metric.callFactor !== undefined && metric.perCallFactor !== undefined)
            lines.push(
              (zh ? "调用次数为上期的 " : "Calls vs. prior period  ") +
                format(metric.callFactor) +
                (zh ? " 倍 · 单次消耗为上期的 " : "× · Per call  ") +
                format(metric.perCallFactor) +
                (zh ? " 倍" : "×"),
            );
          if (metric.perCall !== undefined)
            lines.push(
              (zh ? "平均每次  " : "Per call  ") +
                movement(
                  {
                    current: metric.perCall,
                    previous: metric.previousPerCall,
                    delta: metric.perCallDelta,
                  },
                  unit(metric.code, metric.unit),
                ),
            );
        }
      }
    }
    if (peak) {
      lines.push(
        (zh ? "费用峰值" : "Peak") +
          "  " +
          peak.date +
          " · " +
          money(peak.amount) +
          share(peak.sharePercent),
      );
      if (peak.leader)
        lines.push(
          (zh ? "其中" : "Including") +
            " " +
            peak.leader.name +
            "  " +
            money(peak.leader.amount) +
            (bill.current
              ? " · " +
                (zh ? "占本期" : "Period share") +
                share((peak.leader.amount * 100) / bill.current)
              : ""),
        );
    }
    if (usage?.atBillingPeak.length)
      lines.push(
        (zh ? "费用峰值日同名模型用量  " : "Same model on peak billing day  ") +
          usage.atBillingPeak[0]!.name +
          "  " +
          usage.atBillingPeak
            .map((item) => format(item.value) + " " + unit(item.code, item.unit))
            .join(" · "),
      );
    if (bill.budgetRemaining !== undefined)
      lines.push((zh ? "剩余预算" : "Budget remaining") + "  " + money(bill.budgetRemaining));
  }
  if (usage && facts.kind === "usage") {
    for (const metric of usage.metrics) {
      const top = usage.models
        .flatMap((item) =>
          item.metrics
            .filter((entry) => entry.code === metric.code)
            .map((entry) => ({ name: item.name, ...entry })),
        )
        .sort((left, right) => right.current - left.current)[0];
      const peak = usage.peaks.find((item) => item.code === metric.code);
      const dimension = usage.distributions.find((item) => item.code === metric.code);
      const first = dimension?.groups[0];
      lines.push(
        movement(metric, unit(metric.code, metric.unit)) +
          (top ? " · " + top.name + " " + format(top.current) + share(top.sharePercent) : ""),
      );
      for (const driver of [metric.drivers?.increase, metric.drivers?.decrease]) {
        if (!driver) continue;
        const entry = usage.models
          .find((item) => item.name === driver.name)
          ?.metrics.find((item) => item.code === metric.code);
        const average =
          entry?.perCall !== undefined && entry.previousPerCall !== undefined
            ? " · " +
              (zh ? "每次 " : "per call ") +
              format(entry.previousPerCall) +
              " → " +
              format(entry.perCall)
            : "";
        lines.push(
          "  " +
            (driver.delta > 0
              ? zh
                ? "可比模型中增加最多  "
                : "Largest comparable increase  "
              : zh
                ? "可比模型中减少最多  "
                : "Largest comparable decrease  ") +
            driver.name +
            "  " +
            (driver.delta > 0 ? "+" : "") +
            format(driver.delta) +
            " " +
            unit(metric.code, metric.unit) +
            average,
        );
      }
      const newlyObserved = usage.models.filter(
        (item) =>
          item.absentFromPreviousList &&
          item.metrics.some((entry) => entry.code === metric.code && entry.current > 0),
      );
      if (metric.code === "MODEL_USAGE_CALL_COUNT" && newlyObserved.length) {
        const names = newlyObserved.slice(0, 2).map((item) => item.name);
        lines.push(
          "  " +
            (zh
              ? "上期列表中未出现，本期调用最多的模型"
              : "Most called models absent from the previous list") +
            "  " +
            names.join(", "),
        );
      }
      if (peak)
        lines.push(
          "  " +
            (zh ? "峰值" : "Peak") +
            "  " +
            peak.date +
            " · " +
            format(peak.value) +
            share(peak.sharePercent),
        );
      if (first)
        lines.push("  " + dimension?.dimension + " · " + first.name + share(first.sharePercent));
    }
  }
  return lines;
}
