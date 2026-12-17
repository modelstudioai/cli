/**
 * doctor command family offline contracts: help / positional usage errors,
 * offline error routing (matched / unknown / wiki-missing), credential gating
 * for the agent path, dry-run zero evidence, and the redacted export package
 * persisted across processes. No live credential or network is required.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { WIKI_ERROR_DOC_RELATIVE } from "bailian-cli-core";
import {
  commandsPackageRoot,
  parseStdoutJson,
  runCommandE2e,
  runCommandHelp,
  runCommandInProcess,
} from "./helpers.ts";
import { DOCTOR_ROUTES } from "./topic-routes.ts";

/** Delete inherited credentials so offline cases never depend on the host env. */
const NO_CREDENTIALS: NodeJS.ProcessEnv = {
  DASHSCOPE_API_KEY: undefined,
  DASHSCOPE_BASE_URL: undefined,
  BAILIAN_ACCESS_KEY_ID: undefined,
  BAILIAN_ACCESS_KEY_SECRET: undefined,
  BAILIAN_SECURITY_TOKEN: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
  ALIBABA_CLOUD_SECURITY_TOKEN: undefined,
};

interface ReportShape {
  schemaVersion: number;
  command: string;
  mode: string;
  credentials: { console: string; apiKey: string };
  declarations: { resources: string[] };
  plan: { steps: unknown[] };
  findings: {
    label: string;
    status: string;
    reasonCode: string | null;
    conclusion: { "en-US": string; "zh-CN": string };
    nextSteps: { action: { "en-US": string }; risk?: string }[];
  }[];
  evidence: unknown[];
  citations: { sourcePointer: string }[];
  degradations: { stage: string; kind: string }[];
  trajectory: { kind: string }[];
  summary: { overallStatus: string };
}

let wikiRoot: string;
let emptyRoot: string;
let workRoot: string;

beforeAll(() => {
  wikiRoot = mkdtempSync(join(tmpdir(), "bl-doctor-e2e-wiki-"));
  emptyRoot = mkdtempSync(join(tmpdir(), "bl-doctor-e2e-empty-"));
  workRoot = mkdtempSync(join(tmpdir(), "bl-doctor-e2e-work-"));
  const docPath = join(wikiRoot, WIKI_ERROR_DOC_RELATIVE);
  mkdirSync(dirname(docPath), { recursive: true });
  copyFileSync(
    join(commandsPackageRoot, "..", "core", "tests", "fixtures", "doctor-error-code-sample.md"),
    docPath,
  );
});

afterAll(() => {
  for (const root of [wikiRoot, emptyRoot, workRoot]) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("e2e: doctor help and positional usage", () => {
  test.each([
    { path: ["doctor"], pattern: /--days/ },
    { path: ["doctor", "error"], pattern: /--http/ },
    { path: ["doctor", "model"], pattern: /--deep/ },
    { path: ["doctor", "endpoint"], pattern: /<endpoint-id>/ },
    { path: ["doctor", "export"], pattern: /--report/ },
  ])("$path --help renders", async ({ path, pattern }) => {
    const { stderr, exitCode } = await runCommandHelp(DOCTOR_ROUTES, [...path, "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(pattern);
  });

  test("doctor model without the required positional shows help when bare", async () => {
    const { exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "model"],
      NO_CREDENTIALS,
    );
    expect(exitCode).toBe(0);
  });

  test("doctor model with flags but no positional is a usage error", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "model", "--deep"],
      NO_CREDENTIALS,
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/<model>/);
  });

  test("doctor error without code or --http is a usage error", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "error", "--output", "json"],
      { ...NO_CREDENTIALS, BAILIAN_SKILLS_DIR: wikiRoot },
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/error code|--http/i);
  });
});

describe("e2e: doctor error offline routing", () => {
  test("a matched code routes offline with zero credentials and verbatim message", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      [
        "doctor",
        "error",
        "InvalidApiKey",
        "--http",
        "401",
        "--message",
        "Invalid API-key provided.",
        "--output",
        "json",
      ],
      { ...NO_CREDENTIALS, BAILIAN_SKILLS_DIR: wikiRoot },
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.schemaVersion).toBe(1);
    expect(report.mode).toBe("offline");
    expect(report.command).toBe("doctor.error");
    expect(report.credentials).toEqual({ console: "missing", apiKey: "missing" });
    expect(report.findings[0]).toMatchObject({
      label: "error-route",
      status: "pass",
      reasonCode: null,
    });
    expect(report.findings[0]!.conclusion["en-US"]).toContain("Invalid API-key provided.");
    expect(report.findings[0]!.conclusion["zh-CN"]).toContain("Invalid API-key provided.");
    expect(report.citations.length).toBeGreaterThan(0);
    expect(report.citations[0]!.sourcePointer).toMatch(/^wiki:.*#L\d+$/);
    expect(report.degradations).toEqual([]);
  });

  test("a message mentioning 429 routes offline without code or --http", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "error", "--message", "调用模型出现429怎么办", "--output", "json"],
      { ...NO_CREDENTIALS, BAILIAN_SKILLS_DIR: wikiRoot },
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.mode).toBe("offline");
    expect(report.findings[0]).toMatchObject({ label: "error-route", status: "pass" });
    expect(report.citations.length).toBeGreaterThan(0);
  });

  test("an unknown code stays unknown with a user-exec install step", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "error", "NoSuchCode", "--output", "json"],
      { ...NO_CREDENTIALS, BAILIAN_SKILLS_DIR: wikiRoot },
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.findings[0]).toMatchObject({ status: "unknown", reasonCode: "no_data" });
    expect(report.findings[0]!.nextSteps.some((step) => step.risk === "write-user-exec")).toBe(
      true,
    );
    expect(report.summary.overallStatus).toBe("unknown");
  });

  test("a missing wiki degrades to the built-in HTTP fallback", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "error", "--http", "429", "--output", "json"],
      { ...NO_CREDENTIALS, BAILIAN_SKILLS_DIR: emptyRoot },
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.findings[0]!.status).toBe("unknown");
    expect(report.findings[0]!.conclusion["zh-CN"]).toContain("限流");
    expect(report.degradations[0]).toMatchObject({ stage: "knowledge", kind: "wiki_unavailable" });
    expect(stderr).toContain("DOCTOR_DEGRADED");
  });

  test("--ask without an API key fails at the auth stage", async () => {
    const { exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "error", "Throttling.RateQuota", "--ask", "--output", "json"],
      { ...NO_CREDENTIALS, BAILIAN_SKILLS_DIR: wikiRoot },
    );
    expect(exitCode).toBe(3);
  });
});

describe("e2e: doctor dry-run collects nothing", () => {
  test("doctor model --dry-run plans without evidence or degradations", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      [
        "doctor",
        "model",
        "qwen-plus",
        "--dry-run",
        "--api-key",
        "sk-e2e-dummy",
        "--output",
        "json",
      ],
      NO_CREDENTIALS,
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.mode).toBe("agent");
    expect(report.declarations.resources).toEqual(["qwen-plus"]);
    expect(report.plan.steps.length).toBeGreaterThan(0);
    expect(report.evidence).toEqual([]);
    expect(report.degradations).toEqual([]);
    expect(report.trajectory.map((event) => event.kind)).toEqual([
      "plan",
      "synthesize",
      "grounding",
    ]);
    expect(stderr).not.toContain("DOCTOR_LLM_ENABLED");
  });

  test("the front door --dry-run stays offline too", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "--dry-run", "--api-key", "sk-e2e-dummy", "--output", "json"],
      NO_CREDENTIALS,
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.command).toBe("doctor");
    expect(report.evidence).toEqual([]);
    expect(report.degradations).toEqual([]);
  });

  test("the front door without an API key fails at the auth stage", async () => {
    const { exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "--output", "json"],
      NO_CREDENTIALS,
    );
    expect(exitCode).toBe(3);
  });

  test("a free-form question plans an automatic docs wiki lookup", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      [
        "doctor",
        "qwen4-max支持prime模式吗？",
        "--dry-run",
        "--api-key",
        "sk-e2e-dummy",
        "--output",
        "json",
      ],
      NO_CREDENTIALS,
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.plan.steps[0]).toMatchObject({
      kind: "knowledge",
      label: "documentation",
      knowledgeScope: "wiki-search",
      knowledgeQuery: "qwen4-max支持prime模式吗？",
    });
    // Dry-run still collects nothing: the wiki step is planned, not executed.
    expect(report.evidence).toEqual([]);
  });
});

describe("e2e: doctor live progress", () => {
  test("text mode narrates the plan and synthesis on stderr", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      [
        "doctor",
        "model",
        "qwen-plus",
        "--dry-run",
        "--api-key",
        "sk-e2e-dummy",
        "--output",
        "text",
      ],
      NO_CREDENTIALS,
    );
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/Plan \(built-in plan, \d+ checks\):/);
    expect(stderr).toContain("Synthesis complete:");
    expect(stdout).toContain("Bailian diagnosis report");
    expect(stdout).not.toContain("evidence: ev-");
  });

  test("JSON mode keeps progress text off stderr", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      [
        "doctor",
        "model",
        "qwen-plus",
        "--dry-run",
        "--api-key",
        "sk-e2e-dummy",
        "--output",
        "json",
      ],
      NO_CREDENTIALS,
    );
    expect(exitCode, stderr).toBe(0);
    expect(stderr).not.toContain("Plan (");
    expect(stderr).not.toContain("Checking");
    expect(stderr).not.toContain("Synthesis complete:");
  });
});

describe("e2e: doctor export", () => {
  test("export without a saved report fails with a recovery hint", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "export", "--output", "json"],
      NO_CREDENTIALS,
    );
    expect(exitCode).toBe(1);
    expect(stderr).toMatch(/doctor command first|--report/);
  });

  test("a diagnosis persists and exports a redacted package across processes", async () => {
    const home = join(workRoot, "home");
    const configDir = join(home, ".bailian");
    mkdirSync(configDir, { recursive: true });
    const sharedEnv: NodeJS.ProcessEnv = {
      ...NO_CREDENTIALS,
      HOME: home,
      BAILIAN_CONFIG_DIR: configDir,
      BAILIAN_SKILLS_DIR: wikiRoot,
    };
    const diagnosed = await runCommandE2e(
      DOCTOR_ROUTES,
      ["doctor", "error", "InvalidApiKey", "--output", "json"],
      sharedEnv,
      { cwd: workRoot },
    );
    expect(diagnosed.exitCode, diagnosed.stderr).toBe(0);
    const lastReport = join(configDir, "doctor", "last-report.json");
    expect(JSON.parse(readFileSync(lastReport, "utf-8")).mode).toBe("offline");

    const outPath = join(workRoot, "support-package.json");
    const exported = await runCommandE2e(
      DOCTOR_ROUTES,
      ["doctor", "export", "--out", outPath, "--output", "json"],
      sharedEnv,
      { cwd: workRoot },
    );
    expect(exported.exitCode, exported.stderr).toBe(0);
    const exportResult = parseStdoutJson<{
      path: string;
      contents: { version: string; checkSummary: unknown };
      excludes: string[];
      previewable: boolean;
    }>(exported.stdout);
    expect(exportResult.path).toBe(outPath);
    expect(exportResult.previewable).toBe(true);
    expect(exportResult.excludes).toEqual(["request-body", "response-body", "auth-headers"]);
    const written = readFileSync(outPath, "utf-8");
    expect(JSON.parse(written).version).toBe("1");
    expect(written).not.toContain("sk-");
  });

  test("export accepts an explicit --report path", async () => {
    const reportPath = join(workRoot, "custom-report.json");
    writeFileSync(
      reportPath,
      JSON.stringify({
        schemaVersion: 1,
        generatedAt: "2026-12-17T00:00:00.000Z",
        findings: [],
        evidence: [],
        summary: { overallStatus: "pass", unverified: 0 },
      }),
    );
    const outPath = join(workRoot, "custom-package.json");
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "export", "--report", reportPath, "--out", outPath, "--output", "json"],
      NO_CREDENTIALS,
      { cwd: workRoot },
    );
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson<{ contents: { version: string } }>(stdout).contents.version).toBe("1");
    expect(JSON.parse(readFileSync(outPath, "utf-8")).version).toBe("1");
  });
});
