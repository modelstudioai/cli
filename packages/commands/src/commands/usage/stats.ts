import { defineCommand, type ParsedFlags } from "bailian-cli-core";
import { ansi, displayWidth, padEnd } from "bailian-cli-runtime";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import {
  USAGE_COMMON_QUERY_FLAGS,
  USAGE_WORKSPACE_FLAG,
  findMetric,
  resolveUsageQuery,
  usageActionPath,
  type ModelUsageOverviewData,
  type ModelUsageSummaryData,
  type ModelUsageSummaryRow,
} from "./model-usage-query.ts";

const STATS_FLAGS = {
  model: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US": "Model code(s), comma-separated. When set, returns per-model details",
      "zh-CN": "模型 Code，逗号分隔；指定后返回分模型明细",
    },
  },
  type: {
    type: "string",
    valueHint: "<type>",
    description: {
      "en-US": "Model category filter (maps to MODEL_CATEGORY)",
      "zh-CN": "模型分类筛选（映射 MODEL_CATEGORY）",
    },
  },
  details: {
    type: "switch",
    description: {
      "en-US": "Show per-model detail rows for the current filters",
      "zh-CN": "按当前筛选返回分模型明细",
    },
  },
  maxResults: {
    type: "string",
    valueHint: "<n>",
    description: {
      "en-US": "Page size for detail list (default: 20)",
      "zh-CN": "明细分页大小（默认：20）",
    },
  },
  nextToken: {
    type: "string",
    valueHint: "<token>",
    description: {
      "en-US": "Continuation token from a previous detail page",
      "zh-CN": "上一页明细返回的续页标记",
    },
  },
  ...USAGE_COMMON_QUERY_FLAGS,
  ...USAGE_WORKSPACE_FLAG,
} as const;

type StatsFlags = ParsedFlags<typeof STATS_FLAGS>;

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

function rowModelCode(row: ModelUsageSummaryRow): string {
  const dimension = row.dimensions?.find((item) => item.code === "MODEL_NAME");
  return dimension?.value || dimension?.name || "-";
}

function rowModelCategory(row: ModelUsageSummaryRow): string {
  const attribute = row.attributes?.find((item) => item.code === "MODEL_CATEGORY");
  return attribute?.name || attribute?.value || "-";
}

function renderDetailsText(opts: {
  period: { start: string; end: string };
  data: ModelUsageSummaryData;
  nextToken?: string;
}): string {
  const color = ansi(process.stdout);
  const lines: string[] = [];
  lines.push(`${color.dim("Time Range:")} ${opts.period.start} ~ ${opts.period.end}\n`);

  const list = opts.data.list ?? [];
  if (list.length === 0) {
    lines.push("No usage data found.");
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
  lines.push(color.dim(`\nTotal: ${opts.data.totalCount ?? list.length}`));
  if (opts.nextToken) {
    lines.push(color.dim(`Next page: --next-token ${opts.nextToken}`));
  }
  return lines.join("\n");
}

export default defineCommand({
  description: {
    "en-US": "Query model usage overview and optional per-model details",
    "zh-CN": "查询模型用量概览与可选分模型明细",
  },
  auth: "openapi",
  usageArgs:
    "[--model <code,...>] [--details] [--max-results <n>] [--next-token <token>] [query flags]",
  flags: STATS_FLAGS,
  exampleArgs: [
    "",
    "--days 30",
    "--model qwen-turbo",
    "--details --max-results 20",
    "--details --next-token '<token>'",
    "--workspace-id '<workspace-id>' --api-key-id '<id>' --details --output json",
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const query = resolveUsageQuery({
      flags: flags as StatsFlags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
    });
    const wantDetails = Boolean(flags.details || flags.model);

    if (wantDetails) {
      const maxResults = Number(flags.maxResults || 20);
      const body: Record<string, unknown> = {
        locale: query.locale,
        granularity: query.granularity,
        timePeriod: query.timePeriod,
        groupBy: [{ code: "MODEL_NAME" }],
        maxResults,
        zeroFilter: true,
      };
      if (query.filter) body.filter = query.filter;
      if (flags.nextToken) body.nextToken = flags.nextToken;

      if (settings.dryRun) {
        const prepared = prepareModelStudioRequest({
          baseUrl: ctx.client.baseUrl,
          path: usageActionPath("ListModelUsageSummary"),
          regionOverride: query.regionOverride,
          queryParams: toModelStudioQueryParams(body),
        });
        ctx.output.result({
          action: "ListModelUsageSummary",
          method: "GET",
          endpoint: prepared.endpoint,
          query: body,
          regionId: prepared.regionId,
        });
        return;
      }

      const data = await callModelStudioOpenApi<ModelUsageSummaryData>({
        client: ctx.client,
        baseUrl: ctx.client.baseUrl,
        action: "ListModelUsageSummary",
        path: usageActionPath("ListModelUsageSummary"),
        method: "GET",
        body,
        regionOverride: query.regionOverride,
      });

      const payload = {
        period: query.timePeriod,
        requestedPeriod: query.requestedPeriod,
        adjusted: query.adjusted,
        totalCount: data.totalCount ?? data.list?.length ?? 0,
        maxResults: data.maxResults ?? maxResults,
        nextToken: data.nextToken,
        items: (data.list ?? []).map((row) => ({
          model: rowModelCode(row),
          modelCategory: rowModelCategory(row),
          metrics: row.metrics ?? [],
          dimensions: row.dimensions ?? [],
          attributes: row.attributes ?? [],
        })),
      };

      ctx.output.result(
        payload,
        settings.output === "text"
          ? {
              text: renderDetailsText({
                period: query.timePeriod,
                data,
                nextToken: data.nextToken,
              }),
            }
          : undefined,
      );
      return;
    }

    const body: Record<string, unknown> = {
      locale: query.locale,
      granularity: query.granularity,
      timePeriod: query.timePeriod,
      groupBy: [{ code: "MODEL_NAME" }],
      topNum: 20,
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

    const callMetric = findMetric(data.metrics, "MODEL_USAGE_CALL_COUNT");
    const payload = {
      period: query.timePeriod,
      requestedPeriod: query.requestedPeriod,
      adjusted: query.adjusted,
      // Compatibility aliases for previous JSON consumers.
      successfulCalls: callMetric?.value ?? null,
      modelsCalled: null,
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
