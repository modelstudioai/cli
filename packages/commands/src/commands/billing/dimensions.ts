import { defineCommand, type ParsedFlags } from "bailian-cli-core";
import { ansi, displayWidth, padEnd } from "bailian-cli-runtime";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import {
  BILLING_COMMON_QUERY_FLAGS,
  BILLING_DIMENSION_CLI_TO_CODE,
  billingActionPath,
  mapBillingDimension,
  resolveBillingQuery,
} from "./query.ts";

const DIMENSIONS_FLAGS = {
  dimension: {
    type: "string",
    valueHint: "<code>",
    required: true,
    choices: Object.keys(BILLING_DIMENSION_CLI_TO_CODE),
    description: {
      "en-US": "Billing dimension to list candidate values for",
      "zh-CN": "要查询候选值的账单维度",
    },
  },
  ...BILLING_COMMON_QUERY_FLAGS,
} as const;

type DimensionsFlags = ParsedFlags<typeof DIMENSIONS_FLAGS>;

interface DimensionValue {
  value?: string;
  name?: string;
  description?: string;
}

export default defineCommand({
  description: {
    "en-US": "List billing filter dimension candidate values",
    "zh-CN": "查询账单筛选维度候选值",
  },
  auth: "openapi",
  usageArgs: "--dimension <code> [query flags]",
  flags: DIMENSIONS_FLAGS,
  validate: validateQueryFilters,
  exampleArgs: [
    "--dimension api-key-id --days 7",
    "--dimension base-model --days 7",
    "--dimension fee-type --days 30",
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const dimensionCode = mapBillingDimension(flags.dimension);
    // Align with bailian-costing-balance filter-panel listBillingDimensionValues:
    // default FEE_TYPE=billing linkage, zeroFilter=false (show all candidates),
    // and never include the same code as dimensionCode.
    const query = resolveBillingQuery({
      flags: flags as DimensionsFlags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
      defaults: [{ code: "FEE_TYPE", values: ["billing"], selectType: "IN" }],
    });
    const linkedDimensions = (query.filter?.dimensions ?? []).filter(
      (dimension) => dimension.code !== dimensionCode,
    );

    // Align with Web one-console params (and usage dimensions): no regionId in
    // business body — region only selects the OpenAPI host.
    const body: Record<string, unknown> = {
      dimensionCode,
      granularity: query.granularity,
      timePeriod: query.timePeriod,
      // Frontend: "维度候选值不过滤 0 金额，展示全部候选项"
      zeroFilter: false,
      ...(linkedDimensions.length > 0 ? { filter: { dimensions: linkedDimensions } } : {}),
      locale: query.locale,
    };

    if (settings.dryRun) {
      const path = billingActionPath("ListBillingDimensionValues");
      const prepared = prepareModelStudioRequest({
        baseUrl: ctx.client.baseUrl,
        path,
        regionOverride: query.regionOverride,
        queryParams: toModelStudioQueryParams(body),
      });
      ctx.output.result({
        action: "ListBillingDimensionValues",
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
      action: "ListBillingDimensionValues",
      path: billingActionPath("ListBillingDimensionValues"),
      method: "GET",
      body,
      regionOverride: query.regionOverride,
    });

    const items = Array.isArray(data) ? data : (data.list ?? []);
    const color = ansi(process.stdout);
    let text = "No dimension values found.";
    if (items.length > 0) {
      const headers = ["Value", "Name", "Description"];
      const rows = items.map((item) => [
        item.value || "-",
        item.name || "-",
        item.description || "-",
      ]);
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
      text = lines.join("\n");
    }

    ctx.output.result(
      {
        period: query.timePeriod,
        dimension: dimensionCode,
        items,
      },
      settings.output === "text" ? { text } : undefined,
    );
  },
});
