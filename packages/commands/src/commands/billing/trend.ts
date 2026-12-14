import { defineCommand, type ParsedFlags } from "bailian-cli-core";
import { ansi, displayWidth, padEnd } from "bailian-cli-runtime";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  resolveModelStudioRegionId,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import {
  BILLING_COMMON_QUERY_FLAGS,
  BILLING_GROUP_BY_CLI_TO_CODE,
  billingActionPath,
  mapBillingGroupBy,
  resolveBillingQuery,
  type BillingFilterDimension,
} from "./query.ts";

const TREND_FLAGS = {
  groupBy: {
    type: "string",
    valueHint: "<dimension>",
    choices: Object.keys(BILLING_GROUP_BY_CLI_TO_CODE),
    description: {
      "en-US": "Single grouping dimension (default: base-model)",
      "zh-CN": "单一分组维度（默认：base-model）",
    },
  },
  topNum: {
    type: "string",
    valueHint: "<n>",
    description: {
      "en-US": "Top N groups (default: 10, max: 10)",
      "zh-CN": "返回分组数（默认：10，最大：10）",
    },
  },
  zeroFilter: {
    type: "string",
    choices: ["true", "false"],
    valueHint: "<true|false>",
    description: {
      "en-US": "Exclude zero-amount groups (default: true)",
      "zh-CN": "是否过滤 0 金额分组（默认 true）",
    },
  },
  noHistory: {
    type: "switch",
    description: {
      "en-US": "Disable previous equal-length history period",
      "zh-CN": "关闭等长上周期对比",
    },
  },
  ...BILLING_COMMON_QUERY_FLAGS,
} as const;

type TrendFlags = ParsedFlags<typeof TREND_FLAGS>;

interface TrendData {
  costTotals?: {
    amount?: string;
    pretaxAmount?: string;
    taxAmount?: string;
    currency?: string;
  };
  groupByTotal?: unknown[];
  resultByTime?: Array<{
    period?: string;
    total?: { amount?: string; currency?: string };
  }>;
  historyPeriod?: unknown;
}

export default defineCommand({
  description: {
    "en-US": "Query billing amount trends over time",
    "zh-CN": "查询费用趋势",
  },
  auth: "openapi",
  usageArgs:
    "[--group-by <dimension>] [--top-num <n>] [--no-history] [--zero-filter <true|false>] [query flags]",
  flags: TREND_FLAGS,
  validate(flags) {
    const invalidFilter = validateQueryFilters(flags);
    if (invalidFilter) return invalidFilter;
    if (flags.topNum !== undefined && !/^(?:[1-9]|10)$/.test(flags.topNum))
      return {
        "en-US": "--top-num must be an integer from 1 to 10.",
        "zh-CN": "--top-num 必须是 1 到 10 之间的整数。",
      };
  },
  exampleArgs: [
    "--days 7 --group-by base-model --fee-type billing --charge-type postpaid",
    "--days 30 --group-by fee-type --no-history",
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const defaults: BillingFilterDimension[] = [];
    if (!flags.feeType) defaults.push({ code: "FEE_TYPE", values: ["billing"], selectType: "IN" });
    if (!flags.chargeType) {
      defaults.push({ code: "CHARGE_TYPE", values: ["postpaid"], selectType: "IN" });
    }

    const query = resolveBillingQuery({
      flags: flags as TrendFlags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
      defaults,
    });
    const groupByCode = mapBillingGroupBy(flags.groupBy, "BASE_MODEL");
    const topNum = Number(flags.topNum ?? 10);
    const regionId = resolveModelStudioRegionId({
      baseUrl: ctx.client.baseUrl,
      regionOverride: query.regionOverride,
    });

    const body: Record<string, unknown> = {
      locale: query.locale,
      regionId,
      granularity: query.granularity,
      timePeriod: query.timePeriod,
      groupBy: [{ code: groupByCode }],
      topNum,
      zeroFilter: flags.zeroFilter !== "false",
      includeHistoryPeriod: !flags.noHistory,
    };
    if (query.filter) body.filter = query.filter;

    if (settings.dryRun) {
      const path = billingActionPath("GetBillingTrend");
      const prepared = prepareModelStudioRequest({
        baseUrl: ctx.client.baseUrl,
        path,
        regionOverride: query.regionOverride,
        queryParams: toModelStudioQueryParams(body),
      });
      ctx.output.result({
        action: "GetBillingTrend",
        method: "GET",
        endpoint: prepared.endpoint,
        query: body,
        regionId: prepared.regionId,
      });
      return;
    }

    const data = await callModelStudioOpenApi<TrendData>({
      client: ctx.client,
      baseUrl: ctx.client.baseUrl,
      action: "GetBillingTrend",
      path: billingActionPath("GetBillingTrend"),
      method: "GET",
      body,
      regionOverride: query.regionOverride,
    });

    const color = ansi(process.stdout);
    const lines: string[] = [
      `${color.dim("Period:")} ${query.timePeriod.start} ~ ${query.timePeriod.end}`,
      `${color.dim("Total:")} ${data.costTotals?.amount ?? "-"} ${data.costTotals?.currency ?? ""}`,
      "",
    ];
    const points = data.resultByTime ?? [];
    if (points.length === 0) {
      lines.push("No trend data found.");
    } else {
      const headers = ["Period", "Amount"];
      const rows = points.map((point) => [point.period || "-", point.total?.amount || "-"]);
      const widths = headers.map((header, col) =>
        Math.max(displayWidth(header), ...rows.map((row) => displayWidth(row[col]))),
      );
      lines.push(headers.map((header, col) => color.bold(padEnd(header, widths[col]))).join("  "));
      for (const row of rows) {
        lines.push(row.map((cell, col) => padEnd(cell, widths[col])).join("  "));
      }
    }

    ctx.output.result(
      {
        period: query.timePeriod,
        groupBy: groupByCode,
        ...data,
      },
      settings.output === "text" ? { text: lines.join("\n") } : undefined,
    );
  },
});
