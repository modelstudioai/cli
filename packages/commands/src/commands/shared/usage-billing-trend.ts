import { stripVTControlCharacters } from "node:util";
import { ansi, displayWidth, padEnd } from "bailian-cli-runtime";

type TrendRow = { label?: string; value?: string | null };
type TrendGroup = TrendRow & { key?: string };
type TrendOptions = {
  kind: "usage" | "billing";
  locale: "en-US" | "zh-CN";
  period: { start: string; end: string };
  metric?: string;
  unit?: string;
  total?: string | null;
  groupBy: string;
  limit: number;
  points: TrendRow[];
  groups: TrendGroup[];
};

const dimensions: Record<string, [string, string]> = {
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

function numeric(value: TrendRow["value"]) {
  if (value == null || String(value).trim() === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function cell(value: TrendRow["value"]) {
  return (
    stripVTControlCharacters(String(value ?? ""))
      .replace(/\s+/g, " ")
      .trim() || "-"
  );
}

function formatPeriod(value?: string) {
  const text = cell(value);
  const parts = /^(\d{4})(\d{2})(?:(\d{2})(?:(\d{2})(\d{2})?)?)?$/.exec(text);
  if (!parts) return text;
  const [, year, month, day, hour, minute] = parts;
  const date = [year, month, day].filter(Boolean).join("-");
  return hour ? `${date} ${hour}:${minute ?? "00"}` : date;
}

// Format the API's decimal strings directly so even sub-cent amounts retain all digits.
function formatValue(value: TrendRow["value"], money: boolean) {
  const text = cell(value);
  const parts = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!parts) return text;
  const [, sign, digits, decimals = ""] = parts;
  const whole = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = money ? decimals.replace(/0+$/, "").padEnd(2, "0") : decimals;
  return sign + whole + (fraction ? "." + fraction : "");
}

function isRemainder(group: TrendGroup) {
  if (group.key) return group.key === "DIMENSION_GROUP_OTHERS_VALUE";
  return /^(Others|其他|其它)$/i.test(cell(group.label));
}

// Split at display cells before applying ANSI styles, preserving full group names.
function wrap(text: string, width: number): string {
  if (displayWidth(text) <= width) return text;
  let result = "";
  let columns = 0;
  for (const char of text) {
    const size = displayWidth(char);
    if (columns && columns + size > width) {
      result += "\n";
      columns = 0;
    }
    result += char;
    columns += size;
  }
  return result;
}

function table(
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
    if (tableWidth > width) return `${wrap(label, width)}\n${wrap("  " + suffix, width)}`;
    return `${padEnd(label, widths[0])}  ${suffix}`;
  };
  const lines = [color.bold(format(headers))];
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
  const dimension = dimensions[groupBy]?.[zh ? 1 : 0] ?? groupBy;
  const money = options.kind === "billing";
  const title = money ? (zh ? "费用趋势" : "Billing trend") : zh ? "用量趋势" : "Usage trend";
  const valueHeader = money ? (zh ? "金额" : "Amount") : zh ? "用量" : "Total";
  const start = formatPeriod(period.start);
  const end = formatPeriod(period.end);
  const range = `${start} ~ ${end}`;
  const lines = [color.bold(title)];
  if (displayWidth(title + " · " + range) <= width) {
    lines[0] += " · " + range;
  } else if (displayWidth(range) <= width) {
    lines.push(range);
  } else {
    lines.push(wrap(start, width), wrap("~ " + end, width));
  }
  if (metric) lines.push(wrap(`${zh ? "指标" : "Metric"}  ${cell(metric)}`, width));
  lines.push(
    wrap(
      `${zh ? "合计" : "Total"}  ${formatValue(total, money)}${options.unit ? " " + cell(options.unit) : ""}`,
      width,
    ),
  );
  lines.push("", color.bold(zh ? "── 趋势" : "── Trend"));
  if (points.length) {
    lines.push(...table([zh ? "时间" : "Period", valueHeader], points, width, money));
  } else {
    lines.push(zh ? "暂无趋势数据" : "No trend data found.");
  }

  const heading = zh ? `按${dimension}汇总` : `By ${dimension}`;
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
  lines.push("", color.bold(wrap(`── ${heading}${top}${extra}`, width)));
  if (groups.length) {
    ranked.sort(
      (left, right) => (numeric(right.value) ?? -Infinity) - (numeric(left.value) ?? -Infinity),
    );
    const rows = [...ranked, ...others];
    lines.push(
      ...table([dimension, valueHeader, zh ? "占比" : "Share"], rows, width, money, numeric(total)),
    );
  } else {
    lines.push(zh ? "暂无分组数据" : "No group data found.");
  }
  return lines.join("\n");
}
