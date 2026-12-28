/**
 * Shape compatibility layer: console payloads arrive with several spellings
 * (bare array / result / list / data wrappers, raw vs normalized metric keys).
 * Everything upstream of the rule engine consumes the normalized shapes here.
 */
import type {
  AlertRuleSummary,
  ErrorCodeRow,
  LogSampleRow,
  ModelStatisticItem,
  MonitorSeries,
  SeriesPoint,
} from "./types.ts";

/** The gateway may return a bare array or a { result } / { list } / { data } wrapper. */
export function unwrapRows<T>(payload: unknown): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    for (const key of ["list", "result", "data", "records"]) {
      const value = record[key];
      if (Array.isArray(value)) return value as T[];
    }
  }
  return [];
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function toText(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/** HTTP status arrives as a number on the live API and as a string on some paths. */
function toStatusText(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return toText(value);
}

/** Platform sends "null" / "" when no error code was recorded. */
function toErrorCode(value: unknown): string | null {
  const text = toText(value);
  if (!text || text === "null") return null;
  return text;
}

export function normalizeErrorCodeRows(payload: unknown): ErrorCodeRow[] {
  return unwrapRows<Record<string, unknown>>(payload)
    .filter(Boolean)
    .map((row) => ({
      httpStatusCode: toStatusText(row.httpStatusCode) ?? toStatusText(row.status) ?? undefined,
      errorCode: toErrorCode(row.errorCode ?? row.code),
      callCount: toNumber(row.callCount ?? row.count) ?? 0,
      callPercent: toNumber(row.callPercent ?? row.percent),
    }));
}

export function normalizeModelRows(payload: unknown): ModelStatisticItem[] {
  return unwrapRows<Record<string, unknown>>(payload)
    .filter(Boolean)
    .map((row) => ({
      workspaceId: toText(row.workspaceId),
      model: toText(row.model ?? row.modelName ?? row.name),
      apikeyId: toText(row.apikeyId ?? row.apiKeyId),
      callCount: toNumber(row.callCount ?? row.calls),
      callSuccessCount: toNumber(row.callSuccessCount),
      callFailedCount: toNumber(row.callFailedCount ?? row.failed),
      callFailedPercent: toNumber(row.callFailedPercent ?? row.failedPercent),
      call4xxErrorCount: toNumber(row.call4xxErrorCount),
      call5xxErrorCount: toNumber(row.call5xxErrorCount),
      avgCallDuration: toNumber(row.avgCallDuration),
      avgFirstTokenDuration: toNumber(row.avgFirstTokenDuration),
    }));
}

/**
 * Points of one metric, merged across label series and sorted ascending.
 * Buckets stay aligned to the query window start (not calendar boundaries).
 */
export function metricPoints(
  series: MonitorSeries[] | undefined,
  metricName: string,
): SeriesPoint[] {
  const totals = new Map<number, number>();
  for (const entry of series ?? []) {
    if (entry.metricName !== metricName) continue;
    for (const point of entry.points ?? []) {
      const timestamp = toNumber(point.timestamp);
      if (timestamp == null) continue;
      const value = toNumber(point.value) ?? 0;
      totals.set(timestamp, (totals.get(timestamp) ?? 0) + value);
    }
  }
  return [...totals.entries()]
    .map(([timestamp, value]) => ({ timestamp, value }))
    .sort((left, right) => left.timestamp - right.timestamp);
}

/** Platform series buckets are left-closed/right-open and stamped with the interval END. */
export const DAY_STEP_MS = 86_400_000;
export const HOUR_STEP_MS = 3_600_000;

function offsetDate(timestamp: number, offsetMinutes: number): Date {
  return new Date(timestamp + offsetMinutes * 60_000);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** Calendar day (YYYY-MM-DD) of a bucket in the requested timezone. */
export function calendarDay(timestamp: number, offsetMinutes: number): string {
  const shifted = offsetDate(timestamp, offsetMinutes);
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
}

/** "MM-DD HH:mm" in the requested timezone; used for peak evidence. */
export function formatOffsetTimestamp(timestamp: number, offsetMinutes: number): string {
  const shifted = offsetDate(timestamp, offsetMinutes);
  return `${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}

/** ISO-like timestamp with the requested fixed offset. */
export function formatOffsetIso(timestamp: number, offsetMinutes: number): string {
  const shifted = offsetDate(timestamp, offsetMinutes);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const absolute = Math.abs(offsetMinutes);
  const offset = `${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
  return (
    `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}` +
    `T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}${offset}`
  );
}

/** Start of the calendar day containing `timestamp`, in the requested offset. */
export function dayStartMs(timestamp: number, offsetMinutes: number): number {
  return dayWindowMs(calendarDay(timestamp, offsetMinutes), offsetMinutes).startTime;
}

/** Round up to the next calendar-day boundary (exact boundaries stay put). */
export function ceilDayMs(timestamp: number, offsetMinutes: number): number {
  const start = dayStartMs(timestamp, offsetMinutes);
  return timestamp > start ? start + DAY_STEP_MS : start;
}

/**
 * Merge adjacent buckets into calendar days. `--days` buckets align to the
 * query start (e.g. 14:30), so a calendar day can span two buckets.
 */
export function calendarDayTotals(
  points: SeriesPoint[],
  offsetMinutes: number,
  stepMs: number = DAY_STEP_MS,
): Array<{ day: string; count: number }> {
  const totals = new Map<string, number>();
  for (const point of points) {
    // Buckets carry the interval end; the failure belongs to the day it started in.
    const day = calendarDay(point.timestamp - stepMs, offsetMinutes);
    totals.set(day, (totals.get(day) ?? 0) + point.value);
  }
  return [...totals.entries()]
    .map(([day, count]) => ({ day, count }))
    .sort((left, right) => (left.day < right.day ? -1 : 1));
}

/** Peak calendar day by merged failure count; null when every bucket is zero. */
export function peakCalendarDay(
  points: SeriesPoint[],
  offsetMinutes: number,
  stepMs: number = DAY_STEP_MS,
): string | null {
  const days = calendarDayTotals(points, offsetMinutes, stepMs).filter((entry) => entry.count > 0);
  if (days.length === 0) return null;
  return days.reduce((best, entry) => (entry.count > best.count ? entry : best)).day;
}

/** Highest non-zero point; used for the relative hourly peak only. */
export function peakSeriesPoint(points: SeriesPoint[]): SeriesPoint | null {
  const nonZero = points.filter((point) => point.value > 0);
  if (nonZero.length === 0) return null;
  return nonZero.reduce((best, point) => (point.value > best.value ? point : best));
}

/** Explicit [day 00:00, next day 00:00) window in the requested timezone. */
export function dayWindowMs(
  day: string,
  offsetMinutes: number,
): { startTime: number; endTime: number } {
  const [year, month, date] = day.split("-").map((part) => Number(part));
  const startTime = Date.UTC(year!, month! - 1, date!) - offsetMinutes * 60_000;
  return { startTime, endTime: startTime + 86_400_000 };
}

export function httpStatusNumber(row: ErrorCodeRow): number | undefined {
  return toNumber(row.httpStatusCode);
}

/** Audit rows keep call metadata in originLog; inference rows are flat. */
export function normalizeLogSample(payload: unknown): LogSampleRow {
  const row = (payload ?? {}) as Record<string, unknown>;
  const origin = (row.originLog ?? {}) as Record<string, unknown>;
  const request = toText(row.request ?? row.requestBody ?? origin.request);
  const response = toText(row.response ?? row.responseBody ?? origin.response);
  const supported = row.supportedInferenceLog;
  return {
    requestId: toText(row.modelRequestId ?? row.requestId ?? row.request_id ?? origin.request_id),
    model: toText(row.model ?? origin.model),
    apiKeyId: toText(row.apikeyId ?? row.apiKey ?? row.api_key ?? origin.apikey_id),
    clientIp: toText(row.clientIp ?? row.client_ip ?? row.ip ?? origin.client_ip),
    httpStatus: toNumber(row.httpStatusCode ?? row.statusCode ?? origin.status_code),
    errorCode: toErrorCode(row.errorCode ?? row.code ?? origin.error_code) ?? undefined,
    errorMessage: toText(row.errorMessage ?? row.message ?? origin.error_message),
    startTime: toNumber(row.startTime ?? origin.start_unix_timestamp),
    request,
    response,
    contentAvailable: request != null || response != null,
    supportedInferenceLog: typeof supported === "boolean" ? supported : null,
  };
}

export function normalizeAlertRules(payload: unknown): AlertRuleSummary[] {
  return unwrapRows<Record<string, unknown>>(payload)
    .filter(Boolean)
    .map((row) => {
      const resources = row.resourceIds ?? row.models;
      return {
        ruleId: toText(row.ruleId ?? row.id),
        name: toText(row.name ?? row.ruleName),
        enabled: typeof row.enabled === "boolean" ? row.enabled : true,
        models: Array.isArray(resources)
          ? resources.filter((item): item is string => typeof item === "string")
          : [],
      };
    });
}
