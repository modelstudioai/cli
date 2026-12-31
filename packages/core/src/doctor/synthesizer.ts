/**
 * Synthesizer: turn collected evidence into findings.
 *
 * With an LLM, findings are judged against the evidence under strict grounding
 * rules. Without one (or on any LLM failure) the deterministic fallback only
 * states facts: empty result sets pass, everything else stays `unknown` with an
 * explicit reason code — missing data is never reported as zero or as success.
 */
import type { Degradation, LLMClient, Message } from "../advisor/engine/types.ts";
import { isDoctorLabel, labelName, type DoctorLabel } from "./label-vocab.ts";
import { DOCTOR_TOOL_MANIFEST } from "./tool-manifest.ts";
import type {
  Citation,
  DoctorLocale,
  Evidence,
  Finding,
  FindingStatus,
  NextStep,
  DoctorReasonCode,
} from "./types.ts";

const FINDING_STATUSES: readonly FindingStatus[] = ["pass", "warn", "fail", "unknown"];
const REASON_CODES: readonly Exclude<DoctorReasonCode, null>[] = [
  "not_run",
  "not_applicable",
  "no_permission",
  "timeout",
  "no_data",
  "unverified",
  "inconclusive",
];

/** Map a tool status to the finding reason code used when it cannot conclude. */
export function reasonCodeForToolStatus(status: string): DoctorReasonCode {
  switch (status) {
    case "no_data":
      return "no_data";
    case "not_run":
      return "not_run";
    case "no_permission":
      return "no_permission";
    case "timeout":
      return "timeout";
    default:
      return "unverified";
  }
}

/** Map the first missing coverage dimension to a reason code. */
function reasonCodeForMissing(missing: string | undefined): DoctorReasonCode {
  switch (missing) {
    case "data":
      return "no_data";
    case "credential":
      return "not_run";
    case "permission":
      return "no_permission";
    case "timeout":
      return "timeout";
    case "wiki-skill":
      return "no_data";
    default:
      return "unverified";
  }
}

function evidenceIsEmptyArray(evidence: Evidence): boolean {
  return Array.isArray(evidence.raw) && evidence.raw.length === 0;
}

function factualConclusion(
  label: DoctorLabel,
  evidence: Evidence[],
  locale: DoctorLocale,
): { "en-US": string; "zh-CN": string } {
  const name = labelName(label, locale);
  const collected = evidence.filter((item) => item.coverage.missing.length === 0);
  const missing = evidence.filter((item) => item.coverage.missing.length > 0);
  const enParts: string[] = [];
  const zhParts: string[] = [];
  if (collected.length > 0) {
    const allEmpty = collected.every(evidenceIsEmptyArray);
    enParts.push(
      allEmpty
        ? `${name}: no records returned in the requested window.`
        : `${name}: ${collected.length} evidence record(s) collected; see evidence for raw data.`,
    );
    zhParts.push(
      allEmpty
        ? `${name}：请求时间窗内未返回记录。`
        : `${name}：已采集 ${collected.length} 条证据，原始数据见 evidence。`,
    );
  }
  if (missing.length > 0) {
    const reasons = [...new Set(missing.flatMap((item) => item.coverage.missing))].join(", ");
    enParts.push(
      `${name}: ${missing.length} source(s) unavailable (${reasons}); not counted as zero.`,
    );
    zhParts.push(`${name}：${missing.length} 个数据源不可用（${reasons}），不计为零。`);
  }
  return { "en-US": enParts.join(" "), "zh-CN": zhParts.join(" ") };
}

function deterministicNextSteps(evidence: Evidence[]): NextStep[] {
  const steps: NextStep[] = [];
  if (evidence.some((item) => item.coverage.missing.includes("credential"))) {
    steps.push({
      action: {
        "en-US": "Sign in to the console to enable console-domain evidence.",
        "zh-CN": "登录控制台以启用控制台域取证。",
      },
      command: "auth login",
      risk: "write-user-exec",
    });
  }
  if (evidence.some((item) => item.coverage.missing.includes("permission"))) {
    steps.push({
      action: {
        "en-US": "Check workspace permissions and telemetry authorization for the missing sources.",
        "zh-CN": "检查缺失数据源的业务空间权限与观测授权。",
      },
      command: "monitor delivery status",
      risk: "read",
    });
  }
  return steps;
}

/**
 * Knowledge routing evidence carries its record set in `raw.entries`, so a
 * matched route is a stated fact (pass); an unmatched or unavailable wiki
 * stays unknown — never an invented explanation.
 */
function errorRouteFinding(items: Evidence[], locale: DoctorLocale): Finding {
  const name = labelName("error-route", locale);
  const matched = items.find((item) => {
    if (item.coverage.missing.length > 0) return false;
    const raw = item.raw as { mode?: string; entries?: unknown[] } | null;
    return (
      raw !== null &&
      typeof raw === "object" &&
      typeof raw.mode === "string" &&
      raw.mode !== "unknown" &&
      Array.isArray(raw.entries) &&
      raw.entries.length > 0
    );
  });
  if (matched) {
    const raw = matched.raw as { mode: string; entries: unknown[] };
    const hits = raw.entries.length;
    return {
      label: "error-route",
      status: "pass",
      reasonCode: null,
      conclusion: {
        "en-US": `${name}: matched ${hits} authoritative error-code entr${hits === 1 ? "y" : "ies"} via ${raw.mode} routing; verbatim documentation is in evidence ${matched.id}.`,
        "zh-CN": `${name}：通过 ${raw.mode} 路由命中 ${hits} 条权威错误码条目，原文见证据 ${matched.id}。`,
      },
      evidenceRefs: items.map((item) => item.id),
      citationRefs: [],
      nextSteps: [],
    };
  }
  const unavailable = items.find((item) => item.coverage.missing.length > 0);
  return {
    label: "error-route",
    status: "unknown",
    reasonCode: unavailable ? reasonCodeForMissing(unavailable.coverage.missing[0]) : "no_data",
    conclusion: {
      "en-US": `${name}: no authoritative error-code entry matched; not interpreted.`,
      "zh-CN": `${name}：未命中权威错误码条目，不做解释。`,
    },
    evidenceRefs: items.map((item) => item.id),
    citationRefs: [],
    nextSteps: [
      {
        action: {
          "en-US":
            "Install or update the bailian-docs-llm-wiki skill to enable offline error-code routing.",
          "zh-CN": "安装或更新 bailian-docs-llm-wiki 技能以启用离线错误码路由。",
        },
        risk: "write-user-exec",
      },
    ],
  };
}

/**
 * Docs-wiki evidence: matched sections are stated as facts with their source
 * paths; answering the question itself needs LLM synthesis, so the no-LLM
 * fallback stays unknown rather than inventing an answer.
 */
function documentationFinding(items: Evidence[], locale: DoctorLocale): Finding {
  const name = labelName("documentation", locale);
  const matched = items.find((item) => {
    if (item.coverage.missing.length > 0) return false;
    const raw = item.raw as { hits?: unknown[] } | null;
    return (
      raw !== null && typeof raw === "object" && Array.isArray(raw.hits) && raw.hits.length > 0
    );
  });
  if (matched) {
    const raw = matched.raw as { hits: { relativePath: string; title: string }[] };
    const sources = raw.hits
      .slice(0, 3)
      .map((hit) => `${hit.relativePath} (${hit.title})`)
      .join("; ");
    return {
      label: "documentation",
      status: "unknown",
      reasonCode: "unverified",
      conclusion: {
        "en-US": `${name}: matched ${raw.hits.length} documentation section(s): ${sources}. Verbatim text is in evidence ${matched.id}; run with an API key to let the LLM interpret it.`,
        "zh-CN": `${name}：命中 ${raw.hits.length} 个文档片段：${sources}。原文见证据 ${matched.id}；使用 API Key 运行可由 LLM 解读。`,
      },
      evidenceRefs: items.map((item) => item.id),
      citationRefs: [],
      nextSteps: [],
    };
  }
  const webItem = items.find((item) => {
    const raw = item.raw as { source?: string; answer?: string } | null;
    return (
      raw !== null &&
      typeof raw === "object" &&
      raw.source === "web-search" &&
      typeof raw.answer === "string" &&
      raw.answer.length > 0
    );
  });
  if (webItem) {
    return {
      label: "documentation",
      status: "unknown",
      reasonCode: "unverified",
      conclusion: {
        "en-US": `${name}: local docs missed; a web search returned a non-authoritative lead (evidence ${webItem.id}). Verify against official Bailian docs before relying on it; run with an API key to let the LLM interpret it.`,
        "zh-CN": `${name}：本地文档未命中；联网搜索给出一条非权威线索（证据 ${webItem.id}）。请以百炼官方文档核实后再采用；使用 API Key 运行可由 LLM 解读。`,
      },
      evidenceRefs: items.map((item) => item.id),
      citationRefs: [],
      nextSteps: [],
    };
  }
  const unavailable = items.find((item) => item.coverage.missing.length > 0);
  return {
    label: "documentation",
    status: "unknown",
    reasonCode: unavailable ? reasonCodeForMissing(unavailable.coverage.missing[0]) : "no_data",
    conclusion: {
      "en-US": `${name}: no documentation section matched the question; not interpreted.`,
      "zh-CN": `${name}：未命中与问题相关的文档片段，不做解释。`,
    },
    evidenceRefs: items.map((item) => item.id),
    citationRefs: [],
    nextSteps: unavailable
      ? [
          {
            action: {
              "en-US":
                "Install or update the bailian-docs-llm-wiki skill to enable documentation lookup.",
              "zh-CN": "安装或更新 bailian-docs-llm-wiki 技能以启用文档检索。",
            },
            command: "skill init",
            risk: "write-user-exec",
          },
        ]
      : [],
  };
}

/** One finding per label, facts only — the no-LLM fallback. */
export function synthesizeDeterministic(
  evidence: readonly Evidence[],
  labels: Readonly<Record<string, DoctorLabel>>,
  locale: DoctorLocale,
): Finding[] {
  const byLabel = new Map<DoctorLabel, Evidence[]>();
  for (const item of evidence) {
    const label = labels[item.id];
    if (!label) continue;
    const bucket = byLabel.get(label);
    if (bucket) bucket.push(item);
    else byLabel.set(label, [item]);
  }
  const findings: Finding[] = [];
  for (const [label, items] of byLabel) {
    if (label === "error-route") {
      findings.push(errorRouteFinding(items, locale));
      continue;
    }
    if (label === "documentation") {
      findings.push(documentationFinding(items, locale));
      continue;
    }
    const usable = items.filter((item) => item.coverage.missing.length === 0);
    const allEmpty = usable.length > 0 && usable.every(evidenceIsEmptyArray);
    const status: FindingStatus = allEmpty ? "pass" : "unknown";
    const reasonCode: DoctorReasonCode = allEmpty
      ? null
      : usable.length === 0
        ? reasonCodeForMissing(items[0]!.coverage.missing[0])
        : "unverified";
    findings.push({
      label,
      status,
      reasonCode,
      conclusion: factualConclusion(label, items, locale),
      evidenceRefs: items.map((item) => item.id),
      citationRefs: [],
      nextSteps: deterministicNextSteps(items),
    });
  }
  return findings;
}

interface LlmFindingShape {
  label?: string;
  status?: string;
  reasonCode?: string | null;
  conclusion?: { "en-US"?: string; "zh-CN"?: string };
  evidenceRefs?: string[];
  citationRefs?: string[];
  nextSteps?: {
    action?: { "en-US"?: string; "zh-CN"?: string };
    command?: string;
    url?: string;
    risk?: string;
  }[];
}

interface FindingRejection {
  index: number;
  reason: string;
}

/**
 * Command paths the LLM may suggest in nextSteps: the tool manifest plus the
 * commands the deterministic fallback itself emits. Anything else is a
 * hallucination and gets dropped — users must never be handed fake commands.
 */
const KNOWN_COMMAND_PATHS: readonly string[] = [
  ...DOCTOR_TOOL_MANIFEST.map((entry) => entry.commandPath.join(" ")),
  "auth login",
  "monitor quota update",
  "skill init",
];

/** True when the suggestion starts with a known command path (args allowed). */
function isKnownCommand(command: string, knownCommands: readonly string[]): boolean {
  return knownCommands.some((path) => command === path || command.startsWith(`${path} `));
}

interface ValidatedFindings {
  findings: Finding[];
  rejected: FindingRejection[];
}

/**
 * Validate one LLM finding. LLM output is untrusted: malformed shapes are
 * rejected with a human-readable reason (never thrown), and salvageable slips
 * (non-array refs/nextSteps) coerce to empty instead of killing the batch.
 */
function validateOneFinding(
  raw: unknown,
  evidenceIds: ReadonlySet<string>,
  citationIds: ReadonlySet<string>,
  knownCommands: readonly string[],
): { finding: Finding } | { reason: string } {
  if (!raw || typeof raw !== "object") return { reason: "entry is not an object" };
  const shape = raw as LlmFindingShape;
  if (typeof shape.label !== "string" || !isDoctorLabel(shape.label)) {
    return { reason: `label "${String(shape.label)}" is not in the vocabulary` };
  }
  if (
    typeof shape.status !== "string" ||
    !FINDING_STATUSES.includes(shape.status as FindingStatus)
  ) {
    return { reason: `invalid status "${String(shape.status)}"` };
  }
  const status = shape.status as FindingStatus;
  let reasonCode: DoctorReasonCode = null;
  if (shape.reasonCode != null) {
    if (
      typeof shape.reasonCode !== "string" ||
      !REASON_CODES.includes(shape.reasonCode as Exclude<DoctorReasonCode, null>)
    ) {
      return { reason: `invalid reasonCode "${String(shape.reasonCode)}"` };
    }
    reasonCode = shape.reasonCode as DoctorReasonCode;
  }
  // A definite conclusion carries no "cannot conclude" reason code.
  if (status !== "unknown") reasonCode = null;
  else if (reasonCode === null) reasonCode = "unverified";
  const conclusion = shape.conclusion;
  if (
    !conclusion ||
    typeof conclusion["en-US"] !== "string" ||
    typeof conclusion["zh-CN"] !== "string" ||
    !conclusion["en-US"].trim() ||
    !conclusion["zh-CN"].trim()
  ) {
    return { reason: "conclusion must be an object with non-empty en-US and zh-CN strings" };
  }
  const evidenceRefs = (Array.isArray(shape.evidenceRefs) ? shape.evidenceRefs : []).filter((ref) =>
    evidenceIds.has(ref),
  );
  const citationRefs = (Array.isArray(shape.citationRefs) ? shape.citationRefs : []).filter((ref) =>
    citationIds.has(ref),
  );
  if (status !== "unknown" && evidenceRefs.length === 0 && citationRefs.length === 0) {
    return { reason: "definite finding cites no existing evidence or citation id" };
  }
  const nextSteps: NextStep[] = [];
  for (const step of Array.isArray(shape.nextSteps) ? shape.nextSteps : []) {
    if (
      !step ||
      typeof step !== "object" ||
      !step.action ||
      typeof step.action["en-US"] !== "string" ||
      typeof step.action["zh-CN"] !== "string"
    ) {
      continue;
    }
    nextSteps.push({
      action: { "en-US": step.action["en-US"], "zh-CN": step.action["zh-CN"] },
      // Keep the guidance text but never surface an invented command path.
      ...(typeof step.command === "string" && isKnownCommand(step.command, knownCommands)
        ? { command: step.command }
        : {}),
      ...(typeof step.url === "string" ? { url: step.url } : {}),
      ...(step.risk === "read" || step.risk === "write-user-exec" ? { risk: step.risk } : {}),
    });
  }
  return {
    finding: {
      label: shape.label,
      status,
      reasonCode,
      conclusion: { "en-US": conclusion["en-US"], "zh-CN": conclusion["zh-CN"] },
      evidenceRefs,
      citationRefs,
      nextSteps,
    },
  };
}

/**
 * Validate findings one by one: a single malformed finding must not discard
 * the whole batch. Returns undefined only when the response has no findings
 * array at all.
 */
function validateLlmFindings(
  parsed: { findings?: unknown },
  evidence: readonly Evidence[],
  citations: readonly Citation[],
  knownCommands: readonly string[],
): ValidatedFindings | undefined {
  if (!Array.isArray(parsed.findings) || parsed.findings.length === 0) return undefined;
  const evidenceIds = new Set(evidence.map((item) => item.id));
  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  const citationIds = new Set(citations.map((item) => item.id));
  const findings: Finding[] = [];
  const rejected: FindingRejection[] = [];
  for (const [index, raw] of parsed.findings.entries()) {
    const outcome = validateOneFinding(raw, evidenceIds, citationIds, knownCommands);
    if ("finding" in outcome) {
      const finding = outcome.finding;
      // "no_data" describes the telemetry window; matched docs sections are
      // not window-scoped, so the reason code would mislabel the finding.
      if (finding.label === "documentation" && finding.reasonCode === "no_data") {
        const hasHits = finding.evidenceRefs.some((ref) => {
          const item = evidenceById.get(ref);
          if (!item || item.tool !== "knowledge.wiki-search") return false;
          const raw = item.raw as { hits?: unknown[] } | null;
          return (
            raw !== null &&
            typeof raw === "object" &&
            Array.isArray(raw.hits) &&
            raw.hits.length > 0
          );
        });
        if (hasHits) finding.reasonCode = "unverified";
      }
      findings.push(finding);
    } else rejected.push({ index, reason: outcome.reason });
  }
  return { findings, rejected };
}

function rejectionSummary(rejected: readonly FindingRejection[]): string {
  return rejected
    .slice(0, 3)
    .map((item) => `#${item.index + 1}: ${item.reason}`)
    .join("; ");
}

export interface SynthesisInput {
  evidence: readonly Evidence[];
  citations: readonly Citation[];
  /** evidenceId → finding label, from the executed plan. */
  labels: Readonly<Record<string, DoctorLabel>>;
  /** Executed collection steps (command path + status) so the LLM won't replay them. */
  executed?: readonly { command: string; status: string }[];
  /**
   * Command paths nextSteps may suggest; defaults to the baseline manifest
   * plus the fixed recovery commands. Orchestrators pass the host's effective
   * tool surface so derived tools (billing, usage, ...) survive validation.
   */
  knownCommands?: readonly string[];
  locale: DoctorLocale;
  question?: string;
  llm?: LLMClient;
  signal?: AbortSignal;
}

export interface SynthesisOutcome {
  findings: Finding[];
  /** One overall verdict for the whole diagnosis (coherent prose answer). */
  conclusion?: { "en-US": string; "zh-CN": string };
  degraded: boolean;
  degradation?: Degradation;
}

/**
 * Flatten per-finding conclusions into one overall prose answer: strip each
 * line's local numbering and join the sentences into a connected paragraph,
 * so the user-facing verdict reads as one explanation rather than a list.
 * Empty findings yield undefined.
 */
export function mergeFindingConclusions(
  findings: readonly Finding[],
): { "en-US": string; "zh-CN": string } | undefined {
  if (findings.length === 0) return undefined;
  const flatten = (locale: DoctorLocale): string => {
    const sentences: string[] = [];
    for (const finding of findings) {
      for (const line of finding.conclusion[locale].split("\n")) {
        const text = line.replace(/^\s*\d+[.、)]\s*/, "").trim();
        if (text) sentences.push(text);
      }
    }
    return sentences.join(locale === "zh-CN" ? "" : " ");
  };
  return { "en-US": flatten("en-US"), "zh-CN": flatten("zh-CN") };
}

/** The LLM's top-level overall conclusion; malformed shapes fall back to merge. */
function validateOverallConclusion(raw: unknown): { "en-US": string; "zh-CN": string } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const shape = raw as { "en-US"?: unknown; "zh-CN"?: unknown };
  if (typeof shape["en-US"] !== "string" || typeof shape["zh-CN"] !== "string") return undefined;
  if (!shape["en-US"].trim() || !shape["zh-CN"].trim()) return undefined;
  return { "en-US": shape["en-US"], "zh-CN": shape["zh-CN"] };
}

const EVIDENCE_RAW_LIMIT = 4000;
/** Knowledge evidence carries verbatim doc sections; it needs a larger budget. */
const KNOWLEDGE_EVIDENCE_RAW_LIMIT = 12000;

function evidenceForPrompt(
  evidence: readonly Evidence[],
  labels: Readonly<Record<string, DoctorLabel>>,
): unknown[] {
  return evidence.map((item) => {
    const serialized = JSON.stringify(item.raw ?? null);
    const limit =
      item.tool === "knowledge.wiki-search" ||
      item.tool === "knowledge.web-search" ||
      item.tool === "knowledge.error-route"
        ? KNOWLEDGE_EVIDENCE_RAW_LIMIT
        : EVIDENCE_RAW_LIMIT;
    return {
      id: item.id,
      label: labels[item.id],
      tool: item.tool,
      query: item.query,
      coverage: item.coverage,
      raw:
        serialized.length > limit
          ? `${serialized.slice(0, limit)}…[truncated]`
          : (item.raw ?? null),
    };
  });
}

/** LLM synthesis with deterministic fallback; never throws for LLM failures. */
export async function synthesizeFindings(input: SynthesisInput): Promise<SynthesisOutcome> {
  const knownCommands = input.knownCommands ?? KNOWN_COMMAND_PATHS;
  const fallback = () => synthesizeDeterministic(input.evidence, input.labels, input.locale);
  if (!input.llm || input.evidence.length === 0) {
    const findings = fallback();
    return { findings, conclusion: mergeFindingConclusions(findings), degraded: true };
  }
  const messages: Message[] = [
    {
      role: "system",
      content:
        "You synthesize a cloud model-service diagnosis report from collected evidence. Rules: " +
        "(1) use ONLY labels from the provided vocabulary, one finding per label; " +
        "(2) status is pass/warn/fail/unknown; " +
        "(3) missing or unavailable data => status unknown with reasonCode (not_run/no_permission/timeout/no_data/unverified), NEVER zero or pass; " +
        "(4) every pass/warn/fail finding must cite existing evidence ids from evidenceIds in evidenceRefs (documentation/error-route answers may instead cite existing citationIds in citationRefs); " +
        "(5) server error messages must be quoted verbatim, never rewritten; " +
        '(6) conclusion MUST be an object with non-empty en-US and zh-CN strings; write each string as a concise numbered list ("1. …\\n2. …"), at most 4 points, each point one short sentence stating the key fact or verdict — no long paragraphs, no preamble; ' +
        "(7) evidenceRefs, citationRefs and nextSteps MUST be JSON arrays, never objects; " +
        '(8) nextSteps actions are bilingual objects; command MUST be one of allowedCommands (arguments may follow), otherwise omit command and keep the guidance in action; mark user-executed writes risk write-user-exec; action text is a plain imperative sentence — never embed ordinal prefixes such as "第一步", "Step 1" or "1." (all findings\' steps are merged into one globally numbered list, so inner ordinals mislead); ' +
        "(9) if the question asks how to do something, still judge the evidence and put the how-to guidance into nextSteps; " +
        "(10) knowledge.wiki-search evidence carries verbatim documentation sections and model catalog records in raw.hits (each hit has a citationId); answer capability/how-to questions grounded in those docs, cite the matching citationIds in citationRefs, and when the docs support a definite answer (including that a model or flag is not documented or not listed) use status pass with those citationIds; use status unknown only when the docs give no usable information — never guess; when the docs list supported models (e.g. prime variants in the catalog) and the asked model is absent from that list, state explicitly that current docs do not list it as supported; for documentation findings with matched hits never use reasonCode no_data (that refers to the telemetry window) — use unverified. " +
        "(11) knowledge.error-route evidence carries authoritativeExcerpt: verbatim error-code entries with documented causes and solutions; when the user asks how to handle an error, build an ordered troubleshooting chain in nextSteps grounded in those entries plus the live evidence (identify the exact error code from error distribution or request samples, check its documented cause, then apply the documented solution such as quota check/adjustment or backoff retry) — express the order through the array order only, never through ordinal words in the action text; cite the matching citationIds in citationRefs, and keep server messages verbatim. " +
        '(12) conclusions and next-step actions are user-facing prose: never embed internal parameters such as raw epoch timestamps, window start/end values, workspace ids or evidence/citation ids (they stay in the JSON report); refer to the look-back window in words only (e.g. "the past 7 days"). Never narrate the retrieval/diagnosis pipeline itself — no "本次检索到的文档只覆盖…", "命中的段落", "检索未覆盖", "the docs I retrieved only cover…" or similar process talk. State the substantive answer, and express any genuine uncertainty in business terms from the user\'s standpoint (e.g. "控制台是否强制添加 AI 标识，以控制台生成设置为准，可向官方确认"), never as a report of what the retrieval did or did not find. ' +
        '(13) also reply with a top-level "conclusion" object (non-empty en-US and zh-CN): ONE final answer to the question in coherent prose — a short connected paragraph (2-5 sentences: the verdict first, then the key supporting facts and caveats), NEVER a numbered or bulleted list; this holds for free-form questions and for error-code/wiki answers alike. The per-finding conclusions remain the detailed breakdown. ' +
        "(14) nextSteps are follow-ups for the USER, not a replay of your own collection: never suggest re-running a command listed in executed with status ok whose result is already reflected in the conclusions; for unavailable sources (no_data/error/timeout/no_permission) you may suggest re-collecting, phrased as a retry or a different time window; prefer concrete user-side actions (code/config changes, quota adjustment, contacting support). Budget: at most 3 nextSteps TOTAL across all findings, most important first. " +
        "(15) knowledge.web-search evidence (raw.answer, raw.authoritative=false) is a NON-authoritative network lead used only when local docs missed: you may relay it to avoid leaving the user empty-handed, but you MUST label it as unverified internet information, advise confirming against official Bailian docs/console, cite its web citationId, and never present it as an official fact or use status pass on it alone — use status unknown with reasonCode unverified. " +
        "(16) The asker is a Bailian PLATFORM USER, not necessarily a local CLI operator: answer from the user's standpoint (console, API, account, billing, model capability). Do NOT default to inspecting or changing the local bl CLI config/credentials unless the question is explicitly about the CLI itself; e.g. 'I lost my API Key' is about recovering it in the console, not reading local config. " +
        'Reply as JSON: {"conclusion": {"en-US": "...", "zh-CN": "..."}, "findings": [{"label": "quota-pressure", "status": "warn", "reasonCode": null, ' +
        '"conclusion": {"en-US": "...", "zh-CN": "..."}, "evidenceRefs": ["ev-1"], "citationRefs": [], ' +
        '"nextSteps": [{"action": {"en-US": "...", "zh-CN": "..."}, "command": "monitor quota list", "risk": "read"}]}]}.',
    },
    {
      role: "user",
      content: JSON.stringify({
        question: input.question,
        vocabulary: Object.keys(
          Object.fromEntries(input.evidence.map((item) => [input.labels[item.id], true])),
        ),
        evidenceIds: input.evidence.map((item) => item.id),
        executed: input.executed ?? [],
        allowedCommands: knownCommands,
        citations: input.citations,
        evidence: evidenceForPrompt(input.evidence, input.labels),
      }),
    },
  ];
  try {
    const parsed = await input.llm.chatJson<{ findings?: unknown; conclusion?: unknown }>(
      messages,
      {
        stage: "doctor-synthesize",
        signal: input.signal,
      },
    );
    const overall = validateOverallConclusion(parsed.conclusion);
    const validated = validateLlmFindings(parsed, input.evidence, input.citations, knownCommands);
    if (!validated) {
      const findings = fallback();
      return {
        findings,
        conclusion: mergeFindingConclusions(findings),
        degraded: true,
        degradation: {
          stage: "synthesize",
          fallback: "deterministic-findings",
          kind: "invalid_findings",
          message: "LLM response contained no findings array; reporting facts only.",
        },
      };
    }
    if (validated.findings.length > 0) {
      const conclusion = overall ?? mergeFindingConclusions(validated.findings);
      // Partial adoption: keep every validated finding; report the rejects.
      if (validated.rejected.length === 0) {
        return { findings: validated.findings, conclusion, degraded: false };
      }
      return {
        findings: validated.findings,
        conclusion,
        degraded: false,
        degradation: {
          stage: "synthesize",
          fallback: "partial-findings",
          kind: "invalid_findings",
          message:
            `${validated.rejected.length} of ${validated.findings.length + validated.rejected.length} LLM findings failed validation ` +
            `(${rejectionSummary(validated.rejected)}); kept the validated ones.`,
        },
      };
    }
    const findings = fallback();
    return {
      findings,
      conclusion: mergeFindingConclusions(findings),
      degraded: true,
      degradation: {
        stage: "synthesize",
        fallback: "deterministic-findings",
        kind: "invalid_findings",
        message: `all ${validated.rejected.length} LLM findings failed validation (${rejectionSummary(validated.rejected)}); reporting facts only.`,
      },
    };
  } catch (error) {
    const findings = fallback();
    return {
      findings,
      conclusion: mergeFindingConclusions(findings),
      degraded: true,
      degradation: {
        stage: "synthesize",
        fallback: "deterministic-findings",
        kind: "llm_unavailable",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}
