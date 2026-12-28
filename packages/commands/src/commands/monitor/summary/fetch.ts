/**
 * Read-only evidence collection for `monitor summary`.
 *
 * Everything runs in-process against the console gateway (no `bl` subprocesses),
 * with bounded concurrency, a soft wall-clock budget and one retry for network
 * class failures. A single failing source never aborts the report: it becomes
 * `status: "unknown"` plus a reason code, and missing data is never zero-filled.
 */
import {
  BailianError,
  ExitCode,
  SUMMARY_THRESHOLDS,
  ceilDayMs,
  dayWindowMs,
  dayStartMs,
  metricPoints,
  normalizeAlertRules,
  normalizeErrorCodeRows,
  normalizeLogSample,
  normalizeModelRows,
  peakCalendarDay,
  unwrapConsoleResponse,
  unwrapResponse,
  type AlertRuleSummary,
  type CatalogEntry,
  type Client,
  type CrossEvidence,
  type DeliveryStatusSummary,
  type ErrorCodeRow,
  type LocalizedText,
  type LogSampleRow,
  type LogStatusSummary,
  type ModelStatistic,
  type ModelStatisticItem,
  type MonitorSeries,
  type PerModelEvidence,
  type QuotaChangeRow,
  type QuotaPressureRow,
  type ReasonCode,
  type SourceResult,
  type SummaryEvidence,
  type SummaryRequest,
} from "bailian-cli-core";
import {
  autoStep,
  buildTelemetryFilters,
  getTelemetryGroupSwitch,
  getTelemetryServiceStatus,
  getTelemetrySlrAuthorized,
  pollTelemetryData,
  resolveOssPayload,
} from "../../shared/telemetry.ts";
import { STATISTIC_API } from "../overview.ts";
import { LIST_API as MODEL_STATISTIC_LIST_API } from "../models.ts";
import { ERROR_CODE_API } from "../errors.ts";
import { METRICS_API } from "../metrics.ts";
import {
  LIST_AUDIT_LOGS_API,
  LIST_INFERENCE_LOGS_API,
  normalizeAuditLog,
  type ModelLogEntry,
} from "../../log/shared.ts";
import { ORIGIN_LOG_API } from "../../log/inference-get.ts";
import { fetchLogServiceStatus } from "../../log/status.ts";
import { LIST_RULES_API } from "../../alert/list.ts";
import { LIST_HISTORIES_API } from "../../alert/history.ts";
import { LIST_TEMPLATES_API } from "../../alert/template-list.ts";
import { extractAlertPage } from "../../alert/shared.ts";
import { HISTORY_API } from "../../quota/history.ts";
import {
  calculateRPM,
  calculateTPM,
  fetchAllModelsWithQpm,
  fetchMonitorData,
} from "../../quota/shared.ts";
import { fetchAllModels } from "../../usage/shared.ts";

export interface FetchHooks {
  progress: (text: LocalizedText) => void;
  debug: (details: unknown) => void;
}

export interface FetchOutcome {
  evidence: SummaryEvidence;
  timing: { elapsedMs: number };
  calls: { planned: number; executed: number; retried: number; failed: number };
}

const NETWORK_ERRNO = new Set(["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "EPIPE", "ENOTFOUND"]);
const NETWORK_RETRY_BACKOFF_MS = 600;
const THROTTLE_RETRY_BACKOFF_MS = 1200;
const THROTTLE_MAX_ATTEMPTS = 3;
const MODEL_PAGE_LIMIT = 4;
const ALERT_PAGE_LIMIT = 3;
const QUOTA_CATALOG_PAGE_LIMIT = 6;
const QUOTA_PERIOD_MINUTES = 5;

interface FetchContext {
  client: Client;
  request: SummaryRequest;
  hooks: FetchHooks;
  startedAt: number;
  counters: { planned: number; executed: number; retried: number; failed: number };
  notRun: string[];
  /** Announce the current step of the (possibly long) read-only flow. */
  step: (index: number, text: { "en-US": string; "zh-CN": string }) => void;
}

function skippedSource<T>(source: string, api: string, reason: ReasonCode): SourceResult<T> {
  return { source, api, status: "unknown", reasonCode: reason, attempts: 0, elapsedMs: 0 };
}

function isNetworkFailure(error: unknown): boolean {
  if (error instanceof BailianError) {
    if (error.exitCode === ExitCode.NETWORK || error.exitCode === ExitCode.TIMEOUT) return true;
    const cause = error.cause as { code?: string } | undefined;
    if (cause?.code && NETWORK_ERRNO.has(cause.code)) return true;
  }
  const code = (error as { cause?: { code?: string }; code?: string })?.cause?.code;
  return typeof code === "string" && NETWORK_ERRNO.has(code);
}

/**
 * Console gateway flow control is a transport-level throttle, not a business
 * rejection: one delayed retry of the same read is safe. The server message is
 * still passed through verbatim when the retry fails too.
 */
function isGatewayThrottle(error: unknown): boolean {
  if (!(error instanceof BailianError)) return false;
  if (error.api?.httpStatus === 429) return true;
  const apiCode = error.api?.apiCode ?? "";
  return apiCode.includes("FlowControl") || apiCode.endsWith("Throttled");
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function reasonForFailure(error: unknown): ReasonCode {
  if (error instanceof BailianError) {
    if (error.exitCode === ExitCode.AUTH) return "no_permission";
    if (error.exitCode === ExitCode.TIMEOUT) return "timeout";
  }
  return "fetch_error";
}

function describeFailure(error: unknown): SourceResult<unknown>["error"] {
  if (error instanceof BailianError) {
    return {
      exitCode: error.exitCode,
      ...(error.api?.apiCode ? { apiCode: error.api.apiCode } : {}),
      ...(error.api?.requestId ? { requestId: error.api.requestId } : {}),
      // Server messages are passed through verbatim; the CLI does not translate them.
      message: error.message,
    };
  }
  return { message: error instanceof Error ? error.message : String(error) };
}

async function runSource<T>(
  context: FetchContext,
  source: string,
  api: string,
  task: () => Promise<T>,
  isEmpty: (data: T) => boolean = (data) => Array.isArray(data) && data.length === 0,
): Promise<SourceResult<T>> {
  context.counters.planned += 1;
  const beganAt = Date.now();
  let attempts = 0;
  for (;;) {
    attempts += 1;
    context.counters.executed += 1;
    try {
      const data = await task();
      const empty = isEmpty(data);
      return {
        source,
        api,
        status: empty ? "empty" : "ok",
        ...(empty ? { reasonCode: "no_data" as ReasonCode } : {}),
        data,
        attempts,
        elapsedMs: Date.now() - beganAt,
      };
    } catch (error) {
      const throttled = isGatewayThrottle(error);
      const retryable = throttled
        ? attempts < THROTTLE_MAX_ATTEMPTS
        : attempts < 2 && isNetworkFailure(error);
      if (retryable) {
        context.counters.retried += 1;
        context.hooks.debug({ source, retry: attempts, message: describeFailure(error)?.message });
        await delay(throttled ? THROTTLE_RETRY_BACKOFF_MS * attempts : NETWORK_RETRY_BACKOFF_MS);
        continue;
      }
      context.counters.failed += 1;
      return {
        source,
        api,
        status: "unknown",
        reasonCode: reasonForFailure(error),
        error: describeFailure(error),
        attempts,
        elapsedMs: Date.now() - beganAt,
      };
    }
  }
}

async function mapLimit<Item, Result>(
  items: readonly Item[],
  limit: number,
  worker: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results = Array.from({ length: items.length }) as Result[];
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!);
    }
  });
  await Promise.all(runners);
  return results;
}

/** Named independent reads, bounded by --concurrent (keeps every stage honest about it). */
async function parallelTasks<Tasks extends Record<string, () => Promise<unknown>>>(
  tasks: Tasks,
  limit: number,
): Promise<{ [Key in keyof Tasks]: Awaited<ReturnType<Tasks[Key]>> }> {
  const entries = Object.entries(tasks) as Array<[keyof Tasks, () => Promise<unknown>]>;
  const results = await mapLimit(entries, limit, ([, task]) => task());
  const settled = {} as { [Key in keyof Tasks]: Awaited<ReturnType<Tasks[Key]>> };
  entries.forEach(([key], index) => {
    settled[key] = results[index] as Awaited<ReturnType<Tasks[typeof key]>>;
  });
  return settled;
}

function filterDTO(request: SummaryRequest): Record<string, unknown> {
  return buildTelemetryFilters(
    {
      model: request.filters.models?.join(","),
      apiKeyId: request.filters.apikeyIds?.join(","),
      channel: request.filters.channels?.join(","),
      source: request.filters.sources?.join(","),
    },
    request.workspaceId,
  );
}

function metricFilter(metricNames: readonly string[]): Array<Record<string, string>> {
  return metricNames.map((metricName) => ({ metricName, aggMethod: "sum" }));
}

async function fetchSeries(
  context: FetchContext,
  reqDTO: Record<string, unknown>,
): Promise<MonitorSeries[]> {
  const resp = await pollTelemetryData(context.client, METRICS_API, reqDTO);
  return (await resolveOssPayload<MonitorSeries[]>(resp)) ?? [];
}

/** Aggregate per-model/per-key rows into one row per model. */
function aggregateByModel(rows: ModelStatisticItem[]): ModelStatisticItem[] {
  const merged = new Map<string, ModelStatisticItem>();
  for (const row of rows) {
    if (!row.model) continue;
    const existing = merged.get(row.model);
    if (!existing) {
      merged.set(row.model, { ...row });
      continue;
    }
    const callCount = (existing.callCount ?? 0) + (row.callCount ?? 0);
    const callFailedCount = (existing.callFailedCount ?? 0) + (row.callFailedCount ?? 0);
    merged.set(row.model, {
      ...existing,
      callCount,
      callFailedCount,
      callSuccessCount: (existing.callSuccessCount ?? 0) + (row.callSuccessCount ?? 0),
      call4xxErrorCount: (existing.call4xxErrorCount ?? 0) + (row.call4xxErrorCount ?? 0),
      call5xxErrorCount: (existing.call5xxErrorCount ?? 0) + (row.call5xxErrorCount ?? 0),
      callFailedPercent: callCount > 0 ? callFailedCount / callCount : undefined,
      apikeyId: existing.apikeyId === row.apikeyId ? existing.apikeyId : undefined,
    });
  }
  return [...merged.values()];
}

function selectDrillTargets(
  rows: ModelStatisticItem[],
  request: SummaryRequest,
): { drilled: ModelStatisticItem[]; skipped: Array<{ model: string; reason: ReasonCode }> } {
  const explicit = new Set(request.filters.models ?? []);
  const failed = rows.filter(
    (row) => (row.callFailedCount ?? 0) > 0 || (explicit.size > 0 && explicit.has(row.model!)),
  );
  failed.sort((left, right) => {
    const byCount = (right.callFailedCount ?? 0) - (left.callFailedCount ?? 0);
    if (byCount !== 0) return byCount;
    return (right.callFailedPercent ?? 0) - (left.callFailedPercent ?? 0);
  });
  const drilled = failed.slice(0, request.top);
  const skipped = failed
    .slice(request.top)
    .map((row) => ({ model: row.model!, reason: "not_run" as ReasonCode }));
  return { drilled, skipped };
}

async function fetchModelRows(context: FetchContext): Promise<{
  rows: ModelStatisticItem[];
  workspacePinned: boolean;
}> {
  const { request } = context;
  const rows: ModelStatisticItem[] = [];
  let nextToken: string | undefined;
  for (let page = 0; page < MODEL_PAGE_LIMIT; page += 1) {
    const resp = await pollTelemetryData(context.client, MODEL_STATISTIC_LIST_API, {
      ...filterDTO(request),
      startTime: request.startTime,
      endTime: request.endTime,
      sortField: "callFailedCount",
      sortOrder: "DESC",
      maxResults: 50,
      skip: 0,
      ...(nextToken ? { nextToken } : {}),
    });
    rows.push(...normalizeModelRows(resp));
    nextToken = resp.nextToken as string | undefined;
    if (!nextToken) break;
  }
  const workspacePinned =
    !!request.workspaceId &&
    rows.some((row) => row.workspaceId && row.workspaceId !== request.workspaceId);
  return { rows: aggregateByModel(rows), workspacePinned };
}

async function fetchPerModelCore(
  context: FetchContext,
  model: string,
): Promise<Pick<PerModelEvidence, "errors" | "daily">> {
  const { request } = context;
  const scoped = { ...filterDTO(request), models: [model] };
  // Daily buckets are stamped with the interval end and align to the query grid.
  // Query whole calendar days so the peak day is exact instead of query-aligned.
  const dailyWindow = {
    startTime: dayStartMs(request.startTime, request.timezoneOffsetMinutes),
    endTime: ceilDayMs(request.endTime, request.timezoneOffsetMinutes),
  };
  const [errors, daily] = await Promise.all([
    runSource<ErrorCodeRow[]>(context, `S2.errors:${model}`, ERROR_CODE_API, async () =>
      normalizeErrorCodeRows(
        await pollTelemetryData(context.client, ERROR_CODE_API, {
          ...scoped,
          startTime: request.startTime,
          endTime: request.endTime,
        }),
      ),
    ),
    runSource<MonitorSeries[]>(
      context,
      `S2.daily:${model}`,
      METRICS_API,
      () =>
        fetchSeries(context, {
          ...scoped,
          metricFilters: metricFilter(["model_call_failed_count", "model_call_429_count"]),
          startTime: dailyWindow.startTime,
          endTime: dailyWindow.endTime,
          step: 86400,
        }),
      (series) => metricPoints(series, "model_call_failed_count").length === 0,
    ),
  ]);
  return { errors, daily };
}

async function fetchPerModelHourly(
  context: FetchContext,
  model: string,
  daily: SourceResult<MonitorSeries[]>,
): Promise<SourceResult<MonitorSeries[]>> {
  const { request } = context;
  const peakDay = peakCalendarDay(
    metricPoints(daily.data, "model_call_failed_count"),
    request.timezoneOffsetMinutes,
  );
  // Hourly buckets must use an explicit calendar-day window; `--days` buckets
  // align to the query start and would mix day boundaries.
  const window = peakDay
    ? dayWindowMs(peakDay, request.timezoneOffsetMinutes)
    : { startTime: request.startTime, endTime: request.endTime };
  return runSource<MonitorSeries[]>(
    context,
    `S2.hourly429:${model}`,
    METRICS_API,
    () =>
      fetchSeries(context, {
        ...filterDTO(request),
        models: [model],
        metricFilters: metricFilter(["model_call_429_count"]),
        startTime: window.startTime,
        endTime: window.endTime,
        step: 3600,
      }),
    (series) => metricPoints(series, "model_call_429_count").every((point) => point.value === 0),
  );
}

async function fetchAlertRules(
  context: FetchContext,
): Promise<{ rules: AlertRuleSummary[]; truncated: boolean }> {
  const rules: AlertRuleSummary[] = [];
  let nextToken: string | undefined;
  let truncated = false;
  for (let page = 0; page < ALERT_PAGE_LIMIT; page += 1) {
    const raw = await context.client.console(LIST_RULES_API, {
      reqDTO: {
        ...(context.request.workspaceId ? { workspaceId: context.request.workspaceId } : {}),
        bizSource: "bailian",
        resourceType: "model",
        maxResults: 50,
        skip: 0,
        ...(nextToken ? { nextToken } : {}),
      },
    });
    // Typed unwrap first: a nested service rejection must surface as a failure,
    // not silently become an empty rule list.
    unwrapConsoleResponse(raw);
    const pageData = extractAlertPage<Record<string, unknown>>(raw);
    rules.push(...normalizeAlertRules(pageData.list));
    nextToken = pageData.nextToken;
    if (!nextToken) break;
    if (page === ALERT_PAGE_LIMIT - 1) truncated = true;
  }
  return { rules, truncated };
}

async function fetchLogStatus(context: FetchContext): Promise<LogStatusSummary> {
  const status = await fetchLogServiceStatus(context.client, context.request.workspaceId);
  return {
    slrAuthorized: status.slrAuthorized,
    auditServiceOpen: status.audit.openStatus,
    inferenceServiceOpen: status.inference.openStatus,
    auditSwitch: status.auditSwitch,
    inferenceSwitch: status.inferenceSwitch,
  };
}

async function fetchDelivery(context: FetchContext): Promise<DeliveryStatusSummary> {
  const workspaceId = context.request.workspaceId;
  const [cmsSlrAuthorized, status, deliverySwitch] = await Promise.all([
    getTelemetrySlrAuthorized(context.client, "Cms", workspaceId),
    getTelemetryServiceStatus(context.client, "ModelMonitor", workspaceId),
    getTelemetryGroupSwitch(context.client, "Monitor", workspaceId),
  ]);
  return {
    cmsSlrAuthorized,
    serviceOpen: status.openStatus,
    deliverySwitch,
  };
}

async function fetchQuotaPressure(
  context: FetchContext,
  models: string[],
): Promise<QuotaPressureRow[]> {
  if (models.length === 0) return [];
  const catalog = await fetchAllModelsWithQpm(context.client, {
    wantedModels: new Set(models),
    maxPages: QUOTA_CATALOG_PAGE_LIMIT,
  });
  const wanted = new Set(models);
  const targets = catalog.filter((entry) => wanted.has(entry.model) && entry.qpmInfo);
  const usage = await mapLimit(targets, context.request.concurrent, (entry) =>
    fetchMonitorData(
      context.client,
      entry.model,
      QUOTA_PERIOD_MINUTES,
      context.request.workspaceId,
    ),
  );
  return targets.map((entry, index) => {
    const qpm = entry.qpmInfo!;
    const modelDefault = qpm["model-default"];
    const userSpec = qpm["user-spec"];
    const rpmLimit =
      calculateRPM(userSpec, modelDefault?.count_limit_period) || calculateRPM(modelDefault);
    const tpmLimit =
      calculateTPM(userSpec, modelDefault?.usage_limit_period) || calculateTPM(modelDefault);
    const measured = usage[index]!;
    return {
      model: entry.model,
      rpmUsage: measured.rpm < 0 ? null : measured.rpm,
      rpmLimit: rpmLimit > 0 ? rpmLimit : null,
      tpmUsage: measured.tpm < 0 ? null : measured.tpm,
      tpmLimit: tpmLimit > 0 ? tpmLimit : null,
    };
  });
}

function auditWindow(request: SummaryRequest): { startTime: number; endTime: number } {
  const retentionMs = SUMMARY_THRESHOLDS.auditMaxHours * 3_600_000;
  return {
    startTime: Math.max(request.startTime, request.endTime - retentionMs),
    endTime: request.endTime,
  };
}

async function fetchAuditSamples(context: FetchContext, model: string): Promise<LogSampleRow[]> {
  const { request } = context;
  const window = auditWindow(request);
  const resp = await pollTelemetryData(context.client, LIST_AUDIT_LOGS_API, {
    ...filterDTO(request),
    models: [model],
    filterWorkspaceId: request.workspaceId,
    startTime: window.startTime,
    endTime: window.endTime,
    maxResults: request.sample,
    skip: 0,
    needFullContent: false,
    statusCodeTypes: ["CLIENT_ERROR", "SERVER_ERROR"],
  });
  const entries = ((resp.list as ModelLogEntry[]) ?? []).map(normalizeAuditLog);
  return entries
    .filter(
      (entry) =>
        !request.workspaceId || !entry.workspaceId || entry.workspaceId === request.workspaceId,
    )
    .map((entry) => normalizeLogSample(entry));
}

async function fetchInferenceSamples(
  context: FetchContext,
  model: string,
): Promise<LogSampleRow[]> {
  const { request } = context;
  const window = auditWindow(request);
  // The inference log API takes a single model and a single API key id, so narrow
  // keys are queried one by one instead of silently dropping --api-key-id.
  const keyIds = request.filters.apikeyIds?.length ? request.filters.apikeyIds : [undefined];
  const samples: LogSampleRow[] = [];
  for (const keyId of keyIds) {
    const resp = await pollTelemetryData(context.client, LIST_INFERENCE_LOGS_API, {
      ...(request.workspaceId
        ? { workspaceId: request.workspaceId, filterWorkspaceId: request.workspaceId }
        : {}),
      startTime: String(window.startTime),
      endTime: String(window.endTime),
      model,
      ...(keyId ? { apikeyId: keyId } : {}),
      maxResults: request.sample,
      skip: 0,
      needFullContent: false,
      statusCodeTypes: ["CLIENT_ERROR", "SERVER_ERROR"],
    });
    samples.push(
      ...((resp.list as ModelLogEntry[]) ?? []).map((entry) => normalizeLogSample(entry)),
    );
  }
  return samples;
}

async function fetchBodies(
  context: FetchContext,
  model: string,
  samples: LogSampleRow[],
): Promise<LogSampleRow[]> {
  const { request } = context;
  const window = auditWindow(request);
  const candidates = samples
    .filter((sample) => sample.requestId && sample.supportedInferenceLog !== false)
    .slice(0, request.sample);
  const bodies = await mapLimit(candidates, request.concurrent, async (sample) => {
    const resp = await pollTelemetryData(context.client, ORIGIN_LOG_API, {
      ...(request.workspaceId
        ? { workspaceId: request.workspaceId, filterWorkspaceId: request.workspaceId }
        : {}),
      modelRequestId: sample.requestId,
      startTime: String(window.startTime),
      endTime: String(window.endTime),
    });
    const origin = resp.originLog as ModelLogEntry | undefined;
    const request_ = origin?.request;
    const response = origin?.response;
    return {
      requestId: sample.requestId,
      model,
      request: request_,
      response,
      contentAvailable: request_ != null || response != null,
    } satisfies LogSampleRow;
  });
  return bodies;
}

async function fetchQuotaHistory(context: FetchContext): Promise<QuotaChangeRow[]> {
  const raw = await context.client.console(HISTORY_API, { input: { pageNo: 1, pageSize: 50 } });
  unwrapConsoleResponse(raw);
  const resp = unwrapResponse(raw as Record<string, unknown>);
  const records = (resp.records as Array<Record<string, unknown>>) ?? [];
  return records.map((record) => ({
    model: typeof record.deployedModel === "string" ? record.deployedModel : undefined,
    tokenLimit: typeof record.usageLimit === "number" ? record.usageLimit : undefined,
    gmtCreate: typeof record.gmtCreate === "string" ? record.gmtCreate : undefined,
  }));
}

async function fetchAlertCount(context: FetchContext, api: string): Promise<number> {
  const raw = await context.client.console(api, {
    reqDTO: {
      ...(context.request.workspaceId ? { workspaceId: context.request.workspaceId } : {}),
      bizSource: "bailian",
      resourceType: "model",
      maxResults: 1,
      skip: 0,
    },
  });
  unwrapConsoleResponse(raw);
  return extractAlertPage(raw).totalCount;
}

function emptyCross(notRun: string[]): CrossEvidence {
  const skip = <T>(source: string, api: string): SourceResult<T> => {
    notRun.push(source);
    return skippedSource<T>(source, api, "not_run");
  };
  return {
    alertRules: skip("S3.alertRules", LIST_RULES_API),
    alertHistories: skip("S4.alertHistories", LIST_HISTORIES_API),
    alertTemplates: skip("S4.alertTemplates", LIST_TEMPLATES_API),
    logStatus: skip("S3.logStatus", "getTelemetryServiceStatus"),
    delivery: skip("S3.delivery", "getTelemetryGroupStatus"),
    quotaPressure: skip("S3.quotaPressure", "monitor.getMonitorData"),
    quotaHistory: skip("S4.quotaHistory", HISTORY_API),
    catalog: skip("S4.catalog", "listFoundationModels"),
  };
}

function emptyPerModel(notRun: string[], model: string): PerModelEvidence {
  const skip = <T>(source: string, api: string): SourceResult<T> => {
    notRun.push(source);
    return skippedSource<T>(source, api, "not_run");
  };
  return {
    errors: skip(`S2.errors:${model}`, ERROR_CODE_API),
    daily: skip(`S2.daily:${model}`, METRICS_API),
    hourly429: skip(`S2.hourly429:${model}`, METRICS_API),
    audit: skip(`S4.audit:${model}`, LIST_AUDIT_LOGS_API),
    inference: skip(`S4.inference:${model}`, LIST_INFERENCE_LOGS_API),
    bodies: skip(`S4.bodies:${model}`, ORIGIN_LOG_API),
  };
}

export async function fetchSummaryEvidence(
  client: Client,
  request: SummaryRequest,
  hooks: FetchHooks,
): Promise<FetchOutcome> {
  const startedAt = Date.now();
  // The flow is intentionally not time-capped: it reports each step instead.
  const totalSteps = request.depth === "quick" ? 1 : request.depth === "standard" ? 4 : 5;
  const context: FetchContext = {
    client,
    request,
    hooks,
    startedAt,
    counters: { planned: 0, executed: 0, retried: 0, failed: 0 },
    notRun: [],
    step: (index, text) =>
      hooks.progress({
        "en-US": `[${index}/${totalSteps}] ${text["en-US"]}`,
        "zh-CN": `[${index}/${totalSteps}] ${text["zh-CN"]}`,
      }),
  };
  const base = filterDTO(request);

  context.step(1, {
    "en-US": "First layer: totals, per-model statistics, error mix and call trend…",
    "zh-CN": "首层取数：总量、分模型统计、错误码构成与调用趋势…",
  });

  // --- S1: first layer, always ---------------------------------------------
  const {
    overview,
    models: modelRowsResult,
    errors: globalErrors,
    trend,
  } = await parallelTasks(
    {
      overview: () =>
        runSource<ModelStatistic>(context, "S1.overview", STATISTIC_API, async () => {
          const resp = await pollTelemetryData(client, STATISTIC_API, {
            ...base,
            startTime: request.startTime,
            endTime: request.endTime,
          });
          return resp as ModelStatistic;
        }),
      models: () =>
        runSource<{ rows: ModelStatisticItem[]; workspacePinned: boolean }>(
          context,
          "S1.models",
          MODEL_STATISTIC_LIST_API,
          () => fetchModelRows(context),
          (result) => result.rows.length === 0,
        ),
      errors: () =>
        runSource<ErrorCodeRow[]>(context, "S1.errors", ERROR_CODE_API, async () =>
          normalizeErrorCodeRows(
            await pollTelemetryData(client, ERROR_CODE_API, {
              ...base,
              startTime: request.startTime,
              endTime: request.endTime,
            }),
          ),
        ),
      trend: () =>
        runSource<MonitorSeries[]>(
          context,
          "S1.trend",
          METRICS_API,
          () =>
            fetchSeries(context, {
              ...base,
              metricFilters: metricFilter(["model_call_count"]),
              startTime: request.startTime,
              endTime: request.endTime,
              step: autoStep(request.startTime, request.endTime),
            }),
          (series) => metricPoints(series, "model_call_count").length === 0,
        ),
    },
    request.concurrent,
  );

  const rows = modelRowsResult.data?.rows ?? [];
  const { drilled, skipped } = selectDrillTargets(rows, request);
  const drilledNames = drilled.map((row) => row.model!);

  const evidence: SummaryEvidence = {
    overview,
    models: {
      ...modelRowsResult,
      data: rows,
    },
    globalErrors,
    trend,
    drilled: drilledNames,
    perModel: {},
    cross: emptyCross(context.notRun),
    workspacePinned: modelRowsResult.data?.workspacePinned ?? false,
    alertRulesTruncated: false,
    skipped,
    notRun: context.notRun,
  };

  if (request.depth === "quick" || drilledNames.length === 0) {
    for (const model of drilledNames)
      evidence.perModel[model] = emptyPerModel(context.notRun, model);
    return finish(context, evidence);
  }

  // --- S2: per-model classification evidence --------------------------------
  context.step(2, {
    "en-US": `Per-model evidence for ${drilledNames.length} failing model(s): error mix and daily peak…`,
    "zh-CN": `逐模型定性证据（${drilledNames.length} 个失败模型）：错误码构成与日级峰值…`,
  });
  const coreResults = await mapLimit(drilledNames, request.concurrent, async (model) => {
    context.step(2, {
      "en-US": `Drilling ${model} (${drilledNames.indexOf(model) + 1}/${drilledNames.length})…`,
      "zh-CN": `下钻 ${model}（${drilledNames.indexOf(model) + 1}/${drilledNames.length}）…`,
    });
    return { model, core: await fetchPerModelCore(context, model) };
  });
  for (const { model, core } of coreResults) {
    evidence.perModel[model] = { ...emptyPerModel(context.notRun, model), ...core };
  }

  // --- S3: cross checks ------------------------------------------------------
  context.step(3, {
    "en-US": "Cross checks: alert coverage, log/delivery switches and rate-limit pressure…",
    "zh-CN": "交叉核对：告警覆盖、日志/投递开关与限流余量…",
  });
  const {
    alertRules: alertRulesResult,
    logStatus,
    delivery,
    quotaPressure,
  } = await parallelTasks(
    {
      alertRules: () =>
        runSource<{ rules: AlertRuleSummary[]; truncated: boolean }>(
          context,
          "S3.alertRules",
          LIST_RULES_API,
          () => fetchAlertRules(context),
          (result) => result.rules.length === 0,
        ),
      logStatus: () =>
        runSource<LogStatusSummary>(
          context,
          "S3.logStatus",
          "getTelemetryServiceStatus",
          () => fetchLogStatus(context),
          () => false,
        ),
      delivery: () =>
        runSource<DeliveryStatusSummary>(
          context,
          "S3.delivery",
          "getTelemetryGroupStatus",
          () => fetchDelivery(context),
          () => false,
        ),
      quotaPressure: () =>
        runSource<QuotaPressureRow[]>(context, "S3.quotaPressure", "monitor.getMonitorData", () =>
          fetchQuotaPressure(context, drilledNames),
        ),
    },
    request.concurrent,
  );
  evidence.cross = {
    ...evidence.cross,
    alertRules: { ...alertRulesResult, data: alertRulesResult.data?.rules },
    logStatus,
    delivery,
    quotaPressure,
  };
  evidence.alertRulesTruncated = alertRulesResult.data?.truncated ?? false;

  // --- S2b: hourly peak (depends on the daily series) -------------------------
  context.step(4, {
    "en-US": "Locating the peak hour (hourly 429 on the peak day)…",
    "zh-CN": "定位峰值时段（峰值日的小时级 429）…",
  });
  const hourlyResults = await mapLimit(drilledNames, request.concurrent, async (model) => {
    context.step(4, {
      "en-US": `Peak hour for ${model} (${drilledNames.indexOf(model) + 1}/${drilledNames.length})…`,
      "zh-CN": `峰值时段 ${model}（${drilledNames.indexOf(model) + 1}/${drilledNames.length}）…`,
    });
    return {
      model,
      hourly: await fetchPerModelHourly(context, model, evidence.perModel[model]!.daily),
    };
  });
  for (const { model, hourly } of hourlyResults) {
    evidence.perModel[model] = { ...evidence.perModel[model]!, hourly429: hourly };
  }

  if (request.depth !== "deep") {
    return finish(context, evidence);
  }

  // --- S4: sampling, bodies and extra cross checks ----------------------------
  // --sample 0 only disables log sampling; the extra deep evidence still runs.
  if (request.sample > 0) {
    context.step(5, {
      "en-US": "Sampling failure logs and fetching request bodies where the platform kept them…",
      "zh-CN": "采样失败日志，并在平台保留时回捞请求正文…",
    });
    // Log reads are the most flow-control-prone APIs; serialize them per model.
    const sampleConcurrency = 1;
    const sampleResults = await mapLimit(drilledNames, sampleConcurrency, async (model) => {
      context.step(5, {
        "en-US": `Sampling ${model} (${drilledNames.indexOf(model) + 1}/${drilledNames.length})…`,
        "zh-CN": `采样 ${model}（${drilledNames.indexOf(model) + 1}/${drilledNames.length}）…`,
      });
      const [audit, inference] = await Promise.all([
        runSource<LogSampleRow[]>(context, `S4.audit:${model}`, LIST_AUDIT_LOGS_API, () =>
          fetchAuditSamples(context, model),
        ),
        runSource<LogSampleRow[]>(context, `S4.inference:${model}`, LIST_INFERENCE_LOGS_API, () =>
          fetchInferenceSamples(context, model),
        ),
      ]);
      const samples = [...(audit.data ?? []), ...(inference.data ?? [])];
      const bodies =
        samples.length > 0
          ? await runSource<LogSampleRow[]>(
              context,
              `S4.bodies:${model}`,
              ORIGIN_LOG_API,
              () => fetchBodies(context, model, samples),
              (rows) => rows.every((row) => !row.contentAvailable),
            )
          : skippedSource<LogSampleRow[]>(`S4.bodies:${model}`, ORIGIN_LOG_API, "no_data");
      return { model, audit, inference, bodies };
    });
    for (const { model, audit, inference, bodies } of sampleResults) {
      evidence.perModel[model] = { ...evidence.perModel[model]!, audit, inference, bodies };
    }
  }

  context.step(5, {
    "en-US": "Extra evidence: quota change history, alert history/templates and model catalog…",
    "zh-CN": "补充证据：配额变更史、告警历史/模板与模型目录…",
  });
  const { quotaHistory, alertHistories, alertTemplates, catalog } = await parallelTasks(
    {
      quotaHistory: () =>
        runSource<QuotaChangeRow[]>(context, "S4.quotaHistory", HISTORY_API, () =>
          fetchQuotaHistory(context),
        ),
      alertHistories: () =>
        runSource<number>(
          context,
          "S4.alertHistories",
          LIST_HISTORIES_API,
          () => fetchAlertCount(context, LIST_HISTORIES_API),
          () => false,
        ),
      alertTemplates: () =>
        runSource<number>(
          context,
          "S4.alertTemplates",
          LIST_TEMPLATES_API,
          () => fetchAlertCount(context, LIST_TEMPLATES_API),
          () => false,
        ),
      catalog: () =>
        runSource<CatalogEntry[]>(context, "S4.catalog", "listFoundationModels", () =>
          fetchAllModels(client),
        ),
    },
    request.concurrent,
  );
  evidence.cross = { ...evidence.cross, quotaHistory, alertHistories, alertTemplates, catalog };

  return finish(context, evidence);
}

function finish(context: FetchContext, evidence: SummaryEvidence): FetchOutcome {
  const elapsedMs = Date.now() - context.startedAt;
  return {
    evidence,
    timing: { elapsedMs },
    calls: { ...context.counters },
  };
}
