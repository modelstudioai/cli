import { stripVTControlCharacters } from "node:util";
import { ansi, displayWidth, padEnd, renderTableHeader } from "bailian-cli-runtime";
import { wrapByWidth } from "./format.ts";

export function cell(value: string | number | null | undefined) {
  return (
    stripVTControlCharacters(String(value ?? ""))
      .replace(/[\s\p{Cc}]+/gu, " ")
      .trim() || "-"
  );
}

// Format the API's decimal strings directly so even sub-cent amounts retain all digits.
export function formatValue(value: string | number | null | undefined, money = false) {
  const text = cell(value);
  const parts = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!parts) return text;
  const [, sign, digits, decimals = ""] = parts;
  const whole = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = money ? decimals.replace(/0+$/, "").padEnd(2, "0") : decimals;
  return sign + whole + (fraction ? "." + fraction : "");
}

// Remove only fractional padding. Preserve arbitrarily small units without converting to Number.
export function quantity(value: string | number | null | undefined) {
  return cell(value).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
}

export function wrapLines(value: string, width = process.stdout.columns || 80) {
  return value
    .split("\n")
    .map((line) => wrapByWidth(line, width))
    .join("\n");
}

export function heading(title: string, period?: { start: string; end: string }, zh = false) {
  const color = ansi(process.stdout);
  const lines = [color.purple(wrapLines(cell(title)))];
  if (period)
    lines.push(
      color.dim(
        wrapLines(`${zh ? "查询区间" : "Time Range"}: ${cell(period.start)} ~ ${cell(period.end)}`),
      ),
    );
  return lines.join("\n");
}

// Measure the unstyled text so ANSI codes never affect alignment or line breaks.
export function usageTable(
  headers: string[],
  rows: string[][],
  numericColumns: number[] = [],
): string {
  const width = process.stdout.columns || 80;
  const labels = headers.map(cell);
  const values = rows.map((row) => row.map(cell));
  const widths = labels.map((label, index) =>
    values.reduce((size, row) => Math.max(size, displayWidth(row[index])), displayWidth(label)),
  );
  if (widths.reduce((sum, size) => sum + size, 0) + 2 * (labels.length - 1) > width) {
    return values
      .map((row) =>
        row
          .map((value, index) => {
            const line = `${labels[index]}  ${value}`;
            return index === 0 ? renderTableHeader(wrapLines(line)) : wrapLines(line);
          })
          .join("\n"),
      )
      .join("\n\n");
  }
  const format = (row: string[]) =>
    row
      .map((value, index) =>
        numericColumns.includes(index)
          ? " ".repeat(widths[index] - displayWidth(value)) + value
          : padEnd(value, widths[index]),
      )
      .join("  ");
  return [renderTableHeader(format(labels)), ...values.map((row) => format(row).trimEnd())].join(
    "\n",
  );
}

export function dimensionText(
  items: { value?: string; name?: string; description?: string }[],
  title: string,
  period: { start: string; end: string },
  zh: boolean,
) {
  const color = ansi(process.stdout);
  return [
    heading(title, period, zh),
    "",
    ...(items.length
      ? [
          usageTable(
            zh ? ["值", "名称", "说明"] : ["Value", "Name", "Description"],
            items.map((item) => [cell(item.value), cell(item.name), cell(item.description)]),
          ),
          "",
          color.dim(wrapLines(`${zh ? "共计" : "Total"}: ${items.length}`)),
        ]
      : [wrapLines(zh ? "暂无可选值" : "No dimension values found.")]),
  ].join("\n");
}
