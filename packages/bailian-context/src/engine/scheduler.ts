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

export class CronScheduler {
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastFiredMinute = "";

  start(cronExpr: string, job: () => Promise<void>, intervalMs = 30_000): void {
    this.stop();
    this.timer = setInterval(() => {
      const now = new Date();
      const minuteKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`;
      if (minuteKey === this.lastFiredMinute) return;
      if (matchesCron(cronExpr, now)) {
        this.lastFiredMinute = minuteKey;
        void job().catch(() => undefined);
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
