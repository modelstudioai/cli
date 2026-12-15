import { stripVTControlCharacters } from "node:util";
import { BailianError, ExitCode, defineCommand, type ParsedFlags } from "bailian-cli-core";
import { ansi, displayWidth, padEnd } from "bailian-cli-runtime";
import { wrapByWidth } from "../shared/format.ts";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  resolveModelStudioTarget,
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
import { BILLING_DETAILS_QUERY_FLAGS, billingActionPath, resolveBillingQuery } from "./query.ts";

const DETAILS_FLAGS = {
  ...pageFlags(20),
  sort: {
    type: "string",
    valueHint: "<period:asc|period:desc>",
    choices: ["period:asc", "period:desc"],
    description: {
      "en-US": "Sort order (default: period:desc)",
      "zh-CN": "排序（默认：period:desc）",
    },
  },
  zeroFilter: {
    type: "string",
    valueHint: "<true|false>",
    choices: ["true", "false"],
    description: {
      "en-US": "Filter zero-amount rows (default: false)",
      "zh-CN": "是否过滤 0 金额行（默认：false）",
    },
  },
  ...BILLING_DETAILS_QUERY_FLAGS,
} as const;

type DetailsFlags = ParsedFlags<typeof DETAILS_FLAGS>;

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
    const query = resolveBillingQuery({
      flags: flags as DetailsFlags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
    });
    const target = resolveModelStudioTarget(ctx.client, query.regionOverride);
    const request = pageRequest(flags);
    const sortRaw = flags.sort || "period:desc";
    const [, sortOrder] = sortRaw.split(":");
    if (sortRaw !== "period:asc" && sortRaw !== "period:desc") {
      throw new BailianError("--sort must be period:asc or period:desc.", ExitCode.USAGE);
    }
    const zeroFilter = flags.zeroFilter === "true";
    const { regionId } = target;

    const body: Record<string, unknown> = {
      locale: query.locale,
      regionId,
      granularity: query.granularity,
      timePeriod: query.timePeriod,
      maxResults: request.pageSize,
      zeroFilter,
      sort: { field: "PERIOD", order: sortOrder.toUpperCase() },
    };
    if (query.filter) body.filter = query.filter;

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
    const lines = [
      color.dim(
        wrap(`${zh ? "查询区间" : "Period"}  ${query.timePeriod.start} ~ ${query.timePeriod.end}`),
      ),
      "",
    ];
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
          row.billQuantity,
          row.stepQuantityUnit,
          row.requireAmount,
          row.currency,
        ].map(
          (value) =>
            stripVTControlCharacters(String(value ?? ""))
              .replace(/\s+/g, " ")
              .trim() || "-",
        ),
      );
      const widths = headers.map((header, column) =>
        Math.max(displayWidth(header), ...rows.map((row) => displayWidth(row[column]))),
      );
      const tableWidth =
        widths.reduce((total, value) => total + value, 0) + 2 * (headers.length - 1);
      if (tableWidth <= width) {
        const formatRow = (row: string[]) =>
          row
            .map((value, column) => padEnd(value, widths[column]))
            .join("  ")
            .trimEnd();
        lines.push(color.bold(formatRow(headers)), ...rows.map(formatRow));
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
            color.bold(pair(date, pair(headers[6], `${payable} ${currency}`))),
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
