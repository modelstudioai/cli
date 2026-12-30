/**
 * Diagnostic orchestrator: plan → execute → synthesize → ground → report.
 *
 * M2 runs a single pass (no replanning): the plan comes from the LLM when
 * available and always falls back to the deterministic tool menu. Steps run
 * serially under a tool-call budget and an optional abort signal; missing
 * credentials demote a step to `not_run` instead of failing the run.
 */
import type { Degradation, LLMClient } from "../advisor/engine/types.ts";
import { createEvidenceStore, evidenceQuery } from "./evidence.ts";
import { groundFindings } from "./grounding.ts";
import { buildHandoff, type HandoffOptions } from "./handoff.ts";
import {
  ERROR_HTTP_FALLBACK,
  loadWikiErrorDoc,
  parseErrorRouteDoc,
  readWikiAnchor,
  routeError,
  WIKI_ERROR_DOC_RELATIVE,
} from "./knowledge.ts";
import { isDoctorLabel, type DoctorLabel } from "./label-vocab.ts";
import { createPlan, defaultStop } from "./planner.ts";
import { retrieveDocs } from "./docs-loop.ts";
import { buildReport } from "./report.ts";
import { mergeFindingConclusions, synthesizeFindings } from "./synthesizer.ts";
import { indexToolManifest } from "./tool-manifest.ts";
import { resolveDiagnosticWindow } from "./window.ts";
import type {
  Citation,
  CredentialState,
  DeclarationSet,
  DoctorProgressEvent,
  DoctorReport,
  DoctorRequest,
  DoctorTrajectoryEvent,
  Evidence,
  Finding,
  IdentityView,
  Plan,
  PlanStep,
  ResolvedWindow,
  ToolCallResult,
  ToolManifestEntry,
  ToolHost,
} from "./types.ts";

export interface DiagnosticDeps {
  toolHost: ToolHost;
  identity: IdentityView;
  credentials: CredentialState;
  window: ResolvedWindow;
  declarations: DeclarationSet;
  locale: "en-US" | "zh-CN";
  llm?: LLMClient;
  signal?: AbortSignal;
  now?: () => string;
  skillsDir?: string;
  handoff?: Omit<HandoffOptions, "locale">;
  /** Live business-level progress; the product layer renders human text. */
  onProgress?: (event: DoctorProgressEvent) => void;
}

const MAX_CITATIONS = 12;

/** Commands outside the tool surface that nextSteps may still suggest. */
const KNOWN_NEXT_STEP_COMMANDS: readonly string[] = [
  "auth login",
  "monitor quota update",
  "skill init",
];

/** Human-facing command path for a plan step (product-independent). */
function stepCommand(step: PlanStep, manifest: ReadonlyMap<string, ToolManifestEntry>): string {
  if (step.kind === "knowledge") {
    if (step.knowledgeScope === "wiki-search") return "docs wiki search";
    if (step.knowledgeScope === "web-search") return "web search";
    return "error-code wiki";
  }
  if (step.kind === "tool" && step.invocation) {
    const entry = manifest.get(step.invocation.tool);
    return entry ? entry.commandPath.join(" ") : step.invocation.tool;
  }
  return step.label ?? step.kind;
}

interface KnowledgeOutcome {
  evidence: Evidence;
  citations: Citation[];
  hits: number;
  degradation?: Degradation;
}

/** Route an error code against the installed wiki; never touches the network. */
function runKnowledgeStep(
  query: string,
  http: number | undefined,
  store: ReturnType<typeof createEvidenceStore>,
  skillsDir?: string,
): KnowledgeOutcome {
  const load = loadWikiErrorDoc(skillsDir);
  const evidenceQueryRecord = evidenceQuery("knowledge error-route", {
    ...(query ? { code: query } : {}),
    ...(http !== undefined ? { http } : {}),
  });
  if (load.status !== "ok") {
    const evidence = store.add(
      {
        tool: "knowledge.error-route",
        status: "no_data",
        raw: { reason: load.status, path: load.path },
        query: evidenceQueryRecord,
      },
      { missing: ["wiki-skill"] },
    );
    return {
      evidence,
      citations: [],
      hits: 0,
      degradation: {
        stage: "knowledge",
        fallback: "http-fallback",
        kind: "wiki_unavailable",
        message: `wiki error doc ${load.status}: ${load.path}`,
      },
    };
  }
  const entries = parseErrorRouteDoc(load.markdown);
  const route = routeError(entries, { code: query || undefined, http }, load.markdown);
  const citations: Citation[] = route.entries.slice(0, MAX_CITATIONS).map((entry, index) => ({
    id: `cite-${index + 1}`,
    sourcePointer: `wiki:${WIKI_ERROR_DOC_RELATIVE}#L${entry.line}`,
    kind: "wiki",
  }));
  const evidence = store.add({
    tool: "knowledge.error-route",
    status: route.mode === "unknown" ? "no_data" : "ok",
    raw: {
      mode: route.mode,
      entries: route.entries,
      authoritativeExcerpt: route.authoritativeExcerpt ?? null,
      anchor: readWikiAnchor(skillsDir),
    },
    query: evidenceQueryRecord,
  });
  return { evidence, citations, hits: route.entries.length };
}

/**
 * General docs lookup for free-form questions: an LLM-driven retrieval loop
 * over the wiki skill, with a code-controlled web fallback when it misses.
 * Verbatim sections become evidence + citations; answering is the synthesizer's job.
 */
interface DocsSearchOutcome {
  evidence: Evidence;
  citations: Citation[];
  hits: number;
  scope: "wiki-search" | "web-search";
  degradations: Degradation[];
}

/** Pull the answer text out of a search.web model-mode McpToolResult envelope. */
function extractWebText(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "";
  const content = (raw as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  const texts: string[] = [];
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      texts.push((block as { text: string }).text);
    }
  }
  return texts.join("\n").trim();
}

/**
 * Network fallback: a chat model with built-in web search. The result is a
 * non-authoritative lead, labeled as such; it never overrides local docs.
 */
async function runWebSearchStep(
  searchText: string,
  store: ReturnType<typeof createEvidenceStore>,
  deps: DiagnosticDeps,
  window: ResolvedWindow,
): Promise<DocsSearchOutcome> {
  const query = evidenceQuery("search web", { query: searchText, mode: "model" }, window);
  let result: ToolCallResult;
  try {
    result = await deps.toolHost.call({
      tool: "search.web",
      args: { query: searchText, mode: "model" },
      window,
    });
  } catch (error) {
    result = {
      tool: "search.web",
      status: "error",
      error: { code: "GENERAL", message: error instanceof Error ? error.message : String(error) },
      query,
    };
  }
  const answer = extractWebText(result.raw);
  if (result.status === "ok" && answer) {
    const citation: Citation = {
      id: "cite-web-1",
      sourcePointer: `web:${searchText}`,
      kind: "web",
    };
    const evidence = store.add({
      tool: "knowledge.web-search",
      status: "ok",
      raw: { question: searchText, answer, source: "web-search", authoritative: false },
      query,
    });
    return { evidence, citations: [citation], hits: 1, scope: "web-search", degradations: [] };
  }
  const evidence = store.add({
    tool: "knowledge.web-search",
    status: result.status === "ok" ? "no_data" : result.status,
    raw: result.raw ?? (result.error ? { error: result.error } : null),
    query,
  });
  return {
    evidence,
    citations: [],
    hits: 0,
    scope: "web-search",
    degradations: [
      {
        stage: "knowledge",
        fallback: "no-docs",
        kind: "web_search_failed",
        message: result.error?.message ?? "web search returned no answer",
      },
    ],
  };
}

/** Retrieve docs via the LLM loop; fall back to web search when it misses. */
async function runDocsSearchStep(
  query: string,
  store: ReturnType<typeof createEvidenceStore>,
  deps: DiagnosticDeps,
  window: ResolvedWindow,
): Promise<DocsSearchOutcome> {
  const degradations: Degradation[] = [];
  if (!deps.llm) {
    // Documentation retrieval is an online LLM tool loop; there is no offline
    // fallback. Degrade honestly and point the user at resolving a key.
    const evidence = store.add(
      {
        tool: "knowledge.wiki-search",
        status: "no_data",
        raw: { question: query, hits: [], anchor: readWikiAnchor(deps.skillsDir) },
        query: evidenceQuery("knowledge wiki-search", { question: query }),
      },
      { missing: ["credential"] },
    );
    degradations.push({
      stage: "knowledge",
      fallback: "no-docs",
      kind: "llm_unavailable",
      message: "documentation retrieval needs an online LLM; run with an API key",
    });
    return { evidence, citations: [], hits: 0, scope: "wiki-search", degradations };
  }

  const retrieval = await retrieveDocs(query, deps.llm, store, {
    skillsDir: deps.skillsDir,
    signal: deps.signal,
  });
  degradations.push(...retrieval.degradations);
  if (retrieval.hits > 0) {
    return {
      evidence: retrieval.evidence,
      citations: retrieval.citations,
      hits: retrieval.hits,
      scope: "wiki-search",
      degradations,
    };
  }

  // Web search is the only network fallback; gate it on a resolved API key so
  // offline runs (no key) stay zero-network and degrade honestly.
  if (deps.credentials.apiKey !== "missing") {
    const web = await runWebSearchStep(query, store, deps, window);
    return { ...web, degradations: [...degradations, ...web.degradations] };
  }
  degradations.push({
    stage: "knowledge",
    fallback: "no-docs",
    kind: "web_unavailable",
    message: "docs retrieval found nothing; no API key for the web search fallback",
  });
  return {
    evidence: retrieval.evidence,
    citations: retrieval.citations,
    hits: 0,
    scope: "wiki-search",
    degradations,
  };
}

/** Credential gate: a missing domain demotes the call to not_run, never throws. */
function credentialBlocked(credential: string, credentials: CredentialState): boolean {
  if (credential === "console") return credentials.console === "missing";
  if (credential === "apiKey") return credentials.apiKey === "missing";
  return false;
}

export async function runDiagnostic(
  request: DoctorRequest,
  deps: DiagnosticDeps,
): Promise<DoctorReport> {
  const trajectory: DoctorTrajectoryEvent[] = [];
  const degradations: Degradation[] = [];
  const store = createEvidenceStore(deps.now);
  const labels: Record<string, DoctorLabel> = {};
  const citations: Citation[] = [];

  // Dry-run promises zero network: no LLM planning/synthesis, no tool calls.
  const llm = request.dryRun ? undefined : deps.llm;
  // The host owns the effective tool surface (baseline + derived); plan and
  // execute against exactly that set so the LLM never sees a phantom tool.
  const manifest = indexToolManifest(deps.toolHost.list());
  const planOutcome = await createPlan(
    request,
    deps.window,
    llm,
    deps.signal,
    new Set(manifest.keys()),
  );
  const plan: Plan = planOutcome.plan;
  if (planOutcome.degradation) degradations.push(planOutcome.degradation);
  // The planner owns the look-back window: when it chose days, re-resolve the
  // window and use it for every tool call, declaration and the report itself.
  const nowMs = deps.now ? Date.parse(deps.now()) : Date.now();
  const window: ResolvedWindow =
    plan.windowDays !== undefined
      ? { ...resolveDiagnosticWindow({ days: plan.windowDays }, nowMs), source: "agent" }
      : deps.window;
  const declarations: DeclarationSet = { ...deps.declarations, window };
  trajectory.push({ kind: "plan", step: 0, plan });
  const totalSteps = plan.steps.length;
  deps.onProgress?.({
    kind: "plan",
    source: llm && !planOutcome.degradation ? "llm" : "deterministic",
    rationale: plan.rationale,
    steps: plan.steps.map((step, index) => ({
      index: index + 1,
      label: step.label,
      command: stepCommand(step, manifest),
    })),
    ...(plan.windowDays !== undefined ? { window } : {}),
  });

  if (!request.dryRun) {
    let toolCalls = 0;
    for (const [index, step] of plan.steps.entries()) {
      if (deps.signal?.aborted) {
        degradations.push({
          stage: "execute",
          fallback: "partial-evidence",
          kind: "aborted",
          message: "diagnostic aborted; reporting collected evidence only",
        });
        break;
      }
      if (
        step.kind === "knowledge" &&
        (step.knowledgeQuery || step.knowledgeScope !== "wiki-search")
      ) {
        if (step.knowledgeScope === "wiki-search") {
          const outcome = await runDocsSearchStep(step.knowledgeQuery ?? "", store, deps, window);
          citations.push(...outcome.citations);
          degradations.push(...outcome.degradations);
          labels[outcome.evidence.id] = "documentation";
          trajectory.push({
            kind: "knowledge",
            step: index + 1,
            query: step.knowledgeQuery ?? "",
            hits: outcome.hits,
            scope: outcome.scope,
          });
          deps.onProgress?.({
            kind: "step-done",
            index: index + 1,
            total: totalSteps,
            label: "documentation",
            command: stepCommand({ ...step, knowledgeScope: outcome.scope }, manifest),
            status: outcome.hits > 0 ? "ok" : "no_data",
            records: outcome.hits,
          });
          continue;
        }
        const outcome = runKnowledgeStep(
          step.knowledgeQuery ?? "",
          step.knowledgeHttp ?? request.evidence.http,
          store,
          deps.skillsDir,
        );
        citations.push(...outcome.citations);
        if (outcome.degradation) degradations.push(outcome.degradation);
        labels[outcome.evidence.id] = "error-route";
        trajectory.push({
          kind: "knowledge",
          step: index + 1,
          query: step.knowledgeQuery ?? "",
          hits: outcome.hits,
          scope: "error-route",
        });
        deps.onProgress?.({
          kind: "step-done",
          index: index + 1,
          total: totalSteps,
          label: "error-route",
          command: "error-code wiki",
          status: outcome.hits > 0 ? "ok" : "no_data",
          records: outcome.hits,
        });
        continue;
      }
      if (step.kind !== "tool" || !step.invocation) continue;
      if (toolCalls >= plan.stop.maxToolCalls) {
        plan.stop.budgetExhausted = true;
        break;
      }
      const invocation = step.invocation;
      const entry = manifest.get(invocation.tool);
      if (!entry) continue;
      const command = entry.commandPath.join(" ");
      deps.onProgress?.({
        kind: "step-start",
        index: index + 1,
        total: totalSteps,
        label: step.label,
        command,
      });
      trajectory.push({
        kind: "tool_call",
        step: index + 1,
        tool: invocation.tool,
        params: invocation.args,
      });
      const query = evidenceQuery(entry.commandPath.join(" "), invocation.args, window);
      let result: ToolCallResult;
      if (credentialBlocked(entry.credential, deps.credentials)) {
        result = { tool: invocation.tool, status: "not_run", query };
      } else {
        try {
          result = await deps.toolHost.call({
            tool: invocation.tool,
            args: invocation.args,
            window,
          });
        } catch (error) {
          result = {
            tool: invocation.tool,
            status: "error",
            error: {
              code: "GENERAL",
              message: error instanceof Error ? error.message : String(error),
            },
            query,
          };
        }
      }
      const evidence = store.add({
        ...result,
        raw: result.raw ?? (result.error ? { error: result.error } : null),
      });
      if (step.label && isDoctorLabel(step.label)) labels[evidence.id] = step.label;
      trajectory.push({
        kind: "tool_result",
        step: index + 1,
        tool: invocation.tool,
        status: result.status,
        evidenceId: evidence.id,
      });
      deps.onProgress?.({
        kind: "step-done",
        index: index + 1,
        total: totalSteps,
        label: step.label,
        command,
        status: result.status,
        ...(Array.isArray(result.raw) ? { records: result.raw.length } : {}),
        ...(result.error ? { message: result.error.message } : {}),
      });
      toolCalls += 1;
    }
  }

  const executed = trajectory.flatMap((event) =>
    event.kind === "tool_result"
      ? [
          {
            command: manifest.get(event.tool)?.commandPath.join(" ") ?? event.tool,
            status: event.status,
          },
        ]
      : [],
  );
  const synthesis = await synthesizeFindings({
    knownCommands: KNOWN_NEXT_STEP_COMMANDS.concat(
      ...[...manifest.values()].map((entry) => entry.commandPath.join(" ")),
    ),
    evidence: store.all(),
    citations,
    labels,
    executed,
    locale: deps.locale,
    question: request.question,
    llm,
    signal: deps.signal,
  });
  if (synthesis.degradation) degradations.push(synthesis.degradation);
  trajectory.push({
    kind: "synthesize",
    step: plan.steps.length + 1,
    findings: synthesis.findings.length,
    degraded: synthesis.degraded,
  });
  deps.onProgress?.({
    kind: "synthesize-done",
    findings: synthesis.findings.length,
    degraded: synthesis.degraded,
  });

  const grounding = groundFindings(synthesis.findings, store.all(), citations);
  trajectory.push({
    kind: "grounding",
    step: plan.steps.length + 2,
    violations: grounding.result.violations,
  });
  deps.onProgress?.({ kind: "grounding-done", violations: grounding.result.violations.length });

  // Grounding may demote findings the LLM verdict relied on; rebuild the
  // overall conclusion from the grounded facts whenever that happened.
  const conclusion =
    grounding.result.violations.length > 0
      ? mergeFindingConclusions(grounding.findings)
      : (synthesis.conclusion ?? mergeFindingConclusions(grounding.findings));

  return buildReport({
    command: request.command,
    mode: "agent",
    question: request.question,
    identity: deps.identity,
    credentials: deps.credentials,
    window,
    declarations,
    plan,
    findings: grounding.findings,
    conclusion,
    evidence: store.all(),
    citations,
    trajectory,
    degradations,
    synthesisDegraded: synthesis.degraded,
    handoff: buildHandoff(request.command, grounding.findings, {
      locale: deps.locale,
      ...deps.handoff,
    }),
    generatedAt: deps.now?.(),
  });
}

export interface OfflineErrorDeps {
  identity: IdentityView;
  credentials: CredentialState;
  window: ResolvedWindow;
  declarations: DeclarationSet;
  locale: "en-US" | "zh-CN";
  now?: () => string;
  skillsDir?: string;
  handoff?: Omit<HandoffOptions, "locale">;
}

/**
 * Offline fast path for error evidence extracted from `doctor ask --message`:
 * structural wiki routing with zero credentials and zero network. Unmatched
 * codes stay unknown with the built-in HTTP fallback as a human next step —
 * never an invented explanation.
 */
export function runOfflineErrorRoute(request: DoctorRequest, deps: OfflineErrorDeps): DoctorReport {
  const store = createEvidenceStore(deps.now);
  const code = request.evidence.code;
  const http = request.evidence.http;
  const query = code ?? "";
  const outcome = runKnowledgeStep(query, http, store, deps.skillsDir);
  const evidence = outcome.evidence;
  const routeRaw = evidence.raw as { mode?: string; entries?: unknown[] } | null;
  const mode = routeRaw?.mode ?? "unknown";
  const matched = mode !== "unknown";
  const degradations: Degradation[] = outcome.degradation ? [outcome.degradation] : [];

  const fallback = http !== undefined ? ERROR_HTTP_FALLBACK[http] : undefined;
  const conclusion = matched
    ? {
        "en-US":
          `Matched ${outcome.hits} authoritative error-code entr${outcome.hits === 1 ? "y" : "ies"} via ${mode} routing; verbatim documentation is in evidence ${evidence.id}.` +
          (request.evidence.message ? ` Server message: ${request.evidence.message}` : ""),
        "zh-CN":
          `通过 ${mode} 路由命中 ${outcome.hits} 条权威错误码条目，原文见证据 ${evidence.id}。` +
          (request.evidence.message ? ` 服务端消息：${request.evidence.message}` : ""),
      }
    : {
        "en-US":
          "No authoritative error-code entry matched; not interpreted." +
          (fallback ? ` Common cause for HTTP ${http}: ${fallback["en-US"]}` : ""),
        "zh-CN":
          "未命中权威错误码条目，不做解释。" +
          (fallback ? ` HTTP ${http} 的常见原因：${fallback["zh-CN"]}` : ""),
      };

  const finding: Finding = {
    label: "error-route",
    status: matched ? "pass" : "unknown",
    reasonCode: matched ? null : "no_data",
    conclusion,
    evidenceRefs: [evidence.id],
    citationRefs: outcome.citations.map((citation) => citation.id),
    nextSteps: matched
      ? []
      : [
          {
            action: {
              "en-US":
                "Install or update the bailian-docs-llm-wiki skill to enable offline error-code routing.",
              "zh-CN": "安装或更新 bailian-docs-llm-wiki 技能以启用离线错误码路由。",
            },
            risk: "write-user-exec",
          },
          ...(fallback ? [{ action: fallback, risk: "read" as const }] : []),
        ],
  };

  const plan: Plan = {
    steps: [
      {
        id: "step-knowledge",
        kind: "knowledge",
        label: "error-route",
        knowledgeQuery: query,
      },
    ],
    stop: defaultStop(),
    rationale: "offline error-code routing (no credential, no network)",
  };
  const trajectory: DoctorTrajectoryEvent[] = [
    { kind: "plan", step: 0, plan },
    { kind: "knowledge", step: 1, query, hits: outcome.hits },
    { kind: "synthesize", step: 2, findings: 1, degraded: !matched },
  ];
  const grounding = groundFindings([finding], store.all(), outcome.citations);
  trajectory.push({ kind: "grounding", step: 3, violations: grounding.result.violations });

  return buildReport({
    command: request.command,
    mode: "offline",
    identity: deps.identity,
    credentials: deps.credentials,
    window: deps.window,
    declarations: deps.declarations,
    plan,
    findings: grounding.findings,
    conclusion: mergeFindingConclusions(grounding.findings),
    evidence: store.all(),
    citations: outcome.citations,
    trajectory,
    degradations,
    synthesisDegraded: !matched,
    handoff: buildHandoff(request.command, grounding.findings, {
      locale: deps.locale,
      ...deps.handoff,
    }),
    generatedAt: deps.now?.(),
  });
}
