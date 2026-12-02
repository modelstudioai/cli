import { defineCommand, type ParsedFlags } from "bailian-cli-core";
import { ansi, displayWidth, padEnd } from "bailian-cli-runtime";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  resolveModelStudioRegionId,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import {
  BILLING_COMMON_QUERY_FLAGS,
  billingActionPath,
  mapBillingGroupBy,
  resolveBillingQuery,
  type BillingFilterDimension,
} from "./query.ts";

const TREND_FLAGS = {
  groupBy: {
    type: "string",
    valueHint: "<dimension>",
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
    type: "switch",
    description: {
      "en-US": "Filter out zero-amount groups when set",
      "zh-CN": "传入时过滤 0 金额分组",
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
  usageArgs: "[--group-by <dimension>] [--top-num <n>] [--no-history] [query flags]",
  flags: TREND_FLAGS,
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
    const topNum = Math.min(Number(flags.topNum || 10), 10);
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
      zeroFilter: Boolean(flags.zeroFilter),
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
