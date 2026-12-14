import { DoctorReason, DoctorStatus, type DoctorCheckResult } from "bailian-cli-core";
import type { TelemetryServiceStatus } from "../shared/telemetry.ts";
import { formatDateTime } from "../usage/shared.ts";
import type { TokenPlanSubscription, TokenPlanWindow } from "../usage/token-plan.ts";
import type { Localize } from "./checks.ts";

type Observation = Pick<
  DoctorCheckResult,
  "status" | "reason" | "headline" | "evidence" | "structured"
>;

function windowLabel(window: TokenPlanWindow, localize: Localize): string {
  if (window.key === "per1Month")
    return localize({ "en-US": "Monthly quota", "zh-CN": "月度额度" });
  const units: Record<string, string> = { Hour: "小时", Day: "天", Week: "周", Month: "个月" };
  return localize({
    "en-US": `${window.count}-${window.unit.toLowerCase()} quota`,
    "zh-CN": `${window.count} ${units[window.unit]}额度`,
  });
}

/** Describe personal Token Plan subscription from the verified Console payload. */
export function describePersonalSubscription(
  subscription: TokenPlanSubscription | undefined,
  localize: Localize,
  nowMs = Date.now(),
): Observation {
  if (!subscription) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoData,
      headline: localize({
        "en-US": "No personal Token Plan subscription payload returned",
        "zh-CN": "未返回个人 Token Plan 订阅数据",
      }),
      evidence: [],
      structured: {},
    };
  }
  const status = subscription.status;
  const endTime = subscription.endTime;
  const remainingDays = subscription.remainingDays;
  const expiredByTime = endTime !== undefined && endTime <= nowMs;
  const expiredByDays = remainingDays !== undefined && remainingDays <= 0;
  const expired = expiredByTime || expiredByDays;
  const knownValid = status === "VALID";
  const evidence = [
    ...(status ? [localize({ "en-US": `status ${status}`, "zh-CN": `状态 ${status}` })] : []),
    ...(subscription.specCode
      ? [
          localize({
            "en-US": `spec ${subscription.specCode}`,
            "zh-CN": `规格 ${subscription.specCode}`,
          }),
        ]
      : []),
    ...(subscription.instanceCode
      ? [
          localize({
            "en-US": `instance ${subscription.instanceCode}`,
            "zh-CN": `实例 ${subscription.instanceCode}`,
          }),
        ]
      : []),
    ...(endTime !== undefined
      ? [
          localize({
            "en-US": `ends ${formatDateTime(endTime)}`,
            "zh-CN": `到期 ${formatDateTime(endTime)}`,
          }),
        ]
      : []),
    ...(remainingDays !== undefined
      ? [
          localize({
            "en-US": `remainingDays ${remainingDays}`,
            "zh-CN": `剩余天数 ${remainingDays}`,
          }),
        ]
      : []),
    ...(subscription.autoRenewFlag !== undefined
      ? [
          localize({
            "en-US": subscription.autoRenewFlag ? "auto-renew on" : "auto-renew off",
            "zh-CN": subscription.autoRenewFlag ? "自动续费已开" : "自动续费已关",
          }),
        ]
      : []),
  ];
  const structured = {
    ...(status ? { status } : {}),
    ...(subscription.specCode ? { spec_code: subscription.specCode } : {}),
    ...(subscription.instanceCode ? { instance_code: subscription.instanceCode } : {}),
    ...(subscription.startTime !== undefined ? { start_time: subscription.startTime } : {}),
    ...(endTime !== undefined ? { end_time: endTime } : {}),
    ...(remainingDays !== undefined ? { remaining_days: remainingDays } : {}),
    ...(subscription.autoRenewFlag !== undefined ? { auto_renew: subscription.autoRenewFlag } : {}),
  };
  if (!status && endTime === undefined && remainingDays === undefined) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoData,
      headline: localize({
        "en-US": "Personal subscription fields were empty",
        "zh-CN": "个人订阅字段为空",
      }),
      evidence,
      structured,
    };
  }
  if (!knownValid) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
      headline: localize({
        "en-US": status
          ? `Personal subscription status ${status} is not a verified enum`
          : "Personal subscription status missing",
        "zh-CN": status ? `个人订阅状态 ${status} 不在已核验枚举内` : "个人订阅状态缺失",
      }),
      evidence,
      structured,
    };
  }
  if (expired) {
    return {
      status: DoctorStatus.Warn,
      reason: null,
      headline: localize({
        "en-US": `Personal Token Plan ${subscription.specCode ?? "subscription"} expired`,
        "zh-CN": `个人 Token Plan ${subscription.specCode ?? "订阅"}已到期`,
      }),
      evidence,
      structured,
    };
  }
  return {
    status: DoctorStatus.Pass,
    reason: null,
    headline: localize({
      "en-US": `Personal Token Plan ${subscription.specCode ?? "subscription"} VALID${remainingDays !== undefined ? ` · ${remainingDays} day(s) left` : ""}`,
      "zh-CN": `个人 Token Plan ${subscription.specCode ?? "订阅"} VALID${remainingDays !== undefined ? ` · 剩余 ${remainingDays} 天` : ""}`,
    }),
    evidence,
    structured,
  };
}

export function describePlanUsage(windows: TokenPlanWindow[], localize: Localize): Observation {
  const measured = windows.filter(
    (window): window is TokenPlanWindow & { percentage: number } => window.percentage !== undefined,
  );
  const usageLine = (window: TokenPlanWindow & { percentage: number }) => {
    const name = windowLabel(window, localize);
    const percent = `${Math.round(window.percentage * 1000) / 10}%`;
    return localize({ "en-US": `${name}: ${percent} used`, "zh-CN": `${name}已用 ${percent}` });
  };
  const evidence = windows.map((window) => {
    const line =
      window.percentage === undefined
        ? windowLabel(window, localize)
        : usageLine({ ...window, percentage: window.percentage });
    if (window.resetTime === undefined) return line;
    const reset = formatDateTime(window.resetTime);
    return localize({
      "en-US": `${line}; resets ${reset}`,
      "zh-CN": `${line}；重置时间：${reset}`,
    });
  });
  const rawWindows: Record<string, number> = {};
  for (const window of windows) {
    if (window.percentage !== undefined) rawWindows[`${window.key}Percentage`] = window.percentage;
    if (window.resetTime !== undefined) rawWindows[`${window.key}ResetTime`] = window.resetTime;
  }
  const structured = { windows: rawWindows };
  if (!measured.length)
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoData,
      headline: localize({
        "en-US": "No usage percentage was returned for the personal plan",
        "zh-CN": "未返回个人套餐用量比例",
      }),
      evidence,
      structured,
    };
  const highest = measured.reduce((chosen, window) =>
    window.percentage > chosen.percentage ? window : chosen,
  );
  return {
    status: DoctorStatus.Pass,
    reason: null,
    headline: usageLine(highest),
    evidence,
    structured,
  };
}

export function deliverySuggestion(
  authorized: boolean,
  service: TelemetryServiceStatus,
  enabled: boolean | null,
  statusCommand: string,
  localize: Localize,
): string {
  const next = !authorized
    ? localize({ "en-US": "Authorize the service-linked role.", "zh-CN": "请先授权服务关联角色。" })
    : service.openStatus === false || service.instanceStatus === "NotExist"
      ? localize({
          "en-US": "Activate the service and provision its instance.",
          "zh-CN": "请开通服务并创建实例。",
        })
      : service.instanceStatus !== "Ready"
        ? localize({
            "en-US": "Check whether the instance is ready.",
            "zh-CN": "请核对实例是否已就绪。",
          })
        : enabled !== true
          ? localize({
              "en-US": "Enable delivery in the target workspace.",
              "zh-CN": "请在目标工作空间打开投递开关。",
            })
          : "";
  return localize({
    "en-US":
      `${next} Activation applies only to new requests; historical data is not backfilled. ${statusCommand}`.trim(),
    "zh-CN": `${next}开通只对新请求生效，不会补投历史数据。${statusCommand}`,
  });
}

/** Localize known platform states in prose; keep raw values for machine consumers. */
export function describeDelivery(
  service: TelemetryServiceStatus,
  deliverySwitch: boolean | null,
  authorized: boolean,
  localize: Localize,
) {
  const instanceLabels = {
    Ready: { "en-US": "instance ready", "zh-CN": "实例已就绪" },
    NotReady: { "en-US": "instance not ready", "zh-CN": "实例未就绪" },
    NotExist: { "en-US": "no instance", "zh-CN": "未创建实例" },
  };
  const instance = service.instanceStatus;
  const serviceText =
    service.openStatus === false
      ? localize({ "en-US": "service not activated", "zh-CN": "服务未开通" })
      : instance && Object.hasOwn(instanceLabels, instance)
        ? localize(instanceLabels[instance])
        : localize({ "en-US": "instance state unknown", "zh-CN": "实例状态未知" });
  const switchText =
    deliverySwitch === null
      ? localize({ "en-US": "delivery switch not configured", "zh-CN": "投递开关未配置" })
      : deliverySwitch
        ? localize({ "en-US": "delivery switch on", "zh-CN": "投递开关已开启" })
        : localize({ "en-US": "delivery switch off", "zh-CN": "投递开关已关闭" });
  const detail = localize({
    "en-US": `${serviceText}, ${switchText}`,
    "zh-CN": `${serviceText}，${switchText}`,
  });
  if (
    !authorized ||
    service.openStatus === false ||
    deliverySwitch !== true ||
    instance === "NotReady" ||
    instance === "NotExist"
  )
    return { detail, status: DoctorStatus.Warn, reason: null };
  if (service.openStatus !== true || instance !== "Ready")
    return { detail, status: DoctorStatus.Unknown, reason: DoctorReason.Inconclusive };
  return { detail, status: DoctorStatus.Pass, reason: null };
}
