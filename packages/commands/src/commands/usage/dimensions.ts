import { defineCommand, type ParsedFlags } from "bailian-cli-core";
import { ansi, displayWidth, padEnd } from "bailian-cli-runtime";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import {
  USAGE_COMMON_QUERY_FLAGS,
  USAGE_WORKSPACE_FLAG,
  mapUsageDimension,
  resolveUsageQuery,
  usageActionPath,
} from "./model-usage-query.ts";

const DIMENSIONS_FLAGS = {
  dimension: {
    type: "string",
    valueHint: "<code>",
    required: true,
    choices: [
      "api-key-id",
      "model",
      "workspace",
      "business-region",
      "service-site",
      "call-source",
      "inference-type",
      "model-category",
      "context-length",
      "quantity-unit",
    ],
    description: {
      "en-US": "Dimension to list candidate values for",
      "zh-CN": "要查询候选值的维度",
    },
  },
  model: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US": "Optional model filter (useful for context-length / quantity-unit)",
      "zh-CN": "可选模型筛选（context-length / quantity-unit 常用）",
    },
  },
  ...USAGE_COMMON_QUERY_FLAGS,
  ...USAGE_WORKSPACE_FLAG,
} as const;

type DimensionsFlags = ParsedFlags<typeof DIMENSIONS_FLAGS>;

interface DimensionValue {
  value?: string;
  name?: string;
  description?: string;
}

function renderDimensionTable(items: DimensionValue[]): string {
  const color = ansi(process.stdout);
  if (items.length === 0) return "No dimension values found.";
  const headers = ["Value", "Name", "Description"];
  const rows = items.map((item) => [item.value || "-", item.name || "-", item.description || "-"]);
  const widths = headers.map((header, col) =>
    Math.max(displayWidth(header), ...rows.map((row) => displayWidth(row[col]))),
  );
  const lines = [
    headers.map((header, col) => color.bold(padEnd(header, widths[col]))).join("  "),
    widths.map((width) => color.dim("─".repeat(width))).join("──"),
  ];
  for (const row of rows) {
    lines.push(row.map((cell, col) => padEnd(cell, widths[col])).join("  "));
  }
  lines.push(color.dim(`\nTotal: ${items.length}`));
  return lines.join("\n");
}

export default defineCommand({
  description: {
    "en-US": "List model-usage filter dimension candidate values",
    "zh-CN": "查询模型用量筛选维度候选值",
  },
  auth: "openapi",
  usageArgs: "--dimension <code> [--model <code,...>] [query flags]",
  flags: DIMENSIONS_FLAGS,
  validate: validateQueryFilters,
  exampleArgs: [
    "--dimension api-key-id --days 7",
    "--dimension model --days 7",
    "--dimension context-length --model '<model-code>' --days 7",
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const dimensionCode = mapUsageDimension(flags.dimension);
    // Align with bailian-costing-balance ListModelUsageDimensionValues:
    // INFERENCE_TYPE / API_KEY_ID omit filter; other dims may link via INFERENCE_TYPE;
    // filter must never include the same code as dimensionCode ("cannot filter itself").
    const skipDefaultInferenceType =
      dimensionCode === "INFERENCE_TYPE" || dimensionCode === "API_KEY_ID";
    const query = resolveUsageQuery({
      flags: flags as DimensionsFlags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
      skipDefaultInferenceType,
    });
    const linkedDimensions = (query.filter?.dimensions ?? []).filter(
      (dimension) => dimension.code !== dimensionCode,
    );

    const body: Record<string, unknown> = {
      locale: query.locale,
      dimensionCode,
      granularity: query.granularity,
      timePeriod: query.timePeriod,
      zeroFilter: true,
    };
    if (linkedDimensions.length > 0) body.filter = { dimensions: linkedDimensions };

    if (settings.dryRun) {
      const prepared = prepareModelStudioRequest({
        baseUrl: ctx.client.baseUrl,
        path: usageActionPath("ListModelUsageDimensionValues"),
        regionOverride: query.regionOverride,
        queryParams: toModelStudioQueryParams(body),
      });
      ctx.output.result({
        action: "ListModelUsageDimensionValues",
        method: "GET",
        endpoint: prepared.endpoint,
        query: body,
        regionId: prepared.regionId,
      });
      return;
    }

    const data = await callModelStudioOpenApi<DimensionValue[] | { list?: DimensionValue[] }>({
      client: ctx.client,
      baseUrl: ctx.client.baseUrl,
      action: "ListModelUsageDimensionValues",
      path: usageActionPath("ListModelUsageDimensionValues"),
      method: "GET",
      body,
      regionOverride: query.regionOverride,
    });

    const items = Array.isArray(data) ? data : (data.list ?? []);
    ctx.output.result(
      {
        period: query.timePeriod,
        dimension: dimensionCode,
        items,
      },
      settings.output === "text" ? { text: renderDimensionTable(items) } : undefined,
    );
  },
});
