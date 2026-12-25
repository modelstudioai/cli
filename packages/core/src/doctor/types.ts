/**
 * Diagnostic report contract (schemaVersion 1).
 *
 * The outer shape is fixed: every diagnostic command emits the same envelope
 * (identity / credentials / window / plan / findings / evidence / citations /
 * trajectory / summary / handoff). Tool-specific payloads live inside
 * `evidence[].raw` and never reshape the envelope.
 */
import type { Degradation } from "../advisor/engine/types.ts";

/** Strictly bilingual text (both locales always present). */
export interface BilingualText {
  "en-US": string;
  "zh-CN": string;
}

export type DoctorCommandPath =
  | "doctor"
  | "doctor.error"
  | "doctor.model"
  | "doctor.endpoint"
  | "doctor.export"
  | "doctor.auth"
  | "doctor.agent"
  | "doctor.account";

/** Offline fast path (no credential, no network) vs agent plan-and-execute vs online check probes. */
export type InputMode = "offline" | "agent" | "online";

export type DoctorLocale = "en-US" | "zh-CN";

/** Error-evidence slots extracted from the unified `doctor ask --message` input. */
export interface EvidenceSlots {
  code?: string;
  http?: number;
  message?: string;
  requestId?: string;
}

/** Diagnostic target slots; the agent refines per-step args from the message. */
export interface TargetSlots {
  model?: string;
  workspaceId?: string;
  endpointId?: string;
}

export interface DoctorRequest {
  command: DoctorCommandPath;
  evidence: EvidenceSlots;
  target: TargetSlots;
  /** Free-form question for the front door (`doctor "<question>"`). */
  question?: string;
  deep: boolean;
  dryRun: boolean;
}

// ── Credentials & identity ───────────────────────────────────────────────────

export type CredentialStatus = "resolved" | "missing";

export interface CredentialState {
  console: CredentialStatus;
  apiKey: CredentialStatus;
}

/** Masked identity view safe to persist and export. */
export interface IdentityView {
  profile: string;
  accountMasked?: string;
  workspaceId?: string;
  site?: string;
  region?: string;
}

export interface ResolvedWindow {
  /** Epoch milliseconds, inclusive. */
  start: number;
  /** Epoch milliseconds, exclusive. */
  end: number;
  timezone: string;
  source: "default" | "flag" | "relative-resolved" | "agent";
}

/** Account / workspace / resource / window declared before any network call. */
export interface DeclarationSet {
  account: string | null;
  workspaceId: string | null;
  resources: string[];
  window: ResolvedWindow;
}

export interface DiagnosticContext {
  request: DoctorRequest;
  identity: IdentityView;
  credentials: CredentialState;
  window: ResolvedWindow;
  declarations: DeclarationSet;
  mode: InputMode;
  locale: DoctorLocale;
}

// ── Plan ─────────────────────────────────────────────────────────────────────

export interface ToolInvocationSpec {
  tool: string;
  args: Record<string, unknown>;
  /** What this call is expected to establish (planner rationale, not a gate). */
  expect?: string;
}

/** Reserved for replanning (M3); M2 plans never branch. */
export interface BranchRule {
  when: string;
  add?: ToolInvocationSpec[];
  remove?: string[];
}

export interface PlanStep {
  id: string;
  kind: "tool" | "knowledge" | "decision";
  /** Finding label this step feeds (from the fixed vocabulary). */
  label?: string;
  invocation?: ToolInvocationSpec;
  knowledgeQuery?: string;
  /** HTTP status for error-route steps derived from free text (question/message). */
  knowledgeHttp?: number;
  /** Which knowledge source a knowledge step consults (default error-route). */
  knowledgeScope?: "error-route" | "wiki-search" | "web-search";
  branches?: BranchRule[];
}

export interface StopCriteria {
  maxTurns: number;
  maxToolCalls: number;
  groundedFinding: boolean;
  gapReached: boolean;
  budgetExhausted: boolean;
}

export interface Plan {
  steps: PlanStep[];
  stop: StopCriteria;
  rationale: string;
  /** Look-back days chosen by the LLM planner (clamped 1–30); absent = default. */
  windowDays?: number;
}

export interface ReplanRecord {
  afterStep: string;
  reason: string;
  added: string[];
  removed: string[];
}

// ── Tool host ────────────────────────────────────────────────────────────────

export type ToolCredentialDomain = "console" | "apiKey" | "anonymous" | "none";

export interface ToolManifestEntry {
  tool: string;
  /** Product-independent command path segments, e.g. ["monitor","errors"]. */
  commandPath: string[];
  readOnly: true;
  credential: ToolCredentialDomain;
}

export interface ParamValidation {
  ok: boolean;
  errors?: string[];
  resolvedArgs: Record<string, unknown>;
  resolvedWindow?: ResolvedWindow;
}

export interface ToolCallRequest {
  tool: string;
  args: Record<string, unknown>;
  window?: ResolvedWindow;
}

export type ToolStatus = "ok" | "error" | "not_run" | "no_permission" | "timeout" | "no_data";

export interface ToolCallError {
  code: string;
  /** Server message passed through verbatim — never rewritten. */
  message: string;
  apiCode?: string;
  requestId?: string;
}

export interface EvidenceQuery {
  /** Command path joined with spaces, e.g. "monitor errors". */
  entry: string;
  params: Record<string, unknown>;
  resolvedWindow?: ResolvedWindow;
}

export interface ToolCallResult {
  tool: string;
  status: ToolStatus;
  raw?: unknown;
  error?: ToolCallError;
  query: EvidenceQuery;
}

/** Tool host surface consumed by the orchestrator; implemented by the runtime. */
export interface ToolHost {
  list(): readonly ToolManifestEntry[];
  validate(tool: string, args: Record<string, unknown>): Promise<ParamValidation>;
  call(request: ToolCallRequest): Promise<ToolCallResult>;
}

// ── Evidence ─────────────────────────────────────────────────────────────────

export interface CoverageMeta {
  /** Whether the source covers the requested window/target fully. */
  coverage?: "full" | "partial" | "unknown";
  sampleCount?: number;
  /** Explicitly missing dimensions — never silently treated as zero. */
  missing: string[];
}

export interface Evidence {
  id: string;
  tool: string;
  query: EvidenceQuery;
  raw: unknown;
  coverage: CoverageMeta;
  collectedAt: string;
}

// ── Findings & citations ─────────────────────────────────────────────────────

export type FindingStatus = "pass" | "warn" | "fail" | "unknown";

export type DoctorReasonCode =
  | "not_run"
  | "not_applicable"
  | "no_permission"
  | "timeout"
  | "no_data"
  | "unverified"
  | "inconclusive"
  | null;

export interface Citation {
  id: string;
  /** Stable pointer, e.g. "wiki:model-api-reference/preparations/error-code.md#L120". */
  sourcePointer: string;
  kind: "wiki" | "skill" | "reference" | "web";
  /** Official source URL (help.aliyun.com) when resolvable from the cited doc. */
  url?: string;
}

export interface NextStep {
  action: BilingualText;
  command?: string;
  url?: string;
  /** "read" is safe to run; "write-user-exec" must be executed by the user. */
  risk?: "read" | "write-user-exec";
}

/** Grouping used by checkup renderers; finding labels stay flat. */
export type DoctorSectionName =
  | "install"
  | "environment"
  | "credentials"
  | "access"
  | "account"
  | "resource";

/** A finer-grained observation attached to a checkup finding. */
export interface DoctorSubcheck {
  /** Stable, human-authored sub-key such as `claude-code.skill_link`. */
  name: string;
  status: FindingStatus;
  reason?: Exclude<DoctorReasonCode, null> | null;
  detail?: string;
}

/** How much of the intended checkup produced verdicts. */
export type DoctorCompletionLevel = "complete" | "partial" | "none";

export interface Finding {
  label: string;
  status: FindingStatus;
  reasonCode: DoctorReasonCode;
  conclusion: BilingualText;
  evidenceRefs: string[];
  citationRefs: string[];
  nextSteps: NextStep[];
  /** Stable checkup id (e.g. `identity`, `account.team_plan`). */
  id?: string;
  /** Localized description of what a checkup finding covers. */
  scope?: string;
  section?: DoctorSectionName;
  /** One-line checkup digest. */
  headline?: string;
  /** Source text for locale-independent report consumers. */
  headlineI18n?: BilingualText;
  /** Redacted checkup observations. */
  evidence?: string[];
  /** Machine-readable checkup evidence. */
  structured?: Record<string, unknown>;
  /** Localized next step for a checkup finding. */
  suggestion?: string;
  /** Source text for locale-independent report consumers. */
  suggestionI18n?: BilingualText;
  /** Whether following the suggestion changes local or remote state. */
  suggestionRisk?: NextStep["risk"];
  subchecks?: DoctorSubcheck[];
}

// ── Trajectory ───────────────────────────────────────────────────────────────

export type DoctorTrajectoryEvent =
  | { kind: "plan"; step: number; plan: Plan }
  | { kind: "tool_call"; step: number; tool: string; params: Record<string, unknown> }
  | {
      kind: "tool_result";
      step: number;
      tool: string;
      status: ToolStatus;
      evidenceId?: string;
    }
  | { kind: "replan"; step: number; record: ReplanRecord }
  | {
      kind: "knowledge";
      step: number;
      query: string;
      hits: number;
      scope?: "error-route" | "wiki-search" | "web-search";
    }
  | { kind: "synthesize"; step: number; findings: number; degraded: boolean }
  | { kind: "grounding"; step: number; violations: GroundingViolation[] };

// ── Grounding ────────────────────────────────────────────────────────────────

export type GroundingViolationKind =
  | "missing-evidence"
  | "missing-citation"
  | "unknown-as-zero"
  | "server-message-rewritten"
  | "sensitive-in-search";

export interface GroundingViolation {
  kind: GroundingViolationKind;
  findingLabel?: string;
  detail: string;
}

export interface GroundingResult {
  ok: boolean;
  violations: GroundingViolation[];
}

// ── Report envelope ──────────────────────────────────────────────────────────

export interface ReportSummary {
  overallStatus: FindingStatus;
  counts: Record<FindingStatus, number>;
  /** Findings that could not be verified (missing data / not run). */
  unknown: number;
  /** Conclusions produced without LLM verification (degraded synthesis). */
  unverified: number;
}

export interface HandoffInfo {
  exportCommand?: string;
  ticketUrl?: string;
  /** Ready-to-run ticket command pre-filled from this run's question. */
  ticketCommand?: string;
  relatedSkills: string[];
  modelAdvisorHint?: string;
}

export interface DoctorReport {
  schemaVersion: 1;
  command: DoctorCommandPath;
  generatedAt: string;
  mode: InputMode;
  question?: string;
  identity: IdentityView;
  credentials: CredentialState;
  window: ResolvedWindow;
  declarations: DeclarationSet;
  plan: Plan;
  /** Always empty until replanning ships; kept so the envelope stays fixed. */
  replans: ReplanRecord[];
  findings: Finding[];
  /** Overall verdict across all findings; the concise text shows only this. */
  conclusion?: { "en-US": string; "zh-CN": string };
  evidence: Evidence[];
  citations: Citation[];
  nextSteps: NextStep[];
  trajectory: DoctorTrajectoryEvent[];
  summary: ReportSummary;
  handoff: HandoffInfo;
  degradations: Degradation[];
  /** Checkup completion; present on reports built from checkup findings. */
  completion?: DoctorCompletionLevel;
  /** Redacted checkup target context (profile, masked account id, workspace id, …). */
  target?: Record<string, unknown>;
}

// ── Export ───────────────────────────────────────────────────────────────────

export interface ExportPackage {
  path: string;
  contents: {
    version: string;
    generatedAt: string;
    errorCodes: string[];
    requestIds: string[];
    checkSummary: ReportSummary;
  };
  excludes: ["request-body", "response-body", "auth-headers"];
  previewable: true;
}

// ── Knowledge ────────────────────────────────────────────────────────────────

export interface KnowledgeHit {
  sourcePointer: string;
  kind: "wiki" | "skill" | "reference" | "web";
  excerpt: string;
}

/** One `###` entry under an `## <http>` heading in the error-code doc. */
export interface ErrorRouteEntry {
  code: string;
  /** null when the enclosing `##` heading is not a numeric HTTP status. */
  http: number | null;
  /** 1-based line number of the entry heading in the source doc. */
  line: number;
  aliases: string[];
}

export type ErrorRouteMode = "full" | "prefix" | "http" | "unknown";

export interface ErrorRouteResult {
  mode: ErrorRouteMode;
  entries: ErrorRouteEntry[];
  /** Verbatim authoritative section(s) rendered for the matched entries. */
  authoritativeExcerpt?: string;
}

// ── Live progress ────────────────────────────────────────────────────────

/**
 * Business-level progress events emitted while a diagnosis runs. Data only:
 * the product layer renders localized human text from these; JSON consumers
 * read the trajectory inside the report instead.
 */
export type DoctorProgressEvent =
  | {
      kind: "plan";
      source: "llm" | "deterministic";
      rationale: string;
      steps: { index: number; label?: string; command: string }[];
      /** Present when the planner adjusted the look-back window. */
      window?: ResolvedWindow;
    }
  | { kind: "step-start"; index: number; total: number; label?: string; command: string }
  | {
      kind: "step-done";
      index: number;
      total: number;
      label?: string;
      command: string;
      status: ToolStatus;
      records?: number;
      message?: string;
    }
  | { kind: "synthesize-done"; findings: number; degraded: boolean }
  | { kind: "grounding-done"; violations: number };
