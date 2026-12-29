/**
 * Doctor engine units: window resolution, evidence store + redaction,
 * credential bridge, planner whitelist, synthesizer fallback, grounding gate,
 * report envelope / rendering / export, and handoff.
 */
import { describe, expect, test } from "vite-plus/test";
import { buildSources } from "../src/config/loader.ts";
import {
  buildIdentityView,
  maskAccountUid,
  resolveCredentialState,
} from "../src/doctor/credentials.ts";
import {
  collectEvidenceStrings,
  createEvidenceStore,
  evidenceQuery,
  redactSensitive,
} from "../src/doctor/evidence.ts";
import { groundFindings } from "../src/doctor/grounding.ts";
import { buildHandoff } from "../src/doctor/handoff.ts";
import { DOCTOR_LABELS, isDoctorLabel, labelName } from "../src/doctor/label-vocab.ts";
import {
  MAX_TOOL_CALLS,
  buildFallbackPlan,
  createPlan,
  defaultStop,
} from "../src/doctor/planner.ts";
import {
  aggregateNextSteps,
  buildExportPackage,
  buildReport,
  computeSummary,
  renderReport,
} from "../src/doctor/report.ts";
import {
  mergeFindingConclusions,
  reasonCodeForToolStatus,
  synthesizeDeterministic,
  synthesizeFindings,
} from "../src/doctor/synthesizer.ts";
import {
  DOCTOR_TOOL_MANIFEST,
  findToolManifestEntry,
  isDoctorTool,
} from "../src/doctor/tool-manifest.ts";
import { describeWindow, resolveDiagnosticWindow } from "../src/doctor/window.ts";
import type {
  Citation,
  DoctorReport,
  DoctorRequest,
  Evidence,
  Finding,
  ResolvedWindow,
  ToolCallResult,
} from "../src/doctor/types.ts";
import type { LLMClient } from "../src/advisor/engine/types.ts";
import { UsageError } from "../src/errors/base.ts";
import { withIsolatedHome } from "./helpers/isolation.ts";

const NOW_MS = 1_760_000_000_000;
const NOW_ISO = new Date(NOW_MS).toISOString();
const now = (): string => NOW_ISO;
const window: ResolvedWindow = resolveDiagnosticWindow({}, NOW_MS);

// The shared home isolation does not clear credential env vars; the credential
// bridge reads them, so scrub them explicitly around credential assertions.
const CREDENTIAL_ENV_KEYS = [
  "DASHSCOPE_API_KEY",
  "DASHSCOPE_BASE_URL",
  "BAILIAN_ACCESS_KEY_ID",
  "BAILIAN_ACCESS_KEY_SECRET",
  "BAILIAN_SECURITY_TOKEN",
  "ALIBABA_CLOUD_ACCESS_KEY_ID",
  "ALIBABA_CLOUD_ACCESS_KEY_SECRET",
  "ALIBABA_CLOUD_SECURITY_TOKEN",
  "BAILIAN_WORKSPACE_ID",
] as const;

async function withCleanCredentialEnv(fn: () => Promise<void>): Promise<void> {
  const saved = new Map<string, string | undefined>();
  for (const key of CREDENTIAL_ENV_KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function makeRequest(
  command: DoctorRequest["command"],
  extra: Partial<DoctorRequest> = {},
): DoctorRequest {
  return { command, evidence: {}, target: {}, deep: false, dryRun: false, ...extra };
}

function addEvidence(
  store: ReturnType<typeof createEvidenceStore>,
  result: Partial<ToolCallResult> & { tool: string },
  coverage?: { missing: string[] },
): Evidence {
  return store.add(
    {
      status: "ok",
      raw: [],
      query: evidenceQuery("monitor errors", {}),
      ...result,
    },
    coverage,
  );
}

function fakeLlm(respond: () => Promise<unknown>): LLMClient {
  return {
    chat: async () => {
      throw new Error("chat not expected");
    },
    chatJson: async <Result>() => (await respond()) as Result,
    chatWithTools: async () => {
      throw new Error("chatWithTools not expected");
    },
  };
}

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    label: "error-distribution",
    status: "pass",
    reasonCode: null,
    conclusion: { "en-US": "fine", "zh-CN": "正常" },
    evidenceRefs: [],
    citationRefs: [],
    nextSteps: [],
    ...overrides,
  };
}

describe("doctor window", () => {
  test("default window is seven days ending now", () => {
    const resolved = resolveDiagnosticWindow({}, NOW_MS);
    expect(resolved.end).toBe(NOW_MS);
    expect(resolved.start).toBe(NOW_MS - 7 * 86_400_000);
    expect(resolved.source).toBe("default");
  });

  test("--days resolves relative to end", () => {
    const resolved = resolveDiagnosticWindow({ days: 1 }, NOW_MS);
    expect(resolved.start).toBe(NOW_MS - 86_400_000);
    expect(resolved.source).toBe("relative-resolved");
  });

  test("explicit ISO and millisecond bounds are parsed", () => {
    const resolved = resolveDiagnosticWindow(
      { startTime: "2025-10-01T00:00:00Z", endTime: String(NOW_MS) },
      NOW_MS,
    );
    expect(resolved.start).toBe(Date.parse("2025-10-01T00:00:00Z"));
    expect(resolved.end).toBe(NOW_MS);
    expect(resolved.source).toBe("flag");
  });

  test("end-only keeps the default lookback and flags the source", () => {
    const resolved = resolveDiagnosticWindow({ endTime: String(NOW_MS) }, NOW_MS + 5);
    expect(resolved.end).toBe(NOW_MS);
    expect(resolved.start).toBe(NOW_MS - 7 * 86_400_000);
    expect(resolved.source).toBe("flag");
  });

  test.each([
    { flags: { startTime: "not-a-date" } },
    { flags: { days: 0 } },
    { flags: { days: -1 } },
    { flags: { startTime: String(NOW_MS), endTime: String(NOW_MS - 1) } },
  ])("invalid window flags raise UsageError: %j", ({ flags }) => {
    expect(() => resolveDiagnosticWindow(flags, NOW_MS)).toThrow(UsageError);
  });

  test("describeWindow renders ISO bounds with timezone", () => {
    expect(describeWindow(window)).toContain(new Date(window.start).toISOString());
    expect(describeWindow(window)).toContain(window.timezone);
  });
});

describe("doctor evidence store", () => {
  test("records are numbered, query-annotated and retrievable", () => {
    const store = createEvidenceStore(now);
    const first = addEvidence(store, { tool: "monitor.errors" });
    const second = addEvidence(store, { tool: "quota.list" });
    expect(first.id).toBe("ev-1");
    expect(second.id).toBe("ev-2");
    expect(store.get("ev-1")).toBe(first);
    expect(store.all()).toHaveLength(2);
    expect(first.collectedAt).toBe(NOW_ISO);
    expect(first.query.entry).toBe("monitor errors");
  });

  test("missing data is explicit per status, never silently zero", () => {
    const store = createEvidenceStore(now);
    expect(addEvidence(store, { tool: "t", status: "ok", raw: [1, 2] }).coverage).toMatchObject({
      sampleCount: 2,
      missing: [],
    });
    expect(addEvidence(store, { tool: "t", status: "no_data" }).coverage.missing).toEqual(["data"]);
    expect(addEvidence(store, { tool: "t", status: "not_run" }).coverage.missing).toEqual([
      "credential",
    ]);
    expect(addEvidence(store, { tool: "t", status: "no_permission" }).coverage.missing).toEqual([
      "permission",
    ]);
    expect(addEvidence(store, { tool: "t", status: "timeout" }).coverage.missing).toEqual([
      "timeout",
    ]);
    expect(addEvidence(store, { tool: "t", status: "error" }).coverage.missing).toEqual(["error"]);
    expect(
      addEvidence(store, { tool: "t", status: "ok" }, { missing: ["wiki-skill"] }).coverage.missing,
    ).toEqual(["wiki-skill"]);
  });

  test("redactSensitive masks credential keys and token values deeply", () => {
    const redacted = redactSensitive({
      apiKey: "sk-abcdefgh12345678",
      nested: { authorization: "Bearer abcdefgh12345678", keep: "ok" },
      list: ["sk-abcdefgh12345678", "plain"],
      access_key_id: "LTAI-secret",
    }) as Record<string, unknown>;
    expect(redacted.apiKey).toBe("[REDACTED]");
    expect(redacted.access_key_id).toBe("[REDACTED]");
    expect((redacted.nested as Record<string, unknown>).authorization).toBe("[REDACTED]");
    expect((redacted.nested as Record<string, unknown>).keep).toBe("ok");
    expect(redacted.list).toEqual(["[REDACTED]", "plain"]);
  });

  test("redaction bounds depth", () => {
    let deep: unknown = "leaf";
    for (let level = 0; level < 20; level++) deep = { next: deep };
    expect(JSON.stringify(redactSensitive(deep))).toContain("[REDACTED]");
  });

  test("collectEvidenceStrings gathers distinct values case-insensitively", () => {
    const store = createEvidenceStore(now);
    addEvidence(store, {
      tool: "monitor.errors",
      raw: [
        { code: "Throttling", requestId: "req-1" },
        { ErrorCode: "Throttling", request_id: "req-2" },
      ],
    });
    addEvidence(store, { tool: "log.inference-get", raw: { code: "InvalidApiKey" } });
    expect(collectEvidenceStrings(store.all(), ["code", "errorCode"])).toEqual([
      "Throttling",
      "InvalidApiKey",
    ]);
    expect(collectEvidenceStrings(store.all(), ["requestId", "request_id"])).toEqual([
      "req-1",
      "req-2",
    ]);
  });
});

describe("doctor credential bridge", () => {
  test("maskAccountUid keeps head and tail only", () => {
    expect(maskAccountUid("1234567890")).toBe("12****90");
    expect(maskAccountUid("ab")).toBe("****");
  });

  test("both domains are missing in a clean isolated home", async () => {
    await withIsolatedHome(async () => {
      await withCleanCredentialEnv(async () => {
        const state = resolveCredentialState(buildSources({}));
        expect(state).toEqual({ console: "missing", apiKey: "missing" });
        expect(buildIdentityView(buildSources({})).profile).toBe("default");
      });
    });
  });

  test("an env API key resolves the model domain without network", async () => {
    await withIsolatedHome(async () => {
      await withCleanCredentialEnv(async () => {
        process.env.DASHSCOPE_API_KEY = "sk-doctor-test-key";
        process.env.DASHSCOPE_BASE_URL = "https://ws-test.cn-beijing.maas.aliyuncs.com";
        const state = resolveCredentialState(buildSources({}));
        expect(state.apiKey).toBe("resolved");
        expect(state.console).toBe("missing");
      });
    });
  });
});

describe("doctor planner", () => {
  test("fallback menu covers the front-door labels with whitelisted tools", () => {
    const plan = buildFallbackPlan(makeRequest("doctor"), window);
    expect(plan.steps.map((step) => step.label)).toEqual([
      "credentials",
      "credentials",
      "error-distribution",
      "traffic-latency",
      "quota-pressure",
      "quota-pressure",
      "entitlement",
      "evidence-availability",
    ]);
    for (const step of plan.steps) {
      expect(step.kind).toBe("tool");
      expect(isDoctorTool(step.invocation!.tool)).toBe(true);
      expect(isDoctorLabel(step.label!)).toBe(true);
    }
    expect(plan.stop).toEqual(defaultStop());
  });

  test("doctor error with a code prepends the knowledge step", () => {
    const plan = buildFallbackPlan(
      makeRequest("doctor.error", { evidence: { code: "Throttling.RateQuota" } }),
      window,
    );
    expect(plan.steps[0]).toMatchObject({
      kind: "knowledge",
      label: "error-route",
      knowledgeQuery: "Throttling.RateQuota",
    });
  });

  test("model menu gates failure samples behind --deep", () => {
    const shallow = buildFallbackPlan(
      makeRequest("doctor.model", { target: { model: "qwen-plus" } }),
      window,
    );
    const deep = buildFallbackPlan(
      makeRequest("doctor.model", { target: { model: "qwen-plus" }, deep: true }),
      window,
    );
    expect(shallow.steps.some((step) => step.invocation?.tool === "log.inference-list")).toBe(
      false,
    );
    expect(deep.steps.some((step) => step.invocation?.tool === "log.inference-list")).toBe(true);
    expect(deep.steps.length).toBeLessThanOrEqual(MAX_TOOL_CALLS);
  });

  test("endpoint menu maps the endpoint through deploy.get", () => {
    const plan = buildFallbackPlan(
      makeRequest("doctor.endpoint", { target: { endpointId: "ep-1" } }),
      window,
    );
    expect(plan.steps[0]!.invocation).toMatchObject({
      tool: "deploy.get",
      args: { deployedModel: "ep-1" },
    });
  });

  test("no LLM uses the deterministic menu without degradation", async () => {
    const outcome = await createPlan(makeRequest("doctor"), window);
    expect(outcome.degradation).toBeUndefined();
    expect(outcome.plan.steps.length).toBeGreaterThan(0);
  });

  test("a valid LLM plan is adopted with its rationale", async () => {
    const llm = fakeLlm(async () => ({
      rationale: "focus on credentials",
      steps: [{ label: "credentials", tool: "auth.status", args: {} }],
    }));
    const outcome = await createPlan(makeRequest("doctor"), window, llm);
    expect(outcome.degradation).toBeUndefined();
    expect(outcome.plan.rationale).toBe("focus on credentials");
    expect(outcome.plan.steps).toHaveLength(1);
    expect(outcome.plan.steps[0]!.label).toBe("credentials");
  });

  test.each([
    { steps: [{ label: "credentials", tool: "rm.rf", args: {} }] },
    { steps: [{ label: "not-a-label", tool: "auth.status", args: {} }] },
    { steps: [] },
    { steps: [{ label: "credentials", tool: "auth.status", args: [] }] },
  ])("an invalid LLM plan falls back with invalid_plan: %j", async (parsed) => {
    const llm = fakeLlm(async () => parsed);
    const outcome = await createPlan(makeRequest("doctor"), window, llm);
    expect(outcome.degradation).toMatchObject({ stage: "plan", kind: "invalid_plan" });
    expect(outcome.plan.steps.length).toBeGreaterThan(1);
  });

  test("an empty LLM plan is valid for a free-form documentation question", async () => {
    const llm = fakeLlm(async () => ({ rationale: "docs only", steps: [] }));
    const outcome = await createPlan(
      makeRequest("doctor", { question: "视频水印能去除吗" }),
      window,
      llm,
    );
    expect(outcome.degradation).toBeUndefined();
    // Only the automatically-added wiki lookup remains — no account telemetry sweep.
    expect(outcome.plan.steps.map((step) => step.kind)).toEqual(["knowledge"]);
    expect(outcome.plan.steps[0]).toMatchObject({ knowledgeScope: "wiki-search" });
  });

  test("LLM failure degrades to the menu and keeps the message", async () => {
    const llm = fakeLlm(async () => {
      throw new Error("llm down");
    });
    const outcome = await createPlan(makeRequest("doctor"), window, llm);
    expect(outcome.degradation).toMatchObject({
      stage: "plan",
      kind: "llm_unavailable",
      message: "llm down",
    });
  });
});

describe("doctor synthesizer", () => {
  test("tool statuses map to explicit reason codes", () => {
    expect(reasonCodeForToolStatus("no_data")).toBe("no_data");
    expect(reasonCodeForToolStatus("not_run")).toBe("not_run");
    expect(reasonCodeForToolStatus("no_permission")).toBe("no_permission");
    expect(reasonCodeForToolStatus("timeout")).toBe("timeout");
    expect(reasonCodeForToolStatus("error")).toBe("unverified");
  });

  test("empty result sets pass; non-empty data stays unknown without LLM", () => {
    const store = createEvidenceStore(now);
    const empty = addEvidence(store, { tool: "monitor.errors", raw: [] });
    const findings = synthesizeDeterministic(
      store.all(),
      { [empty.id]: "error-distribution" },
      "en-US",
    );
    expect(findings[0]).toMatchObject({
      label: "error-distribution",
      status: "pass",
      reasonCode: null,
    });

    const store2 = createEvidenceStore(now);
    const filled = addEvidence(store2, { tool: "monitor.errors", raw: [{ code: "Throttling" }] });
    const findings2 = synthesizeDeterministic(
      store2.all(),
      { [filled.id]: "error-distribution" },
      "en-US",
    );
    expect(findings2[0]).toMatchObject({ status: "unknown", reasonCode: "unverified" });
  });

  test("missing coverage yields reason codes and user-exec next steps", () => {
    const store = createEvidenceStore(now);
    const blocked = addEvidence(store, { tool: "monitor.errors", status: "not_run" });
    const findings = synthesizeDeterministic(
      store.all(),
      { [blocked.id]: "error-distribution" },
      "zh-CN",
    );
    expect(findings[0]).toMatchObject({ status: "unknown", reasonCode: "not_run" });
    expect(findings[0]!.nextSteps[0]).toMatchObject({
      command: "auth login",
      risk: "write-user-exec",
    });
    expect(findings[0]!.conclusion["zh-CN"]).toContain("不计为零");
  });

  test("unlabeled evidence produces no findings", () => {
    const store = createEvidenceStore(now);
    addEvidence(store, { tool: "monitor.errors" });
    expect(synthesizeDeterministic(store.all(), {}, "en-US")).toEqual([]);
  });

  test("documentation evidence stays factual: sources listed, no invented answer", () => {
    const store = createEvidenceStore(now);
    const evidence = addEvidence(store, {
      tool: "knowledge.wiki-search",
      raw: {
        hits: [
          {
            relativePath: "bailian-docs-llm-wiki/wiki/guides/prime.md",
            title: "Prime 模式",
            line: 5,
            excerpt: "qwen4-max 支持 Prime 模式。",
            score: 8,
          },
        ],
      },
    });
    const findings = synthesizeDeterministic(
      store.all(),
      { [evidence.id]: "documentation" },
      "en-US",
    );
    expect(findings[0]).toMatchObject({
      label: "documentation",
      status: "unknown",
      reasonCode: "unverified",
    });
    expect(findings[0]!.conclusion["en-US"]).toContain("prime.md");
    expect(findings[0]!.conclusion["zh-CN"]).toContain("文档片段");
  });

  test("documentation without hits is no_data, missing wiki suggests skill init", () => {
    const store = createEvidenceStore(now);
    const empty = addEvidence(store, { tool: "knowledge.wiki-search", raw: { hits: [] } });
    const emptyFindings = synthesizeDeterministic(
      store.all(),
      { [empty.id]: "documentation" },
      "en-US",
    );
    expect(emptyFindings[0]).toMatchObject({ status: "unknown", reasonCode: "no_data" });
    const missingStore = createEvidenceStore(now);
    const missing = missingStore.add(
      {
        tool: "knowledge.wiki-search",
        status: "no_data",
        raw: null,
        query: evidenceQuery("knowledge wiki-search", {}),
      },
      { missing: ["wiki-skill"] },
    );
    const missingFindings = synthesizeDeterministic(
      missingStore.all(),
      { [missing.id]: "documentation" },
      "en-US",
    );
    expect(missingFindings[0]!.nextSteps[0]).toMatchObject({
      command: "skill init",
      risk: "write-user-exec",
    });
  });

  test("valid LLM findings are adopted; unknown without reason gets unverified", async () => {
    const store = createEvidenceStore(now);
    const evidence = addEvidence(store, { tool: "monitor.errors", raw: [{ code: "Throttling" }] });
    const llm = fakeLlm(async () => ({
      findings: [
        {
          label: "error-distribution",
          status: "unknown",
          conclusion: { "en-US": "needs review", "zh-CN": "需要复核" },
          evidenceRefs: [evidence.id],
        },
      ],
    }));
    const outcome = await synthesizeFindings({
      evidence: store.all(),
      citations: [],
      labels: { [evidence.id]: "error-distribution" },
      locale: "en-US",
      llm,
    });
    expect(outcome.degraded).toBe(false);
    expect(outcome.findings[0]!.reasonCode).toBe("unverified");
  });

  test("a definite LLM finding without evidence refs is rejected", async () => {
    const store = createEvidenceStore(now);
    const evidence = addEvidence(store, { tool: "monitor.errors", raw: [] });
    const llm = fakeLlm(async () => ({
      findings: [
        {
          label: "error-distribution",
          status: "pass",
          conclusion: { "en-US": "all good", "zh-CN": "一切正常" },
          evidenceRefs: [],
        },
      ],
    }));
    const outcome = await synthesizeFindings({
      evidence: store.all(),
      citations: [],
      labels: { [evidence.id]: "error-distribution" },
      locale: "en-US",
      llm,
    });
    expect(outcome.degraded).toBe(true);
    expect(outcome.degradation).toMatchObject({ stage: "synthesize", kind: "invalid_findings" });
  });

  test("a non-array nextSteps object must not crash synthesis", async () => {
    const store = createEvidenceStore(now);
    const evidence = addEvidence(store, { tool: "monitor.errors", raw: [{ code: "Throttling" }] });
    const llm = fakeLlm(async () => ({
      findings: [
        {
          label: "error-distribution",
          status: "unknown",
          conclusion: { "en-US": "needs review", "zh-CN": "需要复核" },
          evidenceRefs: [evidence.id],
          // Real-world LLM slip: an object keyed by index instead of an array.
          nextSteps: { "0": { action: { "en-US": "retry later", "zh-CN": "稍后重试" } } },
        },
      ],
    }));
    const outcome = await synthesizeFindings({
      evidence: store.all(),
      citations: [],
      labels: { [evidence.id]: "error-distribution" },
      locale: "en-US",
      llm,
    });
    expect(outcome.degraded).toBe(false);
    expect(outcome.findings[0]!.nextSteps).toEqual([]);
  });

  test("non-array evidenceRefs on a definite finding degrades to invalid_findings", async () => {
    const store = createEvidenceStore(now);
    const evidence = addEvidence(store, { tool: "monitor.errors", raw: [] });
    const llm = fakeLlm(async () => ({
      findings: [
        {
          label: "error-distribution",
          status: "pass",
          conclusion: { "en-US": "all good", "zh-CN": "一切正常" },
          evidenceRefs: { ref: evidence.id },
        },
      ],
    }));
    const outcome = await synthesizeFindings({
      evidence: store.all(),
      citations: [],
      labels: { [evidence.id]: "error-distribution" },
      locale: "en-US",
      llm,
    });
    expect(outcome.degradation).toMatchObject({ stage: "synthesize", kind: "invalid_findings" });
  });

  test("a null finding entry degrades to invalid_findings instead of crashing", async () => {
    const store = createEvidenceStore(now);
    const evidence = addEvidence(store, { tool: "monitor.errors", raw: [] });
    const llm = fakeLlm(async () => ({ findings: [null] }));
    const outcome = await synthesizeFindings({
      evidence: store.all(),
      citations: [],
      labels: { [evidence.id]: "error-distribution" },
      locale: "en-US",
      llm,
    });
    expect(outcome.degradation).toMatchObject({ stage: "synthesize", kind: "invalid_findings" });
  });

  test("one malformed finding does not discard the valid ones (partial adoption)", async () => {
    const store = createEvidenceStore(now);
    const evidence = addEvidence(store, { tool: "monitor.errors", raw: [{ code: "Throttling" }] });
    const llm = fakeLlm(async () => ({
      findings: [
        {
          label: "error-distribution",
          status: "warn",
          conclusion: { "en-US": "429 spike", "zh-CN": "429 尖峰" },
          evidenceRefs: [evidence.id],
        },
        { label: "rate-limit-advice", status: "pass", conclusion: { "en-US": "x", "zh-CN": "y" } },
      ],
    }));
    const outcome = await synthesizeFindings({
      evidence: store.all(),
      citations: [],
      labels: { [evidence.id]: "error-distribution" },
      locale: "en-US",
      llm,
    });
    expect(outcome.degraded).toBe(false);
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]).toMatchObject({ label: "error-distribution", status: "warn" });
    expect(outcome.degradation).toMatchObject({
      stage: "synthesize",
      kind: "invalid_findings",
      fallback: "partial-findings",
    });
    expect(outcome.degradation!.message).toContain("not in the vocabulary");
  });

  test("a definite finding drops the LLM's reasonCode; unknown keeps it", async () => {
    const store = createEvidenceStore(now);
    const evidence = addEvidence(store, { tool: "monitor.errors", raw: [{ code: "Throttling" }] });
    const llm = fakeLlm(async () => ({
      findings: [
        {
          label: "error-distribution",
          status: "fail",
          reasonCode: "no_data",
          conclusion: { "en-US": "errors found", "zh-CN": "存在错误" },
          evidenceRefs: [evidence.id],
        },
      ],
    }));
    const outcome = await synthesizeFindings({
      evidence: store.all(),
      citations: [],
      labels: { [evidence.id]: "error-distribution" },
      locale: "en-US",
      llm,
    });
    expect(outcome.findings[0]).toMatchObject({ status: "fail", reasonCode: null });
  });

  test("a documentation answer grounded only by citations is accepted", async () => {
    const store = createEvidenceStore(now);
    const evidence = addEvidence(store, {
      tool: "knowledge.wiki-search",
      raw: { hits: [{ relativePath: "wiki/guides/cli-capabilities.md", title: "CLI", line: 9 }] },
    });
    const citations: Citation[] = [
      { id: "cite-1", sourcePointer: "wiki:wiki/guides/cli-capabilities.md#L9", kind: "wiki" },
    ];
    const llm = fakeLlm(async () => ({
      findings: [
        {
          label: "documentation",
          status: "pass",
          conclusion: {
            "en-US": "--sadd is not a documented flag",
            "zh-CN": "--sadd 不是已收录的参数",
          },
          evidenceRefs: [],
          citationRefs: ["cite-1"],
        },
      ],
    }));
    const outcome = await synthesizeFindings({
      evidence: store.all(),
      citations,
      labels: { [evidence.id]: "documentation" },
      locale: "en-US",
      llm,
    });
    expect(outcome.degraded).toBe(false);
    expect(outcome.findings[0]).toMatchObject({ label: "documentation", status: "pass" });
  });

  test("a hallucinated next-step command is dropped; known commands survive", async () => {
    const store = createEvidenceStore(now);
    const evidence = addEvidence(store, { tool: "quota.list", raw: [{ model: "qwen3.8-max" }] });
    const llm = fakeLlm(async () => ({
      findings: [
        {
          label: "quota-pressure",
          status: "warn",
          conclusion: { "en-US": "quota tight", "zh-CN": "配额紧张" },
          evidenceRefs: [evidence.id],
          nextSteps: [
            {
              action: { "en-US": "Raise the limit", "zh-CN": "提升限额" },
              command: "quota upgrade --model qwen3.8-max --limit 1000000",
              risk: "write-user-exec",
            },
            {
              action: { "en-US": "Inspect current limits", "zh-CN": "查看当前限额" },
              command: "monitor quota list",
              risk: "read",
            },
          ],
        },
      ],
    }));
    const outcome = await synthesizeFindings({
      evidence: store.all(),
      citations: [],
      labels: { [evidence.id]: "quota-pressure" },
      locale: "en-US",
      llm,
    });
    expect(outcome.degraded).toBe(false);
    const steps = outcome.findings[0]!.nextSteps;
    expect(steps).toHaveLength(2);
    // Guidance text survives, but the invented command path never reaches users.
    expect(steps[0]).toMatchObject({ action: { "en-US": "Raise the limit" } });
    expect(steps[0]!.command).toBeUndefined();
    expect(steps[1]).toMatchObject({ command: "monitor quota list", risk: "read" });
  });

  test("LLM failure falls back to facts with llm_unavailable", async () => {
    const store = createEvidenceStore(now);
    const evidence = addEvidence(store, { tool: "monitor.errors", raw: [] });
    const llm = fakeLlm(async () => {
      throw new Error("synth down");
    });
    const outcome = await synthesizeFindings({
      evidence: store.all(),
      citations: [],
      labels: { [evidence.id]: "error-distribution" },
      locale: "en-US",
      llm,
    });
    expect(outcome.degradation).toMatchObject({ kind: "llm_unavailable", message: "synth down" });
    expect(outcome.findings[0]!.status).toBe("pass");
    expect(outcome.conclusion?.["en-US"]).toBeTruthy();
    expect(outcome.conclusion?.["en-US"]).not.toMatch(/^\d+[.、)]/);
  });

  test("the LLM top-level conclusion is adopted as the overall verdict", async () => {
    const store = createEvidenceStore(now);
    const evidence = addEvidence(store, { tool: "monitor.errors", raw: [] });
    const llm = fakeLlm(async () => ({
      conclusion: { "en-US": "All clear.", "zh-CN": "一切正常。" },
      findings: [
        {
          label: "error-distribution",
          status: "pass",
          conclusion: { "en-US": "1. No errors.", "zh-CN": "1. 无错误。" },
          evidenceRefs: [evidence.id],
        },
      ],
    }));
    const outcome = await synthesizeFindings({
      evidence: store.all(),
      citations: [],
      labels: { [evidence.id]: "error-distribution" },
      locale: "en-US",
      llm,
    });
    expect(outcome.degraded).toBe(false);
    expect(outcome.conclusion).toEqual({ "en-US": "All clear.", "zh-CN": "一切正常。" });
  });

  test("a missing top-level conclusion merges findings into one prose paragraph", async () => {
    const store = createEvidenceStore(now);
    const evidence = addEvidence(store, { tool: "monitor.errors", raw: [] });
    const llm = fakeLlm(async () => ({
      findings: [
        {
          label: "error-distribution",
          status: "pass",
          conclusion: {
            "en-US": "1. No errors.\n2. Window empty.",
            "zh-CN": "1. 无错误。\n2. 窗口为空。",
          },
          evidenceRefs: [evidence.id],
        },
      ],
    }));
    const outcome = await synthesizeFindings({
      evidence: store.all(),
      citations: [],
      labels: { [evidence.id]: "error-distribution" },
      locale: "en-US",
      llm,
    });
    expect(outcome.conclusion).toEqual({
      "en-US": "No errors. Window empty.",
      "zh-CN": "无错误。窗口为空。",
    });
  });
});

describe("doctor grounding gate", () => {
  const store = createEvidenceStore(now);
  const usable = addEvidence(store, { tool: "monitor.errors", raw: [{ code: "Throttling" }] });
  const missing = addEvidence(store, { tool: "quota.list", status: "no_data" });
  // Usable coverage carrying a verbatim server message in the raw payload.
  const withServerMessage = addEvidence(store, {
    tool: "monitor.metrics",
    raw: { error: { code: "GENERAL", message: "server boom" } },
  });
  const citations: Citation[] = [{ id: "cite-1", sourcePointer: "wiki:doc#L1", kind: "wiki" }];

  test("a grounded pass finding is untouched", () => {
    const finding = makeFinding({ evidenceRefs: [usable.id], citationRefs: ["cite-1"] });
    const outcome = groundFindings([finding], store.all(), citations);
    expect(outcome.result.ok).toBe(true);
    expect(outcome.findings[0]).toBe(finding);
  });

  test("a documentation answer grounded only by resolvable citations stays definite", () => {
    const finding = makeFinding({
      label: "documentation",
      status: "pass",
      evidenceRefs: [],
      citationRefs: ["cite-1"],
    });
    const outcome = groundFindings([finding], store.all(), citations);
    expect(outcome.result.ok).toBe(true);
    expect(outcome.findings[0]).toBe(finding);
  });

  test("citation-only grounding is reserved for knowledge labels", () => {
    const outcome = groundFindings(
      [makeFinding({ label: "quota-pressure", evidenceRefs: [], citationRefs: ["cite-1"] })],
      store.all(),
      citations,
    );
    expect(outcome.result.violations[0]!.kind).toBe("missing-evidence");
    expect(outcome.findings[0]).toMatchObject({ status: "unknown", reasonCode: "unverified" });
  });

  test("definite status without resolvable evidence is demoted", () => {
    const outcome = groundFindings(
      [makeFinding({ evidenceRefs: ["ev-99"] })],
      store.all(),
      citations,
    );
    expect(outcome.result.violations[0]!.kind).toBe("missing-evidence");
    expect(outcome.findings[0]).toMatchObject({ status: "unknown", reasonCode: "unverified" });
  });

  test("missing coverage can never back a definite status", () => {
    const outcome = groundFindings(
      [makeFinding({ evidenceRefs: [missing.id] })],
      store.all(),
      citations,
    );
    expect(outcome.result.violations[0]!.kind).toBe("unknown-as-zero");
  });

  test("server messages must be quoted verbatim", () => {
    const rewritten = groundFindings(
      [
        makeFinding({
          evidenceRefs: [withServerMessage.id],
          conclusion: { "en-US": "paraphrased", "zh-CN": "转述" },
        }),
      ],
      store.all(),
      citations,
    );
    expect(rewritten.result.violations[0]!.kind).toBe("server-message-rewritten");

    const verbatim = groundFindings(
      [
        makeFinding({
          evidenceRefs: [withServerMessage.id],
          conclusion: { "en-US": "got server boom", "zh-CN": "收到 server boom" },
        }),
      ],
      store.all(),
      citations,
    );
    expect(verbatim.result.ok).toBe(true);
  });

  test("dangling citations are violations even for unknown findings", () => {
    const outcome = groundFindings(
      [makeFinding({ status: "unknown", reasonCode: "no_data", citationRefs: ["cite-9"] })],
      store.all(),
      citations,
    );
    expect(outcome.result.violations[0]!.kind).toBe("missing-citation");
  });

  test("unknown findings without evidence stay valid", () => {
    const outcome = groundFindings(
      [makeFinding({ status: "unknown", reasonCode: "no_data" })],
      store.all(),
      citations,
    );
    expect(outcome.result.ok).toBe(true);
  });
});

describe("doctor report", () => {
  const findings: Finding[] = [
    makeFinding({ label: "credentials", status: "pass" }),
    makeFinding({ label: "quota-pressure", status: "warn", reasonCode: null }),
    makeFinding({ label: "entitlement", status: "unknown", reasonCode: "no_data" }),
  ];

  test("summary rolls up fail > warn > unknown > pass", () => {
    expect(computeSummary([], false).overallStatus).toBe("unknown");
    expect(computeSummary(findings, false).overallStatus).toBe("warn");
    expect(
      computeSummary([...findings, makeFinding({ status: "fail" })], false).overallStatus,
    ).toBe("fail");
    expect(computeSummary([findings[0]!, findings[2]!], false).overallStatus).toBe("unknown");
    expect(computeSummary(findings, true).unverified).toBe(3);
    expect(computeSummary(findings, false).unverified).toBe(0);
  });

  test("next steps aggregate deduplicated by command and action", () => {
    const step = {
      action: { "en-US": "Sign in", "zh-CN": "登录" },
      command: "auth login",
      risk: "write-user-exec" as const,
    };
    const aggregated = aggregateNextSteps([
      makeFinding({ nextSteps: [step] }),
      makeFinding({ nextSteps: [step, { action: { "en-US": "Other", "zh-CN": "其他" } }] }),
    ]);
    expect(aggregated).toHaveLength(2);
  });

  test("next steps demote replays of successful collection and collapse same-command steps", () => {
    const replay = {
      action: { "en-US": "Re-check errors", "zh-CN": "复查错误" },
      command: "monitor errors",
      risk: "read" as const,
    };
    const replayAgain = {
      action: { "en-US": "Errors again", "zh-CN": "再看错误" },
      command: "monitor errors",
      risk: "read" as const,
    };
    const fresh = {
      action: { "en-US": "Raise quota", "zh-CN": "提额" },
      command: "monitor quota update",
      risk: "write-user-exec" as const,
    };
    const advice = { action: { "en-US": "Lower concurrency", "zh-CN": "降并发" } };
    const aggregated = aggregateNextSteps(
      [
        makeFinding({ nextSteps: [replay, replayAgain] }),
        makeFinding({ nextSteps: [fresh, advice] }),
      ],
      new Set(["monitor errors"]),
    );
    expect(aggregated.map((step) => step.action["en-US"])).toEqual([
      "Raise quota",
      "Lower concurrency",
      "Re-check errors",
    ]);
  });

  test("buildReport demotes steps replaying ok collections from the trajectory", () => {
    const replay = {
      action: { "en-US": "Re-check errors", "zh-CN": "复查错误" },
      command: "monitor errors",
      risk: "read" as const,
    };
    const fresh = { action: { "en-US": "Lower concurrency", "zh-CN": "降并发" } };
    const report = buildReport({
      command: "doctor",
      mode: "agent",
      identity: { profile: "default" },
      credentials: { console: "missing", apiKey: "missing" },
      window,
      declarations: {
        account: null,
        workspaceId: null,
        resources: ["account-wide telemetry"],
        window,
      },
      plan: buildFallbackPlan(makeRequest("doctor"), window),
      findings: [makeFinding({ nextSteps: [replay, fresh] })],
      evidence: [],
      citations: [],
      trajectory: [{ kind: "tool_result", step: 1, tool: "monitor.errors", status: "ok" }],
      degradations: [],
      synthesisDegraded: false,
      handoff: { relatedSkills: [] },
      generatedAt: NOW_ISO,
    });
    expect(report.nextSteps.map((step) => step.action["en-US"])).toEqual([
      "Lower concurrency",
      "Re-check errors",
    ]);
  });

  function makeReport(overrides: Partial<DoctorReport> = {}): DoctorReport {
    return {
      ...buildReport({
        command: "doctor",
        mode: "agent",
        identity: { profile: "default" },
        credentials: { console: "missing", apiKey: "missing" },
        window,
        declarations: {
          account: null,
          workspaceId: null,
          resources: ["account-wide telemetry"],
          window,
        },
        plan: buildFallbackPlan(makeRequest("doctor"), window),
        findings,
        evidence: [],
        citations: [],
        trajectory: [],
        degradations: [],
        synthesisDegraded: true,
        handoff: { relatedSkills: [] },
        generatedAt: NOW_ISO,
      }),
      ...overrides,
    };
  }

  test("envelope is fixed: schemaVersion 1, empty replans, aggregated steps", () => {
    const report = makeReport();
    expect(report.schemaVersion).toBe(1);
    expect(report.replans).toEqual([]);
    expect(report.generatedAt).toBe(NOW_ISO);
    expect(report.summary.overallStatus).toBe("warn");
  });

  test("text rendering is bilingual and marks statuses", () => {
    const report = makeReport();
    const english = renderReport(report, "en-US", { verbose: true });
    expect(english).toContain("Bailian diagnosis report");
    expect(english).toContain("[attention]");
    expect(english).toContain("Quota pressure");
    expect(english).not.toContain("Window:");
    const chinese = renderReport(report, "zh-CN", { verbose: true });
    expect(chinese).toContain("百炼诊断报告");
    expect(chinese).toContain("配额压力");
    expect(chinese).toContain("[需关注]");
    expect(chinese).not.toContain("时间窗：");
    expect(renderReport(makeReport({ findings: [] }), "zh-CN", { verbose: true })).toContain(
      "本次未产生结论",
    );
  });

  test("default text rendering is concise: conclusions and next steps only", () => {
    const finding = makeFinding({
      label: "quota-pressure",
      status: "warn",
      conclusion: { "en-US": "Quota is tight.", "zh-CN": "配额紧张。" },
      nextSteps: [
        {
          action: { "en-US": "Raise the limit", "zh-CN": "提升限额" },
          command: "monitor quota list",
          risk: "read",
        },
      ],
    });
    const report = makeReport({
      findings: [finding],
      nextSteps: aggregateNextSteps([finding]),
    });
    const chinese = renderReport(report, "zh-CN");
    expect(chinese).toContain("配额紧张。");
    expect(chinese).toContain("后续步骤：");
    expect(chinese).toContain("提升限额");
    expect(chinese).not.toContain("百炼诊断报告");
    expect(chinese).not.toContain("凭证：");
    expect(chinese).not.toContain("已执行检查");
    expect(chinese).not.toContain("参考文档");
    expect(chinese).not.toContain("[需关注]");
    const english = renderReport(report, "en-US");
    expect(english).toContain("Quota is tight.");
    expect(english).toContain("Next steps:");
    expect(english).not.toContain("Bailian diagnosis report");
  });

  test("concise rendering lists official URLs from cited citations, deduplicated", () => {
    const urlA = "https://help.aliyun.com/zh/model-studio/a";
    const urlC = "https://help.aliyun.com/zh/model-studio/c";
    const report = makeReport({
      findings: [makeFinding({ citationRefs: ["cite-1", "cite-2"] })],
      citations: [
        { id: "cite-1", sourcePointer: "wiki:a.md#L1", kind: "wiki", url: urlA },
        { id: "cite-2", sourcePointer: "wiki:b.md#L2", kind: "wiki", url: urlA },
        { id: "cite-3", sourcePointer: "wiki:c.md#L3", kind: "wiki", url: urlC },
      ],
    });
    const chinese = renderReport(report, "zh-CN");
    expect(chinese).toContain("参考文档（官方）：");
    expect(chinese.split(urlA).length - 1).toBe(1);
    expect(chinese).not.toContain(urlC);
    expect(renderReport(report, "en-US")).toContain("References (official docs):");
  });

  test("without citation refs the URL list falls back to all citations, capped at 5", () => {
    const citations = Array.from({ length: 7 }, (_unused, index) => ({
      id: `cite-${index + 1}`,
      sourcePointer: `wiki:doc-${index}.md#L1`,
      kind: "wiki" as const,
      url: `https://help.aliyun.com/zh/model-studio/doc-${index}`,
    }));
    const report = makeReport({ findings: [makeFinding()], citations });
    const chinese = renderReport(report, "zh-CN");
    expect(chinese).toContain("参考文档（官方）：");
    expect(chinese).toContain("https://help.aliyun.com/zh/model-studio/doc-0");
    expect(chinese).toContain("https://help.aliyun.com/zh/model-studio/doc-4");
    expect(chinese).not.toContain("https://help.aliyun.com/zh/model-studio/doc-5");
  });

  test("the ticket suggestion renders bilingually as the final block", () => {
    const command =
      'bl ticket create --product 94422 --category 97095 --title "水印能去除吗" --description "水印能去除吗"';
    const report = makeReport({ handoff: { relatedSkills: [], ticketCommand: command } });
    const chinese = renderReport(report, "zh-CN");
    expect(chinese).toContain("对当前回复不满意？");
    expect(chinese.trimEnd().endsWith(command)).toBe(true);
    const english = renderReport(report, "en-US");
    expect(english).toContain("Not satisfied with this answer?");
    expect(english.trimEnd().endsWith(command)).toBe(true);
    expect(renderReport(makeReport(), "zh-CN")).not.toContain("工单");
  });

  test("overall conclusion renders as one prose paragraph in concise mode", () => {
    const first = makeFinding({
      label: "error-route",
      conclusion: {
        "en-US": "1. Key invalid.\n2. Regenerate it.",
        "zh-CN": "1. 密钥无效。\n2. 重新获取。",
      },
    });
    const second = makeFinding({
      label: "credentials",
      conclusion: { "en-US": "1. Region matches.", "zh-CN": "1. 地域一致。" },
    });
    const report = makeReport({
      findings: [first, second],
      conclusion: {
        "en-US": "The key is invalid and must be regenerated; the region matches.",
        "zh-CN": "密钥无效，需重新获取；地域一致。",
      },
      nextSteps: [],
    });
    const chinese = renderReport(report, "zh-CN");
    expect(chinese).toContain("密钥无效，需重新获取；地域一致。");
    // The verdict is connected prose: no numbered lines in concise mode.
    expect(chinese).not.toMatch(/^\d+\./m);
    expect(chinese).not.toContain("1. 密钥无效。\n2. 重新获取。");
    // Verbose keeps the per-finding detailed breakdown.
    const verbose = renderReport(report, "zh-CN", { verbose: true });
    expect(verbose).toContain("1. 密钥无效。\n2. 重新获取。");
    expect(verbose).toContain("1. 地域一致。");
  });

  test("without an overall conclusion, concise falls back to per-finding blocks", () => {
    const first = makeFinding({
      label: "error-route",
      conclusion: {
        "en-US": "1. Key invalid.\n2. Regenerate it.",
        "zh-CN": "1. 密钥无效。\n2. 重新获取。",
      },
    });
    const second = makeFinding({
      label: "credentials",
      conclusion: { "en-US": "1. Region matches.", "zh-CN": "1. 地域一致。" },
    });
    const report = makeReport({ findings: [first, second], nextSteps: [] });
    const chinese = renderReport(report, "zh-CN");
    expect(chinese).toContain("1. 密钥无效。\n2. 重新获取。\n\n1. 地域一致。");
  });

  test("mergeFindingConclusions joins findings into one prose paragraph", () => {
    const merged = mergeFindingConclusions([
      makeFinding({
        conclusion: { "en-US": "1. First.\n2. Second.", "zh-CN": "1. 甲。\n2. 乙。" },
      }),
      makeFinding({ conclusion: { "en-US": "1. Third.", "zh-CN": "1. 丙。" } }),
    ]);
    expect(merged).toEqual({
      "en-US": "First. Second. Third.",
      "zh-CN": "甲。乙。丙。",
    });
    expect(mergeFindingConclusions([])).toBeUndefined();
  });

  test("next-step ordinal prefixes are stripped; global numbering is the only sequence", () => {
    const report = makeReport({
      findings: [],
      nextSteps: [
        {
          action: { "en-US": "Step 1: confirm the code", "zh-CN": "第一步——确认错误码" },
          command: "monitor errors",
          risk: "read",
        },
        {
          action: { "en-US": "Step 2: check quota", "zh-CN": "第二步：核查额度" },
          command: "monitor quota check",
          risk: "read",
        },
        { action: { "en-US": "429 means throttling", "zh-CN": "429 表示限流" } },
        { action: { "en-US": "3. retry later", "zh-CN": "3. 稍后重试" } },
      ],
    });
    const chinese = renderReport(report, "zh-CN");
    expect(chinese).toContain("1. 确认错误码 → monitor errors");
    expect(chinese).toContain("2. 核查额度 → monitor quota check");
    // A bare number that is part of the sentence must survive.
    expect(chinese).toContain("3. 429 表示限流");
    expect(chinese).not.toContain("第一步");
    expect(chinese).not.toContain("第二步");
    const english = renderReport(report, "en-US");
    expect(english).toContain("1. confirm the code");
    expect(english).not.toContain("Step 1");
    expect(english).toContain("3. 429 means throttling");
    // The fourth step is capped in concise mode but keeps its stripped ordinal in verbose.
    const verbose = renderReport(report, "zh-CN", { verbose: true });
    expect(verbose).toContain("4. 稍后重试");
  });

  test("concise text shows at most 3 next steps; verbose shows all", () => {
    const steps = [1, 2, 3, 4, 5].map((num) => ({
      action: { "en-US": `Action ${num}`, "zh-CN": `动作 ${num}` },
    }));
    const report = makeReport({ findings: [], nextSteps: steps });
    const chinese = renderReport(report, "zh-CN");
    expect(chinese).toContain("3. 动作 3");
    expect(chinese).not.toContain("4. 动作 4");
    expect(chinese).toContain("其余 2 条见 --verbose 或 JSON 输出");
    const english = renderReport(report, "en-US");
    expect(english).toContain("2 more in --verbose or JSON output");
    const verbose = renderReport(report, "zh-CN", { verbose: true });
    expect(verbose).toContain("5. 动作 5");
    expect(verbose).not.toContain("其余");
  });

  test("references deduplicate by source file, dropping line anchors", () => {
    const report = makeReport({
      citations: [
        { id: "cite-1", sourcePointer: "wiki:models/models.jsonl#L57", kind: "wiki" },
        { id: "cite-2", sourcePointer: "wiki:models/models.jsonl#L61", kind: "wiki" },
        { id: "cite-3", sourcePointer: "wiki:wiki/guides/cli-capabilities.md#L9", kind: "wiki" },
      ],
    });
    const chinese = renderReport(report, "zh-CN", { verbose: true });
    expect(chinese).toContain("models/models.jsonl");
    expect(chinese).toContain("wiki/guides/cli-capabilities.md");
    expect(chinese).not.toContain("#L57");
    expect(chinese.match(/models\/models\.jsonl/g)).toHaveLength(1);
  });

  test("text rendering is business-readable: human reasons, no protocol ids", () => {
    const report = makeReport();
    const english = renderReport(report, "en-US", { verbose: true });
    expect(english).not.toContain("evidence: ev-");
    expect(english).toContain("(no data in the requested window)");
    expect(english).toContain("Credentials: API key missing");
    expect(english).toContain("Evidence: 0 record(s) collected");
    const chinese = renderReport(report, "zh-CN", { verbose: true });
    expect(chinese).toContain("请求时间窗内无数据");
    expect(chinese).toContain("凭证：API Key 缺失");
    expect(chinese).toContain("证据：共采集");
  });

  test("text rendering lists the checks actually performed", () => {
    const report = makeReport({
      trajectory: [
        { kind: "tool_result", step: 1, tool: "monitor.errors", status: "ok", evidenceId: "ev-1" },
        { kind: "knowledge", step: 2, query: "Throttling", hits: 2 },
      ],
    });
    expect(renderReport(report, "en-US", { verbose: true })).toContain(
      "Checks performed: monitor errors, error-code wiki",
    );
    expect(renderReport(report, "zh-CN", { verbose: true })).toContain(
      "已执行检查：monitor errors、error-code wiki",
    );
  });

  test("export package carries only codes, request ids and the summary", () => {
    const store = createEvidenceStore(now);
    addEvidence(store, {
      tool: "monitor.errors",
      raw: [{ code: "Throttling", requestId: "req-1", apiKey: "sk-abcdefgh12345678" }],
    });
    const report = makeReport({ evidence: store.all() });
    const exported = buildExportPackage(report, "/tmp/pkg.json");
    expect(exported.contents.errorCodes).toEqual(["Throttling"]);
    expect(exported.contents.requestIds).toEqual(["req-1"]);
    expect(exported.contents.checkSummary).toEqual(report.summary);
    expect(exported.excludes).toEqual(["request-body", "response-body", "auth-headers"]);
    expect(exported.previewable).toBe(true);
    expect(JSON.stringify(exported.contents)).not.toContain("sk-abcdefgh12345678");
  });
});

describe("doctor handoff and vocabulary", () => {
  test("related skills are command-specific", () => {
    expect(buildHandoff("doctor.error", [], { locale: "en-US" }).relatedSkills).toContain(
      "bailian-docs-llm-wiki",
    );
    expect(buildHandoff("doctor.model", [], { locale: "en-US" }).relatedSkills).toContain(
      "bailian-model-recommend",
    );
  });

  test("deprecation findings trigger the advisor hint in both locales", () => {
    const deprecation = [makeFinding({ label: "deprecation", status: "warn" })];
    const options = {
      locale: "en-US" as const,
      advisorCommand: "advisor recommend",
      exportCommand: "doctor export",
      ticketUrl: "https://ticket.example",
    };
    expect(buildHandoff("doctor.model", deprecation, options).modelAdvisorHint).toContain(
      "advisor recommend",
    );
    expect(
      buildHandoff("doctor.model", deprecation, { ...options, locale: "zh-CN" }).modelAdvisorHint,
    ).toContain("advisor recommend");
    expect(buildHandoff("doctor.model", [], options).modelAdvisorHint).toBeUndefined();
    expect(buildHandoff("doctor", [], options).exportCommand).toBe("doctor export");
    expect(buildHandoff("doctor", [], options).ticketUrl).toBe("https://ticket.example");
  });

  test("label vocabulary and tool manifest are closed sets", () => {
    expect(isDoctorLabel("error-route")).toBe(true);
    expect(isDoctorLabel("made-up")).toBe(false);
    expect(labelName("deprecation", "zh-CN")).toBe(DOCTOR_LABELS.deprecation["zh-CN"]);
    expect(DOCTOR_TOOL_MANIFEST).toHaveLength(24);
    for (const entry of DOCTOR_TOOL_MANIFEST) expect(entry.readOnly).toBe(true);
    expect(findToolManifestEntry("monitor.errors")?.commandPath).toEqual(["monitor", "errors"]);
    expect(findToolManifestEntry("search.web")).toMatchObject({
      commandPath: ["search", "web"],
      credential: "apiKey",
    });
    expect(isDoctorTool("deploy.delete")).toBe(false);
  });
});
