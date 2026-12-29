import { defineTelemetryCommand, telemetryGatewayPreview } from "../shared/telemetry.ts";
import { ansi } from "bailian-cli-runtime";
import { formatNumber, formatDateTime } from "../shared/format.ts";
import {
  TELEMETRY_LOG_TIME_FLAGS,
  ensureTelemetryRegionSupported,
  pollTelemetryData,
  resolveOssPayload,
  resolveTimeRange,
} from "../shared/telemetry.ts";
import { TRACE_STATUS_LABELS, type TraceEntry } from "./trace-list.ts";

const GET_TRACE_API = "zeldaEasy.bailian-telemetry.trace.getTraceWithOss";

function renderSpan(span: TraceEntry, depth: number): string {
  const textChunks: string[] = [];

  const color = ansi(process.stdout);
  const indent = "  ".repeat(depth);
  const status = TRACE_STATUS_LABELS[span.statusCode ?? "0"] ?? "-";
  const duration =
    span.callDuration != null ? `${formatNumber(span.callDuration)} ms` : (span.duration ?? "-");
  const tokens = span.totalTokens != null ? `, ${formatNumber(span.totalTokens)} tokens` : "";
  const statusText = status === "Error" ? color.red(status) : status;

  textChunks.push(
    `${indent}${span.spanName ?? "-"}  ${color.dim(`[${statusText}, ${duration}${tokens}]`)}\n`,
  );
  if (span.statusCode === "2" && span.statusMessage) {
    textChunks.push(`${indent}  ${color.red(span.statusMessage)}\n`);
  }
  for (const child of span.children ?? []) {
    textChunks.push(renderSpan(child, depth + 1) + "\n");
  }

  return textChunks.join("").replace(/\n$/, "");
}

export default defineTelemetryCommand({
  description: {
    "en-US": "Show a single call trace with its span tree",
    "zh-CN": "查看单条调用链详情（含 span 树）",
  },
  auth: "console",
  usageArgs: "--trace-id <id> [flags]",
  flags: {
    ...TELEMETRY_LOG_TIME_FLAGS,
    hours: {
      ...TELEMETRY_LOG_TIME_FLAGS.hours,
      description: {
        "en-US": "Hours to look back (default: 24)",
        "zh-CN": "向前查询的小时数（默认：24）",
      },
    },
    traceId: {
      type: "string",
      valueHint: "<id>",
      required: true,
      description: {
        "en-US": "Trace ID (from `monitor log trace list`)",
        "zh-CN": "调用链 ID（可由 monitor log trace list 获得）",
      },
    },
    resourceId: {
      type: "string",
      valueHint: "<id>",
      description: {
        "en-US": "Model name or app ID (narrows the search)",
        "zh-CN": "模型名称或应用 ID（缩小查询范围）",
      },
    },
  },
  exampleArgs: [
    "--trace-id 0a1b2c3d4e5f --hours 24",
    "--trace-id 0a1b2c3d4e5f --resource-id qwen3.6-plus",
    "--trace-id 0a1b2c3d4e5f --output json",
  ],
  notes: [
    {
      "en-US":
        "When no trace exists for the trace ID in the time range, the command exits 0 with a null result instead of failing; widen the window with --hours/--start-time if the call may be older than 24 hours.",
      "zh-CN":
        "所选时间范围内没有该链路时，命令正常退出并返回 null，不视为失败；如调用可能早于 24 小时，可用 --hours/--start-time 扩大时间范围。",
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const format = settings.output;
    const { startTime, endTime } = resolveTimeRange(flags, 1);

    const reqDTO = {
      ...(settings.workspaceId ? { workspaceId: settings.workspaceId } : {}),
      traceId: flags.traceId,
      resourceId: flags.resourceId,
      startTime,
      endTime,
    };

    if (settings.dryRun) {
      ctx.output.result({
        api: GET_TRACE_API,
        data: { reqDTO },
        ...telemetryGatewayPreview(settings),
      });
      return;
    }

    ensureTelemetryRegionSupported(settings);
    const resp = await pollTelemetryData(ctx.client, GET_TRACE_API, reqDTO);
    const trace = await resolveOssPayload<TraceEntry>(resp);
    if (!trace || !trace.traceId) {
      // An empty answer is a normal result: a non-zero exit made agents retry
      // the same query, which cannot change the outcome.
      ctx.output.result(null, {
        text: ctx.localize({
          "en-US": `No trace found for ${flags.traceId} between ${formatDateTime(startTime)} and ${formatDateTime(endTime)}.`,
          "zh-CN": `所选时间范围（${formatDateTime(startTime)} 至 ${formatDateTime(endTime)}）内未查到链路 ${flags.traceId}。`,
        }),
      });
      return;
    }

    let text: string | undefined;
    if (format === "text") {
      const textChunks: string[] = [];

      const color = ansi(process.stdout);
      textChunks.push(
        `${color.bold("Trace")} ${trace.traceId}  ${color.dim(formatDateTime(trace.startTime))}\n\n`,
      );
      textChunks.push(renderSpan(trace, 0) + "\n");

      text = textChunks.join("").replace(/\n$/, "");
    }
    ctx.output.result(trace, { text });
  },
});
