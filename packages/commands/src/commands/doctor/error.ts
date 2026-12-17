/**
 * `doctor error`: offline error-code routing by default (zero credential, zero
 * network); with --ask / --model / --request-id it switches to the agent path
 * and collects live evidence. Server messages are never rewritten.
 */
import {
  UsageError,
  defineCommand,
  extractHttpStatus,
  runOfflineErrorRoute,
  type DoctorRequest,
} from "bailian-cli-core";
import {
  DOCTOR_TIME_FLAGS,
  buildOfflineErrorDeps,
  emitDoctorReport,
  runDoctorAgent,
} from "./shared.ts";

export default defineCommand({
  description: {
    "en-US": "Diagnose an API error code (offline routing by default; --ask for live evidence)",
    "zh-CN": "诊断 API 错误码（默认离线路由；--ask 采集在线证据）",
  },
  auth: "apiKey",
  optionalConsole: true,
  requiresApiKey: (flags) => Boolean(flags.ask || flags.model || flags.requestId),
  defaultOutput: "json",
  defaultInteractiveOutput: "text",
  usageArgs: "[<error-code>] [--http <status>] [flags]",
  positionals: [{ name: "code", valueHint: "<error-code>", required: false }],
  flags: {
    http: {
      type: "number",
      valueHint: "<status>",
      description: {
        "en-US": "HTTP status code to route when no error code is given",
        "zh-CN": "未提供错误码时按 HTTP 状态码路由",
      },
    },
    message: {
      type: "string",
      valueHint: "<text>",
      description: {
        "en-US": "Server error message (kept verbatim in the report)",
        "zh-CN": "服务端错误消息（原样保留在报告中）",
      },
    },
    requestId: {
      type: "string",
      valueHint: "<id>",
      description: {
        "en-US": "Failed request id; switches to live evidence collection",
        "zh-CN": "失败请求 ID；切换为在线取证",
      },
    },
    ask: {
      type: "switch",
      description: {
        "en-US": "Collect live evidence and analyze with the LLM agent",
        "zh-CN": "采集在线证据并用 LLM agent 分析",
      },
    },
    model: {
      type: "string",
      valueHint: "<model>",
      description: {
        "en-US": "Scope live evidence to a model",
        "zh-CN": "将在线取证限定到指定模型",
      },
    },
    ...DOCTOR_TIME_FLAGS,
  },
  exampleArgs: [
    "InvalidApiKey",
    "InvalidApiKey --http 401",
    "--http 429",
    '--message "调用模型出现429怎么办"',
    "Throttling.RateQuota --ask",
    "--model qwen-plus --request-id <id>",
  ],
  notes: [
    {
      "en-US":
        "Without --ask/--model/--request-id the command runs fully offline against the installed docs wiki and needs no credential.",
      "zh-CN": "不带 --ask/--model/--request-id 时完全离线，基于已安装的文档 wiki 路由，无需凭证。",
    },
    {
      "en-US":
        "An HTTP status mentioned in --message (e.g. 429) is routed automatically when no code or --http is given.",
      "zh-CN": "未提供错误码或 --http 时，--message 中提到的 HTTP 状态码（如 429）会被自动路由。",
    },
  ],
  async run(ctx) {
    const flags = ctx.flags;
    const code = ctx.positionals?.code;
    const agent = Boolean(flags.ask || flags.model || flags.requestId);
    const http = flags.http ?? extractHttpStatus(flags.message ?? "");
    if (!agent && !code && http === undefined) {
      throw new UsageError(
        ctx.localize({
          "en-US": "Provide an error code argument or --http <status>.",
          "zh-CN": "请提供错误码参数或 --http <状态码>。",
        }),
      );
    }
    const request: DoctorRequest = {
      command: "doctor.error",
      evidence: {
        ...(code ? { code } : {}),
        ...(http !== undefined ? { http } : {}),
        ...(flags.message ? { message: flags.message } : {}),
        ...(flags.requestId ? { requestId: flags.requestId } : {}),
        ...(flags.ask ? { ask: true } : {}),
      },
      target: {
        ...(flags.model ? { model: flags.model } : {}),
        ...(flags.days !== undefined ? { days: flags.days } : {}),
      },
      deep: false,
      dryRun: ctx.settings.dryRun,
    };
    const timeFlags = { days: flags.days, startTime: flags.startTime, endTime: flags.endTime };
    const report = agent
      ? await runDoctorAgent(ctx, request, timeFlags)
      : runOfflineErrorRoute(request, buildOfflineErrorDeps(ctx, request, timeFlags));
    emitDoctorReport(ctx, report);
  },
});
