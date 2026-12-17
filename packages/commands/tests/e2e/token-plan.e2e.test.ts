import { describe, expect, test } from "vite-plus/test";
import {
  isConsoleAuthFailure,
  isConsoleE2EReady,
  makeE2eOutputDir,
  parseStdoutJson,
  runCommandHelp,
  runCommandInProcess,
  runCommandE2e,
  runConsoleCommandE2e,
} from "./helpers.ts";
import { TOKEN_PLAN_ROUTES } from "./topic-routes.ts";

describe("e2e: token-plan", () => {
  test("status advertises Console auth and previews only read operations", async () => {
    const args = ["token-plan", "status"];
    const help = await runCommandHelp(TOKEN_PLAN_ROUTES, [...args, "--help"]);
    expect(help.exitCode, help.stderr).toBe(0);
    expect(help.stderr).toContain("--console-site");
    expect(help.stderr).toContain("--edition");
    const preview = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      ...args,
      "--edition",
      "personal",
      "--console-site",
      "international",
      "--console-region",
      "ap-southeast-1",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(preview.exitCode, preview.stderr).toBe(0);
    const { requests } = JSON.parse(preview.stdout);
    expect(requests.map((request: { api: string }) => request.api)).toEqual([
      "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription",
      "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage",
      "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/addon/summary",
      "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/reset-card/list",
      "zeldaEasy.broadscope-bailian.token-plan.detail",
      "zeldaEasy.bailian-commerce.tokenPlan.queryTokenPlanEquityInfo",
    ]);
    expect(requests[0].data.queryInstanceInfoRequest.commodityCode).toBe(
      "sfm_tokenplansolo_public_intl",
    );
    expect(requests[2].data.commodityCode).toBe("sfm_tokenplansoloaddon_public_intl");
  });

  test("team status previews seats and shared packages separately", async () => {
    const preview = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      "token-plan",
      "status",
      "--edition",
      "team",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(preview.exitCode, preview.stderr).toBe(0);
    expect(JSON.parse(preview.stdout).requests).toMatchObject([
      { action: "GetSubscriptionSeatDetails" },
      {
        action: "ListSubscriptionSharedPackages",
        method: "GET",
        query: { StatusList: ["NORMAL"], PageNo: "1" },
      },
    ]);
  });
  test("team status previews a scoped OpenAPI read without credentials", async () => {
    const result = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      "token-plan",
      "status",
      "--edition",
      "team",
      "--seat-id",
      "s1",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).requests).toMatchObject([
      { method: "GET", action: "GetSubscriptionSeatDetails", query: { SeatId: "s1", PageNo: "1" } },
    ]);
  });
  test("all previews personal, seat and shared package reads without login", async () => {
    const result = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      "token-plan",
      "status",
      "--edition",
      "all",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const { requests } = JSON.parse(result.stdout);
    expect(requests).toHaveLength(8);
    expect(requests[0].api).toContain("/personal/");
    expect(requests.slice(6).map((r: { action: string }) => r.action)).toEqual([
      "GetSubscriptionSeatDetails",
      "ListSubscriptionSharedPackages",
    ]);
  });
  test("status rejects mismatched credential and seat options", async () => {
    for (const args of [
      ["--seat-id", "s1"],
      ["--edition", "team", "--console-switch-agent", "123"],
      ["--edition", "personal", "--access-key-id", "example"],
      ["--edition", "all", "--seat-id", "s1"],
      ["--edition", "other"],
    ]) {
      const result = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
        "token-plan",
        "status",
        ...args,
        "--dry-run",
      ]);
      expect(result.exitCode, result.stderr).toBe(2);
    }
  });

  test("catalog supports anonymous model discovery", async () => {
    const args = ["token-plan", "catalog"];
    const help = await runCommandHelp(TOKEN_PLAN_ROUTES, [...args, "--help"]);
    expect(help.exitCode, help.stderr).toBe(0);
    expect(help.stderr).toContain("--include-models");
    expect(help.stderr).not.toContain("--access-key-id");
    const preview = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      ...args,
      "--edition",
      "team",
      "--include-models",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(preview.exitCode, preview.stderr).toBe(0);
    expect(JSON.parse(preview.stdout).requests).toEqual([
      {
        api: "zeldaHttp.dashscopeModel./zelda/api/v1/modelCenter/listTokenPlanModels",
        data: { input: { edition: "TEAM", pageNo: 1, pageSize: 100 } },
      },
      expect.objectContaining({
        endpoint: expect.stringContaining("action=GetCommodity"),
        params: expect.objectContaining({ commodityCode: "sfm_tokenplanteams_dp_cn" }),
      }),
      expect.objectContaining({
        endpoint: expect.stringContaining("action=QueryOrderLight"),
        dependsOn: "GetCommodity",
        perTier: true,
      }),
    ]);
  });

  test("catalog previews four personal quotes and sale checks without credentials", async () => {
    const preview = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      "token-plan",
      "catalog",
      "--edition",
      "personal",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(preview.exitCode, preview.stderr).toBe(0);
    const { requests } = JSON.parse(preview.stdout);
    expect(requests).toHaveLength(9);
    for (const [index, tier] of ["lite", "essential", "standard", "pro"].entries()) {
      expect(requests[1 + 2 * index].data.queryCodingPlanSaleStatusRequest).toEqual({
        commodityCode: "sfm_tokenplansolo_public_cn",
        commodityType: tier,
      });
      const quote = requests[2 + 2 * index];
      expect(quote.endpoint).toContain("action=QueryOrderLight");
      expect(quote.region).toBe("cn-hangzhou");
      expect(quote.params.components[0].instanceProperty[0].value).toBe(tier);
      expect(quote.params.components[1].instanceProperty[0].value).toBe("cn-beijing");
    }
  });

  test("catalog rejects an unknown edition before querying", async () => {
    const result = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      "token-plan",
      "catalog",
      "--edition",
      "pro",
      "--dry-run",
    ]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("--edition");
  });

  test("token-plan help shows centralized OpenAPI auth flags", async () => {
    const { stderr, exitCode } = await runCommandHelp(TOKEN_PLAN_ROUTES, [
      "token-plan",
      "list-seats",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--access-key-id/);
    expect(stderr).toMatch(/--access-key-secret/);
  });

  test("token-plan dry-run does not require OpenAPI AK/SK", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(
      TOKEN_PLAN_ROUTES,
      ["token-plan", "list-seats", "--dry-run", "--output", "json"],
      {
        BAILIAN_ACCESS_KEY_ID: "",
        BAILIAN_ACCESS_KEY_SECRET: "",
        BAILIAN_SECURITY_TOKEN: "",
        ALIBABA_CLOUD_ACCESS_KEY_ID: "",
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: "",
      },
    );
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ endpoint?: string; query?: Record<string, unknown> }>(stdout);
    expect(data.endpoint).toContain("/tokenplan/subscription/seat-detail");
    expect(data.query).toBeDefined();
  });

  test("token-plan non-dry-run requires OpenAPI AK/SK", async () => {
    const configDir = makeE2eOutputDir("token-plan-missing-openapi");
    const { stderr, exitCode } = await runCommandE2e(
      TOKEN_PLAN_ROUTES,
      ["token-plan", "list-seats"],
      {
        BAILIAN_CONFIG_DIR: configDir,
        BAILIAN_ACCESS_KEY_ID: "",
        BAILIAN_ACCESS_KEY_SECRET: "",
        BAILIAN_SECURITY_TOKEN: "",
        ALIBABA_CLOUD_ACCESS_KEY_ID: "",
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: "",
      },
    );
    expect(exitCode).not.toBe(0);
    expect(stderr).toMatch(/auth login --oauth/);
    expect(stderr).toMatch(
      /OpenAPI AK\/SK|access-key-id|ALIBABA_CLOUD_ACCESS_KEY_ID|auth login --open-api/,
    );
  });

  test("token-plan partial OpenAPI env reports AK/SK hint without API key onboarding", async () => {
    const configDir = makeE2eOutputDir("token-plan-partial-openapi-env");
    const { stderr, exitCode } = await runCommandE2e(
      TOKEN_PLAN_ROUTES,
      ["token-plan", "list-seats"],
      {
        BAILIAN_CONFIG_DIR: configDir,
        ALIBABA_CLOUD_ACCESS_KEY_ID: "ak-e2e-placeholder",
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: "",
      },
    );
    expect(exitCode).not.toBe(0);
    expect(stderr).toMatch(/Incomplete OpenAPI AK\/SK/);
    expect(stderr).toMatch(/ALIBABA_CLOUD_ACCESS_KEY_ID/);
    expect(stderr).not.toMatch(/auth login --api-key/);
  });

  test("token-plan harness-quota help 展示 --type 与 console 鉴权域 flags", async () => {
    const { stderr, exitCode } = await runCommandHelp(TOKEN_PLAN_ROUTES, [
      "token-plan",
      "harness-quota",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/--type <official_tool\|infrastructure>/);
    expect(stderr).toMatch(/--console-region/);
    expect(stderr).not.toMatch(/--access-key-id/);
  });
});

describe.skipIf(!isConsoleE2EReady())("e2e: token-plan harness-quota（Console）", () => {
  test("harness-quota --dry-run 输出两个网关请求计划", async () => {
    const { stdout, stderr, exitCode } = await runConsoleCommandE2e(TOKEN_PLAN_ROUTES, [
      "token-plan",
      "harness-quota",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{
      requests?: Array<{ api?: string; data?: Record<string, unknown> }>;
    }>(stdout);
    expect(data.requests?.[0]?.api).toBe("zeldaEasy.broadscope-bailian.token-plan.detail");
    expect(data.requests?.[1]?.api).toBe(
      "zeldaEasy.bailian-commerce.tokenPlan.queryTokenPlanEquityInfo",
    );
    expect(data.requests?.[0]?.data).toEqual({});
  });

  test("harness-quota --type 透传给 harness 列表接口", async () => {
    const { stdout, stderr, exitCode } = await runConsoleCommandE2e(TOKEN_PLAN_ROUTES, [
      "token-plan",
      "harness-quota",
      "--type",
      "official_tool",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ requests?: Array<{ data?: Record<string, unknown> }> }>(stdout);
    expect(data.requests?.[0]?.data).toEqual({ type: "official_tool" });
  });

  test("harness-quota --output json 返回权益额度条目", async () => {
    const result = await runConsoleCommandE2e(TOKEN_PLAN_ROUTES, [
      "token-plan",
      "harness-quota",
      "--output",
      "json",
    ]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
    const data = parseStdoutJson<{
      generatedAt?: number;
      items?: Array<{
        planCode?: string;
        status?: string;
        totalQuota?: number;
        availableQuota?: number;
        usedQuota?: number;
        usedPercent?: number;
      }>;
    }>(result.stdout);
    expect(Array.isArray(data.items)).toBe(true);
    for (const item of data.items ?? []) {
      expect(item.planCode).toBeTypeOf("string");
      expect(["issued", "issuing"]).toContain(item.status);
      const numbers = [item.totalQuota, item.availableQuota, item.usedQuota, item.usedPercent];
      for (const value of numbers) {
        if (value !== undefined) expect(value).toBeTypeOf("number");
      }
    }
  });

  test("harness-quota 默认渲染额度框或空态文案", async () => {
    const result = await runConsoleCommandE2e(TOKEN_PLAN_ROUTES, ["token-plan", "harness-quota"]);
    if (isConsoleAuthFailure(result)) return;
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toMatch(
      /Token Plan Harness Quota|No harness with entitlement quota found/,
    );
  });
});
