/**
 * Deterministic stability-summary contracts shared by the monitor summary
 * command and its rule engine. Pure data shapes only: no client, no URLs and
 * no product command names live here.
 */
import type { LocalizedText } from "../types/command.ts";

export type SummaryDepth = "quick" | "standard" | "deep";
export type SummaryLevel = "alert" | "warning" | "info";
export type TodoPriority = "P0" | "P1" | "P2";
export type SummaryLanguage = "en-US" | "zh-CN";

/** Who should pick up a todo; rendered through {@link OWNER_LABELS}. */
export type OwnerKey = "business_dev" | "platform_ops" | "finance" | "aliyun_support";

/** Whitelisted documentation keys; URLs are injected by the product layer. */
export type DocLinkKey =
  | "rate_limit"
  | "error_code"
  | "model_telemetry"
  | "model_monitoring"
  | "model_deployment"
  | "cloud_monitor";

/** Why a source has no data. Missing data is never reported as zero. */
export type ReasonCode =
  | "not_run"
  | "no_data"
  | "no_permission"
  | "timeout"
  | "not_activated"
  | "out_of_retention"
  | "fetch_error"
  | "platform_pinned";

export type SourceStatus = "ok" | "empty" | "unknown";

export interface SourceError {
  exitCode?: number;
  apiCode?: string;
  requestId?: string;
  /** Server message, passed through verbatim. */
  message: string;
}

export interface SourceResult<T> {
  source: string;
  api?: string;
  status: SourceStatus;
  reasonCode?: ReasonCode;
  data?: T;
  error?: SourceError;
  attempts: number;
  elapsedMs: number;
}

// ---------------------------------------------------------------------------
// Raw console payload shapes (normalized by normalize.ts)
// ---------------------------------------------------------------------------

export interface UsageItem {
  key: string;
  value: number;
  unit?: string;
}

export interface ModelStatistic {
  resourceCount?: number;
  callCount?: number;
  callSuccessCount?: number;
  callFailedCount?: number;
  call4xxErrorCount?: number;
  call5xxErrorCount?: number;
  avgCallDuration?: number;
  avgFirstTokenDuration?: number;
  usages?: UsageItem[];
}

export interface ModelStatisticItem {
  workspaceId?: string;
  model?: string;
  apikeyId?: string;
  callCount?: number;
  callSuccessCount?: number;
  callFailedCount?: number;
  /** Platform fraction (0-1), not a percentage. */
  callFailedPercent?: number;
  call4xxErrorCount?: number;
  call5xxErrorCount?: number;
  avgCallDuration?: number;
  avgFirstTokenDuration?: number;
}

export interface ErrorCodeRow {
  httpStatusCode?: string | number;
  errorCode?: string | null;
  callCount?: number;
  callPercent?: number;
}

export interface SeriesPoint {
  timestamp: number;
  value: number;
}

export interface MonitorSeries {
  metricName: string;
  aggMethod?: string;
  labels?: Record<string, string>;
  points?: SeriesPoint[];
  step?: number;
}

/** One sampled failure record; bodies only exist when the platform kept them. */
export interface LogSampleRow {
  requestId?: string;
  model?: string;
  apiKeyId?: string;
  clientIp?: string;
  httpStatus?: number;
  errorCode?: string;
  errorMessage?: string;
  startTime?: number;
  request?: string;
  response?: string;
  contentAvailable: boolean;
  supportedInferenceLog?: boolean | null;
}

export interface AlertRuleSummary {
  ruleId?: string;
  name?: string;
  enabled?: boolean;
  models: string[];
}

export interface QuotaPressureRow {
  model: string;
  rpmUsage: number | null;
  rpmLimit: number | null;
  tpmUsage: number | null;
  tpmLimit: number | null;
}

export interface QuotaChangeRow {
  model?: string;
  tokenLimit?: number;
  /** Raw console timestamp string; kept verbatim. */
  gmtCreate?: string;
  status?: string;
}

export interface CatalogEntry {
  name: string;
  type: string;
}

export interface LogStatusSummary {
  slrAuthorized: boolean | null;
  auditServiceOpen: boolean | undefined;
  inferenceServiceOpen: boolean | undefined;
  auditSwitch: boolean | null;
  inferenceSwitch: boolean | null;
}

export interface DeliveryStatusSummary {
  cmsSlrAuthorized: boolean | null;
  serviceOpen: boolean | undefined;
  deliverySwitch: boolean | null;
}

// ---------------------------------------------------------------------------
// Evidence bundle produced by the fetch layer
// ---------------------------------------------------------------------------

export interface PerModelEvidence {
  errors: SourceResult<ErrorCodeRow[]>;
  daily: SourceResult<MonitorSeries[]>;
  hourly429: SourceResult<MonitorSeries[]>;
  audit: SourceResult<LogSampleRow[]>;
  inference: SourceResult<LogSampleRow[]>;
  bodies: SourceResult<LogSampleRow[]>;
}

export interface CrossEvidence {
  alertRules: SourceResult<AlertRuleSummary[]>;
  alertHistories: SourceResult<number>;
  alertTemplates: SourceResult<number>;
  logStatus: SourceResult<LogStatusSummary>;
  delivery: SourceResult<DeliveryStatusSummary>;
  quotaPressure: SourceResult<QuotaPressureRow[]>;
  quotaHistory: SourceResult<QuotaChangeRow[]>;
  catalog: SourceResult<CatalogEntry[]>;
}

export interface SummaryEvidence {
  overview: SourceResult<ModelStatistic>;
  models: SourceResult<ModelStatisticItem[]>;
  globalErrors: SourceResult<ErrorCodeRow[]>;
  trend: SourceResult<MonitorSeries[]>;
  /** Ordered drill-down selection (failed models, descending failure count). */
  drilled: string[];
  perModel: Record<string, PerModelEvidence>;
  cross: CrossEvidence;
  /** Platform returned default-workspace rows for an explicit workspace. */
  workspacePinned: boolean;
  /** Alert rule paging hit its cap; coverage is partial. */
  alertRulesTruncated: boolean;
  /** Failed models beyond --top, kept out of the drill-down. */
  skipped: Array<{ model: string; reason: ReasonCode }>;
  /** Source ids never scheduled (depth or budget). */
  notRun: string[];
}

export interface SummaryRequest {
  startTime: number;
  endTime: number;
  /** Offset in minutes east of UTC; +08:00 → 480. */
  timezoneOffsetMinutes: number;
  timezone: string;
  depth: SummaryDepth;
  top: number;
  sample: number;
  concurrent: number;
  filters: {
    models?: string[];
    apikeyIds?: string[];
    channels?: string[];
    sources?: string[];
  };
  workspaceId?: string;
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export interface CauseSummary {
  key: string;
  label: string;
  owner: OwnerKey;
  ownerLabel: string;
  caution: string | null;
  link: DocLinkKey;
}

export interface TopErrorSummary {
  httpStatusCode: string | null;
  errorCode: string | null;
  callCount: number;
  callPercent: number | null;
}

export interface PeakHourSummary {
  timestamp: number;
  count: number;
  /** Hourly 429 series can be heavily undersampled; relative peak only. */
  undersampled: boolean;
}

export interface ModelFinding {
  model: string;
  apikeyId: string | null;
  callCount: number | null;
  callFailedCount: number | null;
  callFailedPercent: number | null;
  level: SummaryLevel;
  sporadic: boolean;
  share429: number | null;
  cause: CauseSummary;
  topError: TopErrorSummary | null;
  peakDay: string | null;
  peakHour: PeakHourSummary | null;
  status: SourceStatus;
  missing: ReasonCode[];
}

export interface DiagnosticRow extends LogSampleRow {
  model: string;
  parameter: string | null;
  value: unknown;
  issue: string | null;
  fix: string | null;
}

export interface Recommendation {
  level: SummaryLevel;
  model: string;
  title: string;
  problem: string;
  tags: string[];
  caution: string | null;
  evidence: string[];
  links: string[];
  actionSteps: string[];
  diagnostics: DiagnosticRow[];
}

export interface TodoItem {
  priority: TodoPriority;
  title: string;
  action: string;
  owner: OwnerKey;
  ownerLabel: string;
  evidence: string;
  links: string[];
}

export interface SummaryTotals extends ModelStatistic {
  failureRate: number | null;
  status: SourceStatus;
  reasonCode?: ReasonCode;
}

export interface SummaryCoverage {
  workspaces: string[];
  workspaceResolution: "default" | "explicit" | "platform-pinned";
  alertRules: {
    count: number | null;
    coveredModels: string[];
    uncoveredFailedModels: string[];
    pagesTruncated: boolean;
  };
  alertHistories: number | null;
  alertTemplates: number | null;
  logSwitches: { audit: boolean | null; inference: boolean | null };
  deliverySwitch: boolean | null;
  auditRetentionHours: number;
  sampling: { rowsPerModel: number; fullScan: boolean };
  quotaPressure: QuotaPressureRow[];
  quotaChanges: QuotaChangeRow[];
}

export interface SummaryAnalysis {
  depth: SummaryDepth;
  /** True when --sample without --depth promoted the run to deep. */
  depthPromoted: boolean;
  modelsDrilled: string[];
  modelsSkipped: Array<{ model: string; reason: ReasonCode }>;
  deepDiveMissing: string[];
  notRun: string[];
  fetchErrors: Array<{
    source: string;
    api?: string;
    exitCode?: number;
    apiCode?: string;
    requestId?: string;
    message: string;
  }>;
  /** Wall-clock spent collecting evidence; the flow is not time-capped. */
  timing: { elapsedMs: number };
  calls: { planned: number; executed: number; retried: number; failed: number };
  validation: string[];
}

export interface MonitorSummaryReport {
  schemaVersion: 1;
  command: "monitor.summary";
  generatedAt: string;
  language: SummaryLanguage;
  period: {
    start: string;
    end: string;
    days: number;
    timezone: string;
    trendStep: number | null;
  };
  scope: {
    workspaceId: string | null;
    workspaceResolution: "default" | "explicit" | "platform-pinned";
    filters: SummaryRequest["filters"];
  };
  headline: string;
  summary: string;
  totals: SummaryTotals;
  trend: { step: number | null; points: SeriesPoint[]; status: SourceStatus };
  errorComposition: ErrorCodeRow[];
  models: ModelFinding[];
  recommendations: Recommendation[];
  todos: TodoItem[];
  coverage: SummaryCoverage;
  analysis: SummaryAnalysis;
  handoff: { drilldown: string[] };
}

export type Localized = LocalizedText;
