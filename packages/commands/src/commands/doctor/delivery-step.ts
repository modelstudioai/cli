import type { LocalizedText } from "bailian-cli-core";
import type { TelemetryServiceStatus } from "../shared/telemetry.ts";

export type DiagnosticServiceStatus = Omit<TelemetryServiceStatus, "openStatus"> & {
  openStatus?: boolean;
};

export type DeliveryStep =
  | "verify_role"
  | "authorize"
  | "verify_service"
  | "activate"
  | "provision"
  | "verify_instance"
  | "enable_switch"
  | "ready";

export function deliveryStep(
  auth: boolean | null,
  service: DiagnosticServiceStatus,
  enabled: boolean | null,
): DeliveryStep {
  if (auth === null) return "verify_role";
  if (!auth) return "authorize";
  if (service.openStatus === undefined) return "verify_service";
  if (!service.openStatus) return "activate";
  if (service.instanceStatus === "NotExist") return "provision";
  if (service.instanceStatus !== "Ready") return "verify_instance";
  return enabled === true ? "ready" : "enable_switch";
}

export function deliveryStepText(step: DeliveryStep, statusCommand: LocalizedText): LocalizedText {
  const texts: Record<Exclude<DeliveryStep, "ready">, LocalizedText> = {
    verify_role: {
      "en-US": "Confirm the service-linked role authorization state first.",
      "zh-CN": "请先核实服务关联角色的授权状态。",
    },
    authorize: {
      "en-US": "Authorize the service-linked role.",
      "zh-CN": "请先授权服务关联角色。",
    },
    verify_service: {
      "en-US": "Confirm the service activation state first.",
      "zh-CN": "请先核实服务开通状态。",
    },
    activate: {
      "en-US": "Activate the service.",
      "zh-CN": "请先开通服务。",
    },
    provision: {
      "en-US": "Provision the service instance.",
      "zh-CN": "请先创建服务实例。",
    },
    verify_instance: {
      "en-US": "Check whether the instance is ready.",
      "zh-CN": "请核对实例是否已就绪。",
    },
    enable_switch: {
      "en-US": "Enable delivery in the target workspace.",
      "zh-CN": "请在目标工作空间打开投递开关。",
    },
  };
  const next = step === "ready" ? "" : texts[step];
  const activationNote =
    step === "activate" || step === "provision" || step === "enable_switch"
      ? {
          "en-US": " Activation applies only to new requests; historical data is not backfilled.",
          "zh-CN": "开通只对新请求生效，不会补投历史数据。",
        }
      : { "en-US": "", "zh-CN": "" };
  const commandEn = typeof statusCommand === "string" ? statusCommand : statusCommand["en-US"];
  const commandZh = typeof statusCommand === "string" ? statusCommand : statusCommand["zh-CN"];
  return {
    "en-US":
      `${typeof next === "string" ? next : next["en-US"]}${activationNote["en-US"]} ${commandEn}`.trim(),
    "zh-CN": `${typeof next === "string" ? next : next["zh-CN"]}${activationNote["zh-CN"]}${commandZh}`,
  };
}

export function deliverySuggestionText(
  auth: boolean | null,
  service: DiagnosticServiceStatus,
  enabled: boolean | null,
  statusCommand: LocalizedText,
): LocalizedText {
  return deliveryStepText(deliveryStep(auth, service, enabled), statusCommand);
}

export function deliveryEnableCommand(step: DeliveryStep, command: string): string | undefined {
  if (step !== "activate" && step !== "provision" && step !== "enable_switch") return undefined;
  return command;
}
