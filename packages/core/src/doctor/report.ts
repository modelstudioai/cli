/**
 * Report assembly: the fixed outer envelope (schemaVersion 1), the summary
 * roll-up, a bilingual text rendering and the redacted export package.
 * Tool payloads never reshape the envelope — they stay inside evidence.raw.
 */
import type { Degradation } from "../advisor/engine/types.ts";
import { collectEvidenceStrings } from "./evidence.ts";
import { labelName, isDoctorLabel } from "./label-vocab.ts";
import { describeWindow } from "./window.ts";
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

/** Aggregate finding next steps, deduplicated by command + action text. */
export function aggregateNextSteps(findings: readonly Finding[]): NextStep[] {
  const seen = new Set<string>();
  const steps: NextStep[] = [];
  for (const finding of findings) {
    for (const step of finding.nextSteps) {
      const key = `${step.command ?? ""}|${step.url ?? ""}|${step.action["en-US"]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      steps.push(step);
    }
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
    evidence: input.evidence,
    citations: input.citations,
    nextSteps: aggregateNextSteps(input.findings),
    trajectory: input.trajectory,
    summary: computeSummary(input.findings, input.synthesisDegraded),
    handoff: input.handoff,
    degradations: input.degradations,
  };
}

const STATUS_MARK: Record<FindingStatus, string> = {
  pass: "[PASS]",
  warn: "[WARN]",
  fail: "[FAIL]",
  unknown: "[UNKNOWN]",
};

/** Plain-text rendering for non-JSON output; locale selects the language. */
export function renderReport(report: DoctorReport, locale: DoctorLocale): string {
  const lines: string[] = [];
  const title = locale === "zh-CN" ? "百炼诊断报告" : "Bailian diagnosis report";
  lines.push(`${title} (${report.command}, ${report.mode})`);
  lines.push(
    locale === "zh-CN"
      ? `时间窗：${describeWindow(report.window)}`
      : `Window: ${describeWindow(report.window)}`,
  );
  lines.push(
    locale === "zh-CN"
      ? `凭证：apiKey=${report.credentials.apiKey} console=${report.credentials.console}`
      : `Credentials: apiKey=${report.credentials.apiKey} console=${report.credentials.console}`,
  );
  const summary = report.summary;
  lines.push(
    locale === "zh-CN"
      ? `总体：${STATUS_MARK[summary.overallStatus]} pass=${summary.counts.pass} warn=${summary.counts.warn} fail=${summary.counts.fail} unknown=${summary.counts.unknown}（未验证 ${summary.unverified}）`
      : `Overall: ${STATUS_MARK[summary.overallStatus]} pass=${summary.counts.pass} warn=${summary.counts.warn} fail=${summary.counts.fail} unknown=${summary.counts.unknown} (unverified ${summary.unverified})`,
  );
  lines.push("");
  for (const finding of report.findings) {
    const name = isDoctorLabel(finding.label) ? labelName(finding.label, locale) : finding.label;
    const reason = finding.reasonCode ? ` (${finding.reasonCode})` : "";
    lines.push(`${STATUS_MARK[finding.status]} ${name}${reason}`);
    lines.push(`  ${finding.conclusion[locale]}`);
    if (finding.evidenceRefs.length > 0) {
      lines.push(`  evidence: ${finding.evidenceRefs.join(", ")}`);
    }
  }
  if (report.findings.length === 0) {
    lines.push(
      locale === "zh-CN"
        ? "（本次未产生结论，见 plan 与 trajectory）"
        : "(No findings produced; see plan and trajectory.)",
    );
  }
  if (report.nextSteps.length > 0) {
    lines.push("");
    lines.push(locale === "zh-CN" ? "后续步骤：" : "Next steps:");
    for (const step of report.nextSteps) {
      const suffix = step.command ? ` → ${step.command}` : step.url ? ` → ${step.url}` : "";
      lines.push(`  - ${step.action[locale]}${suffix}`);
    }
  }
  if (report.degradations.length > 0) {
    lines.push("");
    lines.push(
      locale === "zh-CN"
        ? `降级 ${report.degradations.length} 项（结论以事实为准，详见 JSON 输出 degradations）。`
        : `${report.degradations.length} degradation(s); conclusions stay factual — see degradations in JSON output.`,
    );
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
