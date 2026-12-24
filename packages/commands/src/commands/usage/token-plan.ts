import { defineCommand, unwrapResponse } from "bailian-cli-core";
import { renderQuotaBox, readNumber, type QuotaSection } from "./quota-box.ts";

export const TOKEN_PLAN_USAGE_API = "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage";
/** Personal Token Plan subscription status / expiry (Console). */
export const TOKEN_PLAN_SUBSCRIPTION_API =
  "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription";

export interface TokenPlanSubscription {
  instanceCode?: string;
  specCode?: string;
  remainingDays?: number;
  startTime?: number;
  endTime?: number;
  autoRenewFlag?: boolean;
  status?: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Parse the personal subscription payload after Console unwrap. */
export function readTokenPlanSubscription(response: unknown): TokenPlanSubscription | undefined {
  const root = asRecord(response);
  if (!root) return undefined;
  const readTime = (value: unknown): number | undefined => {
    const numeric = typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : value;
    return typeof numeric === "number" && Number.isFinite(numeric) ? numeric : undefined;
  };
  const readDays = (value: unknown): number | undefined => {
    const numeric = typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : value;
    return typeof numeric === "number" && Number.isSafeInteger(numeric) ? numeric : undefined;
  };
  const status =
    typeof root.status === "string" && root.status.trim() ? root.status.trim() : undefined;
  const instanceCode =
    typeof root.instanceCode === "string" && root.instanceCode.trim()
      ? root.instanceCode.trim()
      : undefined;
  const specCode =
    typeof root.specCode === "string" && root.specCode.trim() ? root.specCode.trim() : undefined;
  const autoRenewFlag = typeof root.autoRenewFlag === "boolean" ? root.autoRenewFlag : undefined;
  const remainingDays = readDays(root.remainingDays);
  const startTime = readTime(root.startTime);
  const endTime = readTime(root.endTime);
  const subscription: TokenPlanSubscription = {
    ...(instanceCode ? { instanceCode } : {}),
    ...(specCode ? { specCode } : {}),
    ...(remainingDays !== undefined ? { remainingDays } : {}),
    ...(startTime !== undefined ? { startTime } : {}),
    ...(endTime !== undefined ? { endTime } : {}),
    ...(autoRenewFlag !== undefined ? { autoRenewFlag } : {}),
    ...(status ? { status } : {}),
  };
  return Object.keys(subscription).length > 0 ? subscription : undefined;
}

/** Quota window fields look like per5HourPercentage / per1WeekResetTime / per1MonthPercentage. */
const WINDOW_FIELD_PATTERN = /^per(\d+)(Hour|Day|Week|Month)(Percentage|ResetTime)$/;

/** Personal plans are metered monthly; render an empty monthly window when the API returns none. */
const DEFAULT_WINDOW_KEY = "per1Month";

const UNIT_HOURS: Record<string, number> = { Hour: 1, Day: 24, Week: 24 * 7, Month: 24 * 30 };

export interface TokenPlanWindow {
  /** Field prefix, e.g. per1Month. */
  key: string;
  count: number;
  unit: string;
  percentage?: number;
  resetTime?: number;
}

/**
 * JSON output: keeps the API's per* quota fields as-is; hasQuotaData tells whether any usage
 * ratio was read, so consumers can tell "no data" apart from a normal result.
 */
type TokenPlanUsage = Record<string, number | boolean>;

/** Discover windows from the per* fields actually present, so metering changes don't break parsing. */
export function readTokenPlanWindows(response: Record<string, unknown>): TokenPlanWindow[] {
  const windows = new Map<string, TokenPlanWindow>();
  for (const [field, value] of Object.entries(response)) {
    const match = WINDOW_FIELD_PATTERN.exec(field);
    if (!match) continue;
    const numberValue = readNumber(value);
    if (numberValue === undefined) continue;

    const [, count, unit, kind] = match;
    const key = `per${count}${unit}`;
    const window = windows.get(key) ?? { key, count: Number(count), unit };
    if (kind === "Percentage") window.percentage = numberValue;
    else window.resetTime = numberValue;
    windows.set(key, window);
  }
  return [...windows.values()].sort(
    (left, right) => left.count * UNIT_HOURS[left.unit] - right.count * UNIT_HOURS[right.unit],
  );
}

function toJson(windows: TokenPlanWindow[]): TokenPlanUsage {
  const usage: TokenPlanUsage = {};
  for (const window of windows) {
    if (window.percentage !== undefined) usage[`${window.key}Percentage`] = window.percentage;
    if (window.resetTime !== undefined) usage[`${window.key}ResetTime`] = window.resetTime;
  }
  usage.hasQuotaData = windows.some((window) => window.percentage !== undefined);
  return usage;
}

function windowName(window: Pick<TokenPlanWindow, "count" | "unit">): string {
  if (window.count === 1 && window.unit === "Month") return "monthly";
  return `${window.count}-${window.unit.toLowerCase()}`;
}

function toSection(window: TokenPlanWindow): QuotaSection {
  const name = windowName(window);
  return {
    label: `${name.charAt(0).toUpperCase()}${name.slice(1)} quota`,
    emptyMessage: `The ${name} limit may be unlimited; verify in the Bailian Token Plan console.`,
    percentage: window.percentage,
    resetTime: window.resetTime,
  };
}

function renderView(windows: TokenPlanWindow[], generatedAt: number): string {
  const visibleWindows =
    windows.length > 0 ? windows : [{ key: DEFAULT_WINDOW_KEY, count: 1, unit: "Month" }];
  return renderQuotaBox("Token Plan Usage", visibleWindows.map(toSection), generatedAt);
}

export default defineCommand({
  description: {
    "en-US": "Show Token Plan quota usage",
    "zh-CN": "查看 Token Plan 配额使用情况",
  },
  auth: "console",
  usageArgs: "[flags]",
  exampleArgs: ["", "--output json"],
  async run(ctx) {
    const { settings } = ctx;
    const format = settings.output;

    if (settings.dryRun) {
      ctx.output.result({ api: TOKEN_PLAN_USAGE_API, data: {} });
      return;
    }

    const result = await ctx.client.console(TOKEN_PLAN_USAGE_API, {}, { readOnly: true });
    const windows = readTokenPlanWindows(unwrapResponse(result as Record<string, unknown>));

    ctx.output.result(
      toJson(windows),
      format === "text" ? { text: renderView(windows, Date.now()) } : undefined,
    );
  },
});
