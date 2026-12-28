import {
  localizedHeadline,
  DoctorReason,
  DoctorStatus,
  type DoctorCheckResult,
  type LocalizedText,
} from "bailian-cli-core";
import type { DiagnosticServiceStatus as TelemetryServiceStatus } from "./delivery-step.ts";
import { deliveryStep, deliverySuggestionText } from "./delivery-step.ts";
import { formatDateTime } from "../usage/shared.ts";
import type { TokenPlanSubscription, TokenPlanWindow } from "./token-plan-read.ts";
import type { Localize } from "./checks.ts";

export { deliverySuggestionText } from "./delivery-step.ts";

type Observation = Pick<
  DoctorCheckResult,
  "status" | "reason" | "headline" | "headlineI18n" | "evidence" | "structured"
>;

function windowLabelText(window: TokenPlanWindow): LocalizedText {
  if (window.key === "per1Month") return { "en-US": "Monthly quota", "zh-CN": "月度额度" };
  const units: Record<string, string> = { Hour: "小时", Day: "天", Week: "周", Month: "个月" };
  return {
    "en-US": `${window.count}-${window.unit.toLowerCase()} quota`,
    "zh-CN": `${window.count} ${units[window.unit]}额度`,
  };
}

function windowLabel(window: TokenPlanWindow, localize: Localize): string {
  return localize(windowLabelText(window));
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
      ...localizedHeadline(localize, {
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
  // remainingDays is a whole-day floor: zero can still mean "expires later today".
  const expired = endTime !== undefined && endTime <= nowMs;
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
      ...localizedHeadline(localize, {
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
      ...localizedHeadline(localize, {
        "en-US": status
          ? `Personal subscription status ${status} is not a verified enum`
          : "Personal subscription status missing",
        "zh-CN": status ? `个人订阅状态 ${status} 不在已核验枚举内` : "个人订阅状态缺失",
      }),
      evidence,
      structured,
    };
  }
  if (remainingDays !== undefined && remainingDays < 0) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
      ...localizedHeadline(localize, {
        "en-US":
          "Personal subscription evidence is contradictory: VALID with negative remaining days",
        "zh-CN": "个人订阅证据矛盾：状态为 VALID，但剩余天数为负",
      }),
      evidence,
      structured,
    };
  }
  if (expired) {
    return {
      status: DoctorStatus.Warn,
      reason: null,
      ...localizedHeadline(localize, {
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
    ...localizedHeadline(localize, {
      "en-US": `Personal Token Plan ${subscription.specCode ?? "subscription"} VALID${remainingDays !== undefined ? ` · ${remainingDays} day(s) left` : ""}`,
      "zh-CN": `个人 Token Plan ${subscription.specCode ?? "订阅"} VALID${remainingDays !== undefined ? ` · 剩余 ${remainingDays} 天` : ""}`,
    }),
    evidence,
    structured,
  };
}

export function describePlanUsage(windows: TokenPlanWindow[], localize: Localize): Observation {
  const stated = windows.filter(
    (window): window is TokenPlanWindow & { percentage: number } => window.percentage !== undefined,
  );
  /**
   * A usage ratio is a fraction of its window, so only `0..1` states anything about
   * usage. A negative or above-100% figure is a payload we cannot read, and printing
   * "-50% used" as a green row would turn a server-side type error into a clean
   * answer.
   */
  const measured = stated.filter((window) => window.percentage >= 0 && window.percentage <= 1);
  const implausible = stated.filter((window) => window.percentage < 0 || window.percentage > 1);
  const usageLineText = (window: TokenPlanWindow & { percentage: number }): LocalizedText => {
    const name = windowLabelText(window);
    const percent = `${Math.round(window.percentage * 1000) / 10}%`;
    return {
      "en-US": `${typeof name === "string" ? name : name["en-US"]}: ${percent} used`,
      "zh-CN": `${typeof name === "string" ? name : name["zh-CN"]}已用 ${percent}`,
    };
  };
  const usageLine = (window: TokenPlanWindow & { percentage: number }) =>
    localize(usageLineText(window));
  const evidence = windows.map((window) => {
    const outsideRange =
      window.percentage !== undefined && (window.percentage < 0 || window.percentage > 1);
    const line =
      window.percentage === undefined
        ? windowLabel(window, localize)
        : outsideRange
          ? localize({
              "en-US": `${windowLabel(window, localize)}: ratio ${window.percentage} is not a usable percentage`,
              "zh-CN": `${windowLabel(window, localize)}：比例 ${window.percentage} 不是可用百分比`,
            })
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
  if (implausible.length) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
      ...localizedHeadline(localize, {
        "en-US": `Personal plan usage ratio could not be verified (${implausible.length} window(s) outside 0-100%)`,
        "zh-CN": `个人套餐用量比例无法核验（${implausible.length} 个窗口超出 0-100%）`,
      }),
      evidence,
      structured: { ...structured, implausible_windows: implausible.map((window) => window.key) },
    };
  }
  if (!measured.length)
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoData,
      ...localizedHeadline(localize, {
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
    ...localizedHeadline(localize, usageLineText(highest)),
    evidence,
    structured,
  };
}

export function deliverySuggestion(
  authorized: boolean | null,
  service: TelemetryServiceStatus,
  enabled: boolean | null,
  statusCommand: string,
  localize: Localize,
): string {
  return localize(deliverySuggestionText(authorized, service, enabled, statusCommand));
}

/** Localize known platform states in prose; keep raw values for machine consumers. */
export function describeDelivery(
  service: TelemetryServiceStatus,
  deliverySwitch: boolean | null,
  authorized: boolean | null,
  localize: Localize,
) {
  const instanceLabels = {
    Ready: { "en-US": "instance ready", "zh-CN": "实例已就绪" },
    NotReady: { "en-US": "instance not ready", "zh-CN": "实例未就绪" },
    NotExist: { "en-US": "no instance", "zh-CN": "未创建实例" },
  };
  const instance = service.instanceStatus;
  const serviceText: LocalizedText =
    service.openStatus === false
      ? { "en-US": "service not activated", "zh-CN": "服务未开通" }
      : instance && Object.hasOwn(instanceLabels, instance)
        ? instanceLabels[instance]
        : { "en-US": "instance state unknown", "zh-CN": "实例状态未知" };
  const switchText: LocalizedText =
    deliverySwitch === null
      ? { "en-US": "delivery switch not configured", "zh-CN": "投递开关未配置" }
      : deliverySwitch
        ? { "en-US": "delivery switch on", "zh-CN": "投递开关已开启" }
        : { "en-US": "delivery switch off", "zh-CN": "投递开关已关闭" };
  const serviceEn = typeof serviceText === "string" ? serviceText : serviceText["en-US"];
  const serviceZh = typeof serviceText === "string" ? serviceText : serviceText["zh-CN"];
  const switchEn = typeof switchText === "string" ? switchText : switchText["en-US"];
  const switchZh = typeof switchText === "string" ? switchText : switchText["zh-CN"];
  const detailText = {
    "en-US": `${serviceEn}, ${switchEn}`,
    "zh-CN": `${serviceZh}，${switchZh}`,
  };
  const detail = localize(detailText);
  const step = deliveryStep(authorized, service, deliverySwitch);
  if (step === "verify_role" || step === "verify_service" || step === "verify_instance")
    return {
      detail,
      detailI18n: detailText,
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
    };
  if (step !== "ready")
    return { detail, detailI18n: detailText, status: DoctorStatus.Warn, reason: null };
  return { detail, detailI18n: detailText, status: DoctorStatus.Pass, reason: null };
}
