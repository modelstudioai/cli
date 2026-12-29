import { formatCommand } from "bailian-cli-core";
import { defineTelemetryCommand } from "../shared/telemetry.ts";
import { LOG_NO_WAIT_FLAG, enableLogDelivery, requireAuditLogEnabled } from "./shared.ts";
import { LOG_SERVICE_TYPES } from "./status.ts";

export default defineTelemetryCommand({
  description: {
    "en-US": "Enable inference log delivery to SLS (SLR check → SLS instance → log switch)",
    "zh-CN": "开启推理日志投递到 SLS（SLR 校验 → SLS 实例初始化 → 打开日志开关）",
  },
  auth: "console",
  usageArgs: "[--no-wait] [flags]",
  flags: LOG_NO_WAIT_FLAG,
  notes: [
    {
      "en-US":
        "Steps: 1) verify the SLS service-linked role is authorized (stops with manual-authorization guidance when missing), 2) initialize the SLS store instance (async), 3) turn on inference log delivery for all models in the workspace.",
      "zh-CN":
        "开启链路：1）校验 SLS 服务关联角色已授权（未授权时停止并引导手动开通）；2）初始化 SLS 存储实例（异步）；3）为当前业务空间全部模型打开推理日志开关。",
    },
    {
      "en-US":
        "Requires the audit log to be enabled first (`monitor log audit enable`) — the console enforces the same rule.",
      "zh-CN": "需先开启审计日志（`monitor log audit enable`）——与控制台规则一致。",
    },
  ],
  exampleArgs: ["", "--no-wait", "--output json"],
  async run(ctx) {
    const enableContext = {
      client: ctx.client,
      output: ctx.output,
      settings: ctx.settings,
      commandPrefix: formatCommand(ctx.identity),
      localize: ctx.localize,
      noWait: ctx.flags.noWait,
    };

    if (!ctx.settings.dryRun) {
      await requireAuditLogEnabled(
        ctx.client,
        ctx.settings.workspaceId,
        formatCommand(ctx.identity),
      );
    }

    await enableLogDelivery(enableContext, "inference", LOG_SERVICE_TYPES.inference);
  },
});
