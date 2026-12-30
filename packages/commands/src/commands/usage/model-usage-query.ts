import {
  BailianError,
  ExitCode,
  type Client,
  type FlagsDef,
  type Language,
  type ParsedFlags,
} from "bailian-cli-core";
import {
  callModelStudioOpenApi,
  resolveModelStudioLocale,
  resolveModelStudioTarget,
} from "../shared/modelstudio-openapi.ts";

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
  "api-key-id": "API_KEY_ID",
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

// The CLI shorthand batch selects the same offline file inference as the console.
export const USAGE_INFERENCE_TYPE_CLI_TO_VALUE: Record<string, string> = {
  online: "online",
  batch: "batchFile",
  "batch-file": "batchFile",
  "batch-chat": "batchChat",
  batchFile: "batchFile",
  batchChat: "batchChat",
};

export const USAGE_INFERENCE_TYPE_CHOICES = ["online", "batch"] as const;

/** Public ModelStudio OpenAPI regions (cn-hangzhou is console pre-routing only). */
export const MODEL_STUDIO_REGION_CHOICES = ["cn-beijing", "ap-southeast-1", "us-east-1"] as const;

export const USAGE_COMMON_QUERY_FLAGS = {
  days: {
    type: "string",
    valueHint: "<n>",
    description: {
      "en-US":
        "Calendar days including today (minute: 1, hour/day: 7). Excludes --start/--end and monthly granularity",
      "zh-CN":
        "含今天的自然日数（分钟默认 1 天，小时和天默认 7 天）。不能与 --start/--end 或月粒度同时使用",
    },
  },
  start: {
    type: "string",
    valueHint: "<time>",
    description: {
      "en-US": `Inclusive start, formatted for --granularity. Model usage begins on ${MODEL_USAGE_AVAILABLE_FROM}`,
      "zh-CN": `起点（含），格式与 --granularity 一致。模型用量最早可查 ${MODEL_USAGE_AVAILABLE_FROM}`,
    },
  },
  end: {
    type: "string",
    valueHint: "<time>",
    description: {
      "en-US":
        'Inclusive end. Start the next range one unit later. Both bounds use YYYY-MM, YYYY-MM-DD, "YYYY-MM-DD HH" or "YYYY-MM-DD HH:mm"',
      "zh-CN":
        '终点（含）。分段时从下一个时间点续查。起止时间按粒度用 YYYY-MM、YYYY-MM-DD、"YYYY-MM-DD HH" 或 "YYYY-MM-DD HH:mm"',
    },
  },
  granularity: {
    type: "string",
    valueHint: "<g>",
    choices: ["minute", "hour", "day", "month"],
    description: {
      "en-US": `Time granularity (default: day). Max per query: ${GRANULARITY_LIMITS.MINUTE} minutes, ${GRANULARITY_LIMITS.HOUR} hours, ${GRANULARITY_LIMITS.DAY} days or ${GRANULARITY_LIMITS.MONTH} months`,
      "zh-CN": `时间粒度（默认 day）。单次最多 ${GRANULARITY_LIMITS.MINUTE} 分钟、${GRANULARITY_LIMITS.HOUR} 小时、${GRANULARITY_LIMITS.DAY} 天或 ${GRANULARITY_LIMITS.MONTH} 个月`,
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
    choices: USAGE_INFERENCE_TYPE_CHOICES,
    description: {
      "en-US": "Inference type: online (default) or batch (offline file inference)",
      "zh-CN": "推理类型：online（默认，在线推理）或 batch（离线批量推理）",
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
    choices: MODEL_STUDIO_REGION_CHOICES,
    description: {
      "en-US":
        "ModelStudio OpenAPI region (env: BAILIAN_MODELSTUDIO_REGION). Must match the OAuth profile region. For pre-release set BAILIAN_PRE=1 instead of cn-hangzhou",
      "zh-CN":
        "ModelStudio OpenAPI 地域（环境变量：BAILIAN_MODELSTUDIO_REGION）。使用 OAuth 时需与当前配置的地域一致。预发请设 BAILIAN_PRE=1，不要使用 cn-hangzhou",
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

// API bounds are calendar labels without an offset. Use UTC fields internally so the
// host's daylight-saving transitions cannot skip or duplicate a query interval.
function formatBound(date: Date, granularity: UsageGranularity): string {
  const year = date.getUTCFullYear();
  const month = pad2(date.getUTCMonth() + 1);
  const day = pad2(date.getUTCDate());
  const hour = pad2(date.getUTCHours());
  const minute = pad2(date.getUTCMinutes());
  if (granularity === "MONTH") return `${year}-${month}`;
  if (granularity === "DAY") return `${year}-${month}-${day}`;
  if (granularity === "HOUR") return `${year}-${month}-${day} ${hour}`;
  return `${year}-${month}-${day} ${hour}:${minute}`;
}

function assertCalendarDate(
  date: Date,
  year: number,
  month: number,
  day: number,
  raw: string,
  kind: string,
): void {
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new BailianError(
      `Invalid ${kind} bound "${raw}" (calendar date does not exist).`,
      ExitCode.USAGE,
    );
  }
}

function parseBound(raw: string, granularity: UsageGranularity): Date {
  const trimmed = raw.trim();
  let match: RegExpMatchArray | null = null;
  if (granularity === "MONTH") {
    match = trimmed.match(/^(\d{4})-(\d{2})$/) || trimmed.match(/^(\d{4})(\d{2})$/);
    if (!match) {
      throw new BailianError(`Invalid month bound "${raw}". Use YYYY-MM.`, ExitCode.USAGE);
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (month < 1 || month > 12) {
      throw new BailianError(`Invalid month bound "${raw}". Use YYYY-MM.`, ExitCode.USAGE);
    }
    return new Date(Date.UTC(year, month - 1, 1));
  }
  if (granularity === "DAY") {
    match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/) || trimmed.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!match) {
      throw new BailianError(`Invalid day bound "${raw}". Use YYYY-MM-DD.`, ExitCode.USAGE);
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    assertCalendarDate(date, year, month, day, raw, "day");
    return date;
  }
  if (granularity === "HOUR") {
    match =
      trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2})$/) ||
      trimmed.match(/^(\d{4})(\d{2})(\d{2})[ T](\d{2})$/);
    if (!match) {
      throw new BailianError(`Invalid hour bound "${raw}". Use YYYY-MM-DD HH.`, ExitCode.USAGE);
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    if (hour < 0 || hour > 23) {
      throw new BailianError(`Invalid hour bound "${raw}". Use YYYY-MM-DD HH.`, ExitCode.USAGE);
    }
    const date = new Date(Date.UTC(year, month - 1, day, hour));
    assertCalendarDate(date, year, month, day, raw, "hour");
    return date;
  }
  match =
    trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/) ||
    trimmed.match(/^(\d{4})(\d{2})(\d{2})[ T](\d{2}):(\d{2})$/);
  if (!match) {
    throw new BailianError(`Invalid minute bound "${raw}". Use YYYY-MM-DD HH:mm.`, ExitCode.USAGE);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new BailianError(`Invalid minute bound "${raw}". Use YYYY-MM-DD HH:mm.`, ExitCode.USAGE);
  }
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute));
  assertCalendarDate(date, year, month, day, raw, "minute");
  return date;
}

function countUnits(start: Date, end: Date, granularity: UsageGranularity): number {
  const ms = end.getTime() - start.getTime();
  if (granularity === "MINUTE") return Math.floor(ms / 60_000) + 1;
  if (granularity === "HOUR") return Math.floor(ms / 3_600_000) + 1;
  if (granularity === "DAY") return Math.floor(ms / 86_400_000) + 1;
  return (
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    (end.getUTCMonth() - start.getUTCMonth()) +
    1
  );
}

function formatRetryBound(bound: string): string {
  return bound.includes(" ") ? `"${bound}"` : bound;
}

export function resolveUsageTimePeriod(opts: {
  flags: Pick<UsageCommonQueryFlags, "days" | "start" | "end" | "granularity">;
  defaultDays?: number;
  language?: Language;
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
    const days = Number(opts.flags.days || opts.defaultDays || (granularity === "MINUTE" ? 1 : 7));
    if (!Number.isFinite(days) || !Number.isInteger(days) || days <= 0) {
      throw new BailianError("--days must be a positive integer.", ExitCode.USAGE);
    }
    // --days still includes today on the user's local calendar.
    const now = new Date(Date.now());
    const year = now.getFullYear();
    const month = now.getMonth();
    const day = now.getDate();
    if (granularity === "MONTH") {
      if (hasDays)
        throw new BailianError(
          opts.language === "zh-CN"
            ? "月粒度不支持 --days，请用 --start 和 --end 指定月份。"
            : "--days cannot be used with --granularity month. Use --start and --end.",
          ExitCode.USAGE,
        );
      end = new Date(Date.UTC(year, month, 1));
      start = new Date(end.getTime());
    } else {
      start = new Date(Date.UTC(year, month, day - days + 1));
      end = new Date(Date.UTC(year, month, day, now.getHours(), now.getMinutes()));
      if (granularity === "DAY") end.setUTCHours(0, 0);
    }
  }

  if (start.getTime() > end.getTime()) {
    throw new BailianError("timePeriod.start must be <= timePeriod.end.", ExitCode.USAGE);
  }

  const requestedPeriod = {
    start: formatBound(start, granularity),
    end: formatBound(end, granularity),
  };
  const zh = opts.language === "zh-CN";
  const floor = opts.skipAvailabilityClamp
    ? undefined
    : parseBound(MODEL_USAGE_AVAILABLE_FROM, "DAY");
  const adjustedStart = floor && start < floor ? floor : undefined;
  const availability = adjustedStart
    ? zh
      ? `模型用量从 ${MODEL_USAGE_AVAILABLE_FROM} 起可查。`
      : `Model usage starts at ${MODEL_USAGE_AVAILABLE_FROM}. `
    : "";
  const billingHint = zh
    ? "更早的计费用量和金额可在费用与成本的账单明细中筛选百炼查看。"
    : "For earlier billed usage and charges, filter by Model Studio in Alibaba Cloud Expenses and Costs → Bill Details.";
  if (adjustedStart && end < adjustedStart) {
    const range = `${requestedPeriod.start} ~ ${requestedPeriod.end}`;
    throw new BailianError(
      zh
        ? `${availability}所选时段 ${range} 早于该日期。`
        : `${availability}Requested range ${range} is earlier.`,
      ExitCode.USAGE,
      billingHint,
    );
  }

  // A suggested explicit retry must fit in one query. Keep --days subject to its full limit.
  const units = countUnits(hasStart && adjustedStart ? adjustedStart : start, end, granularity);
  const limit = GRANULARITY_LIMITS[granularity];
  if (units > limit) {
    throw new BailianError(
      zh
        ? `${availability}当前粒度（${granularity.toLowerCase()}）含首尾共 ${units} 个时间点，单次最多 ${limit} 个。请按原粒度分段查询，下一段从上段终点的下一个时间点开始。`
        : `${availability}Query span ${units} ${granularity.toLowerCase()} units exceeds limit ${limit}. Split the range at the same granularity. Both bounds are inclusive.`,
      ExitCode.USAGE,
    );
  }

  if (!adjustedStart) {
    return { granularity, requestedPeriod, timePeriod: requestedPeriod, adjusted: false };
  }

  const first = formatBound(adjustedStart, granularity);
  if (hasStart) {
    const retry = `--start ${formatRetryBound(first)} --end ${formatRetryBound(requestedPeriod.end)}`;
    throw new BailianError(
      zh
        ? `${availability}仅查询可用部分请使用 ${retry}`
        : `${availability}To query only the available portion, use ${retry}`,
      ExitCode.USAGE,
      billingHint,
    );
  }

  return {
    granularity,
    requestedPeriod,
    timePeriod: { start: first, end: requestedPeriod.end },
    adjusted: true,
  };
}

export function buildUsageFilterDimensions(opts: {
  flags: UsageCommonQueryFlags & { model?: string; modelCategory?: string };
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

  if (opts.flags.modelCategory) {
    push("MODEL_CATEGORY", parseCsv(opts.flags.modelCategory));
  }

  const inferenceRaw =
    opts.flags.inferenceType || (opts.skipDefaultInferenceType ? undefined : "online");
  if (inferenceRaw) {
    push("INFERENCE_TYPE", [mapUsageInferenceType(inferenceRaw)]);
  }

  if (opts.extra) dimensions.push(...opts.extra);
  return dimensions;
}

export function resolveUsageQuery(opts: {
  flags: UsageCommonQueryFlags & { model?: string; modelCategory?: string };
  language?: Language;
  defaultDays?: number;
  extraDimensions?: UsageFilterDimension[];
  skipDefaultInferenceType?: boolean;
}): ResolvedUsageQuery {
  const time = resolveUsageTimePeriod({
    flags: opts.flags,
    defaultDays: opts.defaultDays,
    language: opts.language,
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

export function usageOverviewBody(query: ResolvedUsageQuery): Record<string, unknown> {
  return {
    locale: query.locale,
    granularity: query.granularity,
    timePeriod: query.timePeriod,
    groupBy: [{ code: "MODEL_NAME" }],
    topNum: 10,
    zeroFilter: true,
    ...(query.filter ? { filter: query.filter } : {}),
  };
}

export async function readUsageOverview(client: Client, query: ResolvedUsageQuery) {
  const target = resolveModelStudioTarget(client, query.regionOverride);
  const data = await callModelStudioOpenApi<ModelUsageOverviewData>({
    client,
    target,
    action: "GetModelUsageOverview",
    path: usageActionPath("GetModelUsageOverview"),
    method: "GET",
    body: usageOverviewBody(query),
  });
  return { data, regionId: target.regionId };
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

/** Translate the CLI inference filter into the service enum. */
export function mapUsageInferenceType(cli: string): string {
  const mapped =
    USAGE_INFERENCE_TYPE_CLI_TO_VALUE[cli] ?? USAGE_INFERENCE_TYPE_CLI_TO_VALUE[cli.toLowerCase()];
  if (!mapped) {
    throw new BailianError(
      `Invalid --inference-type "${cli}". Use: ${USAGE_INFERENCE_TYPE_CHOICES.join(", ")}`,
      ExitCode.USAGE,
    );
  }
  return mapped;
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

interface SummaryAttribute {
  code?: string;
  value?: string;
  name?: string;
}

export interface ModelUsageSummaryRow {
  dimensions?: Array<SummaryAttribute & { attributes?: SummaryAttribute[] }>;
  attributes?: SummaryAttribute[];
  metrics?: ModelUsageMetric[];
}

export function findMetric(
  metrics: ModelUsageMetric[] | undefined,
  code: UsageMetricCode,
): ModelUsageMetric | undefined {
  return metrics?.find((metric) => metric.metricCode === code);
}
