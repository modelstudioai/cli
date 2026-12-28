import { ansi } from "bailian-cli-runtime";
import { renderTrendText } from "../shared/usage-billing-trend.ts";
import {
  cell,
  formatValue,
  quantity,
  usageTable,
  heading,
  wrapLines,
} from "../shared/usage-display.ts";
import type {
  ModelUsageMetric,
  ModelUsageOverviewData,
  ResolvedUsageQuery,
} from "./model-usage-query.ts";

export function metricTable(metrics: ModelUsageMetric[], zh: boolean): string {
  if (!metrics.length) return zh ? "暂无用量数据" : "No usage data found.";
  return usageTable(
    zh ? ["指标", "合计", "单位"] : ["Metric", "Total", "Unit"],
    metrics.map((metric) => [
      cell(metric.metricName || metric.metricCode),
      formatValue(metric.value),
      cell(metric.unit),
    ]),
    [1],
  );
}

export interface UsageTrendSection {
  metricCode?: string;
  metricName?: string;
  unit?: string;
  total?: string | null;
  resultByTime?: { period?: string; total?: string | null }[];
  groupByTotal?: { key?: string; name?: string; value?: string | null }[];
}

export function breakdownText(
  model: string,
  query: ResolvedUsageQuery,
  groupBy: string,
  sections: Record<string, unknown>,
) {
  const zh = query.locale === "zh-CN";
  const color = ansi(process.stdout);
  const lines = [
    heading(`${zh ? "用量构成" : "Usage breakdown"} · ${model}`, query.timePeriod, zh),
  ];
  const summary = sections.summary as ModelUsageOverviewData | undefined;
  if (summary)
    lines.push(
      "",
      color.bold(zh ? "── 合计" : "── Summary"),
      metricTable(summary.metrics ?? [], zh),
    );
  const names = [
    ["model-usage", zh ? "模型用量" : "Model usage"],
    ["tool-usage", zh ? "工具用量" : "Tool usage"],
    ["call-count", zh ? "调用次数" : "Call count"],
  ];
  for (const [section, label] of names) {
    const overview = sections[section + ".overview"] as ModelUsageOverviewData | undefined;
    const trend = sections[section + ".trend"] as UsageTrendSection | undefined;
    if (!overview && !trend) continue;
    lines.push("", color.purple(wrapLines("── " + label)));
    // The overview also contains a placeholder call count, already reported in the summary.
    const metrics = (overview?.metrics ?? []).filter(
      (metric) => metric.metricCode !== "MODEL_USAGE_CALL_COUNT",
    );
    const otherMetrics = metrics.filter(
      (metric) =>
        !trend?.metricCode ||
        metric.metricCode !== trend.metricCode ||
        metric.unit !== trend.unit ||
        quantity(metric.value) !== quantity(trend.total),
    );
    if (otherMetrics.length) lines.push(metricTable(otherMetrics, zh));
    for (const metric of metrics) {
      if (
        !metric.groups?.length ||
        (groupBy === "AMOUNT_TYPE" &&
          metric.metricCode === trend?.metricCode &&
          metric.unit === trend?.unit &&
          metric.groups.every((group) =>
            trend?.groupByTotal?.some(
              (point) =>
                (group.key || group.name) === (point.key || point.name) &&
                quantity(group.value) === quantity(point.value),
            ),
          ))
      )
        continue;
      lines.push(
        usageTable(
          [
            zh ? "计费项" : "Amount type",
            cell(metric.metricName || metric.metricCode),
            zh ? "单位" : "Unit",
          ],
          metric.groups.map((group) => [
            cell(group.name || group.key),
            formatValue(group.value),
            cell(metric.unit),
          ]),
          [1],
        ),
      );
    }
    if (trend)
      lines.push(
        renderTrendText({
          kind: "usage",
          embedded: true,
          period: query.timePeriod,
          locale: query.locale,
          metric: trend.metricName || trend.metricCode,
          total: trend.total,
          unit: trend.unit,
          groupBy,
          limit: Infinity,
          points: (trend.resultByTime ?? []).map((point) => ({
            label: point.period,
            value: point.total,
          })),
          groups: (trend.groupByTotal ?? []).map((group) => ({
            key: group.key,
            label: group.name || group.key,
            value: group.value,
          })),
        }),
      );
    else if (!metrics.length) lines.push(zh ? "暂无用量数据" : "No usage data found.");
  }
  if (sections["call-count"])
    lines.push(
      "",
      color.dim(
        wrapLines(
          zh
            ? "非在线推理不提供调用次数。"
            : "Call-count section is unavailable for non-online inference types.",
        ),
      ),
    );
  return lines.join("\n");
}
