import {
  BailianError,
  CredentialError,
  ExitCode,
  chatPath,
  defineCommand,
  type ChatResponse,
  type Language,
  type ParsedFlags,
} from "bailian-cli-core";
import { evidenceLines } from "./report.ts";
import { readAdvice } from "./advice.ts";
import { limitations, nextSteps } from "./steps.ts";
import { heading } from "../shared/usage-display.ts";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import { USAGE_COMMON_QUERY_FLAGS, USAGE_WORKSPACE_FLAG } from "../usage/model-usage-query.ts";
import { analyzeFacts, type DailySeries } from "./facts.ts";
import { readInput } from "./input.ts";
import { periods, type Kind } from "./period.ts";
import { preparePrompt } from "./prompt.ts";
import { destination, prepareWriter } from "./report-files.ts";
import { collect } from "./query.ts";

const label = (english: string, chinese: string) => ({ "en-US": english, "zh-CN": chinese });
const text = (valueHint: string, english: string, chinese: string) => ({
  type: "string" as const,
  valueHint,
  description: label(english, chinese),
});
const common = {
  report: text(
    "<file.html|file.pdf>",
    "Save a visual report to a new file. Local Chrome or Chromium is required for PDF.",
    "保存可视化报告到新文件。PDF 需要本机安装 Chrome 或 Chromium。",
  ),
  days: text(
    "<n>",
    "Last 1–31 complete days (UTC+8, default 7), compared with the preceding period",
    "最近 1～31 个完整自然日（UTC+8，默认 7 天），与等长上期比较",
  ),
  start: text("<YYYY-MM-DD>", "First day, inclusive", "起始日，含当天"),
  end: text("<YYYY-MM-DD>", "Last day, inclusive", "结束日，含当天"),
  model: text(
    "<code,...>",
    "Filter queried models, comma-separated",
    "筛选待分析的业务模型，逗号分隔",
  ),
  ...USAGE_WORKSPACE_FLAG,
  apiKeyId: USAGE_COMMON_QUERY_FLAGS.apiKeyId,
  regionId: USAGE_COMMON_QUERY_FLAGS.regionId,
  groupBy: {
    ...text(
      "<dimension>",
      "Break down the trend by anonymized workspace or API key",
      "按匿名业务空间或 API Key 分析趋势",
    ),
    choices: ["workspace", "api-key-id"] as const,
  },
  analysisModel: text(
    "<model>",
    "Chat model for analysis (default: qwen4-max, independent of the text model)",
    "分析模型，默认 qwen4-max，独立于通用文本模型配置",
  ),
  question: text(
    "<text>",
    "Question sent to Chat. Do not include secrets.",
    "发送给模型的问题，请勿包含敏感信息",
  ),
  input: text(
    "<file|->",
    "Reuse query JSON (file or stdin) without OpenAPI reads",
    "复用查询 JSON（文件或标准输入），不再查 OpenAPI",
  ),
};
const budget = {
  type: "number",
  valueHint: "<amount>",
  description: label("Budget in the bill currency for this period", "本期预算，单位与账单币种一致"),
} as const;
type Options = ParsedFlags<typeof common> & { budget?: number };
// Render locally only. A file does not prove the original query filters.
function reportScope(
  flags: Options,
  region: string | undefined,
  billing: boolean,
  online: boolean,
  models: string[],
  zh: boolean,
) {
  if (!region)
    return zh
      ? "输入文件 · 请以原始查询的筛选范围为准"
      : "Input file · Verify scope against the original query";
  const parts = [region];
  if (billing) parts.push(zh ? "后付费账单" : "Postpaid billing");
  if (online) parts.push(zh ? "在线推理" : "Online inference");
  const split = (value: string) => [
    ...new Set(
      value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
  for (const [label, value] of [
    [zh ? "工作空间" : "Workspace", flags.workspaceId],
    ["API Key ID", flags.apiKeyId],
  ] as const) {
    if (!value) continue;
    const ids = split(value);
    const labels = ids.slice(0, 3).map((id) => (id.length >= 6 ? "…" + id.slice(-3) : "***"));
    parts.push(label + " " + labels.join(", ") + (ids.length > 3 ? " +" + (ids.length - 3) : ""));
  }
  if (flags.model) {
    const selected = split(flags.model);
    const known = selected.filter((model) => models.includes(model)).slice(0, 3);
    const extra = selected.length - known.length;
    parts.push(
      (zh ? "模型筛选 " : "Model filter ") + [...known, ...(extra ? ["+" + extra] : [])].join(", "),
    );
  }
  if (!flags.workspaceId && !flags.apiKeyId && !flags.model)
    parts.push(zh ? "全部可见范围" : "All visible data");
  return parts.join(" · ");
}

function validate(flags: Options) {
  if (
    flags.report !== undefined &&
    (!/[^/\\]\.(?:html|pdf)$/i.test(flags.report) || flags.report.includes("\0"))
  )
    return label(
      "--report requires a .html or .pdf filename.",
      "--report 需要以 .html 或 .pdf 结尾的文件名。",
    );
  const invalidFilter = validateQueryFilters(flags);
  if (invalidFilter) return invalidFilter;
  if (
    flags.input !== undefined &&
    (!flags.input.trim() ||
      [
        flags.days,
        flags.start,
        flags.end,
        flags.model,
        flags.workspaceId,
        flags.regionId,
        flags.apiKeyId,
        flags.groupBy,
      ].some((value) => value !== undefined))
  )
    return label(
      "Use --input alone without query filters.",
      "--input 需要有效路径，且不能同时指定查询条件。",
    );
  if (
    flags.days !== undefined &&
    (!/^\d+$/.test(flags.days) ||
      Number(flags.days) < 1 ||
      Number(flags.days) > 31 ||
      flags.start ||
      flags.end)
  )
    return label(
      "--days must be 1–31 and excludes --start/--end.",
      "--days 为 1～31，不能同时指定 --start 或 --end。",
    );
  if (Boolean(flags.start) !== Boolean(flags.end))
    return label("Pass --start and --end together.", "--start 和 --end 需要同时指定。");
  if (flags.start) {
    try {
      periods(flags);
    } catch {
      return label(
        "Use valid --start and --end dates spanning 1–31 days.",
        "请检查 --start 和 --end 日期，跨度须在 1～31 天内。",
      );
    }
  }
  if (flags.budget !== undefined && (!Number.isFinite(flags.budget) || flags.budget < 0))
    return label("--budget must be nonnegative.", "--budget 须为非负数。");
  if (flags.analysisModel !== undefined && !flags.analysisModel.trim())
    return label("--analysis-model cannot be empty.", "--analysis-model 不能为空。");
  if (flags.question !== undefined && (!flags.question.trim() || flags.question.length > 2000))
    return label("--question must contain 1–2000 characters.", "--question 需要 1～2000 个字符。");
}
const warning = label(
  "One Chat request will send aggregated statistics with masked labels and your question to the configured model endpoint. Inference charges may apply.",
  "将向配置的模型端点发送隐去标识的汇总统计和你的问题，调用一次 Chat，可能产生推理费用。",
);
function command(kind: Kind) {
  const billing = kind === "billing";
  const title = billing
    ? label("Billing analysis", "费用分析")
    : label("Usage analysis", "用量分析");
  const billingFlags = { ...common, budget };
  return defineCommand({
    auth: "apiKey",
    authCapability: () => "text.chat",
    requiresOpenApi: (flags) => flags.input === undefined,
    description: billing
      ? label(
          "Analyze postpaid bills with online usage using one paid Chat request",
          "结合在线用量分析后付费账单，调用一次 Chat，可能计费",
        )
      : label(
          "Analyze online model usage using one paid Chat request",
          "分析在线模型用量，调用一次 Chat，可能计费",
        ),
    flags: billing ? billingFlags : common,
    usageArgs:
      "[--days <n> | --start <date> --end <date> | --input <file|->] [--question <text>] [--analysis-model <model>] [--report <file.html|file.pdf>]",
    exampleArgs: [
      "--days 7 --dry-run",
      label(
        '--days 7 --question "What changed the most?"',
        '--days 7 --question "主要变化来自哪里？"',
      ),
      "--input - --output json",
      "--days 7 --report analysis.html",
      "--days 7 --report analysis.pdf",
    ],
    notes: [
      warning,
      label(
        "With --report, qwen4-max uses thinking. Output is a file receipt and local model alias key. Review model claims against the query.",
        "指定 --report 时 qwen4-max 开启思考，命令返回文件信息与本地模型代号对照。请根据查询数据核对模型结论。",
      ),
      label(
        "The analysis default is independent of default_text_model. JSON findings cite evidence. Suggested checks are not executed.",
        "分析默认模型独立于 default_text_model。JSON 中的分析结论会标明依据，建议的核查命令不会自动执行。",
      ),
      label(
        "Live reads require OpenAPI. --input accepts daily " +
          (billing ? "billing overview/trend" : "usage overview/models/trend") +
          " JSON or a bundle with usage, billing, previousUsage and previousBilling. Use complete model lists.",
        "实时查询需要 OpenAPI。--input 支持日粒度 " +
          (billing ? "billing overview/trend" : "usage overview/models/trend") +
          " 的 JSON，也可组合 usage、billing、previousUsage 和 previousBilling。模型列表需完整。",
      ),
    ],
    validate,
    async run(ctx) {
      const flags: Options = ctx.flags;
      const language = ctx.localize(label("en-US", "zh-CN")) as Language;
      const model = flags.analysisModel?.trim() || "qwen4-max";
      const report = flags.report ? destination(flags.report) : undefined;
      const range = periods(flags);
      const source = flags.input ? "input" : "openapi";
      const input = flags.input ? await readInput(flags.input) : undefined;
      if (ctx.settings.dryRun) {
        const preview = flags.input ? analyzeFacts(kind, input, flags.budget) : range;
        ctx.output.result({
          kind,
          source,
          period: preview.period,
          previousPeriod: preview.previousPeriod,
          model,
          ...(report ? { report } : {}),
          inferenceCalls: 0,
          plannedInferenceCalls: 1,
          ...(flags.input
            ? {}
            : {
                filters: {
                  model: flags.model,
                  workspaceId: flags.workspaceId,
                  apiKeyId: flags.apiKeyId,
                  regionId: flags.regionId,
                  groupBy: flags.groupBy,
                },
                onlineUsage: true,
                postpaidBilling: billing,
              }),
          notice: ctx.localize(warning),
        });
        return;
      }
      if (!flags.input && !ctx.openApiClient)
        throw new CredentialError(
          "missing-openapi-pair",
          ctx.localize(
            label("OpenAPI is required for live analysis.", "实时分析需要 OpenAPI 鉴权。"),
          ),
        );
      const writeReport = report ? await prepareWriter(report) : undefined;
      const live = flags.input
        ? undefined
        : await collect(
            kind,
            ctx.openApiClient!,
            flags,
            language,
            range.period,
            range.previousPeriod,
          );
      const daily: DailySeries | undefined = report ? new Map() : undefined;
      const facts = analyzeFacts(kind, live ?? input, flags.budget, daily);
      const prompt = preparePrompt(
        facts,
        flags.question,
        language,
        !flags.input,
        [flags.workspaceId, flags.apiKeyId].flatMap((value) => value?.split(",") ?? []),
      );
      const reportZh = language === "zh-CN" || /[\u4e00-\u9fff]/.test(flags.question ?? "");
      const guided = daily
        ? (await import("./guided.ts")).guidedReport(
            prompt,
            facts,
            daily,
            reportZh,
            reportScope(
              flags,
              live?.regionId,
              billing,
              Boolean(facts.usage),
              Object.values(prompt.modelAliases),
              reportZh,
            ),
          )
        : undefined;
      const thinking = Boolean(report && model === "qwen4-max");
      ctx.output.warning({ code: "ANALYSIS_INFERENCE", message: warning });
      const response = await ctx.client.requestJson<ChatResponse>({
        path: chatPath(),
        method: "POST",
        body: {
          model,
          messages: guided?.messages ?? prompt.messages,
          stream: false,
          enable_search: false,
          enable_thinking: thinking,
          ...(thinking ? { thinking_budget: 2048 } : {}),
          temperature: 0.1,
          max_tokens: report ? 4800 : 1200,
        },
      });
      const choice = response?.choices?.[0];
      const content = choice?.message?.content;
      if (
        typeof content !== "string" ||
        !content.trim() ||
        (choice?.finish_reason && choice.finish_reason !== "stop")
      ) {
        throw new BailianError(
          ctx.localize(label("Chat returned no complete analysis.", "模型未返回完整分析。")),
          ExitCode.GENERAL,
        );
      }
      const warnPartial = () =>
        ctx.output.warning({
          code: "ANALYSIS_PARTIAL",
          message: label(
            "Unverified statements were omitted. Review the supporting figures.",
            "部分解读未通过核验，已省略。请核对统计数据。",
          ),
        });
      if (report && writeReport && guided) {
        const { html, issues } = guided.render(content);
        await writeReport(html);
        if (issues.length) warnPartial();
        const aliases = Object.entries(prompt.modelAliases).map(([id, name]) => id + " = " + name);
        const receipt = [ctx.localize(title) + " · " + report.path, ...aliases].join("\n");
        ctx.output.result(
          {
            report,
            status: issues.length ? "partial" : "ok",
            issues,
            source,
            model: response.model || model,
            period: facts.period,
            modelAliases: prompt.modelAliases,
            usage: response.usage,
          },
          ctx.settings.output === "text" ? { text: receipt } : undefined,
        );
        return;
      }
      const zh = language === "zh-CN";
      const { findings, checks, omitted } = readAdvice(content, prompt);
      const steps = nextSteps(facts, checks, flags, ctx, zh);
      const notes = limitations(facts, zh, Boolean(flags.input));
      const question = flags.question ?? "";
      const pricing =
        billing &&
        /单价|涨价|调价|降价|价格|免费额度|优惠|折扣|抵扣|实付|pric(?:e|ing)|quota|discount|actual payment/i.test(
          question,
        );
      if (
        pricing &&
        !/无法|不能|不足|不确定|未提供|cannot|unknown|insufficient|unavailable/i.test(
          findings[0]?.text ?? "",
        )
      ) {
        const answer = limitations(
          facts,
          zh || /[\u4e00-\u9fff]/.test(question),
          Boolean(flags.input),
        )[0]!;
        findings.unshift({ text: answer, evidence: [], source: "scope" });
      }
      const analysis = findings.map((item) => item.text).join("\n");
      const highlights = evidenceLines(facts, zh);
      const hasEvidence = findings.some((item) => item.evidence.length);
      if (!hasEvidence)
        ctx.output.warning({
          code: "ANALYSIS_UNVERIFIED",
          message: label(
            "No cited conclusion was retained. Review the statistics and suggested checks.",
            "未保留有依据的模型结论，请查看统计与核查建议。",
          ),
        });
      else if (omitted) warnPartial();
      const result = {
        source,
        model: response.model || model,
        facts,
        highlights,
        analysis,
        status: hasEvidence && !omitted ? "ok" : "partial",
        conclusion: findings[0]?.text ?? null,
        findings,
        evidence: Object.fromEntries(
          Object.entries(prompt.evidence).map(([id, entry]) => [
            id,
            Object.fromEntries(
              Object.entries(entry).map(([key, value]) => [
                key,
                typeof value === "string" ? prompt.restore(value) : value,
              ]),
            ),
          ]),
        ),
        limitations: notes,
        nextSteps: steps,
        usage: response.usage,
      };
      const lines = [heading(ctx.localize(title), facts.period, language === "zh-CN")];
      if (facts.previousPeriod)
        lines.push(
          ctx.localize(label("Previous period", "对比区间")) +
            "  " +
            facts.previousPeriod.start +
            " ~ " +
            facts.previousPeriod.end,
        );
      lines.push(
        "",
        ...(analysis ? [zh ? "AI 解读" : "AI analysis", analysis, ""] : []),
        zh ? "数据核对" : "Supporting figures",
        ...highlights,
        "",
        ...(notes.length ? [zh ? "分析范围" : "Limitations", ...notes, ""] : []),
        ...(steps.length
          ? [
              zh ? "下一步排查" : "Next steps",
              ...steps.flatMap((step, index) => [
                String(index + 1) + ". " + step.description,
                ...(step.command ? ["   " + step.command] : []),
              ]),
              "",
            ]
          : []),
        ctx.localize(label("Analysis model", "分析模型")) +
          "  " +
          result.model +
          (response.usage?.total_tokens != null
            ? " · " + response.usage.total_tokens + " Tokens"
            : ""),
      );
      ctx.output.result(
        result,
        ctx.settings.output === "text" ? { text: lines.join("\n") } : undefined,
      );
    },
  });
}
export const usageAnalyze = command("usage");
export const billingAnalyze = command("billing");
