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
  test.each([
    "key get",
    "key create",
    "key reset",
    "invite link get",
    "invite link create",
    "invite link revoke",
    "reset-card use",
    "payment get",
    "payment unbind",
    "autorenew periods",
    "autorenew set",
    "revoke-seats",
    "connect",
  ])("%s exposes help, introspection and usage errors", async (path) => {
    const args = ["token-plan", ...path.split(" ")];
    const help = await runCommandHelp(TOKEN_PLAN_ROUTES, [...args, "--help"]);
    expect(help.exitCode, help.stderr).toBe(0);
    expect(help.stderr).toContain("--output");
    const schema = await runCommandInProcess(TOKEN_PLAN_ROUTES, [...args, "--introspect"]);
    expect(schema.exitCode, schema.stderr).toBe(0);
    expect(JSON.parse(schema.stdout)).toBeTypeOf("object");
    if (path !== "key get") {
      const invalid = await runCommandInProcess(TOKEN_PLAN_ROUTES, [...args, "--quiet"]);
      expect(invalid.exitCode, invalid.stderr).toBe(2);
    }
  });
  test.each([
    "key get",
    "key create --secret-file ./unused",
    "key reset --secret-file ./unused",
    "invite link get --org-id org",
    "invite link create --org-id org --sso-source SAML --expire-type DAYS_7 --secret-file ./unused",
    "invite link revoke --org-id org",
    "payment get --edition team",
    "autorenew periods --edition personal",
    "reset-card use --card-ref 0123456789abcdef",
  ])("%s dry run is offline", async (path) => {
    const preview = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      "token-plan",
      ...path.split(" "),
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(preview.exitCode, preview.stderr).toBe(0);
    expect(JSON.parse(preview.stdout)).toBeTypeOf("object");
  });
  test.each([
    "add-member",
    "assign-seats",
    "revoke-seats",
    "connect",
    "payment unbind",
    "autorenew set",
    "key create",
    "key reset",
    "create-key",
    "invite link create",
    "invite link revoke",
    "reset-card use",
  ])("%s exposes explicit confirmation", async (path) => {
    const result = await runCommandHelp(TOKEN_PLAN_ROUTES, [
      "token-plan",
      ...path.split(" "),
      "--help",
    ]);
    expect(result.stderr).toContain("--yes");
  });
  test.each([
    "key create --secret-file ./unused",
    "key reset --secret-file ./unused",
    "invite link revoke --org-id org",
    "reset-card use --card-ref 0123456789abcdef",
  ])("%s stops before auth or mutation", async (path) => {
    const result = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      "token-plan",
      ...path.split(" "),
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(7);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr).error.type).toBe("requires_confirmation");
  });
  test("autorenew get only previews selected read operations", async () => {
    const args = ["token-plan", "autorenew", "get"];
    const help = await runCommandHelp(TOKEN_PLAN_ROUTES, [...args, "--help"]);
    expect(help.stderr).toContain("--edition");
    for (const [edition, count] of [
      ["personal", 2],
      ["team", 1],
      ["all", 3],
    ] as const) {
      const preview = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
        ...args,
        "--edition",
        edition,
        "--dry-run",
        "--output",
        "json",
      ]);
      expect(preview.exitCode, preview.stderr).toBe(0);
      const { requests } = JSON.parse(preview.stdout);
      expect(requests).toHaveLength(count);
      expect(requests.at(-1).action).toBe(
        edition === "personal" ? "QueryAvailableInstances" : "CheckTokenPlanAutoRenewal",
      );
    }
    const invalid = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      ...args,
      "--edition",
      "wrong",
      "--dry-run",
    ]);
    expect(invalid.exitCode).toBe(2);
  });
  test.each([
    ["account", "GetTokenPlanAccountDetail", "account"],
    ["org", "GetOrganization", "organization"],
  ] as const)("%s get exposes read-only OpenAPI requests", async (resource, action, path) => {
    const args = ["token-plan", resource, "get"];
    const help = await runCommandHelp(TOKEN_PLAN_ROUTES, [...args, "--help"]);
    expect(help.exitCode, help.stderr).toBe(0);
    expect(help.stderr).toContain("--access-key-id");
    const preview = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      ...args,
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(preview.exitCode, preview.stderr).toBe(0);
    const { requests } = JSON.parse(preview.stdout);
    expect(requests[0]).toMatchObject({
      method: "GET",
      action,
      endpoint: expect.stringContaining("/tokenplan/" + path),
    });
    expect(requests).toHaveLength(resource === "account" ? 1 : 2);
    if (resource === "org")
      expect(requests[1]).toMatchObject({
        method: "GET",
        dependsOn: action,
        endpoint: expect.stringContaining("/auth/login-options"),
      });
  });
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
    expect(requests.slice(0, 6).map((request: { api: string }) => request.api)).toEqual([
      "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription",
      "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage",
      "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/addon/summary",
      "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/reset-card/list",
      "zeldaEasy.broadscope-bailian.token-plan.detail",
      "zeldaEasy.bailian-commerce.tokenPlan.queryTokenPlanEquityInfo",
    ]);
    expect(
      requests
        .slice(6)
        .map((row: { api?: string; action?: string }) => row.action ?? row.api?.split(".").pop()),
    ).toEqual([
      "/tokenplan/personal/api/v2/addon/list",
      "/qwenwork/tokenplan/personal/api/v1/qwenwork_details",
      "getModelUsageConfig",
      "getModelStatistic",
      "getModelMonitorDataWithOss",
      "QueryAvailableInstances",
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
      { action: "GetSubscriptionStats", when: "GetSeatSubscriptionSummary failed" },
      {
        action: "GetSeatSubscriptionSummary",
        version: "2023-09-30",
        method: "POST",
        query: { ProductCode: "sfm_tokenplanteams_dp_cn" },
      },
      {
        action: "GetSubscriptionSummary",
        version: "2023-09-30",
        query: { ProductCode: "sfm_tokenplanteams_dp_cn" },
      },
      {
        action: "GetSubscriptionSummary",
        version: "2023-09-30",
        query: { ProductCode: "sfm_tokenplanteamsaddon_dp_cn" },
      },
      { action: "GetTokenPlanAccountDetail" },
      { action: "CheckTokenPlanAutoRenewal" },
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
      { action: "GetTokenPlanAccountDetail" },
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
    expect(requests).toHaveLength(22);
    expect(requests.slice(20).map((r: { action: string }) => r.action)).toEqual([
      "QueryAvailableInstances",
      "CheckTokenPlanAutoRenewal",
    ]);
    expect(requests[19]).toMatchObject({ dependsOn: "GetOrganization", method: "GET" });
    expect(requests[0].api).toContain("/personal/");
    expect(requests.slice(11, 19).map((r: { action: string }) => r.action)).toEqual([
      "GetSubscriptionSeatDetails",
      "ListSubscriptionSharedPackages",
      "GetSubscriptionStats",
      "GetSeatSubscriptionSummary",
      "GetSubscriptionSummary",
      "GetSubscriptionSummary",
      "GetTokenPlanAccountDetail",
      "GetOrganization",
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

  test("default status previews the combined read and validates team filters", async () => {
    const preview = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      "token-plan",
      "status",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(JSON.parse(preview.stdout).requests).toHaveLength(22);
    for (const args of [
      ["--tier", "standard"],
      ["--edition", "team", "--assignment", "assigned", "--seat-id", "abc"],
      ["--edition", "team", "--tier", "other"],
    ]) {
      const invalid = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
        "token-plan",
        "status",
        ...args,
        "--dry-run",
      ]);
      expect(invalid.exitCode).toBe(2);
    }
  });
  test("explicit anonymous region never previews a Console-only enhancement", async () => {
    const preview = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      "token-plan",
      "catalog",
      "--anonymous",
      "--include-models",
      "--region",
      "ap-southeast-1",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(preview.exitCode, preview.stderr).toBe(0);
    expect(preview.stdout).toContain("sfm_tokenplansolo_public_intl");
    expect(preview.stdout).not.toMatch(/authenticated|public_cn|dp_cn/);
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
        whenSupported: "month",
      }),
      expect.objectContaining({
        perTier: true,
        whenSupported: "year",
        params: expect.objectContaining({ pricingCycle: "Year", duration: "1" }),
      }),
      expect.objectContaining({
        perTier: true,
        api: expect.stringContaining("queryCodingPlanSaleStatus"),
      }),
      expect.objectContaining({ when: "authenticated" }),
      expect.objectContaining({ when: "authenticated" }),
    ]);
  });

  test("catalog previews personal cycle quotes and sale checks without credentials", async () => {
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
    expect(requests).toHaveLength(20);
    expect(requests[1].endpoint).toContain("action=GetCommodity");
    for (const [index, tier] of ["lite", "essential", "standard", "pro"].entries()) {
      expect(requests[2 + 4 * index].data.queryCodingPlanSaleStatusRequest).toEqual({
        commodityCode: "sfm_tokenplansolo_public_cn",
        commodityType: tier,
      });
      const quote = requests[3 + 4 * index];
      expect(requests[4 + 4 * index].params).toMatchObject({
        pricingCycle: "Month",
        duration: "3",
      });
      expect(requests[5 + 4 * index].params).toMatchObject({ pricingCycle: "Year", duration: "1" });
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
  test("harness-quota --dry-run 输出权益与订阅请求计划", async () => {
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
    expect(data.requests?.[2]?.api).toMatch(/subscription$/);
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
