/**
 * Doctor tool allowlist: the leaf-verb classifier, the derived manifest
 * (baseline + product read-only commands, decision lists A/B, risk gate) and
 * the planner wiring that lets free-form spend/usage questions reach them.
 * Pure module calls: no CLI runner, no subprocess.
 */
import { describe, expect, test } from "vite-plus/test";
import type { LLMClient } from "../src/advisor/engine/types.ts";
import type { AnyCommand } from "../src/types/command.ts";
import {
  DOCTOR_BILLABLE_TOOLS,
  DOCTOR_LOCAL_WRITE_TOOLS,
  DOCTOR_TOOL_MANIFEST,
  classifyDoctorTool,
  deriveDoctorToolManifest,
  isDoctorTool,
} from "../src/doctor/tool-manifest.ts";
import { buildFallbackPlan, createPlan } from "../src/doctor/planner.ts";
import type { DoctorRequest, ResolvedWindow } from "../src/doctor/types.ts";
import { resolveDiagnosticWindow } from "../src/doctor/window.ts";

const NOW_MS = Date.parse("2026-12-30T04:00:00.000Z");
const window: ResolvedWindow = resolveDiagnosticWindow({}, NOW_MS);

function command(extra: Partial<AnyCommand> = {}): AnyCommand {
  return {
    description: { "en-US": "x", "zh-CN": "x" },
    run: async () => {},
    ...extra,
  } as AnyCommand;
}

function makeRequest(question: string): DoctorRequest {
  return {
    command: "doctor",
    evidence: { message: question },
    target: {},
    question,
    deep: false,
    dryRun: false,
  };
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

describe("doctor tool classifier", () => {
  test.each([
    [["billing", "trend"]],
    [["usage", "models"]],
    [["knowledge", "doc", "status"]],
    [["finetune", "mtu", "usage", "records"]],
    [["managed-agent", "webhook", "events"]],
    [["cmodel", "base-models"]],
    [["model", "code"]],
  ])("read-only leaf: %j", (commandPath) => {
    expect(classifyDoctorTool(commandPath, command())).toBe("read");
  });

  test.each([
    [["auth", "logout"]],
    [["config", "set"]],
    [["console", "call"]],
    [["token-plan", "create-key"]],
    [["text", "chat"]],
    [["image", "generate"]],
    [["deploy", "create"]],
    [["plugin", "install"]],
    [["mcp", "tool", "call"]],
    [["finetune", "watch"]],
    [["eval", "dimension", "test"]],
    [["file", "url"]],
    [["billing"]], // single-segment leaf is never derived
  ])("excluded leaf: %j", (commandPath) => {
    expect(classifyDoctorTool(commandPath, command())).toBe("excluded");
  });

  test("a runtime risk (--yes gate) excludes even read-only leaves", () => {
    expect(
      classifyDoctorTool(["x", "list"], command({ risk: { level: "high", message: "m" } })),
    ).toBe("excluded");
  });

  test("deprecated product aliases are never derived", () => {
    const deprecated = command({
      description: { "en-US": "[Deprecated] old", "zh-CN": "[已弃用] old" },
    });
    expect(classifyDoctorTool(["usage", "stats"], deprecated)).toBe("excluded");
  });

  test("decision lists A (billable) and B (local write) classify explicitly", () => {
    for (const path of DOCTOR_BILLABLE_TOOLS)
      expect(classifyDoctorTool(path.split(" "), command())).toBe("billable");
    for (const path of DOCTOR_LOCAL_WRITE_TOOLS)
      expect(classifyDoctorTool(path.split(" "), command())).toBe("local-write");
    // Everything in B really is an export/download leaf; nothing in A is a write.
    for (const path of DOCTOR_LOCAL_WRITE_TOOLS)
      expect(path.split(" ").at(-1)).toMatch(/^(export|download)$/);
    for (const path of DOCTOR_BILLABLE_TOOLS)
      expect(path.split(" ").at(-1)).not.toMatch(/^(export|download)$/);
  });
});

describe("deriveDoctorToolManifest", () => {
  const product: Record<string, AnyCommand> = {
    "billing trend": command({ auth: "openapi" }),
    "billing export": command({ auth: "openapi" }),
    "doctor export": command(),
    "usage analyze": command({ auth: "apiKey" }),
    "knowledge search": command({ auth: "apiKey" }),
    "monitor errors": command({ auth: "console" }),
    "auth logout": command(),
    "deploy delete": command({ risk: { level: "high", message: "m" } }),
    "text chat": command(),
    "usage stats": command({
      description: { "en-US": "[Deprecated] x", "zh-CN": "[已弃用] x" },
    }),
  };

  test("keeps the baseline and appends only classified product commands", () => {
    const derived = deriveDoctorToolManifest(product);
    const baselineTools = DOCTOR_TOOL_MANIFEST.map((entry) => entry.tool);
    const paths = derived.map((entry) => entry.commandPath.join(" "));
    expect(derived.map((entry) => entry.tool).slice(0, baselineTools.length)).toEqual(
      baselineTools,
    );
    expect(paths).toEqual(
      expect.arrayContaining([
        "billing trend",
        "doctor export",
        "usage analyze",
        "knowledge search",
        "monitor errors",
      ]),
    );
    for (const path of [
      "billing export",
      "auth logout",
      "deploy delete",
      "text chat",
      "usage stats",
    ])
      expect(paths).not.toContain(path);
    for (const entry of derived) expect(entry.readOnly).toBe(true);
  });

  test("baseline paths keep their pinned entries; derived ids are dotted and credentials follow auth", () => {
    const derived = deriveDoctorToolManifest(product);
    const monitorErrors = derived.filter(
      (entry) => entry.commandPath.join(" ") === "monitor errors",
    );
    expect(monitorErrors).toEqual([
      DOCTOR_TOOL_MANIFEST.find((entry) => entry.tool === "monitor.errors"),
    ]);
    expect(derived.find((entry) => entry.tool === "billing.trend")?.credential).toBe("apiKey");
    expect(derived.find((entry) => entry.tool === "doctor.export")?.credential).toBe("none");
    expect(isDoctorTool("billing.trend")).toBe(false);
  });

  test("an empty product map yields exactly the baseline", () => {
    expect(deriveDoctorToolManifest({})).toEqual(DOCTOR_TOOL_MANIFEST);
  });
});

describe("planner reaches derived tools for spend and usage questions", () => {
  test("a spend question gets billing.trend / billing.overview with calendar days", () => {
    const plan = buildFallbackPlan(makeRequest("12月29日按消费金额排名top10的模型"), window);
    const invocations = plan.steps.flatMap((step) =>
      step.kind === "tool" && step.invocation ? [step.invocation] : [],
    );
    const cost = plan.steps.filter((step) => step.label === "cost");
    expect(
      cost.flatMap((step) =>
        step.kind === "tool" && step.invocation ? [step.invocation.tool] : [],
      ),
    ).toEqual(["billing.trend", "billing.overview"]);
    const trend = invocations.find((invocation) => invocation.tool === "billing.trend");
    expect(trend?.args).toMatchObject({ groupBy: "base-model", topNum: 10 });
    expect(String(trend?.args.start)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(String(trend?.args.end)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(trend?.args).not.toHaveProperty("startTime");
  });

  test("a usage question gets usage.models / usage.overview; a docs question gets neither", () => {
    const usagePlan = buildFallbackPlan(makeRequest("最近模型用量怎么样"), window);
    const tools = usagePlan.steps.flatMap((step) =>
      step.kind === "tool" && step.invocation ? [step.invocation.tool] : [],
    );
    expect(tools).toEqual(expect.arrayContaining(["usage.models", "usage.overview"]));
    expect(tools).not.toContain("billing.trend");

    const docsPlan = buildFallbackPlan(makeRequest("视频水印能去除吗"), window);
    const docsTools = docsPlan.steps.flatMap((step) =>
      step.kind === "tool" && step.invocation ? [step.invocation.tool] : [],
    );
    expect(docsTools).not.toContain("usage.models");
    expect(docsTools).not.toContain("billing.trend");
  });

  test("LLM plans may use any allowed derived tool, and never an unlisted one", async () => {
    const allowed = new Set([
      ...DOCTOR_TOOL_MANIFEST.map((entry) => entry.tool),
      "billing.details",
    ]);
    const llm = fakeLlm(async () => ({
      rationale: "spend by model",
      steps: [{ label: "cost", tool: "billing.details", args: {}, expect: "rows" }],
    }));
    const outcome = await createPlan(makeRequest("费用明细"), window, llm, undefined, allowed);
    expect(outcome.degradation).toBeUndefined();
    const planned = outcome.plan.steps.find((step) => step.kind === "tool");
    expect(planned).toMatchObject({
      kind: "tool",
      label: "cost",
      invocation: { tool: "billing.details" },
    });

    const outside = fakeLlm(async () => ({
      rationale: "try a write",
      steps: [{ label: "cost", tool: "billing.export", args: {} }],
    }));
    const rejected = await createPlan(makeRequest("费用明细"), window, outside, undefined, allowed);
    expect(rejected.degradation).toMatchObject({ stage: "plan", kind: "invalid_plan" });
  });
});
