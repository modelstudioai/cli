import { buildHandoff } from "./handoff.ts";
import { defaultStop } from "./planner.ts";
import { buildReport } from "./report.ts";
import type {
  BilingualText,
  CredentialState,
  DoctorCommandPath,
  DoctorReasonCode,
  DoctorReport,
  DoctorSubcheck,
  Evidence,
  Finding,
  InputMode,
  ResolvedWindow,
} from "./types.ts";
import type { LocalizedText } from "../types/command.ts";
import { resolveDiagnosticWindow } from "./window.ts";

/**
 * Checkup findings for the shared {@link DoctorReport} envelope.
 *
 * This is pure data + pure helpers: no process I/O, no CLI coupling, no
 * command names embedded in hints. The command layer fills the fields; the
 * runtime/CLI layer renders text and JSON from the *same* structure, so the
 * JSON is authoritative for scripts/Agents and never derived from terminal
 * prose. Keep every top-level `id` stable across locales and outcomes — a
 * consumer must be able to switch on `id`, not on translated text.
 *
 * Design invariants (from the doctor plan §2):
 * - A status is a verdict; a *reason* explains a missing verdict. Never encode
 *   "couldn't run" as `pass` or as a fabricated zero.
 * - "Not run because offline-by-design" must NOT drag completion down; that is
 *   modelled with {@link DoctorReason.NotApplicable}.
 * - "Not run because a credential is missing" IS a gap and DOES lower
 *   completion; that uses {@link DoctorReason.NotRun}.
 */

/** Verdict for one check. */
export const DoctorStatus = {
  Pass: "pass",
  Warn: "warn",
  Fail: "fail",
  /** No verdict was produced; read {@link DoctorCheckResult.reason} for why. */
  Unknown: "unknown",
} as const;
export type DoctorStatus = (typeof DoctorStatus)[keyof typeof DoctorStatus];

/** Why a check has no verdict, or why it is out of scope. */
export const DoctorReason = {
  /** In scope, but skipped because a required credential/target is absent. Counts as a gap. */
  NotRun: "not_run",
  /** Out of scope for this invocation (e.g. an offline command's server-side verify). Does NOT count as a gap. */
  NotApplicable: "not_applicable",
  /** In scope, queried, but the platform denied access. Counts as attempted-but-inconclusive. */
  NoPermission: "no_permission",
  /** In scope, queried, but timed out. */
  Timeout: "timeout",
  /** In scope, queried successfully, but there was no data. Never a fabricated zero. */
  NoData: "no_data",
  /** In scope, queried, but the result cannot be interpreted with current knowledge. */
  Inconclusive: "inconclusive",
  /** Collected but not verified. */
  Unverified: "unverified",
} as const;
export type DoctorReason = (typeof DoctorReason)[keyof typeof DoctorReason];

/**
 * How much of the *intended* diagnosis actually produced verdicts. Orthogonal to
 * health: a report can be `complete` yet full of warnings, or `none` (nothing
 * judgeable) even though the command exited 0.
 */
export const DoctorCompletion = {
  /** Every in-scope check produced a verdict. */
  Complete: "complete",
  /** Some in-scope checks produced verdicts, others did not. */
  Partial: "partial",
  /** No in-scope check produced a verdict (e.g. no usable credentials). */
  None: "none",
} as const;
export type DoctorCompletion = (typeof DoctorCompletion)[keyof typeof DoctorCompletion];

/**
 * Fixed grouping used by the terminal renderer so checks read as logical blocks
 * (like `codex doctor`). Machine consumers can ignore it; ids stay flat.
 */
export const DoctorSection = {
  Install: "install",
  Environment: "environment",
  Credentials: "credentials",
  Access: "access",
  Account: "account",
  Resource: "resource",
} as const;
export type DoctorSection = (typeof DoctorSection)[keyof typeof DoctorSection];

export interface DoctorCheckResult {
  /** Stable machine id (e.g. `identity`, `account.team_plan`). */
  id: string;
  /** Localized, human description of what this check covers. */
  scope: string;
  status: DoctorStatus;
  /** Required (non-null) when {@link status} is `unknown`; otherwise usually null. */
  reason?: DoctorReason | null;
  /**
   * Optional grouping key for the terminal renderer. Falls back to an ungrouped
   * section when omitted. Never changes the flat `id` contract.
   */
  section?: DoctorSection;
  /**
   * One-line human digest shown in the terminal report. When absent the renderer
   * joins `evidence`. `evidence` stays the authoritative machine list; a long
   * detail belongs there or in `subchecks`, not in the one-line headline.
   */
  headline?: string;
  /** Both locale variants when the command layer still has the source text. */
  headlineI18n?: Finding["headlineI18n"];
  /** Redacted, human-readable observed facts. Empty/omitted when nothing observed. */
  evidence?: string[];
  /** Machine-readable evidence (numbers, source ids, time windows). Already redacted. */
  structured?: Record<string, unknown>;
  /** Localized next step; omit when there is nothing to do. */
  suggestion?: string;
  /** Both locale variants when the command layer still has the source text. */
  suggestionI18n?: Finding["suggestionI18n"];
  /** Whether following the suggestion changes local or remote state. */
  suggestionRisk?: Finding["suggestionRisk"];
  subchecks?: DoctorSubcheck[];
}

export interface DoctorSummary {
  pass: number;
  warn: number;
  fail: number;
  unknown: number;
  /**
   * In-scope observations that produced no verdict, counted across subchecks as
   * well as top-level checks (`not_applicable` excluded, because that is a
   * deliberate scope decision, not an open question).
   *
   * `completion` only ever looks at the top level, so a report can legitimately
   * be `complete` while the credential or MCP questions stay open. A consumer
   * that reads only `summary` must use this field to see that, instead of
   * mistaking "not verified" for "verified and fine".
   */
  unverified: number;
}

/** True when a check produced an actual verdict (pass/warn/fail). */
function isJudged(check: DoctorCheckResult): boolean {
  return check.status !== DoctorStatus.Unknown;
}

/** True when a check was explicitly out of scope for this invocation. */
function isOutOfScope(check: DoctorCheckResult): boolean {
  return check.status === DoctorStatus.Unknown && check.reason === DoctorReason.NotApplicable;
}

/**
 * Completion over TOP-LEVEL checks only (subchecks never move it). Out-of-scope
 * checks (not_applicable) are excluded from the denominator; everything else —
 * verdicts and in-scope-but-inconclusive — counts.
 */
export function computeDoctorCompletion(checks: DoctorCheckResult[]): DoctorCompletion {
  const considered = checks.filter((check) => !isOutOfScope(check));
  if (considered.length === 0) return DoctorCompletion.None;
  const judged = considered.filter(isJudged).length;
  if (judged === considered.length) return DoctorCompletion.Complete;
  if (judged === 0) return DoctorCompletion.None;
  return DoctorCompletion.Partial;
}

export function summarizeDoctorChecks(checks: DoctorCheckResult[]): DoctorSummary {
  const summary: DoctorSummary = { pass: 0, warn: 0, fail: 0, unknown: 0, unverified: 0 };
  for (const check of checks) {
    if (check.status === DoctorStatus.Pass) summary.pass += 1;
    else if (check.status === DoctorStatus.Warn) summary.warn += 1;
    else if (check.status === DoctorStatus.Fail) summary.fail += 1;
    else summary.unknown += 1;
    if (check.status === DoctorStatus.Unknown && check.reason !== DoctorReason.NotApplicable) {
      summary.unverified += 1;
    }
    for (const sub of check.subchecks ?? []) {
      if (sub.status === DoctorStatus.Unknown && sub.reason !== DoctorReason.NotApplicable) {
        summary.unverified += 1;
      }
    }
  }
  return summary;
}

/**
 * A report with any top-level `fail` exits 1; warnings / inconclusive results
 * exit 0. Exit code is *health*, not *completion* — callers must read
 * {@link DoctorReport.completion} separately and must never treat exit 0 as
 * "all checks passed".
 */
export function doctorReportExitCode(report: DoctorReport): number {
  return report.summary.counts.fail > 0 ? 1 : 0;
}

function bilingual(text: string) {
  return { "en-US": text, "zh-CN": text };
}

export function localizedHeadline(
  localize: (text: LocalizedText) => string,
  text: LocalizedText,
): { headline: string; headlineI18n?: BilingualText } {
  const headline = localize(text);
  return typeof text === "string" ? { headline } : { headline, headlineI18n: text };
}

export function localizedSuggestion(
  localize: (text: LocalizedText) => string,
  text: LocalizedText,
  transform: (value: string) => string = (value) => value,
): { suggestion: string; suggestionI18n?: BilingualText } {
  const suggestion = transform(localize(text));
  return typeof text === "string"
    ? { suggestion }
    : {
        suggestion,
        suggestionI18n: {
          "en-US": transform(text["en-US"]),
          "zh-CN": transform(text["zh-CN"]),
        },
      };
}

function reasonCodeOf(check: DoctorCheckResult): DoctorReasonCode {
  if (check.status !== DoctorStatus.Unknown) return null;
  return check.reason ?? DoctorReason.Inconclusive;
}

function findingOf(check: DoctorCheckResult, evidenceId: string | undefined): Finding {
  const headline = check.headline ?? check.evidence?.join("; ") ?? check.scope;
  return {
    label: check.id,
    status: check.status,
    reasonCode: reasonCodeOf(check),
    conclusion: check.headlineI18n ?? bilingual(headline),
    evidenceRefs: evidenceId ? [evidenceId] : [],
    citationRefs: [],
    nextSteps: check.suggestion
      ? [
          {
            action: check.suggestionI18n ?? bilingual(check.suggestion),
            ...(check.suggestionRisk ? { risk: check.suggestionRisk } : {}),
          },
        ]
      : [],
    id: check.id,
    scope: check.scope,
    ...(check.section ? { section: check.section } : {}),
    ...(check.headline !== undefined ? { headline: check.headline } : {}),
    ...(check.headlineI18n ? { headlineI18n: check.headlineI18n } : {}),
    ...(check.evidence ? { evidence: check.evidence } : {}),
    ...(check.structured ? { structured: check.structured } : {}),
    ...(check.suggestion !== undefined ? { suggestion: check.suggestion } : {}),
    ...(check.suggestionI18n ? { suggestionI18n: check.suggestionI18n } : {}),
    ...(check.suggestionRisk ? { suggestionRisk: check.suggestionRisk } : {}),
    ...(check.subchecks ? { subchecks: check.subchecks } : {}),
  };
}

/** Read checkup findings back as {@link DoctorCheckResult} rows. */
export function doctorChecks(report: DoctorReport): DoctorCheckResult[] {
  return report.findings.map((finding) => ({
    id: finding.id ?? finding.label,
    scope: finding.scope ?? finding.conclusion["en-US"],
    status: finding.status,
    reason: finding.reasonCode,
    ...(finding.section ? { section: finding.section } : {}),
    ...(finding.headline !== undefined ? { headline: finding.headline } : {}),
    ...(finding.headlineI18n ? { headlineI18n: finding.headlineI18n } : {}),
    ...(finding.evidence ? { evidence: finding.evidence } : {}),
    ...(finding.structured ? { structured: finding.structured } : {}),
    ...(finding.suggestion !== undefined ? { suggestion: finding.suggestion } : {}),
    ...(finding.suggestionI18n ? { suggestionI18n: finding.suggestionI18n } : {}),
    ...(finding.suggestionRisk ? { suggestionRisk: finding.suggestionRisk } : {}),
    ...(finding.subchecks ? { subchecks: finding.subchecks } : {}),
  }));
}

function commandPathOf(command: string): DoctorCommandPath {
  return command.trim().replace(/\s+/g, ".") as DoctorCommandPath;
}

/** Assemble the shared report envelope from checkup findings. */
export function buildDoctorReport(input: {
  command: string;
  mode: InputMode;
  checks: DoctorCheckResult[];
  generatedAt?: string;
  target?: Record<string, unknown>;
  credentials?: CredentialState;
  window?: ResolvedWindow;
}): DoctorReport {
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  const nowMs = Date.parse(generatedAt);
  const window =
    input.window ?? resolveDiagnosticWindow({}, Number.isFinite(nowMs) ? nowMs : Date.now());
  const evidence: Evidence[] = [];
  const findings = input.checks.map((check) => {
    if (!check.evidence?.length && !check.structured) return findingOf(check, undefined);
    const evidenceId = `evidence-${check.id}`;
    evidence.push({
      id: evidenceId,
      tool: check.id,
      query: { entry: check.id, params: {} },
      raw: {
        ...(check.evidence ? { observations: check.evidence } : {}),
        ...(check.structured ? { structured: check.structured } : {}),
      },
      coverage: { missing: [] },
      collectedAt: generatedAt,
    });
    return findingOf(check, evidenceId);
  });
  const profile = typeof input.target?.profile === "string" ? input.target.profile : "default";
  const workspaceId =
    typeof input.target?.workspace === "string" ? input.target.workspace : undefined;
  const command = commandPathOf(input.command);
  const report = buildReport({
    command,
    mode: input.mode,
    identity: { profile, ...(workspaceId ? { workspaceId } : {}) },
    credentials: input.credentials ?? { console: "missing", apiKey: "missing" },
    window,
    declarations: { account: null, workspaceId: workspaceId ?? null, resources: [], window },
    plan: { steps: [], stop: defaultStop(), rationale: "checkup findings" },
    findings,
    evidence,
    citations: [],
    trajectory: [],
    degradations: [],
    synthesisDegraded: false,
    handoff: buildHandoff(command, findings, { locale: "en-US" }),
    generatedAt,
  });
  const counts = summarizeDoctorChecks(input.checks);
  return {
    ...report,
    summary: { ...report.summary, unverified: counts.unverified },
    completion: computeDoctorCompletion(input.checks),
    ...(input.target ? { target: input.target } : {}),
  };
}
