import { describe, expect, test } from "vite-plus/test";
import { isDashScopeE2EReady, parseStdoutJson, runCli } from "./helpers.ts";

/**
 * Doctor 环境诊断 E2E
 */

describe("e2e: doctor", () => {
  test("doctor --help 正常退出", async () => {
    const { stderr, exitCode } = await runCli(["doctor", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/doctor|Diagnose|--skip-network|--check-api/i);
  });

  test("doctor --output json --skip-network 返回结构化报告", async () => {
    const { stdout, stderr, exitCode } = await runCli([
      "doctor",
      "--non-interactive",
      "--output",
      "json",
      "--skip-network",
    ]);
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<{
      healthy: boolean;
      checks: Array<{ id: string; status: string; name: string }>;
      summary: { pass: number; warn: number; fail: number; info: number };
    }>(stdout);
    expect(report.healthy).toBe(true);
    expect(report.checks.length).toBeGreaterThan(0);
    expect(report.checks.some((c) => c.id === "node_version")).toBe(true);
    expect(report.checks.some((c) => c.id === "cli_version")).toBe(true);
    expect(report.checks.some((c) => c.id === "dashscope_auth")).toBe(true);
    expect(report.summary).toBeDefined();
  });

  test("doctor --output text --skip-network 输出诊断摘要", async () => {
    const { stdout, stderr, exitCode } = await runCli([
      "doctor",
      "--non-interactive",
      "--output",
      "text",
      "--no-color",
      "--skip-network",
    ]);
    expect(exitCode, stderr).toBe(0);
    const out = `${stdout}\n${stderr}`;
    expect(out).toMatch(/Bailian CLI Doctor/i);
    expect(out).toMatch(/Node\.js/i);
    expect(out).toMatch(/passed|warnings|failed|info/i);
  });
});

describe.skipIf(!isDashScopeE2EReady())("e2e: doctor（DashScope 集成）", () => {
  test("doctor --check-api --skip-network 校验 API Key", async () => {
    const { stdout, stderr, exitCode } = await runCli([
      "doctor",
      "--non-interactive",
      "--output",
      "json",
      "--skip-network",
      "--check-api",
    ]);
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<{
      healthy: boolean;
      checks: Array<{ id: string; status: string }>;
    }>(stdout);
    const apiCheck = report.checks.find((c) => c.id === "api_key_valid");
    expect(apiCheck).toBeDefined();
    expect(apiCheck?.status).toBe("pass");
    expect(report.healthy).toBe(true);
  }, 60_000);
});
