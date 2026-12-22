import { type LocalizedText, BailianError, httpTransport } from "bailian-cli-core";
import { afterEach, expect, test, vi } from "vite-plus/test";
import status from "../src/commands/token-plan/status.ts";
import { statusRequests } from "../src/commands/token-plan/personal-status.ts";

afterEach(() => {
  vi.restoreAllMocks();
});
const requests = statusRequests(false);
const fixture = {
  subscription: {
    status: "VALID",
    specCode: "standard",
    endTime: 1800000000000,
    instanceCode: "secret-instance",
  },
  usage: {
    per1MonthPercentage: 0.38,
    per5HourPercentage: 0,
    per1MonthResetTime: 1799000000000,
    per1MonthUsedCredits: 380.5,
    per1MonthTotalCredits: 1000,
  },
  benefits: {
    items: [{ title: "Search", hasResourcePack: true, planCodes: ["search"], quotaUnit: "calls" }],
  },
  equity: {
    tokenPlanEquityInfos: [
      { equityType: "search", totalQuota: 10, availableQuota: 7, instanceId: "secret-instance" },
    ],
  },
  resetCards: {
    result: [{ cardNo: "secret-card", cardType: "RESET_ALL", expiresAt: 1800000000000 }],
  },
  addons: {
    activeCount: 2,
    totalCredits: 1200,
    remainingCredits: 0,
    nearestExpireTime: 1800000000000,
  },
};

async function run(
  overrides: Partial<Record<keyof typeof fixture, unknown>> = {},
  output = "text",
  combined?: {
    personalError?: Error;
    teamError?: Error;
    accountError?: Error;
    orgError?: Error;
    loginError?: boolean;
  },
) {
  const result = vi.fn();
  if (combined)
    vi.spyOn(httpTransport, "fetch").mockImplementation(async () =>
      Response.json(
        combined.loginError
          ? { success: false, message: "options failed" }
          : { success: true, data: { ssoTypes: ["SAML"] } },
      ),
    );
  const payloads = { ...fixture, ...overrides };
  const call = vi.fn(async (api: string) => {
    const source = (Object.keys(requests) as (keyof typeof requests)[]).find(
      (key) => requests[key].api === api,
    );
    if (api.endsWith("addon/list"))
      return {
        data: { DataV2: { data: { success: true, data: { total: 0, pageNum: 1, items: [] } } } },
      };
    const extra = api.endsWith("qwenwork_details")
      ? { credits: 0 }
      : api.endsWith("getModelStatistic")
        ? { usages: [] }
        : api.endsWith("getModelUsageConfig")
          ? { usageUnitMapping: {} }
          : api.endsWith("getModelMonitorDataWithOss")
            ? { originData: [] }
            : null;
    if (extra) return { data: { DataV2: { data: { success: true, data: extra } } } };
    if (!source) throw new Error("Unexpected request");
    const value = payloads[source];
    if (value instanceof Error) throw value;
    return { data: { DataV2: { data: { success: true, data: value } } } };
  });
  await status.run({
    settings: { output, timeout: 5 },
    flags: combined ? { edition: "all" } : { edition: "personal" },
    client: {
      baseUrl: "https://dashscope.aliyuncs.com",
      console: call,
      prepareConsoleCredential: async () => {
        if (combined?.personalError) throw combined.personalError;
        return { site: "domestic" };
      },
      resolveOpenApiHost: (host: string) => host,
      openApiQueryJson: async ({
        action,
        queryParams,
      }: {
        action: string;
        queryParams: Record<string, string>;
      }) => {
        if (action === "GetTokenPlanAccountDetail") {
          if (combined?.accountError) throw combined.accountError;
          return {
            Data: {
              AccountId: "a",
              OrgMemberships: [
                {
                  OrgId: "o",
                  RoleCode: "ORG_OWNER",
                  Workspaces: [{ WorkspaceId: "w", RoleCode: "WS_ADMIN" }],
                },
              ],
            },
          };
        }
        if (action === "GetOrganization") {
          if (combined?.orgError) throw combined.orgError;
          return { Data: { OrgId: "o", Name: "Demo Org", OwnerId: "a" } };
        }
        if (action === "QueryAvailableInstances")
          return {
            Data: {
              InstanceList: [{ InstanceID: "secret-instance", RenewStatus: "ManualRenewal" }],
            },
          };
        if (
          action === "CheckTokenPlanAutoRenewal" &&
          !(combined?.teamError && combined?.personalError)
        )
          return { Data: { AutoRenewal: 1, RenewalPeriod: 1, RenewalPeriodUnit: "M" } };
        if (combined?.teamError) throw combined.teamError;
        if (action === "GetSeatSubscriptionSummary")
          return {
            Success: true,
            Data: { ProductCode: queryParams.ProductCode, SubscriptionGroupList: [] },
          };
        if (action === "GetSubscriptionSummary")
          return {
            Success: true,
            Data: {
              ProductCode: queryParams.ProductCode,
              TotalCount: 0,
              TotalValue: "0",
              TotalSurplusValue: "0",
            },
          };
        return { Success: true, Data: { Items: [], Total: 0 } };
      },
    },
    output: { result },
    localize: (label: LocalizedText) => (typeof label === "string" ? label : label["zh-CN"]),
  } as never);
  const [data, view] = result.mock.calls[0]!;
  return { data, text: view?.text, call };
}

test("aggregates eleven read-only sources without printing card numbers or instance identifiers", async () => {
  const { data, text, call } = await run();
  expect(call).toHaveBeenCalledTimes(11);
  expect(call).toHaveBeenCalledWith(requests.subscription.api, {
    queryInstanceInfoRequest: { commodityCode: "sfm_tokenplansolo_public_cn" },
  });
  expect(call).toHaveBeenCalledWith(requests.addons.api, {
    commodityCode: "sfm_tokenplansoloaddon_public_cn",
  });
  expect(data.partial).toBe(false);
  expect(data.usage.windows.map((window: { percentage: number }) => window.percentage)).toEqual([
    0, 0.38,
  ]);
  expect(data.harness.items[0]).toMatchObject({
    title: "Search",
    usedPercent: 30,
    remainingPercent: 70,
    availableQuota: 7,
  });
  expect(data.resetCards).toEqual([
    {
      cardRef: expect.stringMatching(/^[a-f0-9]{16}$/),
      cardType: "RESET_ALL",
      expiresAt: 1800000000000,
    },
  ]);
  expect(JSON.stringify(data)).not.toContain("secret-");
  expect(text).not.toContain("secret-");
  expect(text).not.toContain("已用");
  expect(data.usage.per1MonthRemainingCredits).toBe(619.5);
  for (const part of [
    "生效中",
    "到期时间",
    "下次重置",
    "剩余 100%",
    "剩余 62%",
    "剩余 70%",
    "7 / 10 calls",
    "619.5 / 1,000",
    "0 / 1,200",
    "可用重置卡",
    "不自动转按量付费",
  ])
    expect(text).toContain(part);
});

test.each(["lite", "essential"])("%s skips inapplicable tool calls", async (specCode) => {
  const { data, call, text } = await run({ subscription: { status: "VALID", specCode } });
  expect(call).toHaveBeenCalledTimes(9);
  expect(data.harness.status).toBe("not_applicable");
  expect(text).toContain("不适用");
});

test("a failed entitlement query cannot become a pending grant", async () => {
  const { data, text } = await run({
    equity: new Error("original service message"),
    resetCards: null,
  });
  expect(data.partial).toBe(true);
  expect(data.errors.map((error: { source: string }) => error.source)).toEqual([
    "resetCards",
    "equity",
  ]);
  expect(data.resetCards).toBeNull();
  expect(data.harness.status).toBe("unknown");
  expect(text).not.toContain("发放中");
  expect(text).toContain("original service message");
  expect(text).toContain("剩余 62%");
});

test("an empty successful entitlement list allows a pending grant on an eligible plan", async () => {
  const { data } = await run({ equity: { tokenPlanEquityInfos: [] } });
  expect(data.harness.items[0].status).toBe("issuing");
});

test("unknown subscription and missing credit values do not imply zero", async () => {
  const { data, text } = await run(
    { subscription: {}, usage: { per1MonthPercentage: 0.4 }, resetCards: { result: [] } },
    "json",
  );
  expect(text).toBeUndefined();
  expect(data.subscription.status).toBe("UNKNOWN");
  expect(data.usage.per1MonthTotalCredits).toBeUndefined();
  expect(data.usage.per1MonthRemainingCredits).toBeUndefined();
  expect(data.usage.windows[0].remainingPercent).toBe(60);
  expect(data.resetCards).toEqual([]);
});

test.each([1, 1.1])("exhausted model quota never shows negative balances (%s)", async (ratio) => {
  const { data, text } = await run({
    usage: { per1MonthPercentage: ratio, per1MonthUsedCredits: 110, per1MonthTotalCredits: 100 },
    equity: { tokenPlanEquityInfos: [{ equityType: "search", totalQuota: 10, availableQuota: 0 }] },
  });
  expect(data.usage.per1MonthRemainingCredits).toBe(0);
  expect(data.harness.items[0].remainingPercent).toBe(0);
  expect(text.match(/剩余 0%/g)).toHaveLength(2);
  expect(text).toContain("0 / 100");
});

test("unknown subscriptions do not imply a pending tool grant", async () => {
  const { data, text } = await run({
    subscription: new Error("subscription unavailable"),
    equity: { tokenPlanEquityInfos: [] },
  });
  expect(data.harness).toEqual({ status: "unknown", items: [] });
  expect(text).not.toContain("发放中");
  expect(data.usage.hasQuotaData).toBe(true);
});

test("issued quotas survive catalog failure without exposing instance IDs", async () => {
  const { data } = await run({ benefits: new Error("catalog unavailable") });
  expect(data.harness.items[0]).toMatchObject({ planCode: "search", availableQuota: 7 });
  expect(data.onExhaustion.modelCredits).toBe("blocked");
  expect(JSON.stringify(data)).not.toContain("secret-");
});

test("the original failure propagates if no query succeeds", async () => {
  const failure = new BailianError("upstream unavailable");
  await expect(
    run(Object.fromEntries(Object.keys(fixture).map((key) => [key, failure]))),
  ).rejects.toBe(failure);
});
test("all preserves both editions and accepts direct card arrays without card numbers", async () => {
  const { data, text } = await run({ resetCards: fixture.resetCards.result }, "text", {});
  expect(data).toMatchObject({
    edition: "all",
    partial: false,
    errors: [],
    team: { edition: "team", summary: { total: 0 } },
    personal: { edition: "personal", resetCards: [{ cardType: "RESET_ALL" }] },
  });
  expect(JSON.stringify(data)).not.toContain("secret-card");
  expect(text).toContain("团队版");
  expect(text).toContain("个人版");
  const empty = await run({ resetCards: [] }, "json", {});
  expect(empty.data.personal.resetCards).toEqual([]);
  expect(empty.data.partial).toBe(false);
});
test("all isolates source and edition failures and fails when all sources reject", async () => {
  const first = await run({ usage: new Error("quota") }, "json", {
    teamError: new Error("denied"),
  });
  expect(first.data.team).toBeNull();
  expect(first.data.partial).toBe(true);
  expect(first.data.errors).toMatchObject([
    { edition: "personal", source: "usage", message: "quota" },
    { edition: "team", message: "denied" },
  ]);
  const second = await run({}, "text", { personalError: new Error("session") });
  expect(second.data.personal).toBeNull();
  expect(second.data.team.summary.total).toBe(0);
  expect(second.text).toContain("session");
  await expect(
    run({}, "text", {
      personalError: new Error("session"),
      teamError: new Error("denied"),
      accountError: new Error("account"),
      orgError: new Error("org"),
    }),
  ).rejects.toThrow("denied");
});
test("all shows identity, roles and organization before balances", async () => {
  const { data, text, call } = await run({}, "text", {});
  expect(call.mock.calls.filter(([api]) => api === requests.subscription.api)).toHaveLength(1);
  expect(data.autoRenew).toMatchObject({ personal: { enabled: false }, team: { enabled: true } });
  expect(text).toContain("自动续费");
  expect(data.account.organizations[0].roleCode).toBe("ORG_OWNER");
  expect(data.organization).toMatchObject({ orgId: "o", ownerId: "a", ssoTypes: ["SAML"] });
  expect(text).toContain("WS_ADMIN");
  expect(text).toContain("Demo Org");
  expect(text.indexOf("Token Plan 账号")).toBeLessThan(text.indexOf("Token Plan 个人版"));
});
test("identity enrichment never hides available balances", async () => {
  const { data, text } = await run({}, "text", {
    accountError: new Error("account denied"),
    orgError: new Error("org denied"),
  });
  expect(data).toMatchObject({
    partial: true,
    account: null,
    organization: null,
    team: { edition: "team" },
    personal: { edition: "personal" },
  });
  expect(data.errors.map((e: { source: string }) => e.source)).toEqual(["account", "organization"]);
  expect(text).toContain("account denied");
  expect(text).toContain("org denied");
  const sso = await run({}, "text", { loginError: true });
  expect(sso.data.partial).toBe(true);
  expect(sso.data.organization.orgId).toBe("o");
  expect(sso.data.errors[0]).toMatchObject({ source: "loginOptions", message: "options failed" });
});
test("distinguishes zero short-window usage, missing reset and missing window", async () => {
  const { data, text } = await run();
  expect(data.checks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        source: "personal.usage.per5Hour",
        reasonCode: "WINDOW_PARTIAL",
        evidence: { usedRatio: 0, resetTime: null },
      }),
      expect.objectContaining({
        source: "personal.usage.per1Week",
        reasonCode: "WINDOW_NOT_REPORTED",
        evidence: { usedRatio: null, resetTime: null },
      }),
    ]),
  );
  expect(text).toContain("1周  未提供");
});
