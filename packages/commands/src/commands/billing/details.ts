import { defineCommand } from "bailian-cli-core";
import { ansi, displayWidth, renderTableHeader } from "bailian-cli-runtime";
import { cell, formatValue, heading, quantity, usageTable } from "../shared/usage-display.ts";
import { wrapByWidth } from "../shared/format.ts";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import {
  loadUsagePage,
  pageFlags,
  pageRequest,
  pageSummary,
  validatePage,
  type CursorPage,
} from "../shared/usage-pagination.ts";
import { billingActionPath } from "./query.ts";
import { billingRowRequest, BILLING_ROW_FLAGS } from "./detail-query.ts";

const DETAILS_FLAGS = { ...pageFlags(20), ...BILLING_ROW_FLAGS } as const;

interface DetailRow {
  billingDate?: string;
  billingMonth?: string;
  modelName?: string;
  baseModel?: string;
  apiKeyId?: string;
  workSpaceId?: string;
  workSpaceName?: string;
  amountTypeName?: string;
  requireAmount?: string;
  currency?: string;
  billQuantity?: string | number;
  stepQuantityUnit?: string;
}

// Prefer breaks between words for dates, quantities and page options.
// A single long identifier still needs a display-cell fallback.
function wrapDetailLine(line: string, width: number): string {
  if (displayWidth(line) <= width) return line;
  const lines: string[] = [];
  let current = "";
  for (const word of line.split(/\s+/)) {
    const next = current ? current + " " + word : word;
    if (current && displayWidth(next) > width) {
      lines.push(wrapByWidth(current, width));
      current = word;
    } else {
      current = next;
    }
  }
  lines.push(wrapByWidth(current, width));
  return lines.join("\n");
}

export default defineCommand({
  description: {
    "en-US": "Query paginated billing detail rows",
    "zh-CN": "分页查询账单明细",
  },
  auth: "openapi",
  usageArgs:
    "[--maas-type <type>] [--model <code,...>] [--page <n>] [--page-size <n>] [--sort period:asc|period:desc] [--zero-filter <true|false>] [query flags]",
  flags: DETAILS_FLAGS,
  validate(flags) {
    return validateQueryFilters(flags) ?? validatePage(flags, 20);
  },
  exampleArgs: [
    "--days 7 --page-size 20 --output json",
    "--maas-type inference --model qwen-plus --days 7",
    "--workspace-id '<workspace-id>' --days 7 --page 2 --page-size 10",
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const { query, target, body: rowQuery } = billingRowRequest(ctx);
    const request = pageRequest(flags);
    const body = { ...rowQuery, maxResults: request.pageSize };

    if (settings.dryRun) {
      const path = billingActionPath("ListBillingDetails");
      const prepared = prepareModelStudioRequest({
        target,
        path,
        queryParams: toModelStudioQueryParams(body),
      });
      ctx.output.result({
        action: "ListBillingDetails",
        pagination: request,
        method: "GET",
        endpoint: prepared.endpoint,
        query: body,
        regionId: prepared.regionId,
      });
      return;
    }

    const { items: list, pagination } = await loadUsagePage<DetailRow>(
      request,
      (nextToken) =>
        callModelStudioOpenApi<CursorPage<DetailRow>>({
          client: ctx.client,
          target,
          action: "ListBillingDetails",
          path: billingActionPath("ListBillingDetails"),
          method: "GET",
          body: nextToken ? { ...body, nextToken } : body,
        }),
      ctx.localize,
    );

    const payload = { period: query.timePeriod, pagination, items: list };
    if (settings.output !== "text") {
      ctx.output.result(payload);
      return;
    }

    const color = ansi(process.stdout);
    const width = process.stdout.columns || 80;
    const wrap = (line: string) => wrapDetailLine(line, width);
    const month = query.granularity === "MONTH";
    const zh = query.locale === "zh-CN";
    const lines = [heading(zh ? "账单明细" : "Billing details", query.timePeriod, zh), ""];
    if (!list.length) {
      lines.push(wrap(zh ? "暂无账单明细" : "No billing details found."));
    } else {
      const headers = zh
        ? [
            month ? "账月" : "账单日期",
            "模型",
            "业务空间",
            "计费项",
            "计费用量",
            "单位",
            "应付金额",
            "币种",
          ]
        : [
            month ? "Month" : "Date",
            "Model",
            "Workspace",
            "Amount Type",
            "Quantity",
            "Unit",
            "Payable",
            "Currency",
          ];
      const rows = list.map((row) =>
        [
          month ? row.billingMonth || row.billingDate : row.billingDate || row.billingMonth,
          row.modelName || row.baseModel,
          row.workSpaceName || row.workSpaceId,
          row.amountTypeName,
          quantity(row.billQuantity),
          row.stepQuantityUnit,
          formatValue(row.requireAmount, true),
          row.currency,
        ].map(cell),
      );
      const widths = headers.map((header, column) =>
        Math.max(displayWidth(header), ...rows.map((row) => displayWidth(row[column]))),
      );
      const tableWidth =
        widths.reduce((total, value) => total + value, 0) + 2 * (headers.length - 1);
      if (tableWidth <= width) {
        lines.push(usageTable(headers, rows, [4, 6]));
      } else {
        // Keep the date and charge together. Long labels wrap without truncating identifiers.
        const pair = (left: string, right: string, separator = "  ") => {
          const combined = left + separator + right;
          return displayWidth(combined) <= width
            ? combined
            : wrap(left) + "\n" + right.split("\n").map(wrap).join("\n");
        };
        for (const [index, row] of rows.entries()) {
          if (index) lines.push("");
          const [date, model, workspace, amountType, quantity, unit, payable, currency] = row;
          lines.push(
            renderTableHeader(pair(date, pair(headers[6], `${payable} ${currency}`))),
            wrap(`${headers[1]}  ${model}`),
            wrap(`${headers[2]}  ${workspace}`),
            pair(`${headers[3]}  ${amountType}`, pair(headers[4], `${quantity} ${unit}`), "  ·  "),
          );
        }
      }
    }
    lines.push(
      "",
      color.dim(pageSummary(pagination, ctx.localize).split("\n").map(wrap).join("\n")),
    );
    ctx.output.result(payload, { text: lines.join("\n") });
  },
});
