import { BailianError, ExitCode, defineCommand, type ParsedFlags } from "bailian-cli-core";
import { ansi, displayWidth, padEnd } from "bailian-cli-runtime";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  resolveModelStudioRegionId,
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

export default defineCommand({
  description: {
    "en-US": "Query paginated billing detail rows",
    "zh-CN": "分页查询账单明细",
  },
  auth: "openapi",
  usageArgs:
    "[--page <n>] [--page-size <n>] [--sort period:asc|period:desc] [--zero-filter <true|false>] [query flags]",
  flags: DETAILS_FLAGS,
  validate(flags) {
    return validateQueryFilters(flags) ?? validatePage(flags, 20);
  },
  exampleArgs: [
    "--days 7 --page-size 20 --output json",
    "--workspace-id '<workspace-id>' --days 7 --page 2 --page-size 10",
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const query = resolveBillingQuery({
      flags: flags as DetailsFlags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
    });
    const request = pageRequest(flags);
    const sortRaw = flags.sort || "period:desc";
    const [, sortOrder] = sortRaw.split(":");
    if (sortRaw !== "period:asc" && sortRaw !== "period:desc") {
      throw new BailianError("--sort must be period:asc or period:desc.", ExitCode.USAGE);
    }
    const zeroFilter = flags.zeroFilter === "true";
    const regionId = resolveModelStudioRegionId({
      baseUrl: ctx.client.baseUrl,
      regionOverride: query.regionOverride,
    });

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
        baseUrl: ctx.client.baseUrl,
        path,
        regionOverride: query.regionOverride,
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
          baseUrl: ctx.client.baseUrl,
          action: "ListBillingDetails",
          path: billingActionPath("ListBillingDetails"),
          method: "GET",
          body: nextToken ? { ...body, nextToken } : body,
          regionOverride: query.regionOverride,
        }),
      ctx.localize,
    );

    const color = ansi(process.stdout);
    const lines: string[] = [
      `${color.dim("Period:")} ${query.timePeriod.start} ~ ${query.timePeriod.end}`,
      "",
    ];
    if (list.length === 0) {
      lines.push("No billing details found.");
    } else {
      const headers = [
        "Model",
        "Workspace",
        "Amount Type",
        ctx.localize({ "en-US": "Quantity", "zh-CN": "计费用量" }),
        ctx.localize({ "en-US": "Unit", "zh-CN": "单位" }),
        "Payable",
        "Currency",
      ];
      const rows = list.map((row) => [
        row.modelName || row.baseModel || "-",
        row.workSpaceName || row.workSpaceId || "-",
        row.amountTypeName || "-",
        String(row.billQuantity ?? "-"),
        row.stepQuantityUnit || "-",
        String(row.requireAmount ?? "-"),
        row.currency || "-",
      ]);
      const widths = headers.map((header, col) =>
        Math.max(displayWidth(header), ...rows.map((row) => displayWidth(row[col]))),
      );
      lines.push(headers.map((header, col) => color.bold(padEnd(header, widths[col]))).join("  "));
      for (const row of rows) {
        lines.push(row.map((cell, col) => padEnd(cell, widths[col])).join("  "));
      }
    }
    lines.push("", color.dim(pageSummary(pagination, ctx.localize)));

    ctx.output.result(
      {
        period: query.timePeriod,
        pagination,
        items: list,
      },
      settings.output === "text" ? { text: lines.join("\n") } : undefined,
    );
  },
});
