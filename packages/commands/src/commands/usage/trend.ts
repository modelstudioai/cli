import { defineCommand, type ParsedFlags } from "bailian-cli-core";
import { renderTrendText } from "../shared/usage-billing-trend.ts";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  resolveModelStudioTarget,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import {
  USAGE_COMMON_QUERY_FLAGS,
  USAGE_WORKSPACE_FLAG,
  mapUsageGroupBy,
  mapUsageMetric,
  resolveUsageQuery,
  usageActionPath,
  usageOverviewBody,
  type ModelUsageOverviewData,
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
      "en-US":
        "Metric to trend. Defaults to call-count for online inference and the first available metric other than call count for batch. An empty selection returns an empty trend.",
      "zh-CN":
        "趋势指标。在线推理默认 call-count，离线批量推理默认取概览中除调用次数外的首个指标，无可用指标时返回空趋势。",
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
    const target = resolveModelStudioTarget(ctx.client, query.regionOverride);
    const automatic = flags.inferenceType === "batch" && !flags.metric;
    let metricCode: string | undefined = automatic ? undefined : mapUsageMetric(flags.metric);
    if (automatic && !settings.dryRun) {
      // The console hides call count for batch inference and selects the first remaining tab.
      const overview = await callModelStudioOpenApi<ModelUsageOverviewData>({
        client: ctx.client,
        target,
        action: "GetModelUsageOverview",
        path: usageActionPath("GetModelUsageOverview"),
        method: "GET",
        body: usageOverviewBody(query),
      });
      metricCode = overview.metrics?.find(
        (metric) => metric.metricCode && metric.metricCode !== "MODEL_USAGE_CALL_COUNT",
      )?.metricCode;
    }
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
        target,
        path: usageActionPath("GetModelUsageTrend"),
        queryParams: toModelStudioQueryParams(body),
      });
      ctx.output.result({
        action: "GetModelUsageTrend",
        method: "GET",
        endpoint: prepared.endpoint,
        query: body,
        ...(automatic
          ? {
              metricResolution: {
                source: "GetModelUsageOverview",
                whenEmpty: "skip",
                query: usageOverviewBody(query),
              },
            }
          : {}),
        regionId: prepared.regionId,
      });
      return;
    }

    const data: TrendData = metricCode
      ? await callModelStudioOpenApi<TrendData>({
          client: ctx.client,
          target,
          action: "GetModelUsageTrend",
          path: usageActionPath("GetModelUsageTrend"),
          method: "GET",
          body,
        })
      : {};

    const payload = {
      period: query.timePeriod,
      requestedPeriod: query.requestedPeriod,
      adjusted: query.adjusted,
      metricCode: data.metricCode ?? metricCode ?? null,
      metricName: data.metricName,
      unit: data.unit,
      total: data.total ?? null,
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
              kind: "usage",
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
