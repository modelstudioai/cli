import { BailianError, ExitCode, defineCommand, type ParsedFlags } from "bailian-cli-core";
import { ansi } from "bailian-cli-runtime";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import {
  USAGE_COMMON_QUERY_FLAGS,
  USAGE_METRIC_CLI_TO_CODE,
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

const BREAKDOWN_FLAGS = {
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
    choices: Object.keys(USAGE_METRIC_CLI_TO_CODE),
    description: {
      "en-US":
        "Metric for the matching section only. Use call-count for calls, tool-call-count or pdf-page-count for tools, and other metrics for model usage",
      "zh-CN":
        "指标只作用于对应区块。call-count 用于调用次数，tool-call-count 和 pdf-page-count 用于工具，其他指标用于模型用量",
    },
  },
  groupBy: {
    type: "string",
    valueHint: "<dimension>",
    choices: ["amount-type", "api-key-id", "workspace", "business-region", "service-site"],
    description: {
      "en-US": "Detail grouping (default: amount-type)",
      "zh-CN": "详情分组（默认：amount-type）",
    },
  },
  ...USAGE_COMMON_QUERY_FLAGS,
  ...USAGE_WORKSPACE_FLAG,
} as const;

type BreakdownFlags = ParsedFlags<typeof BREAKDOWN_FLAGS>;

interface TrendData {
  metricCode?: string;
  metricName?: string;
  unit?: string;
  resultByTime?: unknown[];
  groupByTotal?: unknown[];
}

function metricSection(metric: string) {
  if (metric === "call-count") return "call-count";
  if (metric === "tool-call-count" || metric === "pdf-page-count") return "tool-usage";
  return "model-usage";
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
    "--model <code> [--section <section>] [--group-by <dimension>] [--metric <metric>] [--context-length <value>] [--quantity-unit <value>] [query flags]",
  flags: BREAKDOWN_FLAGS,
  validate(flags) {
    const invalidFilter = validateQueryFilters(flags);
    if (invalidFilter) return invalidFilter;
    if (flags.section && flags.section !== "all") {
      if (flags.metric && metricSection(flags.metric) !== flags.section) {
        const expected = metricSection(flags.metric);
        return {
          "en-US": `Use --section ${expected} for --metric ${flags.metric}.`,
          "zh-CN": `查询 --metric ${flags.metric} 请使用 --section ${expected}。`,
        };
      }
      if (flags.contextLength && flags.section !== "model-usage")
        return {
          "en-US": "--context-length requires --section model-usage or all.",
          "zh-CN": "--context-length 仅适用于 --section model-usage 或 all。",
        };
      if (flags.quantityUnit && flags.section !== "tool-usage")
        return {
          "en-US": "--quantity-unit requires --section tool-usage or all.",
          "zh-CN": "--quantity-unit 仅适用于 --section tool-usage 或 all。",
        };
      if (flags.groupBy && ["summary", "call-count"].includes(flags.section))
        return {
          "en-US": "--group-by requires a model or tool usage trend.",
          "zh-CN": "--group-by 仅适用于模型或工具用量趋势。",
        };
    }
  },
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
        "--model must be a single model code for usage breakdown.",
        ExitCode.USAGE,
      );
    }

    const wanted = sectionsToRun(flags.section);
    const override = flags.metric ? metricSection(flags.metric) : undefined;
    const inferenceType = flags.inferenceType || "online";
    const skipCallCount = inferenceType !== "online" && wanted.has("call-count");
    const groupByCode = mapUsageGroupBy(flags.groupBy, "AMOUNT_TYPE");

    const baseQuery = resolveUsageQuery({
      flags: { ...flags, model: modelCode } as BreakdownFlags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
    });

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
      const metricCode: UsageMetricCode =
        override === "model-usage" ? mapUsageMetric(flags.metric) : "TOKEN";
      requests.push({
        section: "model-usage.overview",
        action: "GetModelUsageOverview",
        body: {
          locale: baseQuery.locale,
          granularity: baseQuery.granularity,
          timePeriod: baseQuery.timePeriod,
          groupBy: [{ code: "AMOUNT_TYPE" }],
          filter: { dimensions: filterDimensions },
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
          zeroFilter: false,
          includeHistoryPeriod: true,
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
      const metricCode =
        override === "tool-usage" ? mapUsageMetric(flags.metric) : defaultToolMetric;
      requests.push({
        section: "tool-usage.overview",
        action: "GetModelUsageOverview",
        body: {
          locale: baseQuery.locale,
          granularity: baseQuery.granularity,
          timePeriod: baseQuery.timePeriod,
          groupBy: [{ code: "AMOUNT_TYPE" }],
          filter: { dimensions: filterDimensions },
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
          zeroFilter: false,
          includeHistoryPeriod: true,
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
          zeroFilter: false,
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
