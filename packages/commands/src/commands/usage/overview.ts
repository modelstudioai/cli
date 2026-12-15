import { defineCommand } from "bailian-cli-core";
import { ansi } from "bailian-cli-runtime";
import { formatValue, heading, usageTable, wrapLines } from "../shared/usage-display.ts";
import { metricTable } from "./usage-text.ts";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  resolveModelStudioTarget,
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
import {
  USAGE_COMMON_QUERY_FLAGS,
  USAGE_WORKSPACE_FLAG,
  resolveUsageQuery,
  usageOverviewBody,
  usageActionPath,
  type ModelUsageOverviewData,
  type ModelUsageSummaryRow,
} from "./model-usage-query.ts";

const OVERVIEW_FLAGS = {
  model: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US": "Model code(s), comma-separated",
      "zh-CN": "模型 Code，逗号分隔",
    },
  },
  ...USAGE_COMMON_QUERY_FLAGS,
  ...USAGE_WORKSPACE_FLAG,
} as const;

const MODELS_FLAGS = {
  ...OVERVIEW_FLAGS,
  modelCategory: {
    type: "string",
    valueHint: "<category,...>",
    description: {
      "en-US": "Model category filter (maps to MODEL_CATEGORY)",
      "zh-CN": "模型分类筛选（映射 MODEL_CATEGORY）",
    },
  },
  ...pageFlags(50),
} as const;

function renderOverviewText(opts: {
  zh: boolean;
  period: { start: string; end: string };
  adjusted: boolean;
  requestedPeriod: { start: string; end: string };
  data: ModelUsageOverviewData;
}): string {
  const { zh, period, requestedPeriod } = opts;
  const lines = [heading(zh ? "用量总览" : "Usage overview", period, zh)];
  if (opts.adjusted) {
    const range = `${requestedPeriod.start} ~ ${requestedPeriod.end}`;
    lines.push(
      ansi(process.stdout).dim(
        wrapLines(
          zh
            ? `原始查询区间 ${range}，模型用量从 2026-09-01 起提供`
            : `Adjusted from requested ${range} (model usage available from 2026-09-01)`,
        ),
      ),
    );
  }
  lines.push("", metricTable(opts.data.metrics ?? [], zh));
  return lines.join("\n");
}

function modelDimension(row: ModelUsageSummaryRow) {
  return row.dimensions?.find((item) => item.code === "MODEL_NAME");
}

function rowModelCode(row: ModelUsageSummaryRow): string {
  const dimension = modelDimension(row);
  return dimension?.value || dimension?.name || "-";
}

function modelAttributes(row: ModelUsageSummaryRow) {
  return modelDimension(row)?.attributes ?? row.attributes ?? [];
}

function rowModelCategory(row: ModelUsageSummaryRow): string {
  return (
    modelAttributes(row)
      .filter((item) => item.code === "MODEL_CATEGORY")
      .map((item) => item.name || item.value)
      .filter(Boolean)
      .join(" / ") || "-"
  );
}

function renderDetailsText(opts: {
  zh: boolean;
  period: { start: string; end: string };
  list: ModelUsageSummaryRow[];
  summary: string;
}): string {
  const { list, zh } = opts;
  const lines = [heading(zh ? "模型用量" : "Usage by model", opts.period, zh), ""];
  if (!list.length) lines.push(zh ? "暂无用量数据" : "No usage data found.");
  else {
    // A metric can use different units on different models.
    const columns = new Map<string, string>();
    const names: Record<string, string> = zh
      ? {
          MODEL_USAGE_CALL_COUNT: "调用次数",
          TOKEN: "Token",
          TOOL_CALL_COUNT: "工具调用",
          MEDIA_DURATION: "音视频时长",
        }
      : {
          MODEL_USAGE_CALL_COUNT: "Calls",
          TOKEN: "Token",
          TOOL_CALL_COUNT: "Tool Calls",
          MEDIA_DURATION: "Duration",
        };
    const values = list.map((row) => {
      const byMetric = new Map<string, string>();
      for (const metric of row.metrics ?? []) {
        const code = metric.metricCode || metric.metricName || "-";
        const rawUnit = metric.unit?.trim() ?? "";
        const implicit =
          (code === "TOKEN" && rawUnit.toLowerCase() === "tokens") ||
          (code.endsWith("CALL_COUNT") && ["times", "次"].includes(rawUnit.toLowerCase()));
        const unit = implicit ? "" : rawUnit;
        const key = JSON.stringify([code, unit]);
        const name = Object.hasOwn(names, code) ? names[code] : metric.metricName || code;
        const suffix = unit ? ` (${unit})` : "";
        if (!columns.has(key)) columns.set(key, name + suffix);
        byMetric.set(key, formatValue(metric.value));
      }
      return byMetric;
    });
    const keys = [...columns.keys()];
    lines.push(
      usageTable(
        [...(zh ? ["模型", "分类"] : ["Model", "Category"]), ...columns.values()],
        list.map((row, index) => [
          rowModelCode(row),
          rowModelCategory(row),
          ...keys.map((key) => values[index].get(key) ?? "-"),
        ]),
        keys.map((_, index) => index + 2),
      ),
    );
  }
  lines.push("", ansi(process.stdout).dim(wrapLines(opts.summary)));
  return lines.join("\n");
}

export const usageOverview = defineCommand({
  description: {
    "en-US": "Show aggregate model usage for the selected filters",
    "zh-CN": "查询筛选范围内的模型用量合计",
  },
  auth: "openapi",
  usageArgs: "[--model <code,...>] [query flags]",
  flags: OVERVIEW_FLAGS,
  validate: validateQueryFilters,
  exampleArgs: ["", "--days 7 --model qwen-plus", "--workspace-id '<workspace-id>' --output json"],
  async run(ctx) {
    const { settings, flags } = ctx;
    const query = resolveUsageQuery({
      flags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
    });
    const target = resolveModelStudioTarget(ctx.client, query.regionOverride);
    const body = usageOverviewBody(query);

    if (settings.dryRun) {
      const prepared = prepareModelStudioRequest({
        target,
        path: usageActionPath("GetModelUsageOverview"),
        queryParams: toModelStudioQueryParams(body),
      });
      ctx.output.result({
        action: "GetModelUsageOverview",
        method: "GET",
        endpoint: prepared.endpoint,
        query: body,
        regionId: prepared.regionId,
      });
      return;
    }

    const data = await callModelStudioOpenApi<ModelUsageOverviewData>({
      client: ctx.client,
      target,
      action: "GetModelUsageOverview",
      path: usageActionPath("GetModelUsageOverview"),
      method: "GET",
      body,
    });

    const payload = {
      period: query.timePeriod,
      requestedPeriod: query.requestedPeriod,
      adjusted: query.adjusted,
      metrics: data.metrics ?? [],
    };

    ctx.output.result(
      payload,
      settings.output === "text"
        ? {
            text: renderOverviewText({
              zh: query.locale === "zh-CN",
              period: query.timePeriod,
              adjusted: query.adjusted,
              requestedPeriod: query.requestedPeriod,
              data,
            }),
          }
        : undefined,
    );
  },
});

export const usageModels = defineCommand({
  description: {
    "en-US": "List model usage by model with pagination",
    "zh-CN": "分页查询各模型的用量",
  },
  auth: "openapi",
  usageArgs:
    "[--model <code,...>] [--model-category <category,...>] [--page <n>] [--page-size <n>] [query flags]",
  flags: MODELS_FLAGS,
  exampleArgs: [
    "--model qwen-plus",
    "--days 7 --model-category Text --page-size 20",
    "--page 2 --page-size 10 --output json",
  ],
  validate(flags) {
    return validateQueryFilters(flags) ?? validatePage(flags, 50);
  },
  async run(ctx) {
    const { settings, flags } = ctx;
    const query = resolveUsageQuery({
      flags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
    });
    const target = resolveModelStudioTarget(ctx.client, query.regionOverride);
    const request = pageRequest(flags);
    const body: Record<string, unknown> = {
      locale: query.locale,
      granularity: query.granularity,
      timePeriod: query.timePeriod,
      groupBy: [{ code: "MODEL_NAME" }],
      maxResults: request.pageSize,
      zeroFilter: false,
    };
    if (query.filter) body.filter = query.filter;

    if (settings.dryRun) {
      const prepared = prepareModelStudioRequest({
        target,
        path: usageActionPath("ListModelUsageSummary"),
        queryParams: toModelStudioQueryParams(body),
      });
      ctx.output.result({
        action: "ListModelUsageSummary",
        pagination: request,
        method: "GET",
        endpoint: prepared.endpoint,
        query: body,
        regionId: prepared.regionId,
      });
      return;
    }

    const { items, pagination } = await loadUsagePage<ModelUsageSummaryRow>(
      request,
      (nextToken) =>
        callModelStudioOpenApi<CursorPage<ModelUsageSummaryRow>>({
          client: ctx.client,
          target,
          action: "ListModelUsageSummary",
          path: usageActionPath("ListModelUsageSummary"),
          method: "GET",
          body: nextToken ? { ...body, nextToken } : body,
        }),
      ctx.localize,
    );

    const payload = {
      period: query.timePeriod,
      requestedPeriod: query.requestedPeriod,
      adjusted: query.adjusted,
      pagination,
      items: items.map((row) => ({
        model: rowModelCode(row),
        modelCategory: rowModelCategory(row),
        metrics: row.metrics ?? [],
        dimensions: row.dimensions ?? [],
        attributes: modelAttributes(row),
      })),
    };

    ctx.output.result(
      payload,
      settings.output === "text"
        ? {
            text: renderDetailsText({
              zh: query.locale === "zh-CN",
              period: query.timePeriod,
              list: items,
              summary: pageSummary(pagination, ctx.localize),
            }),
          }
        : undefined,
    );
  },
});
