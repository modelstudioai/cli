/**
 * Orchestrator contracts: dry-run zero network, credential gating, server
 * message passthrough, abort handling, trajectory shape, and the offline
 * error fast path (matched / unknown / wiki-missing).
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { evidenceQuery } from "../src/doctor/evidence.ts";
import {
  runDiagnostic,
  runOfflineErrorRoute,
  type DiagnosticDeps,
  type OfflineErrorDeps,
} from "../src/doctor/orchestrator.ts";
import { DOCTOR_TOOL_MANIFEST } from "../src/doctor/tool-manifest.ts";
import { WIKI_ERROR_DOC_RELATIVE } from "../src/doctor/knowledge.ts";
import { resolveDiagnosticWindow } from "../src/doctor/window.ts";
import type {
  DoctorProgressEvent,
  DoctorRequest,
  ToolCallRequest,
  ToolCallResult,
  ToolHost,
} from "../src/doctor/types.ts";
import type { LLMClient, ToolCall } from "../src/advisor/engine/types.ts";

const NOW_MS = 1_760_000_000_000;
const NOW_ISO = new Date(NOW_MS).toISOString();
const now = (): string => NOW_ISO;
const window = resolveDiagnosticWindow({}, NOW_MS);
const sampleMarkdown = readFileSync(
  fileURLToPath(new URL("./fixtures/doctor-error-code-sample.md", import.meta.url)),
  "utf-8",
);

const tempRoots: string[] = [];

function installSampleWiki(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-orch-")));
  tempRoots.push(root);
  const docPath = join(root, WIKI_ERROR_DOC_RELATIVE);
  mkdirSync(dirname(docPath), { recursive: true });
  writeFileSync(docPath, sampleMarkdown);
  return root;
}

function emptySkillsRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-empty-")));
  tempRoots.push(root);
  return root;
}

/** Minimal docs wiki: one prime-mode guide section + a model catalog record. */
function installWikiSearchFixture(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-wiki-orch-")));
  tempRoots.push(root);
  const skillDir = join(root, "bailian-docs-llm-wiki");
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, "SKILL.md"), "# Docs Wiki\n\nSearch wiki/ and models/ on demand.\n");
  const docPath = join(skillDir, "wiki", "guides", "prime.md");
  mkdirSync(dirname(docPath), { recursive: true });
  writeFileSync(docPath, "#高速推理\n\n## Prime 模式\n\nqwen4-max 支持 Prime 模式。\n");
  const catalogPath = join(skillDir, "models", "models.jsonl");
  mkdirSync(dirname(catalogPath), { recursive: true });
  writeFileSync(catalogPath, JSON.stringify({ model: "qwen4-max", name: "Qwen4-Max" }));
  return root;
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeRequest(
  command: DoctorRequest["command"],
  extra: Partial<DoctorRequest> = {},
): DoctorRequest {
  return { command, evidence: {}, target: {}, deep: false, dryRun: false, ...extra };
}

/** Fake host: records calls, serves preset results, defaults to empty ok. */
function fakeToolHost(
  presets: Record<string, Partial<ToolCallResult>> = {},
  calls: ToolCallRequest[] = [],
): ToolHost {
  return {
    list: () => DOCTOR_TOOL_MANIFEST,
    validate: async () => ({ ok: true, resolvedArgs: {} }),
    async call(request) {
      calls.push(request);
      const query = evidenceQuery(request.tool, request.args, request.window);
      const preset = presets[request.tool];
      if (preset) return { tool: request.tool, status: "ok", query, ...preset };
      return { tool: request.tool, status: "ok", raw: [], query };
    },
  };
}

function makeDeps(overrides: Partial<DiagnosticDeps> = {}): DiagnosticDeps {
  return {
    toolHost: fakeToolHost(),
    identity: { profile: "default" },
    credentials: { console: "resolved", apiKey: "resolved" },
    window,
    declarations: {
      account: null,
      workspaceId: null,
      resources: ["account-wide telemetry"],
      window,
    },
    locale: "en-US",
    now,
    ...overrides,
  };
}

function offlineDeps(overrides: Partial<OfflineErrorDeps> = {}): OfflineErrorDeps {
  return {
    identity: { profile: "default" },
    credentials: { console: "missing", apiKey: "missing" },
    window,
    declarations: { account: null, workspaceId: null, resources: [], window },
    locale: "en-US",
    now,
    ...overrides,
  };
}

function unusedLlm(): LLMClient {
  const chatJson = vi.fn(async () => {
    throw new Error("LLM must not be called");
  });
  return {
    chat: async () => {
      throw new Error("LLM must not be called");
    },
    chatJson,
    chatWithTools: async () => {
      throw new Error("LLM must not be called");
    },
  };
}

function retrievalToolCall(name: string, args: Record<string, unknown>, id = "call-1"): ToolCall {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

/**
 * LLM that drives the docs retrieval loop with scripted tool turns. chatJson
 * fails so planning and synthesis fall back to the deterministic path, isolating
 * the retrieval loop under test.
 */
function docsRetrievalLlm(turns: ToolCall[][]): LLMClient {
  let turn = 0;
  return {
    chat: async () => "",
    chatJson: async () => {
      throw new Error("deterministic fallback");
    },
    chatWithTools: async () => {
      const toolCalls = turns[turn] ?? [];
      turn += 1;
      return { content: "", toolCalls };
    },
  };
}

/** LLM whose retrieval loop gathers nothing (no tool calls). */
function noHitsLlm(): LLMClient {
  return docsRetrievalLlm([[]]);
}

describe("runDiagnostic", () => {
  test("dry-run skips LLM and tool execution entirely", async () => {
    const calls: ToolCallRequest[] = [];
    const llm = unusedLlm();
    const report = await runDiagnostic(
      makeRequest("doctor.model", { target: { model: "qwen-plus" }, dryRun: true }),
      makeDeps({ toolHost: fakeToolHost({}, calls), llm }),
    );
    // unusedLlm 的 chatJson 被调即抛错，这里只需确认工具层也未被触碰。
    expect(calls).toEqual([]);
    expect(report.evidence).toEqual([]);
    expect(report.degradations).toEqual([]);
    expect(report.trajectory.map((event) => event.kind)).toEqual([
      "plan",
      "synthesize",
      "grounding",
    ]);
    expect(report.mode).toBe("agent");
    expect(report.replans).toEqual([]);
  });

  test("missing credentials demote console/apiKey tools to not_run", async () => {
    const calls: ToolCallRequest[] = [];
    const report = await runDiagnostic(
      makeRequest("doctor"),
      makeDeps({
        toolHost: fakeToolHost({}, calls),
        credentials: { console: "missing", apiKey: "missing" },
      }),
    );
    expect(calls.map((call) => call.tool)).toEqual(["auth.status", "config.show"]);
    const blocked = report.evidence.find((item) => item.tool === "monitor.errors");
    expect(blocked?.coverage.missing).toEqual(["credential"]);
    const distribution = report.findings.find((finding) => finding.label === "error-distribution");
    expect(distribution).toMatchObject({ status: "unknown", reasonCode: "not_run" });
    const credentials = report.findings.find((finding) => finding.label === "credentials");
    expect(credentials?.status).toBe("pass");
  });

  test("server error messages are stored verbatim and never concluded", async () => {
    const report = await runDiagnostic(
      makeRequest("doctor.error", { target: { model: "qwen-plus" } }),
      makeDeps({
        toolHost: fakeToolHost({
          "monitor.errors": {
            status: "error",
            error: { code: "GENERAL", message: "server boom" },
          },
        }),
      }),
    );
    const evidence = report.evidence.find((item) => item.tool === "monitor.errors");
    expect(evidence?.raw).toMatchObject({ error: { message: "server boom" } });
    const finding = report.findings.find((item) => item.label === "error-distribution");
    expect(finding).toMatchObject({ status: "unknown", reasonCode: "unverified" });
  });

  test("a throwing tool host becomes error evidence, not a failed run", async () => {
    const host: ToolHost = {
      list: () => DOCTOR_TOOL_MANIFEST,
      validate: async () => ({ ok: true, resolvedArgs: {} }),
      call: async (request) => {
        if (request.tool === "monitor.errors") throw new Error("host exploded");
        return {
          tool: request.tool,
          status: "ok",
          raw: [],
          query: evidenceQuery(request.tool, request.args),
        };
      },
    };
    const report = await runDiagnostic(makeRequest("doctor"), makeDeps({ toolHost: host }));
    const evidence = report.evidence.find((item) => item.tool === "monitor.errors");
    expect(evidence?.raw).toMatchObject({ error: { message: "host exploded" } });
  });

  test("knowledge step routes against the installed wiki and cites it", async () => {
    const report = await runDiagnostic(
      makeRequest("doctor.error", { evidence: { code: "Throttling.RateQuota" } }),
      makeDeps({ skillsDir: installSampleWiki() }),
    );
    expect(report.citations.length).toBeGreaterThan(0);
    expect(report.citations[0]!.sourcePointer).toMatch(/^wiki:.*#L\d+$/);
    const routed = report.findings.find((finding) => finding.label === "error-route");
    expect(routed?.status).toBe("pass");
    expect(report.trajectory.some((event) => event.kind === "knowledge")).toBe(true);
  });

  test("an aborted signal stops execution and records the degradation", async () => {
    const controller = new AbortController();
    controller.abort();
    const calls: ToolCallRequest[] = [];
    const report = await runDiagnostic(
      makeRequest("doctor"),
      makeDeps({ toolHost: fakeToolHost({}, calls), signal: controller.signal }),
    );
    expect(calls).toEqual([]);
    expect(report.degradations[0]).toMatchObject({ stage: "execute", kind: "aborted" });
  });

  test("trajectory alternates tool_call/tool_result and ends with synthesize+grounding", async () => {
    const report = await runDiagnostic(
      makeRequest("doctor.endpoint", { target: { endpointId: "ep-1" } }),
      makeDeps(),
    );
    const kinds = report.trajectory.map((event) => event.kind);
    expect(kinds[0]).toBe("plan");
    expect(kinds.at(-2)).toBe("synthesize");
    expect(kinds.at(-1)).toBe("grounding");
    expect(kinds.filter((kind) => kind === "tool_call")).toHaveLength(4);
    expect(kinds.filter((kind) => kind === "tool_result")).toHaveLength(4);
    expect(report.generatedAt).toBe(NOW_ISO);
  });

  test("progress events narrate plan, every tool step, synthesis and grounding", async () => {
    const calls: ToolCallRequest[] = [];
    const events: DoctorProgressEvent[] = [];
    await runDiagnostic(
      makeRequest("doctor.endpoint", { target: { endpointId: "ep-1" } }),
      makeDeps({
        toolHost: fakeToolHost({}, calls),
        onProgress: (event) => events.push(event),
      }),
    );
    expect(events[0]).toMatchObject({ kind: "plan", source: "deterministic" });
    const planEvent = events[0] as Extract<DoctorProgressEvent, { kind: "plan" }>;
    expect(planEvent.steps.length).toBeGreaterThan(0);
    expect(planEvent.steps[0]).toMatchObject({ index: 1 });
    expect(planEvent.steps[0]!.command).not.toBe("");
    expect(events.filter((event) => event.kind === "step-start")).toHaveLength(calls.length);
    expect(events.filter((event) => event.kind === "step-done")).toHaveLength(calls.length);
    expect(events.at(-2)).toMatchObject({ kind: "synthesize-done", degraded: true });
    expect(events.at(-1)).toMatchObject({ kind: "grounding-done", violations: 0 });
  });

  test("dry-run progress has plan and synthesis but no step events", async () => {
    const events: DoctorProgressEvent[] = [];
    await runDiagnostic(
      makeRequest("doctor.model", { target: { model: "qwen-plus" }, dryRun: true }),
      makeDeps({ onProgress: (event) => events.push(event) }),
    );
    expect(events.map((event) => event.kind)).toEqual([
      "plan",
      "synthesize-done",
      "grounding-done",
    ]);
  });

  test("a free-form question consults the docs wiki and cites matched sections", async () => {
    const report = await runDiagnostic(
      makeRequest("doctor", { question: "qwen4-max支持prime模式吗？" }),
      makeDeps({
        skillsDir: installWikiSearchFixture(),
        llm: docsRetrievalLlm([
          [retrievalToolCall("search_files", { path: "wiki/guides/prime.md", pattern: "Prime" })],
          [],
        ]),
      }),
    );
    expect(report.plan.steps[0]).toMatchObject({
      kind: "knowledge",
      label: "documentation",
      knowledgeScope: "wiki-search",
    });
    const wikiEvidence = report.evidence.find((item) => item.tool === "knowledge.wiki-search");
    expect(wikiEvidence).toBeDefined();
    expect(wikiEvidence!.coverage.missing).toEqual([]);
    expect((wikiEvidence!.raw as { hits: unknown[] }).hits.length).toBeGreaterThan(0);
    expect(report.citations[0]!.sourcePointer).toMatch(
      /^wiki:bailian-docs-llm-wiki\/wiki\/.*#L\d+$/,
    );
    const docFinding = report.findings.find((finding) => finding.label === "documentation");
    expect(docFinding).toMatchObject({ status: "unknown", reasonCode: "unverified" });
    expect(docFinding!.conclusion["en-US"]).toContain("prime.md");
    const knowledgeEvent = report.trajectory.find((event) => event.kind === "knowledge");
    expect(knowledgeEvent).toMatchObject({ scope: "wiki-search" });
  });

  test("an LLM plan cannot trim the automatic wiki knowledge step", async () => {
    const llm: LLMClient = {
      chat: async () => "",
      chatJson: async <Result>() =>
        ({
          rationale: "minimal",
          steps: [{ label: "credentials", tool: "auth.status", args: {} }],
        }) as Result,
      chatWithTools: async () => ({ content: "", toolCalls: [] }),
    };
    const report = await runDiagnostic(
      makeRequest("doctor", { question: "qwen4-max支持prime模式吗？" }),
      makeDeps({ llm, skillsDir: installWikiSearchFixture() }),
    );
    expect(report.plan.steps).toHaveLength(2);
    expect(report.plan.steps[0]).toMatchObject({
      kind: "knowledge",
      knowledgeScope: "wiki-search",
    });
    expect(report.plan.steps[1]).toMatchObject({ kind: "tool", label: "credentials" });
  });

  test("matched docs hits correct a misleading no_data reason code", async () => {
    let chatJsonCalls = 0;
    let retrievalTurn = 0;
    const llm: LLMClient = {
      chat: async () => "",
      chatJson: async <Result>() => {
        chatJsonCalls += 1;
        if (chatJsonCalls === 1) return { rationale: "docs only", steps: [] } as Result;
        return {
          findings: [
            {
              label: "documentation",
              status: "unknown",
              reasonCode: "no_data",
              conclusion: { "en-US": "Docs matched.", "zh-CN": "文档已命中。" },
              evidenceRefs: ["ev-1"],
              citationRefs: [],
              nextSteps: [],
            },
          ],
        } as Result;
      },
      chatWithTools: async () => {
        retrievalTurn += 1;
        return retrievalTurn === 1
          ? {
              content: "",
              toolCalls: [
                retrievalToolCall("search_files", {
                  path: "wiki/guides/prime.md",
                  pattern: "Prime",
                }),
              ],
            }
          : { content: "", toolCalls: [] };
      },
    };
    const report = await runDiagnostic(
      makeRequest("doctor", { question: "qwen4-max支持prime模式吗？" }),
      makeDeps({ llm, skillsDir: installWikiSearchFixture() }),
    );
    const docFinding = report.findings.find((finding) => finding.label === "documentation");
    expect(docFinding).toMatchObject({ status: "unknown", reasonCode: "unverified" });
  });

  test("doctor error with only an HTTP status routes the whole bucket", async () => {
    const report = await runDiagnostic(
      makeRequest("doctor.error", {
        evidence: { http: 429, message: "调用模型出现429怎么办" },
      }),
      makeDeps({ skillsDir: installSampleWiki() }),
    );
    expect(report.plan.steps[0]).toMatchObject({ kind: "knowledge", label: "error-route" });
    const routeEvidence = report.evidence.find((item) => item.tool === "knowledge.error-route");
    expect(routeEvidence).toBeDefined();
    expect((routeEvidence!.raw as { mode: string }).mode).toBe("http");
  });

  test("a free-form question mentioning 429 also routes the error table", async () => {
    const report = await runDiagnostic(
      makeRequest("doctor", { question: "调用模型出现429怎么办" }),
      makeDeps({ skillsDir: installSampleWiki() }),
    );
    expect(report.plan.steps[0]).toMatchObject({
      kind: "knowledge",
      label: "error-route",
      knowledgeHttp: 429,
    });
    expect(report.plan.steps[1]).toMatchObject({
      kind: "knowledge",
      knowledgeScope: "wiki-search",
    });
    const routeEvidence = report.evidence.find((item) => item.tool === "knowledge.error-route");
    expect(routeEvidence).toBeDefined();
    expect((routeEvidence!.raw as { mode: string }).mode).toBe("http");
  });
});

describe("runOfflineErrorRoute", () => {
  test("matched code passes with verbatim server message and citations", () => {
    const report = runOfflineErrorRoute(
      makeRequest("doctor.error", {
        evidence: { code: "InvalidApiKey", message: "Invalid API-key provided." },
      }),
      offlineDeps({ skillsDir: installSampleWiki() }),
    );
    expect(report.mode).toBe("offline");
    expect(report.command).toBe("doctor.error");
    const finding = report.findings[0]!;
    expect(finding).toMatchObject({ label: "error-route", status: "pass", reasonCode: null });
    expect(finding.conclusion["en-US"]).toContain("Invalid API-key provided.");
    expect(finding.conclusion["zh-CN"]).toContain("Invalid API-key provided.");
    expect(report.citations.length).toBeGreaterThan(0);
    expect(report.evidence[0]!.raw).toMatchObject({ mode: "full" });
    expect(report.summary.unverified).toBe(0);
    expect(report.plan.steps).toHaveLength(1);
    expect(report.trajectory.map((event) => event.kind)).toEqual([
      "plan",
      "knowledge",
      "synthesize",
      "grounding",
    ]);
  });

  test("http-only routing hits the whole bucket", () => {
    const report = runOfflineErrorRoute(
      makeRequest("doctor.error", { evidence: { http: 429 } }),
      offlineDeps({ skillsDir: installSampleWiki() }),
    );
    expect(report.findings[0]!.status).toBe("pass");
    expect(report.evidence[0]!.raw).toMatchObject({ mode: "http" });
    expect((report.evidence[0]!.raw as { entries: unknown[] }).entries).toHaveLength(4);
  });

  test("unknown code stays unknown with a user-exec install step", () => {
    const report = runOfflineErrorRoute(
      makeRequest("doctor.error", { evidence: { code: "NoSuchCode" } }),
      offlineDeps({ skillsDir: installSampleWiki() }),
    );
    const finding = report.findings[0]!;
    expect(finding).toMatchObject({ status: "unknown", reasonCode: "no_data" });
    expect(finding.nextSteps[0]!.risk).toBe("write-user-exec");
    expect(report.degradations).toEqual([]);
    expect(report.summary.unverified).toBe(1);
  });

  test("missing wiki degrades to the built-in HTTP fallback", () => {
    const report = runOfflineErrorRoute(
      makeRequest("doctor.error", { evidence: { code: "NoSuchCode", http: 429 } }),
      offlineDeps({ skillsDir: emptySkillsRoot(), locale: "zh-CN" }),
    );
    expect(report.degradations[0]).toMatchObject({ stage: "knowledge", kind: "wiki_unavailable" });
    const finding = report.findings[0]!;
    expect(finding).toMatchObject({ status: "unknown", reasonCode: "no_data" });
    expect(finding.conclusion["zh-CN"]).toContain("限流");
    expect(finding.nextSteps.some((step) => step.risk === "read")).toBe(true);
    expect(report.evidence[0]!.coverage.missing).toEqual(["wiki-skill"]);
  });

  test("unknown http without fallback still routes to a human next step", () => {
    const report = runOfflineErrorRoute(
      makeRequest("doctor.error", { evidence: { http: 418 } }),
      offlineDeps({ skillsDir: emptySkillsRoot() }),
    );
    const finding = report.findings[0]!;
    expect(finding.status).toBe("unknown");
    expect(finding.nextSteps).toHaveLength(1);
    expect(finding.nextSteps[0]!.risk).toBe("write-user-exec");
  });

  test("the report command follows the request, not a hardcoded subcommand", () => {
    const report = runOfflineErrorRoute(
      makeRequest("doctor", { evidence: { code: "InvalidApiKey" } }),
      offlineDeps({ skillsDir: installSampleWiki() }),
    );
    expect(report.command).toBe("doctor");
    expect(report.mode).toBe("offline");
    expect(report.findings[0]!.status).toBe("pass");
  });
});

describe("agent-selected window", () => {
  /** Plan with optional days on the first call; empty findings afterwards. */
  function windowLlm(days?: number): LLMClient {
    let chatJsonCalls = 0;
    return {
      chat: async () => "",
      chatJson: async <Result>() => {
        chatJsonCalls += 1;
        if (chatJsonCalls === 1) {
          return {
            rationale: "window probe",
            ...(days !== undefined ? { days } : {}),
            steps: [{ label: "credentials", tool: "auth.status", args: {} }],
          } as Result;
        }
        return { findings: [] } as Result;
      },
      chatWithTools: async () => ({ content: "", toolCalls: [] }),
    };
  }

  test("planner days re-resolve the window for calls, declarations and report", async () => {
    const calls: ToolCallRequest[] = [];
    const events: DoctorProgressEvent[] = [];
    const report = await runDiagnostic(
      makeRequest("doctor", { question: "最近三天的调用情况" }),
      makeDeps({
        toolHost: fakeToolHost({}, calls),
        llm: windowLlm(3),
        skillsDir: emptySkillsRoot(),
        onProgress: (event) => events.push(event),
      }),
    );
    expect(report.plan.windowDays).toBe(3);
    expect(report.window.source).toBe("agent");
    expect(report.window.end).toBe(NOW_MS);
    expect(report.window.end - report.window.start).toBe(3 * 86_400_000);
    expect(report.declarations.window).toEqual(report.window);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call.window).toEqual(report.window);
    const planEvent = events.find((event) => event.kind === "plan");
    expect(planEvent).toMatchObject({ window: report.window });
  });

  test("out-of-range days clamp to the 1-30 bound", async () => {
    const report = await runDiagnostic(makeRequest("doctor"), makeDeps({ llm: windowLlm(999) }));
    expect(report.plan.windowDays).toBe(30);
    expect(report.window.end - report.window.start).toBe(30 * 86_400_000);
    expect(report.window.source).toBe("agent");
  });

  test("invalid or absent days keep the default window", async () => {
    const invalid = await runDiagnostic(makeRequest("doctor"), makeDeps({ llm: windowLlm(0) }));
    expect(invalid.plan.windowDays).toBeUndefined();
    expect(invalid.window).toEqual(window);
    const absent = await runDiagnostic(makeRequest("doctor"), makeDeps({ llm: windowLlm() }));
    expect(absent.plan.windowDays).toBeUndefined();
    expect(absent.window).toEqual(window);
  });
});

/** Raw layer present, synthesized wiki layer absent: the loop reads raw on demand. */
function installRawOnlyFixture(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-raw-only-")));
  tempRoots.push(root);
  const skillDir = join(root, "bailian-docs-llm-wiki");
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, "SKILL.md"), "# Docs Wiki\n\nSearch raw/ on demand.\n");
  const rawPath = join(skillDir, "raw", "api-key", "prefixes.md");
  mkdirSync(dirname(rawPath), { recursive: true });
  writeFileSync(
    rawPath,
    "---\nsource_url: https://help.aliyun.com/zh/model-studio/api-key-prefixes\n---\n\n# API Key 前缀\n\n## sk-ws- 前缀\n\nsk-ws- 开头的 Key 属于业务空间。\n",
  );
  return root;
}

describe("docs retrieval loop and web fallback", () => {
  test("the loop reads a raw-layer file on demand and cites it", async () => {
    const calls: ToolCallRequest[] = [];
    const report = await runDiagnostic(
      makeRequest("doctor", { question: "sk-ws- 前缀是什么" }),
      makeDeps({
        skillsDir: installRawOnlyFixture(),
        toolHost: fakeToolHost({}, calls),
        llm: docsRetrievalLlm([
          [retrievalToolCall("read_file", { path: "raw/api-key/prefixes.md" })],
          [],
        ]),
      }),
    );
    const wikiEvidence = report.evidence.find((item) => item.tool === "knowledge.wiki-search");
    expect(wikiEvidence).toBeDefined();
    expect((wikiEvidence!.raw as { hits: unknown[] }).hits.length).toBeGreaterThan(0);
    expect(report.citations[0]!.sourcePointer).toMatch(
      /^wiki:bailian-docs-llm-wiki\/raw\/.*#L\d+$/,
    );
    expect(report.citations[0]!.url).toBe(
      "https://help.aliyun.com/zh/model-studio/api-key-prefixes",
    );
    const knowledgeEvent = report.trajectory.find((event) => event.kind === "knowledge");
    expect(knowledgeEvent).toMatchObject({ scope: "wiki-search" });
    // A local hit means no network fallback was needed.
    expect(calls.some((call) => call.tool === "search.web")).toBe(false);
  });

  test("a cited wiki doc resolves its official URL through its raw source link", async () => {
    const root = installRawOnlyFixture();
    const guidePath = join(root, "bailian-docs-llm-wiki", "wiki", "guides", "keys.md");
    mkdirSync(dirname(guidePath), { recursive: true });
    writeFileSync(guidePath, "# API Key\n\n详见 [前缀说明](../../raw/api-key/prefixes.md)。\n");
    const report = await runDiagnostic(
      makeRequest("doctor", { question: "sk-ws- 前缀是什么" }),
      makeDeps({
        skillsDir: root,
        llm: docsRetrievalLlm([
          [retrievalToolCall("read_file", { path: "wiki/guides/keys.md" })],
          [],
        ]),
      }),
    );
    expect(report.citations[0]!.sourcePointer).toContain("wiki/guides/keys.md");
    expect(report.citations[0]!.url).toBe(
      "https://help.aliyun.com/zh/model-studio/api-key-prefixes",
    );
  });

  test("a doc without source_url or raw link gets no official URL", async () => {
    const report = await runDiagnostic(
      makeRequest("doctor", { question: "qwen4-max支持prime模式吗？" }),
      makeDeps({
        skillsDir: installWikiSearchFixture(),
        llm: docsRetrievalLlm([
          [retrievalToolCall("read_file", { path: "wiki/guides/prime.md" })],
          [],
        ]),
      }),
    );
    expect(report.citations.length).toBeGreaterThan(0);
    expect(report.citations[0]!.url).toBeUndefined();
  });

  test("a retrieval miss with no API key stays offline and degrades honestly", async () => {
    const calls: ToolCallRequest[] = [];
    const report = await runDiagnostic(
      makeRequest("doctor", { question: "完全无关的问题xyz" }),
      makeDeps({
        skillsDir: emptySkillsRoot(),
        credentials: { console: "missing", apiKey: "missing" },
        toolHost: fakeToolHost({}, calls),
        llm: noHitsLlm(),
      }),
    );
    expect(calls.some((call) => call.tool === "search.web")).toBe(false);
    expect(report.degradations.some((item) => item.kind === "web_unavailable")).toBe(true);
    const docEvidence = report.evidence.find((item) => item.tool === "knowledge.wiki-search");
    expect(docEvidence?.coverage.missing).toContain("wiki-skill");
  });

  test("a retrieval miss with an API key falls back to a labeled web search", async () => {
    const calls: ToolCallRequest[] = [];
    const report = await runDiagnostic(
      makeRequest("doctor", { question: "完全无关的问题xyz" }),
      makeDeps({
        skillsDir: emptySkillsRoot(),
        llm: noHitsLlm(),
        toolHost: fakeToolHost(
          {
            "search.web": {
              raw: { content: [{ type: "text", text: "网络线索答案" }], isError: false },
            },
          },
          calls,
        ),
      }),
    );
    const webCall = calls.find((call) => call.tool === "search.web");
    expect(webCall).toBeDefined();
    expect(webCall!.args).toMatchObject({ mode: "model" });
    const webEvidence = report.evidence.find((item) => item.tool === "knowledge.web-search");
    expect(webEvidence?.coverage.missing).toEqual([]);
    expect((webEvidence!.raw as { answer: string }).answer).toBe("网络线索答案");
    expect((webEvidence!.raw as { authoritative: boolean }).authoritative).toBe(false);
    expect(report.citations.some((citation) => citation.kind === "web")).toBe(true);
    const knowledgeEvent = report.trajectory.find((event) => event.kind === "knowledge");
    expect(knowledgeEvent).toMatchObject({ scope: "web-search" });
  });

  test("a web search failure degrades instead of failing the run", async () => {
    const report = await runDiagnostic(
      makeRequest("doctor", { question: "完全无关的问题xyz" }),
      makeDeps({
        skillsDir: emptySkillsRoot(),
        llm: noHitsLlm(),
        toolHost: fakeToolHost({
          "search.web": { status: "error", error: { code: "GENERAL", message: "web boom" } },
        }),
      }),
    );
    expect(report.degradations.some((item) => item.kind === "web_search_failed")).toBe(true);
    const webEvidence = report.evidence.find((item) => item.tool === "knowledge.web-search");
    expect(webEvidence?.coverage.missing).toEqual(["error"]);
  });

  test("without an LLM, free-form retrieval degrades honestly with no web search", async () => {
    const calls: ToolCallRequest[] = [];
    const report = await runDiagnostic(
      makeRequest("doctor", { question: "qwen4-max支持prime模式吗？" }),
      makeDeps({
        skillsDir: installWikiSearchFixture(),
        credentials: { console: "missing", apiKey: "missing" },
        toolHost: fakeToolHost({}, calls),
      }),
    );
    expect(calls.some((call) => call.tool === "search.web")).toBe(false);
    expect(report.degradations.some((item) => item.kind === "llm_unavailable")).toBe(true);
    const docEvidence = report.evidence.find((item) => item.tool === "knowledge.wiki-search");
    expect(docEvidence?.coverage.missing).toContain("credential");
    expect((docEvidence!.raw as { hits: unknown[] }).hits).toEqual([]);
  });

  test("dry-run free-form question performs zero network", async () => {
    const calls: ToolCallRequest[] = [];
    const report = await runDiagnostic(
      makeRequest("doctor", { question: "sk-ws- 前缀是什么", dryRun: true }),
      makeDeps({
        skillsDir: installRawOnlyFixture(),
        llm: unusedLlm(),
        toolHost: fakeToolHost({}, calls),
      }),
    );
    expect(calls).toEqual([]);
    expect(report.evidence).toEqual([]);
  });

  test("the web fallback uses the agent-resolved look-back window", async () => {
    const calls: ToolCallRequest[] = [];
    let chatJsonCalls = 0;
    const llm: LLMClient = {
      chat: async () => "",
      chatJson: async <Result>() => {
        chatJsonCalls += 1;
        if (chatJsonCalls === 1) {
          return {
            rationale: "probe",
            days: 3,
            steps: [{ label: "credentials", tool: "auth.status", args: {} }],
          } as Result;
        }
        return { findings: [] } as Result;
      },
      chatWithTools: async () => ({ content: "", toolCalls: [] }),
    };
    const report = await runDiagnostic(
      makeRequest("doctor", { question: "完全无关的问题xyz" }),
      makeDeps({
        skillsDir: emptySkillsRoot(),
        llm,
        toolHost: fakeToolHost(
          { "search.web": { raw: { content: [{ type: "text", text: "答案" }], isError: false } } },
          calls,
        ),
      }),
    );
    const webCall = calls.find((call) => call.tool === "search.web");
    expect(webCall).toBeDefined();
    expect(webCall!.window).toEqual(report.window);
    expect(report.window.end - report.window.start).toBe(3 * 86_400_000);
  });

  test("a line-targeted read captures the target section as evidence, not the file head", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-line-target-")));
    tempRoots.push(root);
    const skillDir = join(root, "bailian-docs-llm-wiki");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "# Docs Wiki\n\nSearch wiki/ on demand.\n");
    const docPath = join(skillDir, "wiki", "api", "reference.md");
    mkdirSync(dirname(docPath), { recursive: true });
    // Head filler pushes the temperature definition well past the 1200-char excerpt cap.
    const filler = Array.from(
      { length: 60 },
      (_unused, index) => `填充行 ${index} padding padding padding padding padding`,
    ).join("\n");
    const docText = `# API 参考\n\n${filler}\n\n## 限制与注意事项\n\ntemperature 取值范围 [0,2)，默认 0.7。\n`;
    writeFileSync(docPath, docText);
    const docLines = docText.split("\n");
    const temperatureLine = docLines.findIndex((line) => line.includes("temperature")) + 1;
    const headingLine = temperatureLine - 2;

    const report = await runDiagnostic(
      makeRequest("doctor", { question: "temperature 允许填哪些值" }),
      makeDeps({
        skillsDir: root,
        llm: docsRetrievalLlm([
          [retrievalToolCall("read_file", { path: "wiki/api/reference.md" })],
          [
            retrievalToolCall(
              "read_file",
              { path: "wiki/api/reference.md", startLine: headingLine, lineCount: 10 },
              "call-2",
            ),
          ],
          [],
        ]),
      }),
    );
    const wikiEvidence = report.evidence.find((item) => item.tool === "knowledge.wiki-search");
    const hits = (wikiEvidence!.raw as { hits: { line: number; excerpt: string }[] }).hits;
    expect(hits.length).toBe(1);
    expect(hits[0]!.line).toBe(headingLine);
    expect(hits[0]!.excerpt).toContain("temperature");
    expect(hits[0]!.excerpt).toContain("[0,2)");
    expect(report.citations[0]!.sourcePointer).toBe(
      `wiki:bailian-docs-llm-wiki/wiki/api/reference.md#L${headingLine}`,
    );
  });

  test("a search match on a giant single line centers the excerpt on the keyword", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-doctor-giant-line-")));
    tempRoots.push(root);
    const skillDir = join(root, "bailian-docs-llm-wiki");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "# Docs Wiki\n\nSearch raw/ on demand.\n");
    const docPath = join(skillDir, "raw", "api", "reference.md");
    mkdirSync(dirname(docPath), { recursive: true });
    // One multi-kilobyte line: video filler first, the temperature definition far
    // past the 1200-char excerpt cap — mirrors the raw HTML-blob reference docs.
    const giantLine = `${"video fps padding ".repeat(200)}temperature 取值范围 [0,2)，默认 0.7。${"tail padding ".repeat(50)}`;
    writeFileSync(docPath, `# API 参考\n\n${giantLine}\n`);

    const report = await runDiagnostic(
      makeRequest("doctor", { question: "temperature 允许填哪些值" }),
      makeDeps({
        skillsDir: root,
        llm: docsRetrievalLlm([
          [
            retrievalToolCall("search_files", {
              path: "raw/api/reference.md",
              pattern: "temperature",
            }),
          ],
          [],
        ]),
      }),
    );
    const wikiEvidence = report.evidence.find((item) => item.tool === "knowledge.wiki-search");
    const hits = (wikiEvidence!.raw as { hits: { line: number; excerpt: string }[] }).hits;
    expect(hits.length).toBe(1);
    expect(hits[0]!.line).toBe(3);
    expect(hits[0]!.excerpt).toContain("temperature");
    expect(hits[0]!.excerpt).toContain("[0,2)");
  });
});
