/**
 * Planner: produce a single-pass evidence plan (M2 has no replanning).
 *
 * The deterministic menu is the source of truth for which tools back which
 * finding label. With an LLM available the planner may reorder / trim the menu
 * and refine args, but every step is validated against the tool whitelist and
 * the label vocabulary; any failure falls back to the full deterministic menu.
 */
import type { Degradation, LLMClient, Message } from "../advisor/engine/types.ts";
import { extractErrorCode, extractHttpStatus } from "./knowledge.ts";
import { isDoctorLabel, type DoctorLabel } from "./label-vocab.ts";
import { DOCTOR_TOOL_MANIFEST } from "./tool-manifest.ts";
import type {
  DoctorRequest,
  Plan,
  PlanStep,
  ResolvedWindow,
  StopCriteria,
  ToolInvocationSpec,
} from "./types.ts";

export const MAX_TOOL_CALLS = 24;

/** Upper bound for the agent-selected look-back window. */
export const MAX_WINDOW_DAYS = 30;

export function defaultStop(): StopCriteria {
  return {
    maxTurns: 1,
    maxToolCalls: MAX_TOOL_CALLS,
    groundedFinding: true,
    gapReached: false,
    budgetExhausted: false,
  };
}

export interface MenuEntry {
  label: DoctorLabel;
  invocation: ToolInvocationSpec;
}

function windowArgs(window: ResolvedWindow): Record<string, unknown> {
  return { startTime: String(window.start), endTime: String(window.end) };
}

/** Billing and usage commands take inclusive calendar days, not epoch ms. */
function dateArgs(window: ResolvedWindow): Record<string, unknown> {
  const day = (epochMs: number) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: window.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(epochMs));
  return { start: day(window.start), end: day(window.end - 1) };
}

const COST_QUESTION = /费用|消费|金额|账单|成本|spend|cost|bill(?:ing)?|amount|invoice/i;
const USAGE_QUESTION = /用量|调用量|调用次数|token|usage|calls?\b|requests?\b/i;

/** Deterministic tool menu per command — also the fallback plan body. */
export function buildToolMenu(request: DoctorRequest, window: ResolvedWindow): MenuEntry[] {
  const time = windowArgs(window);
  const model = request.target.model;
  const menu: MenuEntry[] = [];
  const push = (label: DoctorLabel, tool: string, args: Record<string, unknown>, expect?: string) =>
    menu.push({ label, invocation: { tool, args, ...(expect ? { expect } : {}) } });

  switch (request.command) {
    case "doctor.model": {
      if (model) {
        push(
          "availability",
          "model.search",
          { keyword: model, limit: 5 },
          "model exists and is listed",
        );
        push("error-distribution", "monitor.errors", { model, ...time }, "failure codes in window");
        push(
          "traffic-latency",
          "monitor.metrics",
          {
            metric: "model_call_count,model_call_failed_count,model_call_429_count",
            model,
            ...time,
          },
          "call volume and failures",
        );
        push(
          "traffic-latency",
          "monitor.metrics",
          { metric: "model_call_duration,model_first_token_duration", agg: "p99", model, ...time },
          "latency percentiles",
        );
        push("quota-pressure", "quota.list", { model }, "configured RPM/TPM limits");
        push("quota-pressure", "quota.check", { model }, "recent quota usage");
        push("entitlement", "usage.free", { model }, "free quota remaining");
        push("entitlement", "usage.token-plan", {}, "token plan entitlement");
        push("entitlement", "usage.coding-plan", {}, "coding plan entitlement");
        push("evidence-availability", "log.status", {}, "log switches on");
        push(
          "evidence-availability",
          "monitor.delivery-status",
          {},
          "telemetry delivery authorized",
        );
        push("deprecation", "model.list", { model }, "lifecycle / deprecation fields");
        if (request.deep) {
          push(
            "failure-samples",
            "log.inference-list",
            { model, maxResults: 20, ...time },
            "recent request samples",
          );
        }
      }
      break;
    }
    case "doctor.endpoint": {
      const endpointId = request.target.endpointId;
      if (endpointId) {
        push(
          "endpoint-mapping",
          "deploy.get",
          { deployedModel: endpointId },
          "map endpoint to model/workspace",
        );
        push("endpoint-mapping", "deploy.instances", {}, "instance list for cross-check");
        push("capacity", "deploy.capacity-list", {}, "provisioned capacity instances");
        push("credentials", "auth.status", {}, "credential domains present");
      }
      break;
    }
    case "doctor.error": {
      push(
        "error-distribution",
        "monitor.errors",
        { ...(model ? { model } : {}), ...time },
        "failure codes in window",
      );
      push(
        "traffic-latency",
        "monitor.metrics",
        {
          metric: "model_call_count,model_call_failed_count,model_call_429_count",
          ...(model ? { model } : {}),
          ...time,
        },
        "call volume and failures",
      );
      push("quota-pressure", "quota.check", model ? { model } : {}, "recent quota usage");
      if (request.evidence.requestId) {
        push(
          "failure-samples",
          "log.inference-get",
          { requestId: request.evidence.requestId },
          "the failed request record",
        );
      } else if (model) {
        push(
          "failure-samples",
          "log.inference-list",
          { model, maxResults: 20, ...time },
          "recent request samples",
        );
      }
      break;
    }
    case "doctor": {
      push("credentials", "auth.status", {}, "credential domains present");
      push("credentials", "config.show", {}, "effective configuration");
      push("error-distribution", "monitor.errors", { ...time }, "failure codes in window");
      push(
        "traffic-latency",
        "monitor.metrics",
        { metric: "model_call_count,model_call_failed_count,model_call_429_count", ...time },
        "call volume and failures",
      );
      push("quota-pressure", "quota.list", {}, "configured RPM/TPM limits");
      push("quota-pressure", "quota.check", {}, "recent quota usage");
      push("entitlement", "usage.free", {}, "free quota remaining");
      push("evidence-availability", "log.status", {}, "log switches on");
      if (request.evidence.requestId) {
        push(
          "failure-samples",
          "log.inference-get",
          { requestId: request.evidence.requestId },
          "the failed request record",
        );
      }
      // Free-form questions about usage or spend: derived read-only commands
      // answer them directly; the planner may drop everything else.
      if (request.question && USAGE_QUESTION.test(request.question)) {
        push("traffic-latency", "usage.models", dateArgs(window), "per-model usage rows");
        push("traffic-latency", "usage.overview", dateArgs(window), "usage totals");
      }
      if (request.question && COST_QUESTION.test(request.question)) {
        push(
          "cost",
          "billing.trend",
          { groupBy: "base-model", topNum: 10, ...dateArgs(window) },
          "spend grouped by base model, top 10",
        );
        push("cost", "billing.overview", dateArgs(window), "total spend");
      }
      break;
    }
    case "doctor.export":
    case "doctor.agent":
    case "doctor.auth":
    case "doctor.account":
      break;
  }
  return menu;
}

export function buildFallbackPlan(request: DoctorRequest, window: ResolvedWindow): Plan {
  const menu = buildToolMenu(request, window);
  const steps: PlanStep[] = menu.map((entry, index) => ({
    id: `step-${index + 1}`,
    kind: "tool",
    label: entry.label,
    invocation: entry.invocation,
  }));
  if (
    request.command === "doctor.error" &&
    (request.evidence.code || request.evidence.http !== undefined)
  ) {
    steps.unshift({
      id: "step-knowledge",
      kind: "knowledge",
      label: "error-route",
      knowledgeQuery: request.evidence.code ?? "",
    });
  }
  return {
    steps,
    stop: defaultStop(),
    rationale: "deterministic evidence menu for the requested diagnostic target",
  };
}

interface LlmPlanShape {
  rationale?: string;
  days?: number;
  steps?: { label?: string; tool?: string; args?: Record<string, unknown>; expect?: string }[];
}

/** Agent-chosen look-back days: round, clamp to 1–30; invalid falls back to default. */
function clampWindowDays(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const rounded = Math.round(value);
  if (rounded < 1) return undefined;
  return Math.min(rounded, MAX_WINDOW_DAYS);
}

function validateLlmPlan(
  parsed: LlmPlanShape,
  request: DoctorRequest,
  window: ResolvedWindow,
  allowedTools: ReadonlySet<string>,
): Plan | undefined {
  if (!Array.isArray(parsed.steps)) return undefined;
  if (parsed.steps.length > MAX_TOOL_CALLS) return undefined;
  // A free-form documentation question needs no account telemetry: an empty tool
  // plan is valid there (the wiki lookup is added separately), not a failure.
  const allowEmpty = request.command === "doctor" && Boolean(request.question);
  if (parsed.steps.length === 0 && !allowEmpty) return undefined;
  const steps: PlanStep[] = [];
  for (const [index, step] of parsed.steps.entries()) {
    if (typeof step.tool !== "string" || !allowedTools.has(step.tool)) return undefined;
    if (typeof step.label !== "string" || !isDoctorLabel(step.label)) return undefined;
    if (
      step.args !== undefined &&
      (typeof step.args !== "object" || step.args === null || Array.isArray(step.args))
    ) {
      return undefined;
    }
    steps.push({
      id: `step-${index + 1}`,
      kind: "tool",
      label: step.label,
      invocation: {
        tool: step.tool,
        args: step.args ?? {},
        ...(step.expect ? { expect: step.expect } : {}),
      },
    });
  }
  const fallback = buildFallbackPlan(request, window);
  const windowDays = clampWindowDays(parsed.days);
  return {
    steps,
    stop: fallback.stop,
    rationale:
      typeof parsed.rationale === "string" ? parsed.rationale : "llm-planned evidence menu",
    ...(windowDays !== undefined ? { windowDays } : {}),
  };
}

export interface PlanOutcome {
  plan: Plan;
  degradation?: Degradation;
}

/**
 * Knowledge steps are deterministic, never left to the LLM's discretion:
 * free-form questions always consult the docs wiki, and an error code or an
 * HTTP status mentioned in the question/message always routes against the
 * error-code table. Prepended after planning so an LLM plan cannot trim the
 * knowledge source away.
 */
function withKnowledgeSteps(plan: Plan, request: DoctorRequest): Plan {
  const steps = [...plan.steps];
  if (request.command === "doctor") {
    if (request.question) {
      steps.unshift({
        id: "step-wiki",
        kind: "knowledge",
        label: "documentation",
        knowledgeQuery: request.question,
        knowledgeScope: "wiki-search",
      });
    }
    const code =
      request.evidence.code ?? (request.question ? extractErrorCode(request.question) : undefined);
    const http =
      request.evidence.http ?? (request.question ? extractHttpStatus(request.question) : undefined);
    if (code !== undefined || http !== undefined) {
      steps.unshift({
        id: "step-error-route",
        kind: "knowledge",
        label: "error-route",
        knowledgeQuery: code ?? "",
        ...(http !== undefined ? { knowledgeHttp: http } : {}),
      });
    }
  }
  if (
    request.command === "doctor.error" &&
    (request.evidence.code || request.evidence.http !== undefined) &&
    !steps.some((step) => step.kind === "knowledge" && step.knowledgeScope !== "wiki-search")
  ) {
    steps.unshift({
      id: "step-knowledge",
      kind: "knowledge",
      label: "error-route",
      knowledgeQuery: request.evidence.code ?? "",
    });
  }
  return { ...plan, steps };
}

/** Plan with the LLM when available; always fall back to the deterministic menu. */
export async function createPlan(
  request: DoctorRequest,
  window: ResolvedWindow,
  llm?: LLMClient,
  signal?: AbortSignal,
  allowedTools: ReadonlySet<string> = new Set(DOCTOR_TOOL_MANIFEST.map((entry) => entry.tool)),
): Promise<PlanOutcome> {
  const fallback = withKnowledgeSteps(buildFallbackPlan(request, window), request);
  if (!llm) return { plan: fallback };
  const menu = buildToolMenu(request, window);
  // Free-form questions may also use derived read-only tools outside the menu
  // (billing, knowledge, deploy, ...). Exact ids only: the LLM never invents.
  const freeForm = request.command === "doctor" && Boolean(request.question);
  const menuTools = new Set(menu.map((entry) => entry.invocation.tool));
  const extraTools = freeForm
    ? [...allowedTools].filter((tool) => !menuTools.has(tool)).sort()
    : [];
  const messages: Message[] = [
    {
      role: "system",
      content:
        "You plan read-only evidence collection for a cloud model-service diagnosis. " +
        "Choose steps ONLY from the provided menu (same tool names); you may drop irrelevant steps or refine args, never invent tools. " +
        "Documentation wiki lookup is added automatically for free-form questions; do not plan it. " +
        "billing.* and usage.* steps take start/end as YYYY-MM-DD (copy them from windowDates or the question); never pass startTime/endTime to them. " +
        'Reply as JSON: {"rationale": string, "days"?: number, "steps": [{"label": string, "tool": string, "args": object, "expect": string}]}. ' +
        `Set "days" (integer 1-${MAX_WINDOW_DAYS}) to the look-back window that fits the question; omit it for the 7-day default. ` +
        "Keep every label from the menu vocabulary. Do not request write operations.",
    },
    {
      role: "user",
      content: JSON.stringify({
        command: request.command,
        question: request.question,
        evidence: request.evidence,
        target: request.target,
        deep: request.deep,
        windowDates: dateArgs(window),
        menu: menu.map((entry) => ({ label: entry.label, ...entry.invocation })),
        ...(extraTools.length ? { extraTools } : {}),
      }),
    },
  ];
  try {
    const parsed = await llm.chatJson<LlmPlanShape>(messages, { stage: "doctor-plan", signal });
    const plan = validateLlmPlan(parsed, request, window, allowedTools);
    if (plan) return { plan: withKnowledgeSteps(plan, request) };
    return {
      plan: fallback,
      degradation: {
        stage: "plan",
        fallback: "deterministic-menu",
        kind: "invalid_plan",
        message: "LLM plan failed whitelist validation; using the deterministic evidence menu.",
      },
    };
  } catch (error) {
    return {
      plan: fallback,
      degradation: {
        stage: "plan",
        fallback: "deterministic-menu",
        kind: "llm_unavailable",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}
