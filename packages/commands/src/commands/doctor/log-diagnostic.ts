import { type Client, type Identity, type LocalizedText } from "bailian-cli-core";
import { getTelemetryServiceStatus, unwrapConsolePrimitive } from "../shared/telemetry.ts";
import { getLogSwitch } from "../log/shared.ts";
import {
  deliveryStep,
  deliveryStepText,
  type DeliveryStep,
  type DiagnosticServiceStatus,
} from "./delivery-step.ts";
import { doctorCommand, doctorTargetArgs } from "./formatting.ts";

export interface LogServiceStatus {
  slrAuthorized: boolean | null;
  audit: DiagnosticServiceStatus;
  inference: DiagnosticServiceStatus;
  auditSwitch: boolean | null;
  inferenceSwitch: boolean | null;
}

/** An untyped service response must not turn a truthy string into activation evidence. */
export function doctorServiceStatus(status: DiagnosticServiceStatus): DiagnosticServiceStatus {
  return {
    ...status,
    openStatus: typeof status?.openStatus === "boolean" ? status.openStatus : undefined,
  };
}

export async function fetchLogServiceStatus(
  client: Client,
  workspaceId?: string,
): Promise<LogServiceStatus> {
  const [slrRaw, audit, inference, auditSwitch, inferenceSwitch] = await Promise.all([
    client.console("zeldaEasy.bailian-telemetry.activate.getTelemetrySlrStatus", {
      reqDTO: { ...(workspaceId ? { workspaceId } : {}), slrType: "Log" },
    }),
    getTelemetryServiceStatus(client, "ModelAuditLog", workspaceId),
    getTelemetryServiceStatus(client, "ModelInferenceLog", workspaceId),
    getLogSwitch(client, "audit", workspaceId),
    getLogSwitch(client, "inference", workspaceId),
  ]);
  const value = unwrapConsolePrimitive<unknown>(slrRaw);
  return {
    slrAuthorized: typeof value === "boolean" ? value : null,
    audit: doctorServiceStatus(audit),
    inference: doctorServiceStatus(inference),
    auditSwitch,
    inferenceSwitch,
  };
}

export function logNext(status: LogServiceStatus): {
  target: "audit" | "inference";
  step: DeliveryStep;
} {
  const step = deliveryStep(status.slrAuthorized, status.audit, status.auditSwitch);
  if (step !== "ready") return { target: "audit", step };
  return {
    target: "inference",
    step: deliveryStep(status.slrAuthorized, status.inference, status.inferenceSwitch),
  };
}

export function logSuggestionText(
  status: LogServiceStatus,
  identity: Pick<Identity, "binName" | "commandInvocation">,
  context: Parameters<typeof doctorTargetArgs>[0] & { platform?: NodeJS.Platform } = {},
): LocalizedText | undefined {
  const next = logNext(status);
  if (next.step === "ready") return undefined;
  const actionable = next.step === "provision" || next.step === "enable_switch";
  const commandPath = actionable ? `monitor log ${next.target} enable` : "monitor log status";
  const command = doctorCommand(
    identity,
    commandPath,
    doctorTargetArgs(context, { console: true }),
    context.platform,
  );
  if (next.step === "activate") {
    const target = next.target === "audit" ? "audit" : "inference";
    return {
      "en-US": `Activate the ${target} log service in the Bailian console, then run \`${command}\` to verify its state.`,
      "zh-CN": `请在百炼控制台开通${target === "audit" ? "审计" : "推理"}日志服务，然后运行 \`${command}\` 查看状态。`,
    };
  }
  const commandText = actionable
    ? {
        "en-US": `Run \`${command}\` to enable ${next.target} log delivery.`,
        "zh-CN": `请运行 \`${command}\` 开启${next.target === "audit" ? "审计" : "推理"}日志投递。`,
      }
    : {
        "en-US": `Run \`${command}\` to check the current state.`,
        "zh-CN": `请运行 \`${command}\` 查看当前状态。`,
      };
  return deliveryStepText(next.step, commandText);
}
