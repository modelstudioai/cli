import { stripVTControlCharacters } from "node:util";
import type {
  UsageGranularity,
  UsageMetric,
  UsageSummaryResponse,
  UsageTotal,
  UsageTrendResponse,
} from "@openagentpack/sdk";
import type { CommandContext, LocalizedText } from "bailian-cli-core";
import { renderBoxTable } from "bailian-cli-runtime";
import { formatNumber } from "../shared/format.ts";

type Localize = CommandContext["localize"];

const UNAVAILABLE = "—";
const PERCENT = new Intl.NumberFormat("en-US", { style: "percent", maximumSignificantDigits: 4 });
const CALLS = { "en-US": "Calls", "zh-CN": "调用次数" };
const FAILURES = { "en-US": "Failures", "zh-CN": "失败次数" };
const TOTAL_LABELS = {
  input_tokens: { "en-US": "Input tokens", "zh-CN": "输入 Token" },
  output_tokens: { "en-US": "Output tokens", "zh-CN": "输出 Token" },
  total_tokens: { "en-US": "Total tokens", "zh-CN": "总 Token" },
  cache_read_tokens: { "en-US": "Cache-read tokens", "zh-CN": "缓存读取 Token" },
  cache_creation_tokens: { "en-US": "Cache-creation tokens", "zh-CN": "缓存写入 Token" },
  cache_hit_ratio: { "en-US": "Cache hit rate", "zh-CN": "缓存命中率" },
  model_call_count: { "en-US": "Model calls", "zh-CN": "模型调用次数" },
  tool_call_count: { "en-US": "Tool calls", "zh-CN": "工具调用次数" },
  builtin_tool_call_count: { "en-US": "Built-in tool calls", "zh-CN": "内置工具调用次数" },
  mcp_tool_call_count: { "en-US": "MCP tool calls", "zh-CN": "MCP 工具调用次数" },
  custom_tool_call_count: { "en-US": "Custom tool calls", "zh-CN": "自定义工具调用次数" },
  turns: { "en-US": "Turns", "zh-CN": "轮次" },
  steps: { "en-US": "Steps", "zh-CN": "步数" },
  interrupt_error_count: { "en-US": "Interruption errors", "zh-CN": "中断错误次数" },
  model_failed_count: { "en-US": "Model failures", "zh-CN": "模型调用失败次数" },
  tool_failed_count: { "en-US": "Tool failures", "zh-CN": "工具调用失败次数" },
  runtime_ms: { "en-US": "Runtime (ms)", "zh-CN": "运行时长（ms）" },
} satisfies Record<keyof UsageTotal, LocalizedText>;
const TOTAL_METRICS = Object.keys(TOTAL_LABELS) as (keyof UsageTotal)[];

const GRANULARITY_LABELS = {
  hour: { "en-US": "Hour", "zh-CN": "小时" },
  day: { "en-US": "Day", "zh-CN": "天" },
  month: { "en-US": "Month", "zh-CN": "月" },
} satisfies Record<UsageGranularity, LocalizedText>;

function textCell(value: string | null): string {
  return value == null ? UNAVAILABLE : stripVTControlCharacters(value).replace(/\p{Cc}+/gu, " ");
}

function metricCell(metric: UsageMetric | undefined): string {
  if (metric?.value == null) return UNAVAILABLE;
  return metric.unit === "ratio" ? PERCENT.format(metric.value) : formatNumber(metric.value);
}

function renderHeader(
  title: LocalizedText,
  { request_id, data }: UsageSummaryResponse | UsageTrendResponse,
  localize: Localize,
): string[] {
  const lines = [localize(title)];
  if (data.query_range) {
    const { start_time, end_time } = data.query_range;
    const label = localize({ "en-US": "Query range", "zh-CN": "查询范围" });
    lines.push(`${label}  ${textCell(start_time)} → ${textCell(end_time)}`);
  }
  const updatedAt = localize({ "en-US": "Data updated at", "zh-CN": "数据更新时间" });
  const requestId = localize({ "en-US": "Request ID", "zh-CN": "请求 ID" });
  lines.push(
    `${updatedAt}  ${textCell(data.data_updated_at)}`,
    `${requestId}  ${textCell(request_id)}`,
  );
  return lines;
}

export function renderUsageSummary(result: UsageSummaryResponse, localize: Localize): string {
  const lines = renderHeader(
    { "en-US": "Managed Agent Usage Summary", "zh-CN": "托管 Agent 用量汇总" },
    result,
    localize,
  );
  const { total, models, tools } = result.data.usage;
  if (!models.length && !tools.length && TOTAL_METRICS.every((key) => total[key]?.value == null)) {
    lines.push("", localize({ "en-US": "No usage data found.", "zh-CN": "暂无用量统计。" }));
    return lines.join("\n");
  }

  lines.push(
    "",
    ...renderBoxTable({
      headers: [
        localize({ "en-US": "Metric", "zh-CN": "指标" }),
        localize({ "en-US": "Total", "zh-CN": "总量" }),
      ],
      rows: TOTAL_METRICS.map((key) => [localize(TOTAL_LABELS[key]), metricCell(total[key])]),
      align: ["left", "right"],
    }),
  );
  if (models.length) {
    lines.push(
      "",
      localize({ "en-US": "Model breakdown", "zh-CN": "模型明细" }),
      ...renderBoxTable({
        headers: [
          localize({ "en-US": "Model", "zh-CN": "模型" }),
          localize(TOTAL_LABELS.input_tokens),
          localize(TOTAL_LABELS.output_tokens),
          localize(TOTAL_LABELS.total_tokens),
          localize(CALLS),
          localize(FAILURES),
        ],
        rows: models.map(({ model_name, usage }) => [
          textCell(model_name),
          metricCell(usage.input_tokens),
          metricCell(usage.output_tokens),
          metricCell(usage.total_tokens),
          metricCell(usage.call_count),
          metricCell(usage.failed_count),
        ]),
        align: ["left", "right", "right", "right", "right", "right"],
      }),
    );
  }
  if (tools.length) {
    lines.push(
      "",
      localize({ "en-US": "Tool breakdown", "zh-CN": "工具明细" }),
      ...renderBoxTable({
        headers: [
          localize({ "en-US": "Source", "zh-CN": "来源" }),
          localize({ "en-US": "Tool", "zh-CN": "工具" }),
          localize(CALLS),
          localize(FAILURES),
        ],
        rows: tools.map(({ source, tool_name, usage }) => [
          textCell(source),
          textCell(tool_name),
          metricCell(usage.call_count),
          metricCell(usage.failed_count),
        ]),
        align: ["left", "left", "right", "right"],
      }),
    );
  }
  return lines.join("\n");
}

export function renderUsageTrend(result: UsageTrendResponse, localize: Localize): string {
  const lines = renderHeader(
    { "en-US": "Managed Agent Usage Trend", "zh-CN": "托管 Agent 用量趋势" },
    result,
    localize,
  );
  const { granularity, points, next_page_token, has_more } = result.data;
  const granularityLabel = localize({ "en-US": "Granularity", "zh-CN": "统计粒度" });
  lines.push(`${granularityLabel}  ${localize(GRANULARITY_LABELS[granularity])}`, "");

  if (points.length) {
    lines.push(
      ...renderBoxTable({
        headers: [
          localize({ "en-US": "Start time", "zh-CN": "开始时间" }),
          localize({ "en-US": "End time", "zh-CN": "结束时间" }),
          localize(TOTAL_LABELS.total_tokens),
          localize(TOTAL_LABELS.model_call_count),
          localize(TOTAL_LABELS.tool_call_count),
        ],
        rows: points.map(({ start_time, end_time, usage: { total } }) => [
          textCell(start_time),
          textCell(end_time),
          metricCell(total.total_tokens),
          metricCell(total.model_call_count),
          metricCell(total.tool_call_count),
        ]),
        align: ["left", "left", "right", "right", "right"],
      }),
    );
  } else {
    lines.push(localize({ "en-US": "No usage buckets found.", "zh-CN": "暂无用量趋势数据。" }));
  }

  if (next_page_token) {
    const label = localize({ "en-US": "Next page token", "zh-CN": "下一页游标" });
    lines.push("", `${label} (--page-token)  ${textCell(next_page_token)}`);
  } else if (has_more) {
    lines.push(
      "",
      localize({ "en-US": "Next page token unavailable.", "zh-CN": "下一页游标暂不可用。" }),
    );
  }
  return lines.join("\n");
}
