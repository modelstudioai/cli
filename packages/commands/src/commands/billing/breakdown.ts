import { BailianError, ExitCode, defineCommand, type ParsedFlags } from "bailian-cli-core";
import { ansi, padEnd, displayWidth } from "bailian-cli-runtime";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  resolveModelStudioRegionId,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import { BILLING_COMMON_QUERY_FLAGS, billingActionPath, resolveBillingQuery } from "./query.ts";

const BREAKDOWN_FLAGS = {
  ...BILLING_COMMON_QUERY_FLAGS,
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

type BreakdownFlags = ParsedFlags<typeof BREAKDOWN_FLAGS>;

interface BreakdownData {
  originFee?: string;
  spnDeductOriginAmount?: string;
  promotionAmount?: string;
  voucherAmount?: string;
  requireAmount?: string;
  currency?: string;
  usageMetrics?: unknown[];
  amountTypes?: unknown[];
}

export default defineCommand({
  description: {
    "en-US": "Query fee composition for a single model (origin → discounts → payable)",
    "zh-CN": "查询单模型费用构成（原价 → 抵扣/优惠 → 实付）",
  },
  auth: "openapi",
  usageArgs: "--model <code> [--currency <code>] [query flags]",
  flags: BREAKDOWN_FLAGS,
  exampleArgs: ["--model '<model-code>' --days 7", "--model '<model-code>' --days 7 --output json"],
  async run(ctx) {
    const { settings, flags } = ctx;
    const modelCode = flags.model.trim();
    if (!modelCode || modelCode.includes(",")) {
      throw new BailianError(
        "--model must be a single model code for billing breakdown.",
        ExitCode.USAGE,
      );
    }

    const query = resolveBillingQuery({
      flags: { ...flags, model: undefined } as unknown as BreakdownFlags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
    });
    const regionId = resolveModelStudioRegionId({
      baseUrl: ctx.client.baseUrl,
      regionOverride: query.regionOverride,
    });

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
        baseUrl: ctx.client.baseUrl,
        path,
        regionOverride: query.regionOverride,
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
      baseUrl: ctx.client.baseUrl,
      action: "GetBillingUsageBreakdown",
      path: billingActionPath("GetBillingUsageBreakdown"),
      method: "GET",
      body,
      regionOverride: query.regionOverride,
    });

    const color = ansi(process.stdout);
    const rows: Array<[string, string]> = [
      ["Origin fee", data.originFee ?? "-"],
      ["SPN deduct", data.spnDeductOriginAmount ?? "-"],
      ["Promotion", data.promotionAmount ?? "-"],
      ["Voucher", data.voucherAmount ?? "-"],
      ["Payable", data.requireAmount ?? "-"],
      ["Currency", data.currency ?? "-"],
    ];
    const maxLabel = Math.max(...rows.map(([label]) => displayWidth(label)));
    const lines = [
      `${color.dim("Model:")} ${modelCode}`,
      `${color.dim("Period:")} ${query.timePeriod.start} ~ ${query.timePeriod.end}`,
      "",
      ...rows.map(([label, value]) => `${color.bold(padEnd(label, maxLabel + 2))}${value}`),
    ];

    ctx.output.result(
      {
        period: query.timePeriod,
        model: modelCode,
        ...data,
      },
      settings.output === "text" ? { text: lines.join("\n") } : undefined,
    );
  },
});
