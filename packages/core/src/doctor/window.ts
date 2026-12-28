/**
 * Diagnostic time-window resolution. Mirrors the telemetry time-flag semantics
 * (ms epoch digits or anything `Date.parse` accepts; end defaults to now) but
 * stays in core with an injectable clock so it is pure and testable.
 */
import { UsageError } from "../errors/base.ts";
import type { ResolvedWindow } from "./types.ts";

export interface WindowFlags {
  days?: number;
  startTime?: string;
  endTime?: string;
}

const DAY_MS = 86_400_000;

function parseTimeValue(value: string, flagName: string): number {
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) {
    throw new UsageError(`${flagName} must be an ISO date or a millisecond timestamp.`);
  }
  return parsed;
}

export function resolveDiagnosticWindow(
  flags: WindowFlags,
  nowMs: number,
  defaultDays = 7,
): ResolvedWindow {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const explicitEnd = flags.endTime !== undefined;
  const explicitStart = flags.startTime !== undefined;
  const end = explicitEnd ? parseTimeValue(flags.endTime!, "--end-time") : nowMs;
  let start: number;
  let source: ResolvedWindow["source"];
  if (explicitStart) {
    start = parseTimeValue(flags.startTime!, "--start-time");
    source = "flag";
  } else if (flags.days !== undefined) {
    if (!Number.isFinite(flags.days) || flags.days <= 0) {
      throw new UsageError("--days must be a positive number.");
    }
    start = end - flags.days * DAY_MS;
    source = "relative-resolved";
  } else {
    start = end - defaultDays * DAY_MS;
    source = explicitEnd ? "flag" : "default";
  }
  if (start >= end) {
    throw new UsageError("--start-time must be earlier than --end-time.");
  }
  return { start, end, timezone, source };
}

/** Render the window for declarations / evidence queries (ISO, local tz noted). */
export function describeWindow(window: ResolvedWindow): string {
  return `${new Date(window.start).toISOString()} .. ${new Date(window.end).toISOString()} (${window.timezone})`;
}
