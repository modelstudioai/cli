import { BailianError, ExitCode, defineCommand } from "bailian-cli-core";
import { ansi } from "bailian-cli-runtime";
import {
  cell,
  formatValue,
  heading,
  quantity,
  usageTable,
  wrapLines,
} from "../shared/usage-display.ts";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  resolveModelStudioTarget,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import { BILLING_BREAKDOWN_QUERY_FLAGS, billingActionPath, resolveBillingQuery } from "./query.ts";

const BREAKDOWN_FLAGS = {
  ...BILLING_BREAKDOWN_QUERY_FLAGS,
  model: {
    type: "string",
    valueHint: "<code>",
    required: true,
    description: {
      "en-US": "Model code (MODEL_NAME). Discover via: billing dimensions --dimension model-name",
      "zh-CN": "模型 Code（MODEL_NAME）。候选：billing dimensions --dimension model-name",
    },
  },
  currency: {
    type: "string",
    valueHint: "<code>",
    description: {
      "en-US": "Optional currency code",
      "zh-CN": "可选币种",
    },
  },
} as const;

interface AmountType {
  amountTypeName?: string;
  amountType?: string;
  billQuantity?: string | number;
  unit?: string;
}
interface BreakdownData {
  originFee?: string;
  spnDeductOriginAmount?: string;
  promotionAmount?: string;
  voucherAmount?: string;
  requireAmount?: string;
  currency?: string;
  usageMetrics?: {
    metricCode?: string;
    metricName?: string;
    requireAmount?: string;
    amountTypes?: AmountType[];
  }[];
  amountTypes?: AmountType[];
}

export default defineCommand({
  description: {
    "en-US": "Query fee composition for a single model (origin → discounts → payable)",
    "zh-CN": "查询单模型费用构成（原价 → 抵扣/优惠 → 应付）",
  },
  auth: "openapi",
  usageArgs: "--model <code> [--currency <code>] [query flags]",
  flags: BREAKDOWN_FLAGS,
  validate: validateQueryFilters,
  exampleArgs: ["--model '<model-code>' --days 7", "--model '<model-code>' --days 7 --output json"],
  async run(ctx) {
    const { settings, flags } = ctx;
    const { model, ...queryFlags } = flags;
    const modelCode = model.trim();
    if (!modelCode || modelCode.includes(",")) {
      throw new BailianError(
        "--model must be a single model code for billing breakdown.",
        ExitCode.USAGE,
      );
    }

    const query = resolveBillingQuery({
      flags: queryFlags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
    });
    const target = resolveModelStudioTarget(ctx.client, query.regionOverride);
    const { regionId } = target;

    const body: Record<string, unknown> = {
      locale: query.locale,
      regionId,
      granularity: query.granularity,
      timePeriod: query.timePeriod,
      dimension: { code: "MODEL_NAME", value: modelCode },
    };
    if (query.filter) body.filter = query.filter;
    if (flags.currency) body.currency = flags.currency;

    if (settings.dryRun) {
      const path = billingActionPath("GetBillingUsageBreakdown");
      const prepared = prepareModelStudioRequest({
        target,
        path,
        queryParams: toModelStudioQueryParams(body),
      });
      ctx.output.result({
        action: "GetBillingUsageBreakdown",
        method: "GET",
        endpoint: prepared.endpoint,
        query: body,
        regionId: prepared.regionId,
      });
      return;
    }

    const data = await callModelStudioOpenApi<BreakdownData>({
      client: ctx.client,
      target,
      action: "GetBillingUsageBreakdown",
      path: billingActionPath("GetBillingUsageBreakdown"),
      method: "GET",
      body,
    });

    const payload = { period: query.timePeriod, model: modelCode, ...data };
    if (settings.output !== "text") {
      ctx.output.result(payload);
      return;
    }
    const zh = query.locale === "zh-CN";
    const color = ansi(process.stdout);
    const currency = cell(data.currency);
    const lines = [
      heading(`${zh ? "费用构成" : "Billing breakdown"} · ${modelCode}`, query.timePeriod, zh),
      "",
      color.bold(
        wrapLines(
          `${zh ? "应付金额" : "Payable"}  ${formatValue(data.requireAmount, true)} ${currency}`,
        ),
      ),
      usageTable(
        zh
          ? ["原价", "节省计划抵扣", "优惠", "代金券"]
          : ["Origin fee", "SPN deduct", "Promotion", "Voucher"],
        [
          [
            data.originFee,
            data.spnDeductOriginAmount,
            data.promotionAmount,
            data.voucherAmount,
          ].map((value) => formatValue(value, true)),
        ],
        [0, 1, 2, 3],
      ),
    ];
    const quantities = (items: AmountType[]) =>
      usageTable(
        zh ? ["计费项", "计费用量", "单位"] : ["Amount type", "Quantity", "Unit"],
        items.map((item) => [
          cell(item.amountTypeName || item.amountType),
          formatValue(quantity(item.billQuantity)),
          cell(item.unit),
        ]),
        [1],
      );
    const amountKey = (item: AmountType) =>
      JSON.stringify([
        item.amountType || item.amountTypeName,
        quantity(item.billQuantity),
        item.unit,
      ]);
    const nested = new Set<string>();
    for (const metric of data.usageMetrics ?? []) {
      if (!metric) continue;
      const amount =
        metric.requireAmount == null
          ? ""
          : `  ·  ${formatValue(metric.requireAmount, true)} ${currency}`;
      lines.push(
        "",
        color.bold(wrapLines(`── ${cell(metric.metricName || metric.metricCode)}${amount}`)),
      );
      const items = metric.amountTypes?.filter(Boolean) ?? [];
      if (items.length) {
        for (const item of items) nested.add(amountKey(item));
        lines.push(quantities(items));
      }
    }
    // Some responses mirror per-metric rows in the top-level collection.
    const remaining = (data.amountTypes ?? []).filter(
      (item) => item && !nested.has(amountKey(item)),
    );
    if (remaining.length)
      lines.push(
        "",
        color.bold(zh ? "── 其他计费项" : "── Additional amount types"),
        quantities(remaining),
      );
    ctx.output.result(payload, { text: lines.join("\n") });
  },
});
