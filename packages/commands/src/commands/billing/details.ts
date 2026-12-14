import { BailianError, ExitCode, defineCommand, type ParsedFlags } from "bailian-cli-core";
import { ansi, displayWidth, padEnd } from "bailian-cli-runtime";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  resolveModelStudioRegionId,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import { BILLING_DETAILS_QUERY_FLAGS, billingActionPath, resolveBillingQuery } from "./query.ts";

const DETAILS_FLAGS = {
  maxResults: {
    type: "string",
    valueHint: "<n>",
    description: {
      "en-US": "Page size (default: 20, max: 20)",
      "zh-CN": "每页条数（默认：20，最大：20）",
    },
  },
  nextToken: {
    type: "string",
    valueHint: "<token>",
    description: {
      "en-US": "Continuation token from a previous page",
      "zh-CN": "上一页返回的续页标记",
    },
  },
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

interface DetailsData {
  list?: DetailRow[];
  totalCount?: number;
  maxResults?: number;
  nextToken?: string;
  nextTokens?: string[];
}

export default defineCommand({
  description: {
    "en-US": "Query paginated billing detail rows",
    "zh-CN": "分页查询账单明细",
  },
  auth: "openapi",
  usageArgs:
    "[--max-results <n>] [--next-token <token>] [--sort period:asc|period:desc] [--zero-filter <true|false>] [query flags]",
  flags: DETAILS_FLAGS,
  validate: validateQueryFilters,
  exampleArgs: [
    "--days 7 --max-results 20 --output json",
    "--workspace-id '<workspace-id>' --days 7 --next-token '<token>'",
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const query = resolveBillingQuery({
      flags: flags as DetailsFlags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
    });
    const maxResults = Number(flags.maxResults ?? 20);
    if (!Number.isInteger(maxResults) || maxResults <= 0 || maxResults > 20) {
      throw new BailianError(
        ctx.localize({
          "en-US": "--max-results must be an integer from 1 to 20.",
          "zh-CN": "--max-results 必须是 1 到 20 之间的整数。",
        }),
        ExitCode.USAGE,
      );
    }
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
      maxResults,
      zeroFilter,
      sort: { field: "PERIOD", order: sortOrder.toUpperCase() },
    };
    if (query.filter) body.filter = query.filter;
    if (flags.nextToken) body.nextToken = flags.nextToken;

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
        method: "GET",
        endpoint: prepared.endpoint,
        query: body,
        regionId: prepared.regionId,
      });
      return;
    }

    const data = await callModelStudioOpenApi<DetailsData>({
      client: ctx.client,
      baseUrl: ctx.client.baseUrl,
      action: "ListBillingDetails",
      path: billingActionPath("ListBillingDetails"),
      method: "GET",
      body,
      regionOverride: query.regionOverride,
    });

    const color = ansi(process.stdout);
    const list = data.list ?? [];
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
      lines.push(color.dim(`\nTotal: ${data.totalCount ?? list.length}`));
      if (data.nextToken) {
        lines.push(color.dim(`Next page: --next-token ${data.nextToken}`));
      }
    }

    ctx.output.result(
      {
        period: query.timePeriod,
        totalCount: data.totalCount ?? list.length,
        maxResults: data.maxResults ?? maxResults,
        nextToken: data.nextToken,
        nextTokens: data.nextTokens,
        list,
      },
      settings.output === "text" ? { text: lines.join("\n") } : undefined,
    );
  },
});
