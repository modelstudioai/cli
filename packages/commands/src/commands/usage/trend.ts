import { defineCommand, type ParsedFlags } from "bailian-cli-core";
import { renderTrendText } from "../shared/usage-billing-trend.ts";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import {
  USAGE_COMMON_QUERY_FLAGS,
  USAGE_WORKSPACE_FLAG,
  mapUsageGroupBy,
  mapUsageMetric,
  resolveUsageQuery,
  usageActionPath,
} from "./model-usage-query.ts";

const TREND_FLAGS = {
  metric: {
    type: "string",
    valueHint: "<metric>",
    choices: [
      "call-count",
      "token",
      "image-count",
      "media-duration",
      "speech-synthesis-character",
      "voice-replica-count",
      "tool-call-count",
      "pdf-page-count",
    ],
    description: {
      "en-US": "Metric to trend (default: call-count)",
      "zh-CN": "趋势指标（默认：call-count）",
    },
  },
  groupBy: {
    type: "string",
    valueHint: "<dimension>",
    choices: ["model", "api-key-id", "workspace", "business-region", "service-site"],
    description: {
      "en-US": "Group trends at any time granularity (default: model)",
      "zh-CN": "各时间粒度的趋势分组维度（默认：model）",
    },
  },
  model: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US": "Model code filter",
      "zh-CN": "模型 Code 筛选",
    },
  },
  ...USAGE_COMMON_QUERY_FLAGS,
  ...USAGE_WORKSPACE_FLAG,
} as const;

type TrendFlags = ParsedFlags<typeof TREND_FLAGS>;

interface TrendPoint {
  period?: string;
  total?: string | null;
  periodDetails?: Array<{ key?: string; name?: string; value?: string; percentage?: string }>;
}

interface TrendData {
  total?: string | null;
  metricCode?: string;
  metricName?: string;
  unit?: string;
  groupByTotal?: Array<{ key?: string; name?: string; value?: string | null }>;
  resultByTime?: TrendPoint[];
  historyPeriod?: unknown;
}

export default defineCommand({
  description: {
    "en-US": "Query a single model-usage metric trend over time",
    "zh-CN": "按时间查询单项模型用量指标趋势",
  },
  auth: "openapi",
  usageArgs: "[--model <code,...>] [--metric <metric>] [--group-by <dimension>] [query flags]",
  flags: TREND_FLAGS,
  validate: validateQueryFilters,
  exampleArgs: [
    "--days 7 --metric token --group-by model",
    "--granularity hour --days 1 --group-by workspace",
    "--start 2026-09-01 --end 2026-09-07 --metric call-count",
    "--output json",
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const query = resolveUsageQuery({
      flags: flags as TrendFlags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
    });
    const metricCode = mapUsageMetric(flags.metric);
    const groupByCode = mapUsageGroupBy(flags.groupBy, "MODEL_NAME");

    const topNum = 10;
    const body: Record<string, unknown> = {
      locale: query.locale,
      granularity: query.granularity,
      timePeriod: query.timePeriod,
      metricCode,
      groupBy: [{ code: groupByCode }],
      topNum,
      zeroFilter: false,
      includeHistoryPeriod: true,
    };
    if (query.filter) body.filter = query.filter;

    if (settings.dryRun) {
      const prepared = prepareModelStudioRequest({
        baseUrl: ctx.client.baseUrl,
        path: usageActionPath("GetModelUsageTrend"),
        regionOverride: query.regionOverride,
        queryParams: toModelStudioQueryParams(body),
      });
      ctx.output.result({
        action: "GetModelUsageTrend",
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
      action: "GetModelUsageTrend",
      path: usageActionPath("GetModelUsageTrend"),
      method: "GET",
      body,
      regionOverride: query.regionOverride,
    });

    const payload = {
      period: query.timePeriod,
      requestedPeriod: query.requestedPeriod,
      adjusted: query.adjusted,
      metricCode: data.metricCode ?? metricCode,
      metricName: data.metricName,
      unit: data.unit,
      groupBy: groupByCode,
      groupByTotal: data.groupByTotal ?? [],
      resultByTime: data.resultByTime ?? [],
      historyPeriod: data.historyPeriod,
    };

    ctx.output.result(
      payload,
      settings.output === "text"
        ? {
            text: renderTrendText({
              period: query.timePeriod,
              metric: data.metricName || metricCode,
              unit: data.unit,
              locale: query.locale,
              total: data.total,
              groupBy: groupByCode,
              limit: topNum,
              points: payload.resultByTime.map((point) => ({
                label: point.period,
                value: point.total,
              })),
              groups: payload.groupByTotal.map((group) => ({
                key: group.key,
                label: group.name || group.key,
                value: group.value,
              })),
            }),
          }
        : undefined,
    );
  },
});
