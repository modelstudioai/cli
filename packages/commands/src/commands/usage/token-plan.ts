import { contract, check, promoCheck } from "../token-plan/diagnostics.ts";
import { translator } from "../token-plan/presentation.ts";
import {
  readPromoCredits,
  renderPromoCredits,
  type PromoCredits,
} from "../token-plan/promo-credits.ts";
import { BailianError, defineCommand, unwrapConsoleResponse } from "bailian-cli-core";
import { renderQuotaBox, readNumber, type QuotaSection } from "./quota-box.ts";

export const TOKEN_PLAN_USAGE_API = "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage";

/** Quota window fields look like per5HourPercentage / per1WeekResetTime / per1MonthPercentage. */
const WINDOW_FIELD_PATTERN = /^per(\d+)(Hour|Day|Week|Month)(Percentage|ResetTime)$/;

/** Keep the legacy monthly placeholder for an entirely empty response. */
const DEFAULT_WINDOW_KEY = "per1Month";

const UNIT_HOURS: Record<string, number> = { Hour: 1, Day: 24, Week: 24 * 7, Month: 24 * 30 };

interface TokenPlanWindow {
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
export function readWindows(response: Record<string, unknown>): TokenPlanWindow[] {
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

function renderView(
  windows: TokenPlanWindow[],
  generatedAt: number,
  promo: PromoCredits,
  translate: ReturnType<typeof translator>,
): string {
  const visibleWindows =
    windows.length > 0 || promo.promoStatus !== "not_reported"
      ? windows
      : [{ key: DEFAULT_WINDOW_KEY, count: 1, unit: "Month" }];
  return (
    renderQuotaBox("Token Plan Usage", visibleWindows.map(toSection), generatedAt) +
    "\n" +
    renderPromoCredits(promo, translate)
  );
}

export default defineCommand({
  description: {
    "en-US": "Show personal Token Plan quota usage and promotional Credits",
    "zh-CN": "查看个人版 Token Plan 套餐用量和赠送额度",
  },
  auth: "console",
  usageArgs: "[flags]",
  exampleArgs: ["", "--output json"],
  notes: [
    {
      "en-US":
        "Quota windows use ratios. Promotional balances use Credits. When promoStatus is reported, promoRemainingCredits is the balance. Missing data does not mean zero.",
      "zh-CN":
        "周期用量为比例，赠送额度按 Credits 计。promoStatus 为 reported 时读取 promoRemainingCredits。未返回的额度不能按零处理。",
    },
  ],
  async run(ctx) {
    const { settings } = ctx;
    const format = settings.output;

    if (settings.dryRun) {
      ctx.output.result({ api: TOKEN_PLAN_USAGE_API, data: {} });
      return;
    }

    const result = await ctx.client.console(TOKEN_PLAN_USAGE_API, {}, { readOnly: true });
    const data = unwrapConsoleResponse(result);
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new BailianError("Invalid Token Plan response. / 套餐响应无效。");
    const payload = data as Record<string, unknown>;
    const windows = readWindows(payload);
    const promo = readPromoCredits(payload);

    const usage = toJson(windows);
    const partial =
      !usage.hasQuotaData ||
      windows.some((row) => row.resetTime === undefined || row.percentage === undefined);
    const meta = contract(
      "personal",
      "self",
      settings.consoleRegion ??
        (settings.consoleSite === "international" ? "ap-southeast-1" : "cn-beijing"),
      [
        check(
          TOKEN_PLAN_USAGE_API,
          usage.hasQuotaData ? "ok" : "no_data",
          usage.hasQuotaData ? "REPORTED" : "NO_DATA",
          { windows: windows.length },
          partial ? "Check status / 查看 status" : "",
        ),
        promoCheck(promo, ctx.localize),
      ],
      partial,
    );
    ctx.output.result(
      { ...usage, ...promo, ...meta, usageUnit: "ratio", source: TOKEN_PLAN_USAGE_API },
      format === "text"
        ? { text: renderView(windows, Date.now(), promo, translator(ctx)) }
        : undefined,
    );
  },
});
