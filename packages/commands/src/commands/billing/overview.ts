import { defineCommand, type ParsedFlags } from "bailian-cli-core";
import { ansi, displayWidth, padEnd } from "bailian-cli-runtime";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  resolveModelStudioTarget,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import {
  BILLING_COMMON_QUERY_FLAGS,
  BILLING_GROUP_BY_CLI_TO_CODE,
  billingActionPath,
  mapBillingGroupBy,
  resolveBillingQuery,
} from "./query.ts";

const OVERVIEW_FLAGS = {
  groupBy: {
    type: "string",
    valueHint: "<dimension>",
    choices: Object.keys(BILLING_GROUP_BY_CLI_TO_CODE),
    description: {
      "en-US": "Single grouping dimension (default: fee-type)",
      "zh-CN": "单一分组维度（默认：fee-type）",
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
      "en-US": "Exclude zero-amount groups (default: false)",
      "zh-CN": "是否过滤 0 金额分组（默认 false）",
    },
  },
  billMonth: {
    type: "string",
    valueHint: "<YYYY-MM>",
    description: {
      "en-US": "Billing month mode (YYYY-MM). Excludes --start, --end, --days and --granularity",
      "zh-CN": "账期月份模式（YYYY-MM）。不能与 --start、--end、--days 或 --granularity 同时使用",
    },
  },
  ...BILLING_COMMON_QUERY_FLAGS,
} as const;

type OverviewFlags = ParsedFlags<typeof OVERVIEW_FLAGS>;

interface OverviewData {
  currency?: string;
  totalAmount?: string;
  pretaxAmount?: string;
  taxAmount?: string;
  groups?: Array<{
    key?: string;
    name?: string;
    amount?: string;
    percentage?: string;
    articleCodes?: string[];
  }>;
}

function formatShare(raw?: string | number): string {
  if (raw == null || String(raw).trim() === "") return "-";
  const percentage = Number(raw) * 100;
  return Number.isFinite(percentage) ? percentage.toFixed(2) + "%" : "-";
}

export default defineCommand({
  description: {
    "en-US": "Query billing overview totals and grouped amounts",
    "zh-CN": "查询费用概览总额与分组金额",
  },
  auth: "openapi",
  usageArgs:
    "[--group-by <dimension>] [--top-num <n>] [--bill-month <YYYY-MM>] [--zero-filter <true|false>] [query flags]",
  flags: OVERVIEW_FLAGS,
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
    "--days 7 --group-by fee-type",
    "--days 7 --group-by base-model --top-num 10",
    "--bill-month 2026-09 --group-by maas-type",
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const query = resolveBillingQuery({
      flags: flags as OverviewFlags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
      billMonth: flags.billMonth,
    });
    const target = resolveModelStudioTarget(ctx.client, query.regionOverride);
    const groupByCode = mapBillingGroupBy(flags.groupBy, "FEE_TYPE");
    const topNum = Number(flags.topNum ?? 10);
    const { regionId } = target;

    const body: Record<string, unknown> = {
      locale: query.locale,
      regionId,
      groupBy: [{ code: groupByCode }],
      topNum,
      zeroFilter: flags.zeroFilter === "true",
    };
    if (query.billMonth) {
      body.billMonth = query.billMonth;
    } else {
      body.granularity = query.granularity;
      body.timePeriod = query.timePeriod;
    }
    if (query.filter) body.filter = query.filter;

    if (settings.dryRun) {
      const path = billingActionPath("GetBillingOverview");
      const prepared = prepareModelStudioRequest({
        target,
        path,
        queryParams: toModelStudioQueryParams(body),
      });
      ctx.output.result({
        action: "GetBillingOverview",
        method: "GET",
        endpoint: prepared.endpoint,
        query: body,
        regionId: prepared.regionId,
      });
      return;
    }

    const data = await callModelStudioOpenApi<OverviewData>({
      client: ctx.client,
      target,
      action: "GetBillingOverview",
      path: billingActionPath("GetBillingOverview"),
      method: "GET",
      body,
    });

    const color = ansi(process.stdout);
    const lines: string[] = [
      `${color.dim("Currency:")} ${data.currency ?? "-"}`,
      `${color.dim("Total:")} ${data.totalAmount ?? "-"}`,
      `${color.dim("Pretax:")} ${data.pretaxAmount ?? "-"}`,
      `${color.dim("Tax:")} ${data.taxAmount ?? "-"}`,
      "",
    ];
    const groups = data.groups ?? [];
    if (groups.length === 0) {
      lines.push("No billing groups found.");
    } else {
      const headers = ["Key", "Name", "Amount", "Share"];
      const rows = groups.map((group) => [
        group.key || "-",
        group.name || "-",
        group.amount || "-",
        formatShare(group.percentage),
      ]);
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
        period: query.billMonth ? { billMonth: query.billMonth } : query.timePeriod,
        groupBy: groupByCode,
        ...data,
      },
      settings.output === "text" ? { text: lines.join("\n") } : undefined,
    );
  },
});
