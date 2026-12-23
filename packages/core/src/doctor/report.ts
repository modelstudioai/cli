/**
 * Report assembly: the fixed outer envelope (schemaVersion 1), the summary
 * roll-up, a bilingual text rendering and the redacted export package.
 * Tool payloads never reshape the envelope — they stay inside evidence.raw.
 */
import type { Degradation } from "../advisor/engine/types.ts";
import { collectEvidenceStrings } from "./evidence.ts";
import { labelName, isDoctorLabel } from "./label-vocab.ts";
import { findToolManifestEntry } from "./tool-manifest.ts";
import type {
  Citation,
  CredentialState,
  DeclarationSet,
  DoctorCommandPath,
  DoctorLocale,
  DoctorReport,
  DoctorTrajectoryEvent,
  Evidence,
  ExportPackage,
  Finding,
  FindingStatus,
  HandoffInfo,
  IdentityView,
  InputMode,
  NextStep,
  Plan,
  DoctorReasonCode,
  ReportSummary,
  ResolvedWindow,
} from "./types.ts";

const STATUS_ORDER: readonly FindingStatus[] = ["fail", "warn", "unknown", "pass"];

export function computeSummary(
  findings: readonly Finding[],
  synthesisDegraded: boolean,
): ReportSummary {
  const counts: Record<FindingStatus, number> = { pass: 0, warn: 0, fail: 0, unknown: 0 };
  for (const finding of findings) counts[finding.status] += 1;
  const overallStatus =
    findings.length === 0
      ? "unknown"
      : (STATUS_ORDER.find((status) => counts[status] > 0) ?? "unknown");
  return {
    overallStatus,
    counts,
    unknown: counts.unknown,
    unverified: synthesisDegraded
      ? findings.length
      : findings.filter((finding) => finding.reasonCode === "unverified").length,
  };
}

/**
 * Aggregate finding next steps into one user-facing list: steps replaying an
 * already-successful collection sink below fresh actions, same-command steps
 * collapse to the first, and exact duplicates drop. No cap here — the JSON
 * keeps the full list; the concise text rendering shows the top few.
 */
export function aggregateNextSteps(
  findings: readonly Finding[],
  collectedCommands?: ReadonlySet<string>,
): NextStep[] {
  const all: NextStep[] = [];
  for (const finding of findings) all.push(...finding.nextSteps);
  const isReplay = (step: NextStep): boolean =>
    step.command !== undefined && (collectedCommands?.has(step.command) ?? false);
  const ordered = [...all.filter((step) => !isReplay(step)), ...all.filter(isReplay)];
  const seen = new Set<string>();
  const steps: NextStep[] = [];
  for (const step of ordered) {
    const key = step.command ?? `${step.url ?? ""}|${step.action["en-US"]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    steps.push(step);
  }
  return steps;
}

export interface ReportInput {
  command: DoctorCommandPath;
  mode: InputMode;
  question?: string;
  identity: IdentityView;
  credentials: CredentialState;
  window: ResolvedWindow;
  declarations: DeclarationSet;
  plan: Plan;
  findings: Finding[];
  /** Overall verdict across findings; concise text shows only this. */
  conclusion?: { "en-US": string; "zh-CN": string };
  evidence: Evidence[];
  citations: Citation[];
  trajectory: DoctorTrajectoryEvent[];
  degradations: Degradation[];
  /** True when findings came from the deterministic (no-LLM) fallback. */
  synthesisDegraded: boolean;
  handoff: HandoffInfo;
  generatedAt?: string;
}

export function buildReport(input: ReportInput): DoctorReport {
  // Commands whose collection succeeded: replaying them as a "next step"
  // would just echo work the diagnosis already did.
  const collectedCommands = new Set<string>();
  for (const event of input.trajectory) {
    if (event.kind === "tool_result" && event.status === "ok") {
      collectedCommands.add(findToolManifestEntry(event.tool)?.commandPath.join(" ") ?? event.tool);
    }
  }
  return {
    schemaVersion: 1,
    command: input.command,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    mode: input.mode,
    ...(input.question ? { question: input.question } : {}),
    identity: input.identity,
    credentials: input.credentials,
    window: input.window,
    declarations: input.declarations,
    plan: input.plan,
    replans: [],
    findings: input.findings,
    ...(input.conclusion ? { conclusion: input.conclusion } : {}),
    evidence: input.evidence,
    citations: input.citations,
    nextSteps: aggregateNextSteps(input.findings, collectedCommands),
    trajectory: input.trajectory,
    summary: computeSummary(input.findings, input.synthesisDegraded),
    handoff: input.handoff,
    degradations: input.degradations,
  };
}

/** Business-readable status words; protocol tags stay in the JSON document. */
const STATUS_WORD: Record<FindingStatus, { "en-US": string; "zh-CN": string }> = {
  pass: { "en-US": "ok", "zh-CN": "正常" },
  warn: { "en-US": "attention", "zh-CN": "需关注" },
  fail: { "en-US": "problem", "zh-CN": "异常" },
  unknown: { "en-US": "unconfirmed", "zh-CN": "待确认" },
};

/** Human wording for "cannot conclude" reason codes — no protocol jargon. */
const REASON_TEXT: Record<Exclude<DoctorReasonCode, null>, { "en-US": string; "zh-CN": string }> = {
  not_run: { "en-US": "not run — missing credential", "zh-CN": "未执行——缺少凭证" },
  not_applicable: { "en-US": "not applicable", "zh-CN": "不适用" },
  no_permission: { "en-US": "permission denied", "zh-CN": "无权限" },
  timeout: { "en-US": "timed out", "zh-CN": "超时" },
  no_data: { "en-US": "no data in the requested window", "zh-CN": "请求时间窗内无数据" },
  unverified: { "en-US": "collected but not verified", "zh-CN": "已采集但未验证" },
  inconclusive: { "en-US": "inconclusive", "zh-CN": "证据不足" },
};

const STAGE_NAME: Record<string, { "en-US": string; "zh-CN": string }> = {
  plan: { "en-US": "planning", "zh-CN": "规划" },
  execute: { "en-US": "execution", "zh-CN": "执行" },
  knowledge: { "en-US": "knowledge lookup", "zh-CN": "知识检索" },
  synthesize: { "en-US": "synthesis", "zh-CN": "结论合成" },
  grounding: { "en-US": "grounding", "zh-CN": "证据校验" },
};

/** Command paths actually executed, in order, deduplicated. */
function checksPerformed(trajectory: readonly DoctorTrajectoryEvent[]): string[] {
  const checks: string[] = [];
  for (const event of trajectory) {
    const name =
      event.kind === "tool_result"
        ? (findToolManifestEntry(event.tool)?.commandPath.join(" ") ?? event.tool)
        : event.kind === "knowledge"
          ? event.scope === "wiki-search"
            ? "docs wiki search"
            : event.scope === "web-search"
              ? "web search"
              : "error-code wiki"
          : undefined;
    if (name && !checks.includes(name)) checks.push(name);
  }
  return checks;
}

export interface RenderReportOptions {
  /** Show the full envelope: header, checks, status tags, references, evidence. */
  verbose?: boolean;
}

/** Concise text shows at most this many next steps; the rest stay in verbose/JSON. */
const NEXT_STEPS_TEXT_LIMIT = 3;

/**
 * Drop ordinal prefixes ("第一步——", "Step 2:", "3.") from a next-step action:
 * steps from every finding are merged into one globally numbered list, so an
 * inner ordinal would misleadingly point at a different outer item.
 */
function stripStepOrdinal(text: string): string {
  return text
    .replace(/^(?:第[一二三四五六七八九十百\d]+步|Step\s*\d+|\d+[.、)])[\s：:.\-—]*/i, "")
    .trim();
}

/** Concise text shows at most this many official reference URLs. */
const REFERENCE_URL_LIMIT = 5;

/**
 * Official help.aliyun.com URLs to show: prefer citations the findings actually
 * reference, fall back to all citations; deduplicated, capped.
 */
function officialDocUrls(report: DoctorReport): string[] {
  const citedIds = new Set(report.findings.flatMap((finding) => finding.citationRefs));
  const pool =
    citedIds.size > 0
      ? report.citations.filter((citation) => citedIds.has(citation.id))
      : report.citations;
  const urls = pool.map((citation) => citation.url).filter((url): url is string => Boolean(url));
  return [...new Set(urls)].slice(0, REFERENCE_URL_LIMIT);
}

/**
 * Plain-text rendering for non-JSON output. By default only the readable
 * conclusions and actionable next steps are shown; verbose adds the report
 * metadata, executed checks, references and evidence count. Internal ids and
 * protocol fields always stay in the JSON document; locale selects language.
 */
export function renderReport(
  report: DoctorReport,
  locale: DoctorLocale,
  options: RenderReportOptions = {},
): string {
  const verbose = options.verbose ?? false;
  const zh = locale === "zh-CN";
  const lines: string[] = [];
  if (verbose) {
    lines.push(
      `${zh ? "百炼诊断报告" : "Bailian diagnosis report"} — ${report.command} (${report.mode})`,
    );
    if (report.question) {
      lines.push(zh ? `问题：${report.question}` : `Question: ${report.question}`);
    }
    const credentialText = (state: string) =>
      state === "resolved" ? (zh ? "就绪" : "ready") : zh ? "缺失" : "missing";
    lines.push(
      zh
        ? `凭证：API Key ${credentialText(report.credentials.apiKey)} · 控制台 ${credentialText(report.credentials.console)}`
        : `Credentials: API key ${credentialText(report.credentials.apiKey)} · console ${credentialText(report.credentials.console)}`,
    );
    const summary = report.summary;
    const overall = STATUS_WORD[summary.overallStatus][locale];
    lines.push(
      zh
        ? `总体：[${overall}] ${summary.counts.fail} 异常 · ${summary.counts.warn} 需关注 · ${summary.counts.unknown} 待确认 · ${summary.counts.pass} 正常`
        : `Overall: [${overall}] ${summary.counts.fail} problem · ${summary.counts.warn} attention · ${summary.counts.unknown} unconfirmed · ${summary.counts.pass} ok`,
    );
    const checks = checksPerformed(report.trajectory);
    if (checks.length > 0) {
      lines.push(
        zh ? `已执行检查：${checks.join("、")}` : `Checks performed: ${checks.join(", ")}`,
      );
    }
    lines.push("");
  }
  if (!verbose && report.conclusion) {
    // One overall verdict for the whole diagnosis — no per-finding blocks.
    lines.push(report.conclusion[locale]);
  } else {
    for (const finding of report.findings) {
      if (verbose) {
        const name = isDoctorLabel(finding.label)
          ? labelName(finding.label, locale)
          : finding.label;
        const reason =
          finding.status === "unknown" && finding.reasonCode
            ? ` (${REASON_TEXT[finding.reasonCode][locale]})`
            : "";
        lines.push(`[${STATUS_WORD[finding.status][locale]}] ${name}${reason}`);
        lines.push(`  ${finding.conclusion[locale]}`);
      } else {
        if (lines.length > 0) lines.push("");
        lines.push(finding.conclusion[locale]);
      }
    }
  }
  if (report.findings.length === 0) {
    const empty = verbose
      ? {
          "en-US": "(No findings produced; see plan and trajectory.)",
          "zh-CN": "（本次未产生结论，见 plan 与 trajectory）",
        }
      : { "en-US": "No findings produced.", "zh-CN": "本次未产生结论。" };
    lines.push(empty[locale]);
  }
  if (report.nextSteps.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(zh ? "后续步骤：" : "Next steps:");
    const visible = verbose ? report.nextSteps : report.nextSteps.slice(0, NEXT_STEPS_TEXT_LIMIT);
    for (const [index, step] of visible.entries()) {
      const suffix = step.command ? ` → ${step.command}` : step.url ? ` → ${step.url}` : "";
      lines.push(`  ${index + 1}. ${stripStepOrdinal(step.action[locale])}${suffix}`);
    }
    const remaining = report.nextSteps.length - visible.length;
    if (remaining > 0) {
      lines.push(
        zh
          ? `  …其余 ${remaining} 条见 --verbose 或 JSON 输出`
          : `  … ${remaining} more in --verbose or JSON output`,
      );
    }
  }
  const referenceUrls = officialDocUrls(report);
  if (referenceUrls.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(zh ? "参考文档（官方）：" : "References (official docs):");
    for (const url of referenceUrls) lines.push(`  - ${url}`);
  }
  if (verbose) {
    const docSources = [
      ...new Set(
        report.citations
          .filter((citation) => citation.kind === "wiki")
          .map((citation) => citation.sourcePointer.replace(/^wiki:/, "").replace(/#L\d+$/, "")),
      ),
    ];
    if (docSources.length > 0) {
      lines.push("");
      lines.push(
        zh ? "参考文档（bailian-docs-llm-wiki）：" : "References (bailian-docs-llm-wiki):",
      );
      for (const source of docSources) lines.push(`  - ${source}`);
    }
    if (report.degradations.length > 0) {
      lines.push("");
      lines.push(zh ? "说明：" : "Notes:");
      for (const degradation of report.degradations) {
        const stage = STAGE_NAME[degradation.stage]?.[locale] ?? degradation.stage;
        lines.push(`  - ${stage}: ${degradation.message}`);
      }
    }
    lines.push("");
    const exportHint = report.handoff.exportCommand
      ? zh
        ? ` 分享脱敏支持包：${report.handoff.exportCommand}`
        : ` Share a redacted support package: ${report.handoff.exportCommand}`
      : "";
    lines.push(
      zh
        ? `证据：共采集 ${report.evidence.length} 条记录（原始数据见 JSON 输出）。${exportHint}`
        : `Evidence: ${report.evidence.length} record(s) collected (raw data in JSON output).${exportHint}`,
    );
  }
  if (report.handoff.ticketCommand) {
    if (lines.length > 0) lines.push("");
    lines.push(
      zh
        ? "对当前回复不满意？可提交工单人工跟进（已按本轮问题预填参数，执行时会先请你确认）："
        : "Not satisfied with this answer? File a support ticket (parameters pre-filled from your question; you will be asked to confirm before submission):",
    );
    lines.push(`  ${report.handoff.ticketCommand}`);
  }
  return lines.join("\n");
}

/**
 * Redacted support package: only error codes, request ids and the summary.
 * Request/response bodies and auth headers are excluded by contract.
 */
export function buildExportPackage(report: DoctorReport, path: string): ExportPackage {
  return {
    path,
    contents: {
      version: "1",
      generatedAt: report.generatedAt,
      errorCodes: collectEvidenceStrings(report.evidence, ["code", "errorCode", "error_code"]),
      requestIds: collectEvidenceStrings(report.evidence, ["requestId", "request_id"]),
      checkSummary: report.summary,
    },
    excludes: ["request-body", "response-body", "auth-headers"],
    previewable: true,
  };
}
