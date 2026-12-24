import { formatCommand } from "bailian-cli-core";
import { ansi, displayWidth, padEnd } from "bailian-cli-runtime";
import {
  defineTelemetryCommand,
  telemetryGatewayPreview,
  TELEMETRY_SERVICE_STATUS_API,
  ensureTelemetryRegionSupported,
  getTelemetryServiceStatus,
  unwrapConsolePrimitive,
  type TelemetryServiceStatus,
} from "../shared/telemetry.ts";
import { getLogSwitch } from "./shared.ts";

const SLR_STATUS_API = "zeldaEasy.bailian-telemetry.activate.getTelemetrySlrStatus";

export const LOG_SERVICE_TYPES = {
  audit: "ModelAuditLog",
  inference: "ModelInferenceLog",
} as const;

export interface LogServiceStatus {
  slrAuthorized: boolean | null;
  audit: TelemetryServiceStatus;
  inference: TelemetryServiceStatus;
  /** Delivery switch per kind: true = on, false = off, null = never configured. */
  auditSwitch: boolean | null;
  inferenceSwitch: boolean | null;
}

export async function fetchLogServiceStatus(
  client: Parameters<typeof getTelemetryServiceStatus>[0],
  workspaceId?: string,
): Promise<LogServiceStatus> {
  // All five lookups are independent reads; fan them out in parallel.
  const [slrRaw, audit, inference, auditSwitch, inferenceSwitch] = await Promise.all([
    client.console(SLR_STATUS_API, {
      reqDTO: { ...(workspaceId ? { workspaceId } : {}), slrType: "Log" },
    }),
    getTelemetryServiceStatus(client, LOG_SERVICE_TYPES.audit, workspaceId),
    getTelemetryServiceStatus(client, LOG_SERVICE_TYPES.inference, workspaceId),
    getLogSwitch(client, "audit", workspaceId),
    getLogSwitch(client, "inference", workspaceId),
  ]);
  const slrValue = unwrapConsolePrimitive<boolean>(slrRaw);
  const slrAuthorized = typeof slrValue === "boolean" ? slrValue : null;

  return { slrAuthorized, audit, inference, auditSwitch, inferenceSwitch };
}

function statusText(status: TelemetryServiceStatus): string {
  if (status.openStatus === undefined) return "Unknown";
  if (!status.openStatus) return "Not activated";
  return status.instanceStatus ?? "-";
}

function switchText(enabled: boolean | null): string {
  if (enabled === null) return "Never configured";
  return enabled ? "On" : "Off";
}

export default defineTelemetryCommand({
  description: {
    "en-US":
      "Show model log delivery status (SLS authorization, audit / inference service and switches)",
    "zh-CN": "查看模型日志投递状态（SLS 授权、审计 / 推理日志的服务与开关状态）",
  },
  auth: "console",
  usageArgs: "[flags]",
  exampleArgs: ["", "--output json"],
  notes: [
    {
      "en-US":
        "Both log kinds have independent switches; the inference log additionally requires the audit log to stay on.",
      "zh-CN": "审计与推理日志各有独立开关；推理日志还要求审计日志保持开启。",
    },
  ],
  async run(ctx) {
    const { settings, identity } = ctx;
    const format = settings.output;

    if (settings.dryRun) {
      ctx.output.result({
        apis: [
          SLR_STATUS_API,
          TELEMETRY_SERVICE_STATUS_API,
          "zeldaEasy.bailian-telemetry.telemetryGroup.getTelemetryGroupStatus",
        ],
        data: {
          reqDTO: {
            workspaceId: settings.workspaceId,
            slrType: "Log",
            serviceTypes: Object.values(LOG_SERVICE_TYPES),
            telemetryTypes: ["AuditLog", "InferenceLog"],
          },
        },
        ...telemetryGatewayPreview(settings),
      });
      return;
    }

    ensureTelemetryRegionSupported(settings);
    const status = await fetchLogServiceStatus(ctx.client, settings.workspaceId);

    let text: string | undefined;
    if (format === "text") {
      const textChunks: string[] = [];

      const color = ansi(process.stdout);
      const rows: [string, string][] = [
        [
          "SLS Authorization (SLR)",
          status.slrAuthorized === null
            ? "Unknown"
            : status.slrAuthorized
              ? "Authorized"
              : "Not authorized",
        ],
        ["Audit Log (service)", statusText(status.audit)],
        ["Audit Log (switch)", switchText(status.auditSwitch)],
        ["Inference Log (service)", statusText(status.inference)],
        ["Inference Log (switch)", switchText(status.inferenceSwitch)],
      ];
      const instanceUrl = status.inference.instanceInfo?.instanceUrl;
      if (instanceUrl) rows.push(["SLS Instance URL", instanceUrl]);

      const maxLabel = Math.max(...rows.map(([label]) => displayWidth(label)));
      for (const [label, value] of rows) {
        textChunks.push(`${color.bold(padEnd(label, maxLabel + 2))}${value}\n`);
      }

      const auditKnown = status.slrAuthorized !== null && status.audit.openStatus !== undefined;
      const inferenceKnown =
        status.slrAuthorized !== null && status.inference.openStatus !== undefined;
      if (auditKnown && status.auditSwitch !== true) {
        textChunks.push(
          color.dim(
            `\nRun \`${formatCommand(identity, "log audit enable")}\` to enable audit log delivery.`,
          ),
        );
      } else if (auditKnown && inferenceKnown && status.inferenceSwitch !== true) {
        textChunks.push(
          color.dim(
            `\nRun \`${formatCommand(identity, "log inference enable")}\` to enable inference log delivery.`,
          ),
        );
      }

      text = textChunks.join("").replace(/\n$/, "");
    }
    ctx.output.result(status, { text });
  },
});
