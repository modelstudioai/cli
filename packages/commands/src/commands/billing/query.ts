import {
  BailianError,
  ExitCode,
  type FlagsDef,
  type Language,
  type ParsedFlags,
} from "bailian-cli-core";
import { resolveModelStudioLocale } from "../shared/modelstudio-openapi.ts";
import {
  USAGE_COMMON_QUERY_FLAGS,
  USAGE_WORKSPACE_FLAG,
  mapUsageInferenceType,
  parseUsageGranularity,
  resolveUsageTimePeriod,
  type UsageCommonQueryFlags,
  type UsageGranularity,
  type UsageTimePeriod,
} from "../usage/model-usage-query.ts";

export type BillingDimensionCode =
  | "MAAS_TYPE"
  | "MODEL_NAME"
  | "BASE_MODEL"
  | "API_KEY_ID"
  | "WORKSPACE_ID"
  | "BUSINESS_REGION"
  | "SERVICE_SITE"
  | "AMOUNT_TYPE"
  | "INFERENCE_TYPE"
  | "MODEL_CATEGORY"
  | "FEE_TYPE"
  | "CHARGE_TYPE"
  | "CALL_SOURCE"
  | "ARTICLE_CODE"
  | "RES_CODE"
  | "LINE_ITEM_CATEGORY"
  | "LINE_ITEM_TYPE"
  | "SUBSCRIPTION_TYPE";

export const BILLING_GROUP_BY_CLI_TO_CODE: Record<string, BillingDimensionCode> = {
  "fee-type": "FEE_TYPE",
  "base-model": "BASE_MODEL",
  "api-key-id": "API_KEY_ID",
  "maas-type": "MAAS_TYPE",
  workspace: "WORKSPACE_ID",
  "service-site": "SERVICE_SITE",
  "business-region": "BUSINESS_REGION",
  "article-code": "ARTICLE_CODE",
};

export const BILLING_DIMENSION_CLI_TO_CODE: Record<string, BillingDimensionCode> = {
  "maas-type": "MAAS_TYPE",
  "base-model": "BASE_MODEL",
  "model-name": "MODEL_NAME",
  "api-key-id": "API_KEY_ID",
  workspace: "WORKSPACE_ID",
  "business-region": "BUSINESS_REGION",
  "service-site": "SERVICE_SITE",
  "amount-type": "AMOUNT_TYPE",
  "inference-type": "INFERENCE_TYPE",
  "model-category": "MODEL_CATEGORY",
  "fee-type": "FEE_TYPE",
  "charge-type": "CHARGE_TYPE",
  "call-source": "CALL_SOURCE",
  "article-code": "ARTICLE_CODE",
  "res-code": "RES_CODE",
  "line-item-category": "LINE_ITEM_CATEGORY",
  "line-item-type": "LINE_ITEM_TYPE",
  "subscription-type": "SUBSCRIPTION_TYPE",
};

const DETAIL_MAAS_TYPES = ["inference", "training", "model_units", "capacity_reserved"] as const;
const SUPPORTED_MAAS_TYPES = new Set<string>(DETAIL_MAAS_TYPES);

const BILLING_USAGE_QUERY_FLAGS = {
  ...USAGE_COMMON_QUERY_FLAGS,
  ...USAGE_WORKSPACE_FLAG,
  start: {
    ...USAGE_COMMON_QUERY_FLAGS.start,
    description: {
      "en-US": "Inclusive start, formatted for --granularity",
      "zh-CN": "起点（含），格式与 --granularity 一致",
    },
  },
  inferenceType: {
    ...USAGE_COMMON_QUERY_FLAGS.inferenceType,
    description: {
      "en-US":
        "Filter by online or batch (offline file inference). The default includes all types.",
      "zh-CN": "推理类型筛选，online 表示在线推理，batch 表示离线批量推理。默认包含全部类型。",
    },
  },
  apiKeyId: {
    type: "string",
    valueHint: "<id,...>",
    description: {
      "en-US":
        "API Key ID filter (comma-separated). Discover via: billing dimensions --dimension api-key-id",
      "zh-CN": "按 API Key ID 筛选（逗号分隔）。候选：billing dimensions --dimension api-key-id",
    },
  },
  businessRegion: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US":
        "Business region filter. Discover via: billing dimensions --dimension business-region",
      "zh-CN": "业务地域筛选。候选：billing dimensions --dimension business-region",
    },
  },
  serviceSite: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US": "Service site filter. Discover via: billing dimensions --dimension service-site",
      "zh-CN": "服务区域筛选。候选：billing dimensions --dimension service-site",
    },
  },
  callSource: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US": "Call source filter. Discover via: billing dimensions --dimension call-source",
      "zh-CN": "调用来源筛选。候选：billing dimensions --dimension call-source",
    },
  },
  maasType: {
    type: "string",
    valueHint: "<type>",
    choices: ["inference", "training"],
    description: {
      "en-US": "MaaS type filter (inference / training)",
      "zh-CN": "MaaS 类型筛选（inference / training）",
    },
  },
} satisfies FlagsDef;

export const BILLING_COMMON_QUERY_FLAGS = {
  ...BILLING_USAGE_QUERY_FLAGS,
  baseModel: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US": "Base model filter. Discover via: billing dimensions --dimension base-model",
      "zh-CN": "基础模型筛选。候选：billing dimensions --dimension base-model",
    },
  },
  feeType: {
    type: "string",
    valueHint: "<type>",
    choices: ["billing", "subscription"],
    description: {
      "en-US": "Fee type filter (billing / subscription)",
      "zh-CN": "费用类型筛选（billing / subscription）",
    },
  },
  chargeType: {
    type: "string",
    valueHint: "<type>",
    choices: ["postpaid", "prepaid"],
    description: {
      "en-US": "Charge type filter (postpaid / prepaid)",
      "zh-CN": "付费类型筛选（postpaid / prepaid）",
    },
  },
  articleCode: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US": "Article code filter. Discover via: billing dimensions --dimension article-code",
      "zh-CN": "商品 Code 筛选。候选：billing dimensions --dimension article-code",
    },
  },
} satisfies FlagsDef;

export const BILLING_DIMENSION_QUERY_FLAGS = {
  ...BILLING_COMMON_QUERY_FLAGS,
  maasType: {
    ...BILLING_COMMON_QUERY_FLAGS.maasType,
    choices: DETAIL_MAAS_TYPES,
    description: {
      "en-US": "Product type: inference, training, model_units (DTU) or capacity_reserved (PTU)",
      "zh-CN":
        "产品类型，支持推理 inference、训练 training、DTU model_units 和 PTU capacity_reserved",
    },
  },
} satisfies FlagsDef;

export const BILLING_DETAILS_QUERY_FLAGS = {
  ...BILLING_DIMENSION_QUERY_FLAGS,
  model: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US":
        "Exact model codes for inference or DTU. Discover via billing dimensions --dimension model-name. Use --base-model for training or PTU.",
      "zh-CN":
        "按模型 Code 精确筛选推理或 DTU，逗号分隔。候选见 billing dimensions --dimension model-name。训练和 PTU 使用 --base-model。",
    },
  },
  resCode: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US": "Billing item filter. Discover via: billing dimensions --dimension res-code",
      "zh-CN": "计费项筛选。候选：billing dimensions --dimension res-code",
    },
  },
} satisfies FlagsDef;

export const BILLING_BREAKDOWN_QUERY_FLAGS = {
  ...BILLING_USAGE_QUERY_FLAGS,
  resCode: BILLING_DETAILS_QUERY_FLAGS.resCode,
  amountType: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US": "Amount type filter. Discover via: billing dimensions --dimension amount-type",
      "zh-CN": "规格/用量类型筛选。候选：billing dimensions --dimension amount-type",
    },
  },
} satisfies FlagsDef;

export type BillingCommonQueryFlags = ParsedFlags<
  typeof BILLING_DETAILS_QUERY_FLAGS & typeof BILLING_BREAKDOWN_QUERY_FLAGS
>;

export interface BillingFilterDimension {
  code: BillingDimensionCode;
  values: string[];
  selectType: "IN" | "NOT";
}

export interface ResolvedBillingQuery {
  locale: "zh-CN" | "en-US";
  granularity: UsageGranularity;
  timePeriod: UsageTimePeriod;
  requestedPeriod: UsageTimePeriod;
  adjusted: boolean;
  filter?: { dimensions: BillingFilterDimension[] };
  regionOverride?: string;
  regionId: string;
}

function parseCsv(value?: string): string[] {
  if (!value) return [];
  return [
    ...new Set(
      value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

export function mapBillingGroupBy(
  cli: string | undefined,
  fallback: BillingDimensionCode,
): BillingDimensionCode {
  if (!cli) return fallback;
  const code = BILLING_GROUP_BY_CLI_TO_CODE[cli.toLowerCase()];
  if (!code) {
    throw new BailianError(
      `Invalid --group-by "${cli}". Use: ${Object.keys(BILLING_GROUP_BY_CLI_TO_CODE).join(", ")}`,
      ExitCode.USAGE,
    );
  }
  return code;
}

export function mapBillingDimension(cli: string): BillingDimensionCode {
  const code = BILLING_DIMENSION_CLI_TO_CODE[cli.toLowerCase()];
  if (!code) {
    throw new BailianError(
      `Invalid --dimension "${cli}". Use: ${Object.keys(BILLING_DIMENSION_CLI_TO_CODE).join(", ")}`,
      ExitCode.USAGE,
    );
  }
  return code;
}

export function buildBillingFilterDimensions(opts: {
  flags: BillingCommonQueryFlags;
  extra?: BillingFilterDimension[];
  defaults?: BillingFilterDimension[];
}): BillingFilterDimension[] {
  const dimensions: BillingFilterDimension[] = [];
  const push = (code: BillingDimensionCode, values: string[], selectType: "IN" | "NOT" = "IN") => {
    if (values.length === 0) return;
    const existingIndex = dimensions.findIndex((item) => item.code === code);
    const next = { code, values, selectType };
    if (existingIndex >= 0) {
      dimensions[existingIndex] = next;
      return;
    }
    dimensions.push(next);
  };

  for (const item of opts.defaults ?? []) {
    push(item.code, item.values, item.selectType);
  }

  push("MODEL_NAME", parseCsv(opts.flags.model));
  push("BASE_MODEL", parseCsv(opts.flags.baseModel));
  push("API_KEY_ID", parseCsv(opts.flags.apiKeyId));
  push("WORKSPACE_ID", parseCsv(opts.flags.workspaceId));
  push("BUSINESS_REGION", parseCsv(opts.flags.businessRegion));
  push("SERVICE_SITE", parseCsv(opts.flags.serviceSite));
  push("CALL_SOURCE", parseCsv(opts.flags.callSource));
  push("AMOUNT_TYPE", parseCsv(opts.flags.amountType));
  push("ARTICLE_CODE", parseCsv(opts.flags.articleCode));
  push("RES_CODE", parseCsv(opts.flags.resCode));

  if (opts.flags.feeType) push("FEE_TYPE", [opts.flags.feeType]);
  if (opts.flags.chargeType) push("CHARGE_TYPE", [opts.flags.chargeType]);
  if (opts.flags.maasType) {
    if (!SUPPORTED_MAAS_TYPES.has(opts.flags.maasType)) {
      throw new BailianError(
        `Unsupported --maas-type "${opts.flags.maasType}". Supported: inference, training, model_units, capacity_reserved.`,
        ExitCode.USAGE,
      );
    }
    push("MAAS_TYPE", [opts.flags.maasType]);
  }
  if (opts.flags.inferenceType) {
    push("INFERENCE_TYPE", [mapUsageInferenceType(opts.flags.inferenceType)]);
  }

  if (opts.extra) {
    for (const item of opts.extra) {
      push(item.code, item.values, item.selectType);
    }
  }
  return dimensions;
}

export function resolveBillingQuery(opts: {
  flags: BillingCommonQueryFlags;
  language?: Language;
  defaultDays?: number;
  defaults?: BillingFilterDimension[];
  extra?: BillingFilterDimension[];
  /** Exclusive alternative to a date range. */
  billMonth?: string;
}): ResolvedBillingQuery & { billMonth?: string } {
  if (opts.billMonth !== undefined) {
    const { days, start, end, granularity } = opts.flags;
    if ([days, start, end, granularity].some((value) => value !== undefined)) {
      throw new BailianError(
        opts.language === "zh-CN"
          ? "--bill-month 不能与 --days、--start、--end 或 --granularity 同时使用。"
          : "--bill-month excludes --days, --start, --end and --granularity.",
        ExitCode.USAGE,
      );
    }
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(opts.billMonth)) {
      throw new BailianError(
        opts.language === "zh-CN"
          ? "--bill-month 必须是有效的 YYYY-MM 月份。"
          : "--bill-month must be YYYY-MM.",
        ExitCode.USAGE,
      );
    }
    const dimensions = buildBillingFilterDimensions({
      flags: opts.flags,
      defaults: opts.defaults,
      extra: opts.extra,
    });
    const period = { start: opts.billMonth, end: opts.billMonth };
    return {
      locale: resolveModelStudioLocale(opts.language),
      granularity: "MONTH",
      timePeriod: period,
      requestedPeriod: period,
      adjusted: false,
      filter: dimensions.length > 0 ? { dimensions } : undefined,
      regionOverride: opts.flags.regionId,
      regionId: opts.flags.regionId || "",
      billMonth: opts.billMonth,
    };
  }

  const time = resolveUsageTimePeriod({
    flags: opts.flags as UsageCommonQueryFlags,
    defaultDays: opts.defaultDays,
    language: opts.language,
    skipAvailabilityClamp: true,
  });
  const dimensions = buildBillingFilterDimensions({
    flags: opts.flags,
    defaults: opts.defaults,
    extra: opts.extra,
  });

  return {
    locale: resolveModelStudioLocale(opts.language),
    granularity: time.granularity,
    timePeriod: time.timePeriod,
    requestedPeriod: time.requestedPeriod,
    adjusted: false,
    filter: dimensions.length > 0 ? { dimensions } : undefined,
    regionOverride: opts.flags.regionId,
    regionId: opts.flags.regionId || "",
  };
}

export function billingActionPath(
  action:
    | "GetBillingOverview"
    | "GetBillingTrend"
    | "GetBillingTask"
    | "ListBillingTasks"
    | "ListBillingDetails"
    | "ListBillingDimensionValues"
    | "GetBillingUsageBreakdown",
): string {
  switch (action) {
    case "GetBillingOverview":
      return "/modelstudio/billing/overview";
    case "GetBillingTrend":
      return "/modelstudio/billing/trend";
    case "GetBillingTask":
      return "/modelstudio/billing/task";
    case "ListBillingTasks":
      return "/modelstudio/billing/tasks";
    case "ListBillingDetails":
      return "/modelstudio/billing/details";
    case "ListBillingDimensionValues":
      // Billing uses dimensionvalues, unlike the model usage endpoint.
      return "/modelstudio/billing/dimensionvalues";
    case "GetBillingUsageBreakdown":
      return "/modelstudio/billing/usage-breakdown";
  }
}

export function parseBillingGranularity(raw?: string): UsageGranularity {
  return parseUsageGranularity(raw);
}
