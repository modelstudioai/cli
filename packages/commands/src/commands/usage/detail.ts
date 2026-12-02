import { BailianError, ExitCode, defineCommand, type ParsedFlags } from "bailian-cli-core";
import { ansi } from "bailian-cli-runtime";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import {
  USAGE_COMMON_QUERY_FLAGS,
  USAGE_WORKSPACE_FLAG,
  findMetric,
  mapUsageGroupBy,
  mapUsageMetric,
  resolveUsageQuery,
  usageActionPath,
  type ModelUsageOverviewData,
  type UsageFilterDimension,
  type UsageMetricCode,
} from "./model-usage-query.ts";

type DetailUsageAction = "GetModelUsageOverview" | "GetModelUsageTrend";

const DETAIL_FLAGS = {
  model: {
    type: "string",
    valueHint: "<code>",
    required: true,
    description: {
      "en-US": "Single model code. Discover via: usage dimensions --dimension model",
      "zh-CN": "单个模型 Code。候选：usage dimensions --dimension model",
    },
  },
  section: {
    type: "string",
    valueHint: "<section>",
    choices: ["summary", "model-usage", "tool-usage", "call-count", "all"],
    description: {
      "en-US": "Output section (default: all)",
      "zh-CN": "输出区块（默认：all）",
    },
  },
  contextLength: {
    type: "string",
    valueHint: "<value>",
    description: {
      "en-US": "CONTEXT_LENGTH filter for model-usage section",
      "zh-CN": "model-usage 区块的 CONTEXT_LENGTH 筛选",
    },
  },
  quantityUnit: {
    type: "string",
    valueHint: "<value>",
    description: {
      "en-US": "QUANTITY_UNIT filter for tool-usage section",
      "zh-CN": "tool-usage 区块的 QUANTITY_UNIT 筛选",
    },
  },
  metric: {
    type: "string",
    valueHint: "<metric>",
    description: {
      "en-US": "Trend metric override for model-usage / tool-usage",
      "zh-CN": "覆盖 model-usage / tool-usage 趋势指标",
    },
  },
  groupBy: {
    type: "string",
    valueHint: "<dimension>",
    choices: ["amount-type", "api-key", "workspace", "business-region", "service-site"],
    description: {
      "en-US": "Detail grouping (default: amount-type)",
      "zh-CN": "详情分组（默认：amount-type）",
    },
  },
  ...USAGE_COMMON_QUERY_FLAGS,
  ...USAGE_WORKSPACE_FLAG,
} as const;

type DetailFlags = ParsedFlags<typeof DETAIL_FLAGS>;

interface TrendData {
  metricCode?: string;
  metricName?: string;
  unit?: string;
  resultByTime?: unknown[];
  groupByTotal?: unknown[];
}

function sectionsToRun(section?: string): Set<string> {
  const value = section || "all";
  if (value === "all") return new Set(["summary", "model-usage", "tool-usage", "call-count"]);
  return new Set([value]);
}

function withExtras(
  base: UsageFilterDimension[] | undefined,
  extras: UsageFilterDimension[],
): UsageFilterDimension[] {
  return [...(base ?? []), ...extras];
}

export default defineCommand({
  description: {
    "en-US": "Query detailed usage breakdown for a single model",
    "zh-CN": "查询单一模型的详情用量拆解",
  },
  auth: "openapi",
  usageArgs:
    "--model <code> [--section <section>] [--context-length <value>] [--quantity-unit <value>] [query flags]",
  flags: DETAIL_FLAGS,
  exampleArgs: [
    "--model '<model-code>' --days 7",
    "--model '<model-code>' --section model-usage --context-length '<value>' --metric token",
    "--model '<model-code>' --section tool-usage --quantity-unit '<value>' --output json",
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const modelCode = flags.model.trim();
    if (!modelCode || modelCode.includes(",")) {
      throw new BailianError(
        "--model must be a single model code for usage detail.",
        ExitCode.USAGE,
      );
    }

    const wanted = sectionsToRun(flags.section);
    const inferenceType = flags.inferenceType || "online";
    const skipCallCount = inferenceType !== "online" && wanted.has("call-count");
    const groupByCode = mapUsageGroupBy(flags.groupBy, "AMOUNT_TYPE");
    const fineGrain = false; // resolved after query

    const baseQuery = resolveUsageQuery({
      flags: { ...flags, model: modelCode } as DetailFlags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
    });
    const isFine = baseQuery.granularity === "MINUTE" || baseQuery.granularity === "HOUR";
    if (isFine && flags.groupBy && flags.groupBy !== "amount-type") {
      // still allowed but backend may return totals only; keep request
      void fineGrain;
    }

    const requests: Array<{
      section: string;
      action: DetailUsageAction;
      body: Record<string, unknown>;
    }> = [];

    if (wanted.has("summary")) {
      requests.push({
        section: "summary",
        action: "GetModelUsageOverview",
        body: {
          locale: baseQuery.locale,
          granularity: baseQuery.granularity,
          timePeriod: baseQuery.timePeriod,
          groupBy: [{ code: "MODEL_NAME" }],
          filter: baseQuery.filter,
          topNum: 20,
          zeroFilter: true,
        },
      });
    }

    if (wanted.has("model-usage")) {
      const extras: UsageFilterDimension[] = [
        { code: "USAGE_CATEGORY", values: ["MODEL_USAGE"], selectType: "IN" },
      ];
      if (flags.contextLength) {
        extras.push({
          code: "CONTEXT_LENGTH",
          values: [flags.contextLength],
          selectType: "IN",
        });
      }
      const filterDimensions = withExtras(baseQuery.filter?.dimensions, extras);
      const metricCode: UsageMetricCode = flags.metric ? mapUsageMetric(flags.metric) : "TOKEN";
      requests.push({
        section: "model-usage.overview",
        action: "GetModelUsageOverview",
        body: {
          locale: baseQuery.locale,
          granularity: baseQuery.granularity,
          timePeriod: baseQuery.timePeriod,
          groupBy: [{ code: "AMOUNT_TYPE" }],
          filter: { dimensions: filterDimensions },
          topNum: 20,
          zeroFilter: true,
        },
      });
      requests.push({
        section: "model-usage.trend",
        action: "GetModelUsageTrend",
        body: {
          locale: baseQuery.locale,
          granularity: baseQuery.granularity,
          timePeriod: baseQuery.timePeriod,
          metricCode,
          groupBy: [{ code: groupByCode }],
          filter: { dimensions: filterDimensions },
          topNum: 20,
          zeroFilter: true,
        },
      });
    }

    if (wanted.has("tool-usage")) {
      const extras: UsageFilterDimension[] = [
        { code: "USAGE_CATEGORY", values: ["TOOL_USAGE"], selectType: "IN" },
      ];
      if (flags.quantityUnit) {
        extras.push({
          code: "QUANTITY_UNIT",
          values: [flags.quantityUnit],
          selectType: "IN",
        });
      }
      const filterDimensions = withExtras(baseQuery.filter?.dimensions, extras);
      const defaultToolMetric: UsageMetricCode =
        flags.quantityUnit && /页|page/i.test(flags.quantityUnit)
          ? "PDF_PAGE_COUNT"
          : "TOOL_CALL_COUNT";
      const metricCode = flags.metric ? mapUsageMetric(flags.metric) : defaultToolMetric;
      requests.push({
        section: "tool-usage.overview",
        action: "GetModelUsageOverview",
        body: {
          locale: baseQuery.locale,
          granularity: baseQuery.granularity,
          timePeriod: baseQuery.timePeriod,
          groupBy: [{ code: "AMOUNT_TYPE" }],
          filter: { dimensions: filterDimensions },
          topNum: 20,
          zeroFilter: true,
        },
      });
      requests.push({
        section: "tool-usage.trend",
        action: "GetModelUsageTrend",
        body: {
          locale: baseQuery.locale,
          granularity: baseQuery.granularity,
          timePeriod: baseQuery.timePeriod,
          metricCode,
          groupBy: [{ code: groupByCode }],
          filter: { dimensions: filterDimensions },
          topNum: 20,
          zeroFilter: true,
        },
      });
    }

    if (wanted.has("call-count") && !skipCallCount) {
      requests.push({
        section: "call-count.trend",
        action: "GetModelUsageTrend",
        body: {
          locale: baseQuery.locale,
          granularity: baseQuery.granularity,
          timePeriod: baseQuery.timePeriod,
          metricCode: "MODEL_USAGE_CALL_COUNT",
          groupBy: [{ code: "MODEL_NAME" }],
          filter: baseQuery.filter,
          topNum: 20,
          zeroFilter: true,
        },
      });
    }

    if (settings.dryRun) {
      ctx.output.result({
        period: baseQuery.timePeriod,
        model: modelCode,
        requests: requests.map((request) => {
          const prepared = prepareModelStudioRequest({
            baseUrl: ctx.client.baseUrl,
            path: usageActionPath(request.action),
            regionOverride: baseQuery.regionOverride,
            queryParams: toModelStudioQueryParams(request.body),
          });
          return {
            section: request.section,
            action: request.action,
            method: "GET",
            endpoint: prepared.endpoint,
            query: request.body,
            regionId: prepared.regionId,
          };
        }),
        skipped: skipCallCount
          ? [{ section: "call-count", reason: "non-online inference type" }]
          : [],
      });
      return;
    }

    const sectionData: Record<string, unknown> = {};
    for (const request of requests) {
      const data = await callModelStudioOpenApi<ModelUsageOverviewData | TrendData>({
        client: ctx.client,
        baseUrl: ctx.client.baseUrl,
        action: request.action,
        path: usageActionPath(request.action),
        method: "GET",
        body: request.body,
        regionOverride: baseQuery.regionOverride,
      });
      sectionData[request.section] = data;
    }

    if (skipCallCount) {
      sectionData["call-count"] = {
        available: false,
        reason: "Call-count section is unavailable for non-online inference types.",
      };
    } else if (wanted.has("call-count") && sectionData.summary) {
      const summary = sectionData.summary as ModelUsageOverviewData;
      sectionData["call-count.summaryMetric"] = findMetric(
        summary.metrics,
        "MODEL_USAGE_CALL_COUNT",
      );
    }

    const color = ansi(process.stdout);
    const textLines: string[] = [
      `${color.dim("Model:")} ${modelCode}`,
      `${color.dim("Time Range:")} ${baseQuery.timePeriod.start} ~ ${baseQuery.timePeriod.end}`,
      "",
    ];
    for (const [key, value] of Object.entries(sectionData)) {
      textLines.push(color.bold(key));
      textLines.push(JSON.stringify(value, null, 2));
      textLines.push("");
    }

    ctx.output.result(
      {
        period: baseQuery.timePeriod,
        requestedPeriod: baseQuery.requestedPeriod,
        adjusted: baseQuery.adjusted,
        model: modelCode,
        sections: sectionData,
      },
      settings.output === "text" ? { text: textLines.join("\n").trimEnd() } : undefined,
    );
  },
});
