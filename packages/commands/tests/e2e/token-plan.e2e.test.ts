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
  test.each(["create", "reset"])(
    "personal key %s previews keep endpoints in verbose stderr",
    async (operation) => {
      const args = ["token-plan", "key", operation, "--secret-file", "./unused", "--dry-run"];
      const plain = await runCommandInProcess(TOKEN_PLAN_ROUTES, [...args, "--output", "text"]);
      expect(plain.exitCode, plain.stderr).toBe(0);
      expect(plain.stdout).toContain("./unused");
      expect(plain.stdout).toMatch(/Preview only|仅预览/);
      expect(plain.stdout).toMatch(/Only the local file was checked|仅完成本地文件检查/);
      expect(plain.stdout).not.toMatch(/Remove --dry-run|移除 --dry-run/);
      expect(plain.stdout + plain.stderr).not.toMatch(/zeldaHttp|parent_accessible|getKeyByUid/);
      if (operation === "reset") {
        expect(plain.stdout).toMatch(/invalidates the old key|旧密钥立即失效/);
        expect(plain.stdout).toMatch(
          /account, site, target key and impact|账号、站点、目标密钥及影响范围/,
        );
      } else {
        expect(plain.stdout).toMatch(/Create preview|创建预览/);
        expect(plain.stdout).toMatch(/current account and save location|当前账号及密钥保存位置/);
      }

      const json = [...args, "--output", "json"];
      const normal = await runCommandInProcess(TOKEN_PLAN_ROUTES, json);
      expect(normal.exitCode, normal.stderr).toBe(0);
      expect(normal.stdout + normal.stderr).not.toContain("zeldaHttp");
      expect(JSON.parse(normal.stdout)).toMatchObject({
        operation,
        dryRun: true,
        executed: false,
        secretFile: "./unused",
        invalidatesOldKeyOnExecution: operation === "reset",
        preflight: { file: "parent_accessible", remote: "not_checked", reserved: false },
      });
      const verbose = await runCommandInProcess(TOKEN_PLAN_ROUTES, [...json, "--verbose"]);
      expect(verbose.exitCode, verbose.stderr).toBe(0);
      expect(JSON.parse(verbose.stdout)).toEqual(JSON.parse(normal.stdout));
      expect(verbose.stderr).toContain(operation === "reset" ? "/resetByUid" : "/create");
      expect(verbose.stderr).toContain("/getKeyByUid");
    },
  );

  test("personal child key reset preview identifies both keys", async () => {
    const result = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      "token-plan",
      "key",
      "reset",
      "--parent-key-id",
      "42",
      "--child-key-id",
      "43",
      "--secret-file",
      "./unused",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      keyType: "child",
      parentKeyId: "42",
      childKeyId: "43",
      readback: "listChildKeys",
    });
  });

  test.each(["key create", "create-key"])("%s validates key metadata offline", async (path) => {
    const personal = path === "key create";
    const args = ["token-plan", ...path.split(" ")];
    const help = await runCommandHelp(TOKEN_PLAN_ROUTES, [...args, "--help"]);
    expect(help.stderr).toContain("--name");
    expect(help.stderr).toContain("--description");
    args.push("--secret-file", "./unused", "--dry-run", "--output", "json");
    if (!personal) args.push("--account-id", "member", "--workspace-id", "ws");
    const result = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      ...args,
      "--name",
      " Dev ",
      "--description",
      " local ",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject(
      personal
        ? { params: { name: "Dev", description: "local" } }
        : { query: { Name: "Dev", Description: "local" } },
    );
    for (const invalid of [
      ["--name", "  "],
      ["--name", "x".repeat(129)],
      ["--description", "x".repeat(201)],
    ]) {
      const failed = await runCommandInProcess(TOKEN_PLAN_ROUTES, [...args, ...invalid]);
      expect(failed.exitCode, failed.stderr).toBe(2);
    }
  });
  test.each([
    "--child-key-id 3",
    "--parent-key-id 1",
    "--parent-key-id 0 --child-key-id 3",
    "--parent-key-id 1 --child-key-id ../reset",
  ])("invalid child reset never targets main key: %s", async (input) => {
    const result = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
      "token-plan",
      "key",
      "reset",
      "--secret-file",
      "./unused",
      "--dry-run",
      ...input.split(" "),
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
  });
  test("key reset validates the target code before auth and requires a session for live review", async () => {
    const args = ["token-plan", "key", "reset"];
    const help = await runCommandHelp(TOKEN_PLAN_ROUTES, [...args, "--help"]);
    expect(help.stderr).toContain("--confirm-target <code>");
    args.push("--secret-file", "./unused", "--output", "json");
    for (const invalid of [[], [""], ["bogus"]]) {
      const result = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
        ...args,
        "--dry-run",
        "--confirm-target",
        ...invalid,
      ]);
      expect(result.exitCode, result.stderr).toBe(2);
      expect(result.stderr).toContain("--confirm-target");
    }
    const result = await runCommandInProcess(TOKEN_PLAN_ROUTES, args, {
      DASHSCOPE_ACCESS_TOKEN: undefined,
      BAILIAN_ACCESS_KEY_ID: undefined,
      BAILIAN_ACCESS_KEY_SECRET: undefined,
      ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
    });
    expect(result.exitCode, result.stderr).toBe(3);
    expect(result.stdout).toBe("");
  });
  test.each([
    "key get",
    "key create",
    "key reset",
    "invite link get",
    "invite link create",
    "invite link revoke",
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
  ])("%s exposes explicit confirmation", async (path) => {
    const result = await runCommandHelp(TOKEN_PLAN_ROUTES, [
      "token-plan",
      ...path.split(" "),
      "--help",
    ]);
    expect(result.stderr).toContain("--yes");
  });
  test.each(["key create --secret-file ./unused", "invite link revoke --org-id org"])(
    "%s stops before auth or mutation",
    async (path) => {
      const result = await runCommandInProcess(TOKEN_PLAN_ROUTES, [
        "token-plan",
        ...path.split(" "),
        "--output",
        "json",
      ]);
      expect(result.exitCode, result.stderr).toBe(7);
      expect(result.stdout).toBe("");
      expect(JSON.parse(result.stderr).error.type).toBe("requires_confirmation");
    },
  );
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
    expect(requests.slice(0, 5).map((request: { api: string }) => request.api)).toEqual([
      "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription",
      "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage",
      "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/addon/summary",
      "zeldaEasy.broadscope-bailian.token-plan.detail",
      "zeldaEasy.bailian-commerce.tokenPlan.queryTokenPlanEquityInfo",
    ]);
    expect(
      requests
        .slice(5)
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
    expect(requests).toHaveLength(21);
    expect(result.stdout).not.toContain("reset-card");
    expect(requests.slice(19).map((r: { action: string }) => r.action)).toEqual([
      "QueryAvailableInstances",
      "CheckTokenPlanAutoRenewal",
    ]);
    expect(requests[18]).toMatchObject({ dependsOn: "GetOrganization", method: "GET" });
    expect(requests[0].api).toContain("/personal/");
    expect(requests.slice(10, 18).map((r: { action: string }) => r.action)).toEqual([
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
    expect(JSON.parse(preview.stdout).requests).toHaveLength(21);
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
    expect(requests).toHaveLength(21);
    expect(requests.at(-1)).toMatchObject({
      api: expect.stringContaining("/personal/api/v2/subscription"),
      data: { queryInstanceInfoRequest: { commodityCode: "sfm_tokenplansolo_public_cn" } },
      when: "authenticated",
    });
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
      { ...TOKEN_PLAN_ROUTES, "auth login": "authLogin" },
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
      { ...TOKEN_PLAN_ROUTES, "auth login": "authLogin" },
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
