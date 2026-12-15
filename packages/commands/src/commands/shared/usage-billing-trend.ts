import { cell, formatValue } from "./usage-display.ts";
import { ansi, displayWidth, padEnd, renderTableHeader } from "bailian-cli-runtime";
import { wrapByWidth } from "./format.ts";

type TrendRow = { label?: string; value?: string | null };
type TrendGroup = TrendRow & { key?: string };
type TrendOptions = {
  kind: "usage" | "billing";
  locale: "en-US" | "zh-CN";
  period: { start: string; end: string };
  metric?: string;
  embedded?: boolean;
  unit?: string;
  total?: string | null;
  groupBy: string;
  limit: number;
  points: TrendRow[];
  groups: TrendGroup[];
};

const dimensions: Record<string, [string, string]> = {
  AMOUNT_TYPE: ["Amount type", "计费项"],
  MODEL_NAME: ["Model", "模型"],
  BASE_MODEL: ["Base model", "基础模型"],
  API_KEY_ID: ["API Key ID", "API Key ID"],
  WORKSPACE_ID: ["Workspace", "业务空间"],
  BUSINESS_REGION: ["Region", "地域"],
  SERVICE_SITE: ["Service site", "服务区域"],
  FEE_TYPE: ["Fee type", "费用类型"],
  MAAS_TYPE: ["MaaS type", "MaaS 类型"],
  ARTICLE_CODE: ["Article code", "商品编码"],
};

export function dimensionName(code: string, zh: boolean) {
  return dimensions[code]?.[zh ? 1 : 0] ?? code;
}

function numeric(value: TrendRow["value"]) {
  if (value == null || String(value).trim() === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function formatPeriod(value?: string) {
  const text = cell(value);
  const parts = /^(\d{4})(\d{2})(?:(\d{2})(?:(\d{2})(\d{2})?)?)?$/.exec(text);
  if (!parts) return text;
  const [, year, month, day, hour, minute] = parts;
  const date = [year, month, day].filter(Boolean).join("-");
  return hour ? `${date} ${hour}:${minute ?? "00"}` : date;
}

function isRemainder(group: TrendGroup) {
  if (group.key) return group.key === "DIMENSION_GROUP_OTHERS_VALUE";
  return /^(Others|其他|其它)$/i.test(cell(group.label));
}

function trendTable(
  headers: string[],
  rows: TrendRow[],
  width: number,
  money: boolean,
  denominator?: number,
): string[] {
  const color = ansi(process.stdout);
  const grouped = headers.length === 3;
  const values = rows.map((row) => numeric(row.value));
  const scale = grouped ? denominator : Math.max(0, ...values.map((value) => value ?? 0));
  const ratios = values.map((value) => {
    if (value === undefined || !scale || scale <= 0) return undefined;
    const ratio = value / scale;
    return Number.isFinite(ratio * 100) ? ratio : undefined;
  });
  const cells = rows.map((row, index) => {
    const fields = [
      grouped ? cell(row.label) : formatPeriod(row.label),
      formatValue(row.value, money),
    ];
    const ratio = ratios[index];
    if (grouped) fields.push(ratio === undefined ? "-" : `${(ratio * 100).toFixed(2)}%`);
    return fields;
  });
  const widths = headers.map((header, index) =>
    Math.max(displayWidth(header), ...cells.map((row) => displayWidth(row[index]))),
  );
  const tableWidth =
    widths.reduce((total, current) => total + current, 0) + 2 * (headers.length - 1);
  const barWidth = Math.min(20, width - tableWidth - 2);
  const format = ([label, ...numbers]: string[]) => {
    const suffix = numbers
      .map((value, index) => " ".repeat(widths[index + 1] - displayWidth(value)) + value)
      .join("  ");
    if (tableWidth > width)
      return `${wrapByWidth(label, width)}\n${wrapByWidth("  " + suffix, width)}`;
    return `${padEnd(label, widths[0])}  ${suffix}`;
  };
  const lines = [renderTableHeader(format(headers).trimEnd())];
  for (const [index, row] of cells.entries()) {
    const ratio = ratios[index];
    let line = format(row);
    if (barWidth >= 6 && ratio !== undefined && ratio > 0) {
      const count = Math.max(1, Math.round(Math.min(ratio, 1) * barWidth));
      line += "  " + color.cyan("█".repeat(count));
    }
    lines.push(line);
  }
  return lines;
}

export function renderTrendText(
  options: TrendOptions,
  width = process.stdout.columns || 80,
): string {
  const { period, metric, groupBy, groups, points, total, limit } = options;
  const color = ansi(process.stdout);
  const zh = options.locale === "zh-CN";
  const dimension = dimensionName(groupBy, zh);
  const money = options.kind === "billing";
  const title = money ? (zh ? "费用趋势" : "Billing trend") : zh ? "用量趋势" : "Usage trend";
  const valueHeader = money ? (zh ? "金额" : "Amount") : zh ? "用量" : "Total";
  const start = formatPeriod(period.start);
  const end = formatPeriod(period.end);
  const range = `${start} ~ ${end}`;
  const lines: string[] = [];
  if (!options.embedded) {
    lines.push(color.purple(wrapByWidth(title, width)));
    if (displayWidth(title + " · " + range) <= width) {
      lines[0] += " · " + range;
    } else if (displayWidth(range) <= width) {
      lines.push(range);
    } else {
      lines.push(wrapByWidth(start, width), wrapByWidth("~ " + end, width));
    }
  }
  if (metric) lines.push(wrapByWidth(`${zh ? "指标" : "Metric"}  ${cell(metric)}`, width));
  lines.push(
    color.bold(
      wrapByWidth(
        `${zh ? "合计" : "Total"}  ${formatValue(total, money)}${options.unit ? " " + cell(options.unit) : ""}`,
        width,
      ),
    ),
  );
  lines.push("", color.bold(wrapByWidth(zh ? "── 趋势" : "── Trend", width)));
  if (points.length) {
    lines.push(...trendTable([zh ? "时间" : "Period", valueHeader], points, width, money));
  } else {
    lines.push(wrapByWidth(zh ? "暂无趋势数据" : "No trend data found.", width));
  }

  const heading = zh ? `按${dimension}汇总` : `By ${dimension}`;
  if (options.embedded && !groups.length) return lines.join("\n");
  const ranked: TrendRow[] = [];
  const others: TrendRow[] = [];
  for (const group of groups) {
    if (isRemainder(group)) others.push({ label: zh ? "其他" : "Others", value: group.value });
    else ranked.push(group);
  }
  const count = ranked.length;
  const top =
    count > 0 && (others.length || count >= limit)
      ? zh
        ? ` · 前 ${count} 组`
        : ` · Top ${count}`
      : "";
  const extra = others.length && top ? (zh ? " + 其他" : " + Others") : "";
  lines.push("", color.bold(wrapByWidth(`── ${heading}${top}${extra}`, width)));
  if (groups.length) {
    ranked.sort(
      (left, right) => (numeric(right.value) ?? -Infinity) - (numeric(left.value) ?? -Infinity),
    );
    const rows = [...ranked, ...others];
    lines.push(
      ...trendTable(
        [dimension, valueHeader, zh ? "占比" : "Share"],
        rows,
        width,
        money,
        numeric(total),
      ),
    );
  } else {
    lines.push(wrapByWidth(zh ? "暂无分组数据" : "No group data found.", width));
  }
  return lines.join("\n");
}
