function matchCronField(field: string, value: number, min: number, max: number): boolean {
  for (const part of field.split(",")) {
    const trimmed = part.trim();
    if (trimmed === "*") return true;

    const stepParts = trimmed.split("/");
    const rangeExpr = stepParts[0] ?? "*";
    const step = stepParts[1] ? Number(stepParts[1]) : 1;
    if (!Number.isInteger(step) || step <= 0) continue;

    let start = min;
    let end = max;
    if (rangeExpr !== "*") {
      if (rangeExpr.includes("-")) {
        const [a, b] = rangeExpr.split("-").map(Number);
        if (a === undefined || b === undefined || Number.isNaN(a) || Number.isNaN(b)) continue;
        start = a;
        end = b;
      } else {
        const single = Number(rangeExpr);
        if (Number.isNaN(single)) continue;
        start = single;
        end = stepParts[1] ? max : single;
      }
    }

    if (value >= start && value <= end && (value - start) % step === 0) {
      return true;
    }
  }
  return false;
}

/** Standard 5-field cron matcher: minute hour dayOfMonth month dayOfWeek */
export function matchesCron(expr: string, date: Date): boolean {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minF, hourF, domF, monF, dowF] = fields as [string, string, string, string, string];
  return (
    matchCronField(minF, date.getMinutes(), 0, 59) &&
    matchCronField(hourF, date.getHours(), 0, 23) &&
    matchCronField(domF, date.getDate(), 1, 31) &&
    matchCronField(monF, date.getMonth() + 1, 1, 12) &&
    matchCronField(dowF, date.getDay(), 0, 6)
  );
}

/**
 * Finds the latest whole minute `m` in `[minMinuteInclusive, maxMinuteInclusive]`
 * (where `m = Math.floor(timestampMs / 60_000)`) that matches `cronExpr`.
 * Scans backwards from `maxMinuteInclusive` so typical daily crons return in <= 1440 checks (< 0.2ms).
 */
export function findLatestCronMatch(
  cronExpr: string,
  minMinuteInclusive: number,
  maxMinuteInclusive: number,
): Date | null {
  if (
    !Number.isFinite(minMinuteInclusive) ||
    !Number.isFinite(maxMinuteInclusive) ||
    maxMinuteInclusive < minMinuteInclusive
  ) {
    return null;
  }
  const high = Math.floor(maxMinuteInclusive);
  const low = Math.ceil(minMinuteInclusive);
  for (let m = high; m >= low; m -= 1) {
    const candidate = new Date(m * 60_000);
    if (matchesCron(cronExpr, candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Finds the most recent cron match strictly after `sinceMs` minute and up to `nowMs` minute,
 * bounded by `maxLookbackMinutes` (default: 7 days).
 */
export function findLatestCronMatchBetween(
  cronExpr: string,
  sinceMs: number,
  nowMs: number,
  maxLookbackMinutes = 7 * 24 * 60,
): Date | null {
  if (!Number.isFinite(sinceMs) || !Number.isFinite(nowMs) || nowMs <= sinceMs) {
    return null;
  }
  const nowMin = Math.floor(nowMs / 60_000);
  const sinceMin = Math.floor(sinceMs / 60_000);
  const minBound = Math.max(sinceMin + 1, nowMin - Math.max(1, maxLookbackMinutes));
  return findLatestCronMatch(cronExpr, minBound, nowMin);
}

export class CronScheduler {
  private timer: ReturnType<typeof setInterval> | undefined;
  private startupTimer: ReturnType<typeof setTimeout> | undefined;
  private lastFiredMinute = "";
  private inflight = false;

  start(cronExpr: string, job: () => Promise<void>, intervalMs = 30_000): void {
    this.stop();
    this.timer = setInterval(() => {
      const now = new Date();
      const minuteKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`;
      if (minuteKey === this.lastFiredMinute || this.inflight) return;
      if (matchesCron(cronExpr, now)) {
        this.lastFiredMinute = minuteKey;
        this.inflight = true;
        void job()
          .catch(() => undefined)
          .finally(() => {
            this.inflight = false;
          });
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  /**
   * Starts a wake-resilient periodic maintenance loop with an optional startup delay
   * (allowing network / Wi-Fi to settle on boot or wake) and non-overlapping execution guard.
   */
  startPeriodic(
    job: () => Promise<void>,
    options: { intervalMs?: number; initialDelayMs?: number } = {},
  ): void {
    this.stop();
    const intervalMs = options.intervalMs ?? 30_000;
    const runGuarded = () => {
      if (this.inflight) return;
      this.inflight = true;
      void job()
        .catch(() => undefined)
        .finally(() => {
          this.inflight = false;
        });
    };

    if (options.initialDelayMs !== undefined && options.initialDelayMs >= 0) {
      this.startupTimer = setTimeout(runGuarded, options.initialDelayMs);
      this.startupTimer.unref?.();
    }

    this.timer = setInterval(runGuarded, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = undefined;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
