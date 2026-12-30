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
  renderLogDetail,
  validateHoursFlag,
  validateRequestIdLength,
} from "./shared.ts";
import { LIST_INFERENCE_LOGS_API } from "./inference-list.ts";

export const ORIGIN_LOG_API = "zeldaEasy.bailian-telemetry.model.getModelOriginLog";

export default defineTelemetryCommand({
  description: {
    "en-US": "Show a single inference log entry with full request/response content",
    "zh-CN": "查看单条推理日志详情（含完整请求/响应内容）",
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
        "en-US": "Model request ID (from `monitor log inference list`)",
        "zh-CN": "模型请求 ID（可由 monitor log inference list 获得）",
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
    "--request-id 6f6b2f1e-xxxx-xxxx-xxxx-xxxxxxxxxxxx --output json",
  ],
  notes: [
    {
      "en-US":
        "The origin content is fetched back by request ID from the inference log store, so inference log delivery must have been enabled when the call happened.",
      "zh-CN": "原始内容按请求 ID 从推理日志存储回捞，因此调用发生时须已开启推理日志投递。",
    },
    {
      "en-US":
        "When no inference log exists for the request in the time range, the command exits 0 with a null result instead of failing; requests rejected before reaching the model, or made while inference log delivery was off, have no inference log.",
      "zh-CN":
        "所选时间范围内没有该请求的推理日志时，命令正常退出并返回 null，不视为失败；在到达模型前就被拒绝的请求，或未开启推理日志投递期间的调用，不会产生推理日志。",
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

    const baseReqDTO: Record<string, unknown> = {
      ...(settings.workspaceId
        ? { workspaceId: settings.workspaceId, filterWorkspaceId: settings.workspaceId }
        : {}),
      modelRequestId: flags.requestId,
    };

    if (settings.dryRun) {
      ctx.output.result({
        apis: [LIST_INFERENCE_LOGS_API, ORIGIN_LOG_API],
        data: {
          reqDTO: { ...baseReqDTO, startTime: String(startTime), endTime: String(endTime) },
        },
        ...telemetryGatewayPreview(settings),
      });
      return;
    }

    ensureTelemetryRegionSupported(settings);
    const resp = await pollTelemetryData(ctx.client, LIST_INFERENCE_LOGS_API, {
      ...baseReqDTO,
      startTime: String(startTime),
      endTime: String(endTime),
      model: flags.model,
      maxResults: 1,
      skip: 0,
      needFullContent: false,
    });
    const entry = ((resp.list as ModelLogEntry[]) ?? [])[0];
    if (!entry) {
      // An empty answer is a normal result: a non-zero exit made agents retry
      // the same query, which cannot change the outcome.
      ctx.output.result(null, {
        text: ctx.localize({
          "en-US": `No inference log found for request ${flags.requestId} between ${formatDateTime(startTime)} and ${formatDateTime(endTime)}.`,
          "zh-CN": `所选时间范围（${formatDateTime(startTime)} 至 ${formatDateTime(endTime)}）内未查到请求 ${flags.requestId} 的推理日志。`,
        }),
      });
      return;
    }

    // The list API never returns full content; fetch it back by request ID.
    const originResp = await pollTelemetryData(ctx.client, ORIGIN_LOG_API, {
      ...baseReqDTO,
      startTime: String(startTime),
      endTime: String(endTime),
      ...(entry.taskUuid ? { taskUuid: entry.taskUuid } : {}),
    });
    const origin = originResp.originLog as ModelLogEntry | undefined;
    entry.request = entry.request ?? origin?.request;
    entry.response = entry.response ?? origin?.response;

    let text: string | undefined;
    if (format === "text") {
      const textChunks: string[] = [];

      textChunks.push(renderLogDetail(entry) + "\n");
      if (!entry.request && !entry.response) {
        textChunks.push(
          ansi(process.stdout).dim(
            "\nRequest/response content is only available when inference log delivery was enabled at call time.",
          ),
        );
      }

      text = textChunks.join("").replace(/\n$/, "");
    }
    ctx.output.result(entry, { text });
  },
});
