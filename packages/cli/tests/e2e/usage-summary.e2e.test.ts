import { describe, expect, test } from "vite-plus/test";
import {
  isConsoleE2EReady,
  isConsoleAuthFailure,
  isOpenApiE2EReady,
  parseStdoutJson,
  runCli,
  runConsoleCli,
} from "./helpers.ts";

describe("e2e: usage summary", () => {
  test("usage summary --help 正常退出", async () => {
    const { stderr, exitCode } = await runCli(["usage", "summary", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--days|summary|usage|workspace-id/i);
  });

  test("usage summary --help 包含所有示例", async () => {
    const { stderr, exitCode } = await runCli(["usage", "summary", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("bl usage summary");
    expect(stderr).toContain("bl usage summary --days 30");
  });

  test("usage summary --dry-run 输出 free-tier 与 OpenAPI 计划请求", async () => {
    const { stdout, stderr, exitCode } = await runCli([
      "usage",
      "summary",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      freeTier?: { api?: string };
      usage?: { action?: string; query?: { filter?: unknown } };
    }>(stdout);
    expect(data.freeTier?.api).toContain("queryFreeTierQuotaAsyn");
    expect(data.usage?.action).toBe("GetModelUsageOverview");
  });

  test("usage summary --dry-run --workspace-id 透传 WORKSPACE_ID 过滤", async () => {
    const { stdout, stderr, exitCode } = await runCli([
      "usage",
      "summary",
      "--dry-run",
      "--workspace-id",
      "ws-e2e-dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      usage?: {
        action?: string;
        query?: {
          filter?: { dimensions?: Array<{ code?: string; values?: string[] }> };
        };
      };
    }>(stdout);
    expect(data.usage?.action).toBe("GetModelUsageOverview");
    const workspace = data.usage?.query?.filter?.dimensions?.find(
      (dimension) => dimension.code === "WORKSPACE_ID",
    );
    expect(workspace?.values).toEqual(["ws-e2e-dry-run"]);
  });
});

describe.skipIf(!isOpenApiE2EReady())("e2e: usage summary（OpenAPI）", () => {
  test("usage summary 文本输出正常返回", async () => {
    const result = await runCli(["usage", "summary", "--output", "text"]);
    expect(result.exitCode, result.stderr).toBe(0);
  });

  test("usage summary JSON 输出包含 period 与 usage", async () => {
    const result = await runCli(["usage", "summary", "--output", "json"]);
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{ freeTier?: unknown; period?: unknown; usage?: unknown }>(
      result.stdout,
    );
    expect(data.period).toBeTypeOf("object");
    expect(data.usage).toBeTypeOf("object");
  });
});

describe.skipIf(!isOpenApiE2EReady() || !isConsoleE2EReady())(
  "e2e: usage summary（OpenAPI + Console 单次登录）",
  () => {
    test("usage summary JSON 同时带回 freeTier 与 usage", async () => {
      const result = await runConsoleCli(["usage", "summary", "--output", "json"]);
      if (isConsoleAuthFailure(result)) return;
      expect(result.exitCode, result.stderr).toBe(0);
      const data = parseStdoutJson<{ freeTier?: unknown; period?: unknown; usage?: unknown }>(
        result.stdout,
      );
      expect(data.period).toBeTypeOf("object");
      expect(data.usage).toBeTypeOf("object");
      // freeTier may be null when console exchange fails; array means console path worked.
      if (data.freeTier != null) {
        expect(data.freeTier).toMatchObject({
          total: expect.any(Number),
          items: expect.any(Array),
        });
      }
    });
  },
);
