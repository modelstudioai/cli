/**
 * Unified `doctor ask` entry offline contracts: help / usage errors, offline error
 * routing from --message (matched / dotted / unknown / wiki-missing), credential
 * gating for the agent path, dry-run zero evidence, and the redacted export
 * package persisted across processes. No live credential or network required.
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
  handoff?: { ticketCommand?: string };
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

describe("e2e: doctor help and usage", () => {
  test.each([
    { path: ["doctor", "ask"], pattern: /--message/ },
    { path: ["doctor", "export"], pattern: /--report/ },
  ])("$path --help renders", async ({ path, pattern }) => {
    const { stderr, exitCode } = await runCommandHelp(DOCTOR_ROUTES, [...path, "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(pattern);
  });

  test("removed time flags are rejected: the agent owns the window", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "ask", "--days", "1", "--api-key", "sk-e2e-dummy"],
      NO_CREDENTIALS,
    );
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--days/);
  });

  test("removed subcommand tokens are not a command path anymore", async () => {
    const { exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "model", "qwen-plus"],
      NO_CREDENTIALS,
    );
    expect(exitCode).toBe(2);
  });
});

describe("e2e: doctor offline routing from --message", () => {
  test("a bare error code routes offline with zero credentials", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "ask", "--message", "InvalidApiKey", "--output", "json"],
      { ...NO_CREDENTIALS, BAILIAN_SKILLS_DIR: wikiRoot },
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.schemaVersion).toBe(1);
    expect(report.mode).toBe("offline");
    expect(report.command).toBe("doctor");
    expect(report.credentials).toEqual({ console: "missing", apiKey: "missing" });
    expect(report.findings[0]).toMatchObject({
      label: "error-route",
      status: "pass",
      reasonCode: null,
    });
    expect(report.citations.length).toBeGreaterThan(0);
    expect(report.citations[0]!.sourcePointer).toMatch(/^wiki:.*#L\d+$/);
    expect(report.degradations).toEqual([]);
  });

  test("a code prefix keeps the server message verbatim in both locales", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      [
        "doctor",
        "ask",
        "--message",
        "InvalidApiKey: Invalid API-key provided.",
        "--output",
        "json",
      ],
      { ...NO_CREDENTIALS, BAILIAN_SKILLS_DIR: wikiRoot },
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.mode).toBe("offline");
    expect(report.findings[0]!.status).toBe("pass");
    expect(report.findings[0]!.conclusion["en-US"]).toContain("Invalid API-key provided.");
    expect(report.findings[0]!.conclusion["zh-CN"]).toContain("Invalid API-key provided.");
  });

  test("a dotted code inside a sentence routes by full match", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "ask", "--message", "报错 Throttling.RateQuota 怎么处理", "--output", "json"],
      { ...NO_CREDENTIALS, BAILIAN_SKILLS_DIR: wikiRoot },
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.mode).toBe("offline");
    expect(report.findings[0]).toMatchObject({ label: "error-route", status: "pass" });
  });

  test("a message mentioning 429 routes offline without an explicit code", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "ask", "--message", "调用模型出现429怎么办", "--output", "json"],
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
      ["doctor", "ask", "--message", "NoSuchCode", "--output", "json"],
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
      ["doctor", "ask", "--message", "429", "--output", "json"],
      { ...NO_CREDENTIALS, BAILIAN_SKILLS_DIR: emptyRoot },
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.findings[0]!.status).toBe("unknown");
    expect(report.findings[0]!.conclusion["zh-CN"]).toContain("限流");
    expect(report.degradations[0]).toMatchObject({ stage: "knowledge", kind: "wiki_unavailable" });
    expect(stderr).toContain("DOCTOR_DEGRADED");
  });
});

describe("e2e: doctor credential gating and dry-run", () => {
  test("the front door without an API key fails at the auth stage", async () => {
    const { exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "ask", "--output", "json"],
      NO_CREDENTIALS,
    );
    expect(exitCode).toBe(3);
  });

  test("a question without error evidence still requires an API key", async () => {
    const { exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "ask", "--message", "为什么我的调用一直失败", "--output", "json"],
      { ...NO_CREDENTIALS, BAILIAN_SKILLS_DIR: wikiRoot },
    );
    expect(exitCode).toBe(3);
  });

  test("offline diagnosis never reports a Key excluded by pre-release Profile fallback", async () => {
    const configDir = join(workRoot, "pre-plan");
    mkdirSync(join(configDir, "pre"), { recursive: true });
    writeFileSync(
      join(configDir, "pre", "control-pre.json"),
      JSON.stringify({
        control_environment: "pre",
        active_config: "plan",
        plan: { api_key: "sk-sp-excluded", api_key_capabilities: ["text.chat"] },
      }),
    );
    const result = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "ask", "--message", "429", "--dry-run", "--output", "json"],
      {
        ...NO_CREDENTIALS,
        BAILIAN_CONFIG_DIR: configDir,
        BAILIAN_PRE: "1",
        BAILIAN_SKILLS_DIR: wikiRoot,
      },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseStdoutJson<ReportShape>(result.stdout).credentials.apiKey).toBe("missing");
    expect(result.stdout + result.stderr).not.toContain("sk-sp-excluded");
  });

  test("doctor inherits the trial endpoint for a legacy Profile with only a key", async () => {
    const home = join(workRoot, "legacy-key");
    const configDir = join(home, ".bailian");
    mkdirSync(configDir, { recursive: true });
    const apiKey = "sk-doctor-legacy-fixture";
    writeFileSync(join(configDir, "config.json"), JSON.stringify({ api_key: apiKey }));
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "ask", "--message", "why?", "--dry-run", "--output", "json"],
      { ...NO_CREDENTIALS, HOME: home, BAILIAN_CONFIG_DIR: configDir },
    );
    expect(exitCode, stderr).toBe(0);
    expect(parseStdoutJson<ReportShape>(stdout).credentials.apiKey).toBe("resolved");
    expect(stdout + stderr).not.toContain(apiKey);
  });

  test("the front door --dry-run stays offline", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      [
        "doctor",
        "ask",
        "--dry-run",
        "--api-key",
        "sk-e2e-dummy",
        "--base-url",
        "https://ws-fixture.cn-beijing.maas.aliyuncs.com",
        "--output",
        "json",
      ],
      NO_CREDENTIALS,
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.command).toBe("doctor");
    expect(report.mode).toBe("agent");
    expect(report.evidence).toEqual([]);
    expect(report.degradations).toEqual([]);
    expect(report.trajectory.map((event) => event.kind)).toEqual([
      "plan",
      "synthesize",
      "grounding",
    ]);
  });

  test("--message --dry-run plans without evidence or LLM", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      [
        "doctor",
        "ask",
        "--message",
        "qwen-plus 最近调用失败",
        "--dry-run",
        "--api-key",
        "sk-e2e-dummy",
        "--base-url",
        "https://ws-fixture.cn-beijing.maas.aliyuncs.com",
        "--output",
        "json",
      ],
      NO_CREDENTIALS,
    );
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(stdout);
    expect(report.declarations.resources).toEqual(["account-wide telemetry"]);
    expect(report.plan.steps.length).toBeGreaterThan(0);
    expect(report.evidence).toEqual([]);
    expect(report.degradations).toEqual([]);
  });

  test("a free-form question plans an automatic docs wiki lookup", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      [
        "doctor",
        "ask",
        "qwen4-max支持prime模式吗？",
        "--dry-run",
        "--api-key",
        "sk-e2e-dummy",
        "--base-url",
        "https://ws-fixture.cn-beijing.maas.aliyuncs.com",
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
  test("default text mode shows the plan checklist and keeps the result concise", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      [
        "doctor",
        "ask",
        "--message",
        "qwen-plus 最近调用失败",
        "--dry-run",
        "--api-key",
        "sk-e2e-dummy",
        "--base-url",
        "https://ws-fixture.cn-beijing.maas.aliyuncs.com",
        "--output",
        "text",
      ],
      NO_CREDENTIALS,
    );
    expect(exitCode, stderr).toBe(0);
    // The plan checklist and the synthesis tick are narrated; thinking only
    // comes from a real LLM, which dry-run never calls.
    expect(stderr).toMatch(/Diagnosis plan \(\d+ steps\):/);
    expect(stderr).toContain("✓ Synthesis complete");
    expect(stderr).not.toContain("Thinking (");
    // Dry-run executes no steps, so no per-step ticks appear.
    expect(stderr).not.toContain("[1/");
    // The default rendering keeps only conclusions and next steps.
    expect(stdout).toContain("No findings produced.");
    expect(stdout).not.toContain("Bailian diagnosis report");
    expect(stdout).not.toContain("Checks performed:");
    expect(stdout).not.toContain("evidence: ev-");
  });

  test("--verbose restores the full report envelope in text mode", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      [
        "doctor",
        "ask",
        "--message",
        "qwen-plus 最近调用失败",
        "--dry-run",
        "--api-key",
        "sk-e2e-dummy",
        "--base-url",
        "https://ws-fixture.cn-beijing.maas.aliyuncs.com",
        "--output",
        "text",
        "--verbose",
      ],
      NO_CREDENTIALS,
    );
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toContain("Bailian diagnosis report");
    expect(stdout).toContain("Credentials:");
    expect(stdout).toContain("No findings produced");
  });

  test("JSON mode keeps progress text off stderr", async () => {
    const { stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      [
        "doctor",
        "ask",
        "--message",
        "qwen-plus 最近调用失败",
        "--dry-run",
        "--api-key",
        "sk-e2e-dummy",
        "--base-url",
        "https://ws-fixture.cn-beijing.maas.aliyuncs.com",
        "--output",
        "json",
      ],
      NO_CREDENTIALS,
    );
    expect(exitCode, stderr).toBe(0);
    expect(stderr).not.toContain("Diagnosis plan");
    expect(stderr).not.toContain("✓");
    expect(stderr).not.toContain("Synthesis complete");
  });
});

describe("e2e: doctor ticket suggestion", () => {
  test("an offline answer ends with a pre-filled ticket command, no diagnosis wording", async () => {
    const message = "报错 Throttling.RateQuota 怎么处理";
    const env = { ...NO_CREDENTIALS, BAILIAN_SKILLS_DIR: wikiRoot };
    const text = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "ask", "--message", message, "--output", "text"],
      env,
    );
    expect(text.exitCode, text.stderr).toBe(0);
    expect(text.stdout).toContain("Not satisfied with this answer?");
    expect(text.stdout).toContain("ticket create --product 94422 --category 97095");
    expect(text.stdout).toContain(message);
    expect(text.stdout.trimEnd().endsWith('"')).toBe(true);

    const json = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "ask", "--message", message, "--output", "json"],
      env,
    );
    expect(json.exitCode, json.stderr).toBe(0);
    const report = parseStdoutJson<ReportShape>(json.stdout);
    expect(report.handoff?.ticketCommand).toContain("Error code: Throttling.RateQuota");
    expect(report.handoff?.ticketCommand).not.toMatch(/doctor|diagnos/i);
  });

  test("quotes and dollar signs in the question are shell-escaped", async () => {
    const { stdout, stderr, exitCode } = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "ask", "--message", 'InvalidApiKey: 报错 "引号" 和 $美元', "--output", "text"],
      { ...NO_CREDENTIALS, BAILIAN_SKILLS_DIR: wikiRoot },
    );
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toContain(String.raw`\"引号\"`);
    expect(stdout).toContain(String.raw`\$美元`);
  });

  test("dry-run pre-fills the default category; no question means no suggestion", async () => {
    const withMessage = await runCommandInProcess(
      DOCTOR_ROUTES,
      [
        "doctor",
        "ask",
        "--message",
        "qwen-plus 最近调用失败",
        "--dry-run",
        "--api-key",
        "sk-e2e-dummy",
        "--base-url",
        "https://ws-fixture.cn-beijing.maas.aliyuncs.com",
        "--output",
        "json",
      ],
      NO_CREDENTIALS,
    );
    expect(withMessage.exitCode, withMessage.stderr).toBe(0);
    const planned = parseStdoutJson<ReportShape>(withMessage.stdout);
    expect(planned.handoff?.ticketCommand).toContain("--category 97095");
    expect(planned.handoff?.ticketCommand).toContain("qwen-plus 最近调用失败");

    const bare = await runCommandInProcess(
      DOCTOR_ROUTES,
      [
        "doctor",
        "ask",
        "--dry-run",
        "--api-key",
        "sk-e2e-dummy",
        "--base-url",
        "https://ws-fixture.cn-beijing.maas.aliyuncs.com",
        "--output",
        "json",
      ],
      NO_CREDENTIALS,
    );
    expect(bare.exitCode, bare.stderr).toBe(0);
    expect(parseStdoutJson<ReportShape>(bare.stdout).handoff?.ticketCommand).toBeUndefined();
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
    expect(stderr).toMatch(/doctor ask first|--report/);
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
      ["doctor", "ask", "--message", "InvalidApiKey", "--output", "json"],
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
