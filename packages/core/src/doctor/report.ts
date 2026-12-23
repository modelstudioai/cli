/**
 * Unified doctor report contract (bl doctor family).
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

/** A finer-grained observation attached to a top-level check. Never a completion input. */
export interface DoctorSubcheck {
  /** Stable, human-authored sub-key such as `claude-code.skill_link`. */
  name: string;
  status: DoctorStatus;
  reason?: DoctorReason | null;
  detail?: string;
}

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
  /** Redacted, human-readable observed facts. Empty/omitted when nothing observed. */
  evidence?: string[];
  /** Machine-readable evidence (numbers, source ids, time windows). Already redacted. */
  structured?: Record<string, unknown>;
  /** Localized next step; omit when there is nothing to do. */
  suggestion?: string;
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

export interface DoctorReport {
  schema_version: 1;
  /** Command path, e.g. `doctor` or `doctor account`. No bin prefix. */
  command: string;
  /** Whether this run was allowed to touch the network. */
  mode: "offline" | "online";
  generated_at: string;
  /** Redacted target context (masked account id, workspace id, site/region, time window). */
  target?: Record<string, unknown>;
  completion: DoctorCompletion;
  summary: DoctorSummary;
  checks: DoctorCheckResult[];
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
  return report.summary.fail > 0 ? 1 : 0;
}

/** Assemble the final report from the checks and the command's own metadata. */
export function buildDoctorReport(input: {
  command: string;
  mode: "offline" | "online";
  checks: DoctorCheckResult[];
  generatedAt?: string;
  target?: Record<string, unknown>;
}): DoctorReport {
  return {
    schema_version: 1,
    command: input.command,
    mode: input.mode,
    ...(input.target ? { target: input.target } : {}),
    generated_at: input.generatedAt ?? new Date().toISOString(),
    completion: computeDoctorCompletion(input.checks),
    summary: summarizeDoctorChecks(input.checks),
    checks: input.checks,
  };
}
