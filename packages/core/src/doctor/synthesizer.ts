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
import type {
  Citation,
  DoctorLocale,
  Evidence,
  Finding,
  FindingStatus,
  NextStep,
  ReasonCode,
} from "./types.ts";

const FINDING_STATUSES: readonly FindingStatus[] = ["pass", "warn", "fail", "unknown"];
const REASON_CODES: readonly Exclude<ReasonCode, null>[] = [
  "not_run",
  "not_applicable",
  "no_permission",
  "timeout",
  "no_data",
  "unverified",
];

/** Map a tool status to the finding reason code used when it cannot conclude. */
export function reasonCodeForToolStatus(status: string): ReasonCode {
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
function reasonCodeForMissing(missing: string | undefined): ReasonCode {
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
    const usable = items.filter((item) => item.coverage.missing.length === 0);
    const allEmpty = usable.length > 0 && usable.every(evidenceIsEmptyArray);
    const status: FindingStatus = allEmpty ? "pass" : "unknown";
    const reasonCode: ReasonCode = allEmpty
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

function validateLlmFindings(
  parsed: { findings?: LlmFindingShape[] },
  evidence: readonly Evidence[],
  citations: readonly Citation[],
): Finding[] | undefined {
  if (!Array.isArray(parsed.findings) || parsed.findings.length === 0) return undefined;
  const evidenceIds = new Set(evidence.map((item) => item.id));
  const citationIds = new Set(citations.map((item) => item.id));
  const findings: Finding[] = [];
  for (const raw of parsed.findings) {
    // LLM output is untrusted: a non-object entry must fail validation, not crash.
    if (!raw || typeof raw !== "object") return undefined;
    if (typeof raw.label !== "string" || !isDoctorLabel(raw.label)) return undefined;
    if (typeof raw.status !== "string" || !FINDING_STATUSES.includes(raw.status as FindingStatus)) {
      return undefined;
    }
    const status = raw.status as FindingStatus;
    let reasonCode: ReasonCode = null;
    if (raw.reasonCode != null) {
      if (
        typeof raw.reasonCode !== "string" ||
        !REASON_CODES.includes(raw.reasonCode as Exclude<ReasonCode, null>)
      ) {
        return undefined;
      }
      reasonCode = raw.reasonCode as ReasonCode;
    }
    if (status === "unknown" && reasonCode === null) reasonCode = "unverified";
    const conclusion = raw.conclusion;
    if (
      !conclusion ||
      typeof conclusion["en-US"] !== "string" ||
      typeof conclusion["zh-CN"] !== "string" ||
      !conclusion["en-US"].trim() ||
      !conclusion["zh-CN"].trim()
    ) {
      return undefined;
    }
    const evidenceRefs = (Array.isArray(raw.evidenceRefs) ? raw.evidenceRefs : []).filter((ref) =>
      evidenceIds.has(ref),
    );
    const citationRefs = (Array.isArray(raw.citationRefs) ? raw.citationRefs : []).filter((ref) =>
      citationIds.has(ref),
    );
    if (status !== "unknown" && evidenceRefs.length === 0) return undefined;
    const nextSteps: NextStep[] = [];
    for (const step of Array.isArray(raw.nextSteps) ? raw.nextSteps : []) {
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
        ...(typeof step.command === "string" ? { command: step.command } : {}),
        ...(typeof step.url === "string" ? { url: step.url } : {}),
        ...(step.risk === "read" || step.risk === "write-user-exec" ? { risk: step.risk } : {}),
      });
    }
    findings.push({
      label: raw.label,
      status,
      reasonCode,
      conclusion: { "en-US": conclusion["en-US"], "zh-CN": conclusion["zh-CN"] },
      evidenceRefs,
      citationRefs,
      nextSteps,
    });
  }
  return findings;
}

export interface SynthesisInput {
  evidence: readonly Evidence[];
  citations: readonly Citation[];
  /** evidenceId → finding label, from the executed plan. */
  labels: Readonly<Record<string, DoctorLabel>>;
  locale: DoctorLocale;
  question?: string;
  llm?: LLMClient;
  signal?: AbortSignal;
}

export interface SynthesisOutcome {
  findings: Finding[];
  degraded: boolean;
  degradation?: Degradation;
}

const EVIDENCE_RAW_LIMIT = 4000;

function evidenceForPrompt(
  evidence: readonly Evidence[],
  labels: Readonly<Record<string, DoctorLabel>>,
): unknown[] {
  return evidence.map((item) => {
    const serialized = JSON.stringify(item.raw ?? null);
    return {
      id: item.id,
      label: labels[item.id],
      tool: item.tool,
      query: item.query,
      coverage: item.coverage,
      raw:
        serialized.length > EVIDENCE_RAW_LIMIT
          ? `${serialized.slice(0, EVIDENCE_RAW_LIMIT)}…[truncated]`
          : (item.raw ?? null),
    };
  });
}

/** LLM synthesis with deterministic fallback; never throws for LLM failures. */
export async function synthesizeFindings(input: SynthesisInput): Promise<SynthesisOutcome> {
  const fallback = () => synthesizeDeterministic(input.evidence, input.labels, input.locale);
  if (!input.llm || input.evidence.length === 0) {
    return { findings: fallback(), degraded: true };
  }
  const messages: Message[] = [
    {
      role: "system",
      content:
        "You synthesize a cloud model-service diagnosis report from collected evidence. Rules: " +
        "(1) only labels from the provided vocabulary; (2) status is pass/warn/fail/unknown; " +
        "(3) missing or unavailable data => status unknown with reasonCode (not_run/no_permission/timeout/no_data/unverified), NEVER zero or pass; " +
        "(4) every pass/warn/fail finding must cite existing evidence ids in evidenceRefs; " +
        "(5) server error messages must be quoted verbatim, never rewritten; " +
        "(6) conclusion must be an object with non-empty en-US and zh-CN strings; " +
        "(7) nextSteps actions are bilingual objects; command is a CLI command path without binary prefix; mark user-executed writes risk write-user-exec. " +
        'Reply as JSON: {"findings": [{label, status, reasonCode, conclusion, evidenceRefs, citationRefs, nextSteps}]}.',
    },
    {
      role: "user",
      content: JSON.stringify({
        question: input.question,
        vocabulary: Object.keys(
          Object.fromEntries(input.evidence.map((item) => [input.labels[item.id], true])),
        ),
        citations: input.citations,
        evidence: evidenceForPrompt(input.evidence, input.labels),
      }),
    },
  ];
  try {
    const parsed = await input.llm.chatJson<{ findings?: LlmFindingShape[] }>(messages, {
      stage: "doctor-synthesize",
      signal: input.signal,
    });
    const findings = validateLlmFindings(parsed, input.evidence, input.citations);
    if (findings) return { findings, degraded: false };
    return {
      findings: fallback(),
      degraded: true,
      degradation: {
        stage: "synthesize",
        fallback: "deterministic-findings",
        kind: "invalid_findings",
        message: "LLM findings failed validation; reporting facts only.",
      },
    };
  } catch (error) {
    return {
      findings: fallback(),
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
