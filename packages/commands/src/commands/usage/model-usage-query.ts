import {
  BailianError,
  ExitCode,
  type FlagsDef,
  type Language,
  type ParsedFlags,
} from "bailian-cli-core";
import { resolveModelStudioLocale } from "../shared/modelstudio-openapi.ts";

export type UsageGranularity = "MINUTE" | "HOUR" | "DAY" | "MONTH";

export type UsageMetricCode =
  | "MODEL_USAGE_CALL_COUNT"
  | "TOKEN"
  | "IMAGE_COUNT"
  | "MEDIA_DURATION"
  | "SPEECH_SYNTHESIS_CHARACTER"
  | "VOICE_REPLICA_COUNT"
  | "TOOL_CALL_COUNT"
  | "PDF_PAGE_COUNT";

export type UsageDimensionCode =
  | "MODEL_NAME"
  | "API_KEY_ID"
  | "WORKSPACE_ID"
  | "BUSINESS_REGION"
  | "SERVICE_SITE"
  | "AMOUNT_TYPE"
  | "RES_CODE"
  | "INFERENCE_TYPE"
  | "CONTEXT_LENGTH"
  | "QUANTITY_UNIT"
  | "USAGE_CATEGORY"
  | "CALL_SOURCE"
  | "MODEL_CATEGORY"
  | "BASE_MODEL";

/** Model usage data becomes available from this day (inclusive). */
export const MODEL_USAGE_AVAILABLE_FROM = "2026-09-01";

const GRANULARITY_LIMITS: Record<UsageGranularity, number> = {
  MINUTE: 1440,
  HOUR: 168,
  DAY: 31,
  MONTH: 12,
};

export const USAGE_METRIC_CLI_TO_CODE: Record<string, UsageMetricCode> = {
  "call-count": "MODEL_USAGE_CALL_COUNT",
  token: "TOKEN",
  "image-count": "IMAGE_COUNT",
  "media-duration": "MEDIA_DURATION",
  "speech-synthesis-character": "SPEECH_SYNTHESIS_CHARACTER",
  "voice-replica-count": "VOICE_REPLICA_COUNT",
  "tool-call-count": "TOOL_CALL_COUNT",
  "pdf-page-count": "PDF_PAGE_COUNT",
};

export const USAGE_GROUP_BY_CLI_TO_CODE: Record<string, UsageDimensionCode> = {
  model: "MODEL_NAME",
  "api-key": "API_KEY_ID",
  workspace: "WORKSPACE_ID",
  "business-region": "BUSINESS_REGION",
  "service-site": "SERVICE_SITE",
  "amount-type": "AMOUNT_TYPE",
};

export const USAGE_DIMENSION_CLI_TO_CODE: Record<string, UsageDimensionCode> = {
  "api-key-id": "API_KEY_ID",
  model: "MODEL_NAME",
  workspace: "WORKSPACE_ID",
  "business-region": "BUSINESS_REGION",
  "service-site": "SERVICE_SITE",
  "call-source": "CALL_SOURCE",
  "inference-type": "INFERENCE_TYPE",
  "model-category": "MODEL_CATEGORY",
  "context-length": "CONTEXT_LENGTH",
  "quantity-unit": "QUANTITY_UNIT",
};

export const USAGE_INFERENCE_TYPE_CLI_TO_VALUE: Record<string, string> = {
  online: "online",
  "batch-file": "batch-file",
  "batch-chat": "batch-chat",
};

export const USAGE_COMMON_QUERY_FLAGS = {
  days: {
    type: "string",
    valueHint: "<n>",
    description: {
      "en-US": "Look-back window in days (default: 7). Mutually exclusive with --start/--end",
      "zh-CN": "回溯天数（默认：7）。与 --start/--end 互斥",
    },
  },
  start: {
    type: "string",
    valueHint: "<time>",
    description: {
      "en-US": "Range start (format matches --granularity)",
      "zh-CN": "起始时间（格式与 --granularity 一致）",
    },
  },
  end: {
    type: "string",
    valueHint: "<time>",
    description: {
      "en-US": "Range end (format matches --granularity)",
      "zh-CN": "结束时间（格式与 --granularity 一致）",
    },
  },
  granularity: {
    type: "string",
    valueHint: "<g>",
    choices: ["minute", "hour", "day", "month"],
    description: {
      "en-US": "Time granularity (default: day)",
      "zh-CN": "时间粒度（默认：day）",
    },
  },
  apiKeyId: {
    type: "string",
    valueHint: "<id,...>",
    description: {
      "en-US":
        "API Key ID filter (comma-separated). Discover via: usage dimensions --dimension api-key-id",
      "zh-CN": "按 API Key ID 筛选（逗号分隔）。候选：usage dimensions --dimension api-key-id",
    },
  },
  inferenceType: {
    type: "string",
    valueHint: "<type>",
    choices: ["online", "batch-file", "batch-chat"],
    description: {
      "en-US": "Inference type filter (default: online)",
      "zh-CN": "推理类型筛选（默认：online）",
    },
  },
  businessRegion: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US": "Business region filter. Discover via: usage dimensions --dimension business-region",
      "zh-CN": "业务地域筛选。候选：usage dimensions --dimension business-region",
    },
  },
  serviceSite: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US": "Service site filter. Discover via: usage dimensions --dimension service-site",
      "zh-CN": "服务区域筛选。候选：usage dimensions --dimension service-site",
    },
  },
  callSource: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US": "Call source filter. Discover via: usage dimensions --dimension call-source",
      "zh-CN": "调用来源筛选。候选：usage dimensions --dimension call-source",
    },
  },
  regionId: {
    type: "string",
    valueHint: "<region>",
    choices: ["cn-beijing", "cn-hangzhou", "ap-southeast-1", "us-east-1"],
    description: {
      "en-US": "ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION)",
      "zh-CN": "ModelStudio OpenAPI 地域（环境变量：BAILIAN_MODELSTUDIO_REGION）",
    },
  },
} satisfies FlagsDef;

/** Declared by OpenAPI usage/billing commands that do not enable optionalConsole. */
export const USAGE_WORKSPACE_FLAG = {
  workspaceId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Explicit workspace filter. Omit to query all visible workspaces",
      "zh-CN": "显式业务空间筛选。省略时查询全部可见业务空间",
    },
  },
} satisfies FlagsDef;

export type UsageCommonQueryFlags = ParsedFlags<
  typeof USAGE_COMMON_QUERY_FLAGS & typeof USAGE_WORKSPACE_FLAG
>;

export interface UsageFilterDimension {
  code: UsageDimensionCode;
  values: string[];
  selectType: "IN" | "NOT";
}

export interface UsageTimePeriod {
  start: string;
  end: string;
}

export interface ResolvedUsageQuery {
  locale: "zh-CN" | "en-US";
  granularity: UsageGranularity;
  timePeriod: UsageTimePeriod;
  requestedPeriod: UsageTimePeriod;
  adjusted: boolean;
  filter?: { dimensions: UsageFilterDimension[] };
  regionOverride?: string;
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

export function parseUsageGranularity(raw?: string): UsageGranularity {
  const value = (raw || "day").toLowerCase();
  if (value === "minute") return "MINUTE";
  if (value === "hour") return "HOUR";
  if (value === "day") return "DAY";
  if (value === "month") return "MONTH";
  throw new BailianError(
    `Invalid --granularity "${raw}". Use minute, hour, day, or month.`,
    ExitCode.USAGE,
  );
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatBound(date: Date, granularity: UsageGranularity): string {
  const year = date.getFullYear();
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  const hour = pad2(date.getHours());
  const minute = pad2(date.getMinutes());
  if (granularity === "MONTH") return `${year}-${month}`;
  if (granularity === "DAY") return `${year}-${month}-${day}`;
  if (granularity === "HOUR") return `${year}-${month}-${day} ${hour}`;
  return `${year}-${month}-${day} ${hour}:${minute}`;
}

function parseBound(raw: string, granularity: UsageGranularity): Date {
  const trimmed = raw.trim();
  let match: RegExpMatchArray | null = null;
  if (granularity === "MONTH") {
    match = trimmed.match(/^(\d{4})-(\d{2})$/) || trimmed.match(/^(\d{4})(\d{2})$/);
    if (!match) {
      throw new BailianError(`Invalid month bound "${raw}". Use YYYY-MM.`, ExitCode.USAGE);
    }
    return new Date(Number(match[1]), Number(match[2]) - 1, 1, 0, 0, 0, 0);
  }
  if (granularity === "DAY") {
    match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/) || trimmed.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!match) {
      throw new BailianError(`Invalid day bound "${raw}". Use YYYY-MM-DD.`, ExitCode.USAGE);
    }
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 0, 0, 0, 0);
  }
  if (granularity === "HOUR") {
    match =
      trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2})$/) ||
      trimmed.match(/^(\d{4})(\d{2})(\d{2})[ T](\d{2})$/);
    if (!match) {
      throw new BailianError(`Invalid hour bound "${raw}". Use YYYY-MM-DD HH.`, ExitCode.USAGE);
    }
    return new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      0,
      0,
      0,
    );
  }
  match =
    trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/) ||
    trimmed.match(/^(\d{4})(\d{2})(\d{2})[ T](\d{2}):(\d{2})$/);
  if (!match) {
    throw new BailianError(`Invalid minute bound "${raw}". Use YYYY-MM-DD HH:mm.`, ExitCode.USAGE);
  }
  return new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    0,
    0,
  );
}

function dayStamp(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function countUnits(start: Date, end: Date, granularity: UsageGranularity): number {
  const ms = end.getTime() - start.getTime();
  if (granularity === "MINUTE") return Math.floor(ms / 60_000) + 1;
  if (granularity === "HOUR") return Math.floor(ms / 3_600_000) + 1;
  if (granularity === "DAY") return Math.floor(ms / 86_400_000) + 1;
  return (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth()) + 1;
}

function billingHint(): string {
  return "For earlier billed usage/amount, open Alibaba Cloud Expenses and Costs → Bill Details and filter Model Studio.";
}

export function resolveUsageTimePeriod(opts: {
  flags: Pick<UsageCommonQueryFlags, "days" | "start" | "end" | "granularity">;
  defaultDays?: number;
  /** Billing queries skip the model-usage availability floor. */
  skipAvailabilityClamp?: boolean;
}): {
  granularity: UsageGranularity;
  requestedPeriod: UsageTimePeriod;
  timePeriod: UsageTimePeriod;
  adjusted: boolean;
} {
  const granularity = parseUsageGranularity(opts.flags.granularity);
  const hasStart = Boolean(opts.flags.start);
  const hasEnd = Boolean(opts.flags.end);
  const hasDays = opts.flags.days !== undefined && opts.flags.days !== "";

  if ((hasStart || hasEnd) && hasDays) {
    throw new BailianError("Use either --days or --start/--end, not both.", ExitCode.USAGE);
  }
  if (hasStart !== hasEnd) {
    throw new BailianError("--start and --end must be provided together.", ExitCode.USAGE);
  }

  let start: Date;
  let end: Date;
  if (hasStart && hasEnd) {
    start = parseBound(opts.flags.start!, granularity);
    end = parseBound(opts.flags.end!, granularity);
  } else {
    const days = Number(opts.flags.days || opts.defaultDays || 7);
    if (!Number.isFinite(days) || days <= 0) {
      throw new BailianError("--days must be a positive number.", ExitCode.USAGE);
    }
    end = new Date(Date.now());
    start = new Date(end.getTime() - days * 86_400_000);
    if (granularity === "MONTH") {
      start = new Date(start.getFullYear(), start.getMonth(), 1);
      end = new Date(end.getFullYear(), end.getMonth(), 1);
    } else if (granularity === "DAY") {
      start = new Date(start.getFullYear(), start.getMonth(), start.getDate());
      end = new Date(end.getFullYear(), end.getMonth(), end.getDate());
    }
  }

  if (start.getTime() > end.getTime()) {
    throw new BailianError("timePeriod.start must be <= timePeriod.end.", ExitCode.USAGE);
  }

  const units = countUnits(start, end, granularity);
  const limit = GRANULARITY_LIMITS[granularity];
  if (units > limit) {
    throw new BailianError(
      `Query span ${units} ${granularity.toLowerCase()} units exceeds limit ${limit}. Shorten the range or use a coarser --granularity.`,
      ExitCode.USAGE,
    );
  }

  const requestedPeriod = {
    start: formatBound(start, granularity),
    end: formatBound(end, granularity),
  };

  if (opts.skipAvailabilityClamp) {
    return {
      granularity,
      requestedPeriod,
      timePeriod: requestedPeriod,
      adjusted: false,
    };
  }

  const availableFrom = parseBound(MODEL_USAGE_AVAILABLE_FROM, "DAY");
  const startDay = dayStamp(start);
  const endDay = dayStamp(end);

  if (end.getTime() < availableFrom.getTime()) {
    throw new BailianError(
      `Model usage is available from ${MODEL_USAGE_AVAILABLE_FROM}. Requested range ${startDay} ~ ${endDay} is earlier. ${billingHint()}`,
      ExitCode.USAGE,
    );
  }

  let adjusted = false;
  let effectiveStart = start;
  if (start.getTime() < availableFrom.getTime()) {
    if (hasStart && hasEnd) {
      throw new BailianError(
        `Model usage starts at ${MODEL_USAGE_AVAILABLE_FROM}. Retry with --start ${MODEL_USAGE_AVAILABLE_FROM} (or later) through --end ${endDay}. ${billingHint()}`,
        ExitCode.USAGE,
      );
    }
    effectiveStart = availableFrom;
    adjusted = true;
  }

  return {
    granularity,
    requestedPeriod,
    timePeriod: {
      start: formatBound(effectiveStart, granularity),
      end: formatBound(end, granularity),
    },
    adjusted,
  };
}

export function buildUsageFilterDimensions(opts: {
  flags: UsageCommonQueryFlags & { model?: string; type?: string };
  extra?: UsageFilterDimension[];
  /** When true, skip default inference-type=online injection. */
  skipDefaultInferenceType?: boolean;
}): UsageFilterDimension[] {
  const dimensions: UsageFilterDimension[] = [];
  const push = (code: UsageDimensionCode, values: string[]) => {
    if (values.length === 0) return;
    dimensions.push({ code, values, selectType: "IN" });
  };

  push("MODEL_NAME", parseCsv(opts.flags.model));
  push("API_KEY_ID", parseCsv(opts.flags.apiKeyId));
  push("WORKSPACE_ID", parseCsv(opts.flags.workspaceId));
  push("BUSINESS_REGION", parseCsv(opts.flags.businessRegion));
  push("SERVICE_SITE", parseCsv(opts.flags.serviceSite));
  push("CALL_SOURCE", parseCsv(opts.flags.callSource));

  if (opts.flags.type) {
    push("MODEL_CATEGORY", [opts.flags.type]);
  }

  const inferenceRaw =
    opts.flags.inferenceType || (opts.skipDefaultInferenceType ? undefined : "online");
  if (inferenceRaw) {
    const mapped = USAGE_INFERENCE_TYPE_CLI_TO_VALUE[inferenceRaw] ?? inferenceRaw;
    push("INFERENCE_TYPE", [mapped]);
  }

  if (opts.extra) dimensions.push(...opts.extra);
  return dimensions;
}

export function resolveUsageQuery(opts: {
  flags: UsageCommonQueryFlags & { model?: string; type?: string };
  language?: Language;
  defaultDays?: number;
  extraDimensions?: UsageFilterDimension[];
  skipDefaultInferenceType?: boolean;
}): ResolvedUsageQuery {
  const time = resolveUsageTimePeriod({
    flags: opts.flags,
    defaultDays: opts.defaultDays,
  });
  const dimensions = buildUsageFilterDimensions({
    flags: opts.flags,
    extra: opts.extraDimensions,
    skipDefaultInferenceType: opts.skipDefaultInferenceType,
  });

  return {
    locale: resolveModelStudioLocale(opts.language),
    granularity: time.granularity,
    timePeriod: time.timePeriod,
    requestedPeriod: time.requestedPeriod,
    adjusted: time.adjusted,
    filter: dimensions.length > 0 ? { dimensions } : undefined,
    regionOverride: opts.flags.regionId,
  };
}

export function usageActionPath(
  action:
    | "GetModelUsageOverview"
    | "GetModelUsageTrend"
    | "ListModelUsageSummary"
    | "ListModelUsageDimensionValues",
): string {
  switch (action) {
    case "GetModelUsageOverview":
      return "/modelstudio/model-usage/overview";
    case "GetModelUsageTrend":
      return "/modelstudio/model-usage/trend";
    case "ListModelUsageSummary":
      return "/modelstudio/model-usage/summary";
    case "ListModelUsageDimensionValues":
      return "/modelstudio/model-usage/dimension-values";
  }
}

export function mapUsageMetric(cli?: string): UsageMetricCode {
  const key = (cli || "call-count").toLowerCase();
  const code = USAGE_METRIC_CLI_TO_CODE[key];
  if (!code) {
    throw new BailianError(
      `Invalid --metric "${cli}". Use: ${Object.keys(USAGE_METRIC_CLI_TO_CODE).join(", ")}`,
      ExitCode.USAGE,
    );
  }
  return code;
}

export function mapUsageGroupBy(
  cli: string | undefined,
  fallback: UsageDimensionCode,
): UsageDimensionCode {
  if (!cli) return fallback;
  const code = USAGE_GROUP_BY_CLI_TO_CODE[cli.toLowerCase()];
  if (!code) {
    throw new BailianError(
      `Invalid --group-by "${cli}". Use: ${Object.keys(USAGE_GROUP_BY_CLI_TO_CODE).join(", ")}`,
      ExitCode.USAGE,
    );
  }
  return code;
}

export function mapUsageDimension(cli: string): UsageDimensionCode {
  const code = USAGE_DIMENSION_CLI_TO_CODE[cli.toLowerCase()];
  if (!code) {
    throw new BailianError(
      `Invalid --dimension "${cli}". Use: ${Object.keys(USAGE_DIMENSION_CLI_TO_CODE).join(", ")}`,
      ExitCode.USAGE,
    );
  }
  return code;
}

export interface ModelUsageMetric {
  metricCode?: string;
  metricName?: string;
  usageCategory?: string | null;
  usageCategoryName?: string | null;
  value?: string | null;
  unit?: string;
  groups?: Array<{
    key?: string;
    name?: string;
    value?: string;
    percentage?: string;
  }>;
}

export interface ModelUsageOverviewData {
  metrics?: ModelUsageMetric[];
}

export interface ModelUsageSummaryRow {
  dimensions?: Array<{ code?: string; value?: string; name?: string }>;
  attributes?: Array<{ code?: string; value?: string; name?: string }>;
  metrics?: ModelUsageMetric[];
}

export interface ModelUsageSummaryData {
  list?: ModelUsageSummaryRow[];
  totalCount?: number;
  maxResults?: number;
  nextToken?: string;
}

export function findMetric(
  metrics: ModelUsageMetric[] | undefined,
  code: UsageMetricCode,
): ModelUsageMetric | undefined {
  return metrics?.find((metric) => metric.metricCode === code);
}
