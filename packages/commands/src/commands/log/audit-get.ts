import { ansi } from "bailian-cli-runtime";
import { formatDateTime } from "../shared/format.ts";
import {
  defineTelemetryCommand,
  telemetryGatewayPreview,
  TELEMETRY_LOG_TIME_FLAGS,
  ensureTelemetryRegionSupported,
  pollTelemetryData,
  resolveTimeRange,
} from "../shared/telemetry.ts";
import {
  type ModelLogEntry,
  normalizeAuditLog,
  assertAuditWorkspace,
  renderLogDetail,
  validateHoursFlag,
  validateRequestIdLength,
} from "./shared.ts";
import { LIST_AUDIT_LOGS_API } from "./audit-list.ts";

export default defineTelemetryCommand({
  description: {
    "en-US": "Show a single audit log entry with its raw origin record",
    "zh-CN": "查看单条审计日志详情（含原始审计记录）",
  },
  auth: "console",
  usageArgs: "--request-id <id> [flags]",
  flags: {
    ...TELEMETRY_LOG_TIME_FLAGS,
    hours: {
      ...TELEMETRY_LOG_TIME_FLAGS.hours,
      description: {
        "en-US": "Hours to look back (default window: 15 days)",
        "zh-CN": "向前查询的小时数（默认窗口：15 天）",
      },
    },
    requestId: {
      type: "string",
      valueHint: "<id>",
      required: true,
      description: {
        "en-US": "Model request ID (from `monitor log audit list`)",
        "zh-CN": "模型请求 ID（可由 monitor log audit list 获得）",
      },
    },
    model: {
      type: "string",
      valueHint: "<model>",
      description: {
        "en-US": "Model name (narrows the search)",
        "zh-CN": "模型名称（缩小查询范围）",
      },
    },
  },
  exampleArgs: [
    "--request-id 6f6b2f1e-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
    "--request-id 6f6b2f1e-xxxx-xxxx-xxxx-xxxxxxxxxxxx --hours 24",
    "--request-id 6f6b2f1e-xxxx-xxxx-xxxx-xxxxxxxxxxxx --workspace-id ws-example",
    "--request-id 6f6b2f1e-xxxx-xxxx-xxxx-xxxxxxxxxxxx --output json",
  ],
  notes: [
    {
      "en-US":
        "Audit entries carry call metadata plus the raw audit record; request/response content lives in the inference log (`monitor log inference get`).",
      "zh-CN":
        "审计详情包含调用元数据与原始审计记录；请求/响应内容在推理日志中（`monitor log inference get`）。",
    },
    {
      "en-US":
        "When no audit log exists for the request in the time range, the command exits 0 with a null result instead of failing; requests rejected before reaching the model (throttling, invalid credentials) have no audit log.",
      "zh-CN":
        "所选时间范围内没有该请求的审计日志时，命令正常退出并返回 null，不视为失败；在到达模型前就被拒绝的请求（限流、凭证无效等）不会产生审计日志。",
    },
  ],
  validate: (flags) => {
    return validateRequestIdLength(flags.requestId) ?? validateHoursFlag(flags.hours);
  },
  async run(ctx) {
    const { settings, flags } = ctx;
    const format = settings.output;
    // A single request may sit far back; default window is 15 days here.
    const { startTime, endTime } = resolveTimeRange(flags, 15);

    const reqDTO: Record<string, unknown> = {
      ...(settings.workspaceId
        ? { workspaceId: settings.workspaceId, filterWorkspaceId: settings.workspaceId }
        : {}),
      startTime,
      endTime,
      modelRequestId: flags.requestId,
      maxResults: 1,
      skip: 0,
      needFullContent: false,
    };
    if (flags.model) reqDTO.models = [flags.model];

    if (settings.dryRun) {
      ctx.output.result({
        api: LIST_AUDIT_LOGS_API,
        data: { reqDTO },
        ...telemetryGatewayPreview(settings),
      });
      return;
    }

    ensureTelemetryRegionSupported(settings);
    const resp = await pollTelemetryData(ctx.client, LIST_AUDIT_LOGS_API, reqDTO);
    const list = ((resp.list as ModelLogEntry[]) ?? []).map(normalizeAuditLog);
    assertAuditWorkspace(list, ctx);
    const entry = list[0];
    if (!entry) {
      // An empty answer is a normal result: a non-zero exit made agents retry
      // the same query, which cannot change the outcome.
      ctx.output.result(null, {
        text: ctx.localize({
          "en-US": `No audit log found for request ${flags.requestId} between ${formatDateTime(startTime)} and ${formatDateTime(endTime)}.`,
          "zh-CN": `所选时间范围（${formatDateTime(startTime)} 至 ${formatDateTime(endTime)}）内未查到请求 ${flags.requestId} 的审计日志。`,
        }),
      });
      return;
    }

    let text: string | undefined;
    if (format === "text") {
      const textChunks: string[] = [];

      textChunks.push(renderLogDetail(entry) + "\n");
      if (entry.originLog) {
        textChunks.push(
          `\n${ansi(process.stdout).bold("Origin record:")}\n${JSON.stringify(entry.originLog, null, 2)}\n`,
        );
      }

      text = textChunks.join("").replace(/\n$/, "");
    }
    ctx.output.result(entry, { text });
  },
});
