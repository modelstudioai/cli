import { defineCommand } from "bailian-cli-core";
import { ansi, displayWidth, padEnd } from "bailian-cli-runtime";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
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
  findMetric,
  resolveUsageQuery,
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
  period: { start: string; end: string };
  adjusted: boolean;
  requestedPeriod: { start: string; end: string };
  data: ModelUsageOverviewData;
}): string {
  const color = ansi(process.stdout);
  const lines: string[] = [];
  lines.push(`${color.dim("Time Range:")} ${opts.period.start} ~ ${opts.period.end}`);
  if (opts.adjusted) {
    lines.push(
      color.dim(
        `Adjusted from requested ${opts.requestedPeriod.start} ~ ${opts.requestedPeriod.end} (model usage available from 2026-09-01)`,
      ),
    );
  }
  lines.push("");

  const rows: Array<[string, string]> = [];
  for (const metric of opts.data.metrics ?? []) {
    const label = metric.metricName || metric.metricCode || "-";
    const unit = metric.unit ? ` [${metric.unit}]` : "";
    const value = metric.value == null ? "-" : metric.value;
    rows.push([`${label}${unit}`, value]);
  }
  if (rows.length === 0) {
    lines.push("No usage data found.");
    return lines.join("\n");
  }
  const maxLabel = Math.max(...rows.map(([label]) => displayWidth(label)));
  for (const [label, value] of rows) {
    lines.push(`${color.bold(padEnd(label, maxLabel + 2))}${value}`);
  }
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
  period: { start: string; end: string };
  list: ModelUsageSummaryRow[];
  summary: string;
}): string {
  const color = ansi(process.stdout);
  const lines: string[] = [];
  lines.push(`${color.dim("Time Range:")} ${opts.period.start} ~ ${opts.period.end}\n`);

  const { list } = opts;
  if (list.length === 0) {
    lines.push("No usage data found.", color.dim(opts.summary));
    return lines.join("\n");
  }

  const headers = ["Model", "Category", "Calls", "Token", "Tool Calls"];
  const rows = list.map((row) => {
    const metrics = row.metrics ?? [];
    return [
      rowModelCode(row),
      rowModelCategory(row),
      findMetric(metrics, "MODEL_USAGE_CALL_COUNT")?.value ?? "-",
      findMetric(metrics, "TOKEN")?.value ?? "-",
      findMetric(metrics, "TOOL_CALL_COUNT")?.value ?? "-",
    ];
  });
  const widths = headers.map((header, col) =>
    Math.max(displayWidth(header), ...rows.map((row) => displayWidth(row[col]))),
  );
  lines.push(headers.map((header, col) => color.bold(padEnd(header, widths[col]))).join("  "));
  lines.push(widths.map((width) => color.dim("─".repeat(width))).join("──"));
  for (const row of rows) {
    lines.push(row.map((cell, col) => padEnd(cell, widths[col])).join("  "));
  }
  lines.push("", color.dim(opts.summary));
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
    const body: Record<string, unknown> = {
      locale: query.locale,
      granularity: query.granularity,
      timePeriod: query.timePeriod,
      groupBy: [{ code: "MODEL_NAME" }],
      topNum: 10,
      zeroFilter: true,
    };
    if (query.filter) body.filter = query.filter;

    if (settings.dryRun) {
      const prepared = prepareModelStudioRequest({
        baseUrl: ctx.client.baseUrl,
        path: usageActionPath("GetModelUsageOverview"),
        regionOverride: query.regionOverride,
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
      baseUrl: ctx.client.baseUrl,
      action: "GetModelUsageOverview",
      path: usageActionPath("GetModelUsageOverview"),
      method: "GET",
      body,
      regionOverride: query.regionOverride,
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
        baseUrl: ctx.client.baseUrl,
        path: usageActionPath("ListModelUsageSummary"),
        regionOverride: query.regionOverride,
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
          baseUrl: ctx.client.baseUrl,
          action: "ListModelUsageSummary",
          path: usageActionPath("ListModelUsageSummary"),
          method: "GET",
          body: nextToken ? { ...body, nextToken } : body,
          regionOverride: query.regionOverride,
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
              period: query.timePeriod,
              list: items,
              summary: pageSummary(pagination, ctx.localize),
            }),
          }
        : undefined,
    );
  },
});
