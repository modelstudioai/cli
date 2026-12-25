import {
  commandTargetArgs,
  formatCommandArgs,
  type CommandTargetSettings,
  type Identity,
  type LocalizedText,
} from "bailian-cli-core";
import { ansi, displayWidth, padEnd } from "bailian-cli-runtime";
import { formatDateTime } from "../shared/format.ts";
import { deliveryEnableCommand, deliveryStep, deliveryStepText } from "../shared/delivery-step.ts";
import {
  defineTelemetryCommand,
  telemetryGatewayPreview,
  TELEMETRY_SERVICE_STATUS_API,
  ensureTelemetryRegionSupported,
  getTelemetryGroupSwitch,
  getTelemetryServiceStatus,
  readSlrState,
  type TelemetryServiceStatus,
} from "../shared/telemetry.ts";

const SERVICE_TYPE = "ModelMonitor";
/** Delivery switch telemetryType; distinct from the activate serviceType above. */
const MONITOR_GROUP_TYPE = "Monitor";

function renderStatus(
  cmsSlrAuthorized: boolean | null,
  status: TelemetryServiceStatus,
  deliverySwitch: boolean | null,
  identity: Pick<Identity, "binName" | "commandInvocation">,
  target: CommandTargetSettings,
  localize: (text: LocalizedText) => string,
): string {
  const textChunks: string[] = [];

  const color = ansi(process.stdout);

  const rows: [string, string][] = [
    [
      "CMS SLR Authorization",
      cmsSlrAuthorized === null ? "Unknown" : cmsSlrAuthorized ? "Authorized" : "Not authorized",
    ],
    [
      "Service Open",
      status.openStatus === undefined ? "Unknown" : status.openStatus ? "Yes" : "No",
    ],
    ["Instance Status", status.instanceStatus ?? "-"],
    [
      "Delivery Switch",
      deliverySwitch === null ? "Never configured" : deliverySwitch ? "On" : "Off",
    ],
  ];

  const info = status.instanceInfo;
  if (info) {
    rows.push(["Instance ID", info.instanceId]);
    if (info.instanceName) rows.push(["Instance Name", info.instanceName]);
    if (info.regionName) rows.push(["Region", info.regionName]);
    rows.push(["Instance URL", info.instanceUrl]);
    if (info.gmtCreate) rows.push(["Created At", formatDateTime(info.gmtCreate)]);
  }

  const maxLabel = Math.max(...rows.map(([label]) => displayWidth(label)));
  for (const [label, value] of rows) {
    textChunks.push(`${color.bold(padEnd(label, maxLabel + 2))}${value}\n`);
  }

  const step = deliveryStep(cmsSlrAuthorized, status, deliverySwitch);
  const enableCommand = deliveryEnableCommand(
    step,
    formatCommandArgs(
      identity,
      "monitor delivery enable",
      commandTargetArgs(target, { console: true }),
      process.platform,
    ),
  );
  if (enableCommand) {
    const commandText = {
      "en-US": `Run \`${enableCommand}\` to activate monitoring delivery.`,
      "zh-CN": `请运行 \`${enableCommand}\` 开通监控数据投递。`,
    };
    textChunks.push(color.dim(`\n${localize(deliveryStepText(step, commandText))}`));
  }

  return textChunks.join("").replace(/\n$/, "");
}

export default defineTelemetryCommand({
  description: {
    "en-US": "Show monitoring delivery (Prometheus instance) status",
    "zh-CN": "查看监控数据投递（Prometheus 实例）状态",
  },
  auth: "console",
  usageArgs: "[flags]",
  exampleArgs: ["", "--output json"],
  async run(ctx) {
    const { settings, identity, localize } = ctx;
    const format = settings.output;

    if (settings.dryRun) {
      ctx.output.result({
        apis: [
          "zeldaEasy.bailian-telemetry.activate.getTelemetrySlrStatus",
          TELEMETRY_SERVICE_STATUS_API,
          "zeldaEasy.bailian-telemetry.telemetryGroup.getTelemetryGroupStatus",
        ],
        data: {
          reqDTO: {
            workspaceId: settings.workspaceId,
            serviceType: SERVICE_TYPE,
            telemetryType: MONITOR_GROUP_TYPE,
          },
        },
        ...telemetryGatewayPreview(settings),
      });
      return;
    }

    ensureTelemetryRegionSupported(settings);
    // All three lookups are independent reads; fan them out in parallel.
    const [cmsSlrAuthorized, status, deliverySwitch] = await Promise.all([
      readSlrState(ctx.client, "Cms", settings.workspaceId),
      getTelemetryServiceStatus(ctx.client, SERVICE_TYPE, settings.workspaceId),
      getTelemetryGroupSwitch(ctx.client, MONITOR_GROUP_TYPE, settings.workspaceId),
    ]);

    let text: string | undefined;
    if (format === "text") {
      const textChunks: string[] = [];

      textChunks.push(
        renderStatus(
          cmsSlrAuthorized,
          status,
          deliverySwitch,
          identity,
          {
            workspaceId: settings.workspaceId,
            consoleRegion: settings.consoleRegion,
            consoleSite: settings.consoleSite,
            consoleSwitchAgent: settings.consoleSwitchAgent,
            configName: settings.configName,
          },
          localize,
        ) + "\n",
      );

      text = textChunks.join("").replace(/\n$/, "");
    }
    ctx.output.result({ cmsSlrAuthorized, deliverySwitch, ...status }, { text });
  },
});
