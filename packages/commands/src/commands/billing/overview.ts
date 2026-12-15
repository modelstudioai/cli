import { dimensionName } from "../shared/usage-billing-trend.ts";
import { defineCommand, type ParsedFlags } from "bailian-cli-core";
import { ansi } from "bailian-cli-runtime";
import { cell, formatValue, heading, usageTable, wrapLines } from "../shared/usage-display.ts";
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

    const zh = query.locale === "zh-CN";
    const color = ansi(process.stdout);
    const title = zh ? "费用总览" : "Billing overview";
    const lines = [
      query.billMonth
        ? heading(`${title} · ${query.billMonth}`)
        : heading(title, query.timePeriod, zh),
      "",
      color.bold(
        wrapLines(
          `${zh ? "合计" : "Total"}  ${formatValue(data.totalAmount, true)} ${cell(data.currency)}`,
        ),
      ),
      wrapLines(
        `${zh ? "税前" : "Pretax"}  ${formatValue(data.pretaxAmount, true)}   ·   ${zh ? "税额" : "Tax"}  ${formatValue(data.taxAmount, true)}`,
      ),
      "",
    ];
    const groups = data.groups ?? [];
    if (!groups.length) lines.push(zh ? "暂无费用分组" : "No billing groups found.");
    else {
      const showName = groups.some((group) => group.name && group.name !== group.key);
      const keyLabel = dimensionName(groupByCode, zh);
      const headers = zh
        ? [keyLabel, ...(showName ? ["名称"] : []), "金额", "占比"]
        : [keyLabel, ...(showName ? ["Name"] : []), "Amount", "Share"];
      lines.push(
        usageTable(
          headers,
          groups.map((group) => [
            cell(group.key),
            ...(showName ? [cell(group.name)] : []),
            formatValue(group.amount, true),
            formatShare(group.percentage),
          ]),
          [headers.length - 2, headers.length - 1],
        ),
      );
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
