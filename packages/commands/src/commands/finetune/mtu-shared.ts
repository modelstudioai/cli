import { BailianError, ExitCode, type FlagsDef } from "bailian-cli-core";

const DEFAULT_INTERVAL_SEC = 10;
const MIN_INTERVAL_SEC = 1;

/** The instance-id flag shared by all per-instance MTU commands. */
export const MTU_INSTANCE_ID_FLAGS = {
  instanceId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "MTU instance ID (the instanceId from purchase / instances list; required)",
      "zh-CN": "训练单元实例 ID（购买或实例列表返回的 instanceId；必填）",
    },
    required: true,
  },
} satisfies FlagsDef;

/** Billing-cycle flag shared by purchase / renew. */
export const MTU_BILLING_CYCLE_FLAG = {
  billingCycle: {
    type: "string",
    valueHint: "<cycle>",
    description: {
      "en-US": "Billing cycle: week | month (server default: month)",
      "zh-CN": "计费周期：week | month（服务端默认：month）",
    },
    choices: ["week", "month"] as const,
  },
} satisfies FlagsDef;

/** Poll flags shared with purchase --follow. */
export const MTU_POLL_FLAGS = {
  follow: {
    type: "switch",
    description: {
      "en-US":
        "Block and poll the instance until a terminal state (active or cancelled). Without it, the purchase response is returned as-is.",
      "zh-CN": "阻塞并轮询实例直至终态（active 或 cancelled）。不使用时原样返回购买响应。",
    },
  },
  interval: {
    type: "number",
    valueHint: "<sec>",
    description: {
      "en-US": `Seconds between polls with --follow (default: ${DEFAULT_INTERVAL_SEC}, min: ${MIN_INTERVAL_SEC}). Ignored without --follow.`,
      "zh-CN": `使用 --follow 时的轮询间隔秒数（默认：${DEFAULT_INTERVAL_SEC}，最小：${MIN_INTERVAL_SEC}）。未使用 --follow 时忽略。`,
    },
  },
  pollTimeout: {
    type: "number",
    valueHint: "<sec>",
    description: {
      "en-US":
        "With --follow, stop polling after this many seconds (default: no limit). Ignored without --follow.",
      "zh-CN": "使用 --follow 时，在指定秒数后停止轮询（默认：无限制）。未使用 --follow 时忽略。",
    },
  },
} satisfies FlagsDef;

export const MTU_DEFAULT_INTERVAL_SEC = DEFAULT_INTERVAL_SEC;
export const MTU_MIN_INTERVAL_SEC = MIN_INTERVAL_SEC;

/**
 * Terminal states of the async purchase flow: payment succeeded (active) or
 * failed (cancelled). Unknown statuses never terminate the poll — the server
 * owns the status vocabulary.
 */
export const MTU_PURCHASE_TERMINAL_STATUSES = new Set(["active", "cancelled"]);

/** Reject non-positive-integer flag values (capacity / duration / target-capacity). */
export function requirePositiveInteger(
  value: number | undefined,
  flagName: string,
): string | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value <= 0) {
    return `--${flagName} must be a positive integer. / --${flagName} 必须为正整数。`;
  }
  return undefined;
}

/** Instance not found for the given id. */
export function mtuInstanceNotFoundError(instanceId: string): BailianError {
  return new BailianError(
    `MTU instance ${instanceId} not found. / 训练单元实例 ${instanceId} 不存在。`,
    ExitCode.GENERAL,
  );
}

/** Format seconds as a compact human-readable duration, e.g. 1d2h30m10s. */
export function formatMtuDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  let display = "";
  if (days > 0) display += `${days}d`;
  if (hours > 0) display += `${hours}h`;
  if (minutes > 0) display += `${minutes}m`;
  if (rest > 0 || display === "") display += `${rest}s`;
  return display;
}

function nowStamp(): string {
  const date = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatElapsed(milliseconds: number): string {
  const totalSeconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${seconds}s`;
  return `${minutes}m ${seconds}s`;
}

/** Progress line for --follow polls, mirroring the watch command style. */
export function mtuPollProgress(
  instanceId: string,
  status: string,
): { "en-US": string; "zh-CN": string } {
  const line = `${nowStamp()}  ${instanceId}  ${status || "UNKNOWN"}`;
  return { "en-US": line, "zh-CN": line };
}

export { formatElapsed };
