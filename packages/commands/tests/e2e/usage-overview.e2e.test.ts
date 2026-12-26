import { describe, expect, test } from "vite-plus/test";
import { makeE2eOutputDir, parseStdoutJson, runCommandHelp, runCommandE2e } from "./helpers.ts";
import { USAGE_ROUTES } from "./topic-routes.ts";

const CLEAR_OPENAPI_ENV = {
  BAILIAN_ACCESS_KEY_ID: "",
  BAILIAN_ACCESS_KEY_SECRET: "",
  BAILIAN_SECURITY_TOKEN: "",
  ALIBABA_CLOUD_ACCESS_KEY_ID: "",
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: "",
};

describe("e2e: usage overview", () => {
  test("usage overview --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(USAGE_ROUTES, [
      "usage",
      "overview",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--model|--days|stats/i);
  });

  test("usage overview --help 包含 OpenAPI 查询 flags", async () => {
    const { stderr, exitCode } = await runCommandHelp(USAGE_ROUTES, [
      "usage",
      "overview",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain("bl usage overview");
    expect(stderr).not.toMatch(/--details/);
    expect(stderr).not.toMatch(/--max-results/);
    expect(stderr).toMatch(/--granularity/);
    expect(stderr).toMatch(/--access-key-id/);
  });

  test("usage overview --dry-run 概览输出 GetModelUsageOverview", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(
      USAGE_ROUTES,
      ["usage", "overview", "--dry-run", "--output", "json"],
      CLEAR_OPENAPI_ENV,
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      action?: string;
      method?: string;
      endpoint?: string;
      query?: {
        granularity?: string;
        timePeriod?: { start?: string; end?: string };
        groupBy?: Array<{ code?: string }>;
      };
    }>(stdout);
    expect(data.action).toBe("GetModelUsageOverview");
    expect(data.method).toBe("GET");
    expect(data.endpoint).toContain("/modelstudio/model-usage/overview");
    expect(data.query?.granularity).toBe("DAY");
    expect(data.query?.groupBy?.[0]?.code).toBe("MODEL_NAME");
    expect(data.query?.timePeriod?.start).toBeTypeOf("string");
    expect(data.query?.timePeriod?.end).toBeTypeOf("string");
  });

  test("usage models --dry-run 输出 ListModelUsageSummary", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(
      USAGE_ROUTES,
      ["usage", "models", "--dry-run", "--output", "json"],
      CLEAR_OPENAPI_ENV,
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      action?: string;
      method?: string;
      endpoint?: string;
      query?: { maxResults?: number; groupBy?: Array<{ code?: string }> };
    }>(stdout);
    expect(data.action).toBe("ListModelUsageSummary");
    expect(data.method).toBe("GET");
    expect(data.endpoint).toContain("/modelstudio/model-usage/summary");
    expect(data.query?.groupBy?.[0]?.code).toBe("MODEL_NAME");
    expect(data.query?.maxResults).toBe(20);
  });

  test("usage overview non-dry-run 缺少 OpenAPI AK/SK 时报错", async () => {
    const configDir = makeE2eOutputDir("usage-stats-missing-openapi");
    const { stderr, exitCode } = await runCommandE2e(USAGE_ROUTES, ["usage", "overview"], {
      BAILIAN_CONFIG_DIR: configDir,
      ...CLEAR_OPENAPI_ENV,
    });
    expect(exitCode).not.toBe(0);
    expect(stderr).toMatch(/OpenAPI AK\/SK|access-key-id|ALIBABA_CLOUD_ACCESS_KEY_ID/);
  });
});
