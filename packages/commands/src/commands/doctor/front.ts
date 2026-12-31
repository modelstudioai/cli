/**
 * `doctor ask [--message <text>] ["question"]`: the single diagnostic front door.
 * One unified input carries questions, error codes and server messages; the
 * command extracts error evidence (code / HTTP status / request id) from it.
 * Without a credential but with routable error evidence it runs the offline
 * wiki fast path (zero network); otherwise the LLM agent plans the evidence
 * collection — including the look-back window — and synthesizes the report.
 */
import {
  defineCommand,
  extractErrorCode,
  extractHttpStatus,
  extractRequestId,
  runOfflineErrorRoute,
  type DoctorRequest,
} from "bailian-cli-core";
import {
  buildOfflineErrorDeps,
  doctorApiKeyResolved,
  emitDoctorReport,
  runDoctorAgent,
} from "./shared.ts";
import {
  attachTicketSuggestion,
  DEFAULT_TICKET_CATEGORY_ID,
  startTicketPrefill,
} from "./ticket-suggest.ts";

/** Error evidence mentioned in the unified input makes the API key optional. */
function hasRoutableError(text: string): boolean {
  return extractErrorCode(text) !== undefined || extractHttpStatus(text) !== undefined;
}

export default defineCommand({
  description: {
    "en-US": "Run a Bailian diagnosis from one message: questions, error codes and server messages",
    "zh-CN": "一条消息完成百炼诊断：问题咨询、错误码与服务端报错",
  },
  auth: "apiKey",
  legacyWorkspace: true,
  optionalConsole: true,
  requiresApiKey: (flags, positionals) =>
    hasRoutableError(flags.message ?? positionals?.question ?? "") ? "optional" : true,
  defaultOutput: "json",
  defaultInteractiveOutput: "text",
  usageArgs: "[<question>] [--message <text>] [flags]",
  positionals: [{ name: "question", valueHint: "<question>", required: false }],
  flags: {
    message: {
      type: "string",
      valueHint: "<text>",
      description: {
        "en-US": "Question, error code or server message to diagnose (kept verbatim)",
        "zh-CN": "要诊断的问题、错误码或服务端消息（原样保留）",
      },
    },
  },
  exampleArgs: [
    "",
    {
      "en-US": '--message "Why are my calls failing with 429?"',
      "zh-CN": '--message "调用模型出现429怎么办"',
    },
    '--message "Throttling.RateQuota"',
    {
      "en-US": '"Does qwen4-max support prime mode?"',
      "zh-CN": '"qwen4-max支持prime模式吗？"',
    },
    '--message "InvalidApiKey" --output json',
  ],
  notes: [
    {
      "en-US":
        "When the message mentions an error code or HTTP status and no API key is configured, the command routes fully offline against the installed docs wiki (no credential, no network).",
      "zh-CN":
        "消息中提到错误码或 HTTP 状态码且未配置 API Key 时，完全离线基于已安装文档 wiki 路由（无需凭证、零网络）。",
    },
    {
      "en-US":
        "The look-back window is chosen by the agent (1-30 days, default 7); there are no time flags.",
      "zh-CN": "回溯时间窗由 agent 自行判断（1-30 天，默认 7 天），不再提供时间 flag。",
    },
    {
      "en-US": "A bare question positional is an alias for --message.",
      "zh-CN": "直接跟问题文本等价于 --message。",
    },
    {
      "en-US":
        "Every answer ends with a ready-to-run ticket command pre-filled from the question (concise summarized title, product and category set; models pick the title and category when available). Run it only if the answer is unsatisfying; submission asks for confirmation.",
      "zh-CN":
        "每条回答末尾附一条按本轮问题预填好的工单命令（标题为问题的精简概括，产品/分类已设置，可用时由模型生成标题并选择分类）。仅在对回答不满意时执行；提交前会要求确认。",
    },
  ],
  async run(ctx) {
    const text = (ctx.flags.message ?? ctx.positionals?.question ?? "").trim();
    const code = extractErrorCode(text);
    const http = extractHttpStatus(text);
    const requestId = extractRequestId(text);
    const request: DoctorRequest = {
      command: "doctor",
      evidence: {
        ...(code ? { code } : {}),
        ...(http !== undefined ? { http } : {}),
        ...(text ? { message: text } : {}),
        ...(requestId ? { requestId } : {}),
      },
      target: {},
      ...(text ? { question: text } : {}),
      deep: false,
      dryRun: ctx.settings.dryRun,
    };
    const offline = !doctorApiKeyResolved(ctx) && hasRoutableError(text);
    // Fire the ticket prefill (category + summarized title) alongside the
    // diagnosis so it adds no perceived latency; offline/dry-run runs never
    // touch the network for it.
    const prefill =
      offline || request.dryRun
        ? Promise.resolve({ categoryId: DEFAULT_TICKET_CATEGORY_ID })
        : startTicketPrefill(ctx, text);
    const report = offline
      ? runOfflineErrorRoute(request, buildOfflineErrorDeps(ctx, request))
      : await runDoctorAgent(ctx, request);
    await attachTicketSuggestion(ctx, report, request, prefill);
    emitDoctorReport(ctx, report);
  },
});
