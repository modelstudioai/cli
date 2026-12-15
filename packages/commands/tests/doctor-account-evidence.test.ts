import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { httpTransport, type DoctorReport, type ConfigFile } from "bailian-cli-core";
import { withIsolatedHome } from "e2e/isolation";
import { runCommandInProcess } from "./e2e/helpers.ts";
import { DOCTOR_ROUTES } from "./e2e/topic-routes.ts";

afterEach(() => vi.restoreAllMocks());

function requestUrl(input: Parameters<typeof httpTransport.fetch>[0]): URL {
  return new URL(input instanceof Request ? input.url : input);
}

function bssFixtureResponse(action: string | null): Response | undefined {
  if (action === "QueryAccountBalance") {
    return Response.json({
      Success: true,
      Code: "200",
      Data: {
        AvailableAmount: "12.50",
        AvailableCashAmount: "10.00",
        CreditAmount: "2.50",
        Currency: "CNY",
        MybankCreditAmount: "0.00",
      },
    });
  }
  if (action === "QueryBillOverview") {
    return Response.json({
      Success: true,
      Code: "Success",
      Data: {
        BillingCycle: "2026-12",
        Items: {
          Item: [{ OutstandingAmount: 0, ProductCode: "sfm", ProductName: "Model Studio" }],
        },
      },
    });
  }
  return undefined;
}

async function report(args: string[], file: ConfigFile = {}, env: NodeJS.ProcessEnv = {}) {
  let result!: DoctorReport;
  await withIsolatedHome(async (home, configDir) => {
    writeFileSync(join(configDir, "config.json"), JSON.stringify({ language: "en-US", ...file }));
    const run = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "account", "--output", "json", ...args],
      {
        HOME: home,
        USERPROFILE: home,
        BAILIAN_CONFIG_DIR: configDir,
        NODE_OPTIONS: undefined,
        HTTPS_PROXY: undefined,
        HTTP_PROXY: undefined,
        https_proxy: undefined,
        http_proxy: undefined,
        DASHSCOPE_API_KEY: undefined,
        BAILIAN_PRE: undefined,
        BAILIAN_ACCESS_KEY_ID: undefined,
        BAILIAN_ACCESS_KEY_SECRET: undefined,
        ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
        ...env,
      },
    );
    expect(run.exitCode, run.stderr).toBe(0);
    result = JSON.parse(run.stdout) as DoctorReport;
  });
  return Object.fromEntries(
    result.checks.map((check) => [check.id.slice("account.".length), check]),
  );
}

test("dry run with configured credentials keeps 12 rows without network calls", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("unexpected query"));
  const rows = await report(["--dry-run", "--model", "fixture"], { access_token: "fixture" });
  expect(Object.values(rows)).toHaveLength(12);
  expect(rows.identity.reason).toBe("not_run");
  expect(Object.values(rows).every((check) => check.reason === "not_run")).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
});

test("loginInfo fills account.identity with masked uid and main-account relation", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const api = requestUrl(url).searchParams.get("api") ?? "";
    if (api.includes("loginInfo")) {
      return Response.json({
        spaceInited: true,
        loginStatus: "ALIYUN_LOGINED",
        aliyun: {
          uid: "1692010951092723",
          parentUid: "1692010951092723",
          sessionInfo: JSON.stringify({ accountFrozen: "0", userType: "ACCOUNT" }),
        },
      });
    }
    // Other console fields are out of scope for this case.
    return Response.json({}, { status: 403 });
  });
  const rows = await report([], { access_token: "fixture-console", language: "en-US" });
  expect(rows.identity).toMatchObject({
    status: "pass",
    reason: null,
    structured: {
      uid: "1692010951092723",
      parent_uid: "1692010951092723",
      is_main_account: true,
      user_type: "ACCOUNT",
      account_frozen: false,
      login_status: "ALIYUN_LOGINED",
    },
  });
  expect(rows.identity.headline).toContain("1692...2723");
  expect(rows.identity.headline).toMatch(/main account/);
  expect(JSON.stringify(rows.identity)).not.toMatch(/sessionCreateTimeStamp|kuv_/);
  expect(
    fetch.mock.calls.some((call) =>
      requestUrl(call[0]).searchParams.get("api")?.includes("loginInfo"),
    ),
  ).toBe(true);
});

test("loginInfo sub-account names the parent uid without leaking sessionInfo", async () => {
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const api = requestUrl(url).searchParams.get("api") ?? "";
    if (api.includes("loginInfo")) {
      return Response.json({
        loginStatus: "ALIYUN_LOGINED",
        aliyun: {
          uid: "2217656298530123",
          parentUid: "1692010951092723",
          sessionInfo: JSON.stringify({
            accountFrozen: "0",
            userType: "SUB",
            id: "secret-session-blob-must-not-appear",
          }),
        },
      });
    }
    return Response.json({}, { status: 403 });
  });
  const rows = await report([], { access_token: "fixture-console", language: "zh-CN" });
  expect(rows.identity.status).toBe("pass");
  expect(rows.identity.structured).toMatchObject({
    is_main_account: false,
    uid: "2217656298530123",
    parent_uid: "1692010951092723",
  });
  expect(rows.identity.headline).toContain("子账号");
  expect(JSON.stringify(rows.identity)).not.toContain("secret-session-blob-must-not-appear");
});

test("signed timestamp rejection survives both per-field and team-page aggregation", async () => {
  vi.spyOn(httpTransport, "fetch").mockImplementation(async () =>
    Response.json(
      { Code: "RequestTimeTooSkewed", Message: "fixture timestamp refused" },
      { status: 403 },
    ),
  );
  const rows = await report(["--model", "fixture"], {
    language: "zh-CN",
    access_key_id: "fixture-id",
    access_key_secret: "fixture-secret",
  });
  for (const row of [rows.model_limits, rows.team_plan]) {
    expect(row).toMatchObject({
      status: "unknown",
      reason: "inconclusive",
      suggestion: expect.stringContaining("自动校时"),
    });
    expect(row.evidence?.join(" ")).toContain("fixture timestamp refused");
  }
});

test("explicit model key reaches the model domain; it grants no signing or console access", async () => {
  const fetch = vi
    .spyOn(httpTransport, "fetch")
    .mockResolvedValueOnce(Response.json({ output: { total: 1, quotas: [{ model: "fixture" }] } }));
  const rows = await report(["--api-key", "fixture-key"]);
  expect(rows.model_limits.status).toBe("pass");
  expect(rows.team_plan.reason).toBe("not_run");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(requestUrl(fetch.mock.calls[0][0]).pathname).toBe("/api/v1/models/limits");
});

test("standalone AK/SK signs both team reads; a denied shared package does not hide seat evidence", async () => {
  const actions: string[] = [];
  const seatUrls: string[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toContain("ACS3");
    const action = headers.get("x-acs-action")!;
    actions.push(action);
    const bss = bssFixtureResponse(action);
    if (bss) return bss;
    if (action === "GetSubscriptionSeatDetails") seatUrls.push(requestUrl(input).href);
    if (action === "ListSubscriptionSharedPackages")
      return Response.json(
        { Success: false, Code: "Forbidden", Message: "fixture denied" },
        { status: 403 },
      );
    if (action === "ListModelLimits")
      return Response.json({
        success: true,
        limits: [
          { model: "other", modelLimit: { requestLimit: 999 } },
          {
            model: "fixture",
            workspaceId: "space",
            workspaceLimit: { requestLimit: 7, requestLimitPeriod: 60 },
          },
        ],
      });
    return Response.json({
      Success: true,
      Data: {
        Total: 4,
        Items: [
          {
            Status: "NORMAL",
            AssignedStatus: "ASSIGNED",
            AccountId: "private-account",
            EndTime: 1800000000000,
            EquityList: [{ EquityType: "CREDITS", CycleSurplusValue: 0, CycleTotalValue: 50 }],
          },
        ],
      },
    });
  });
  const rows = await report(
    ["--model", "fixture", "--workspace-id", "space"],
    {},
    {
      ALIBABA_CLOUD_ACCESS_KEY_ID: "fixture-id",
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: "fixture-secret",
    },
  );
  expect(actions.sort()).toEqual([
    "GetSubscriptionSeatDetails",
    "ListModelLimits",
    "ListSubscriptionSharedPackages",
    "QueryAccountBalance",
    "QueryBillOverview",
    "QueryBillOverview",
  ]);
  expect(seatUrls.some((url) => url.includes("StatusList.1=NORMAL"))).toBe(true);
  expect(rows.team_plan).toMatchObject({
    status: "unknown",
    reason: "no_permission",
    structured: {
      assigned: 1,
      seats: {
        total: 4,
        page_rows: 1,
        rows: [{ expires_at: 1800000000000, equities: [{ remaining: 0 }] }],
      },
    },
  });
  expect(JSON.stringify(rows)).not.toContain("private-account");
  expect(rows.model_limits.structured?.limits).toEqual([
    expect.objectContaining({ scope: "workspace", requests: 7, request_period_seconds: 60 }),
  ]);
  expect(rows.funds).toMatchObject({
    status: "pass",
    structured: { available_amount: 12.5, currency: "CNY" },
  });
  expect(rows.repayment).toMatchObject({ status: "pass", structured: { outstanding_amount: 0 } });
});

test("team seat probe requests NORMAL only so RELEASE rows do not force inconclusive", async () => {
  const seatUrls: string[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const action = new Headers(init?.headers).get("x-acs-action");
    const bss = bssFixtureResponse(action);
    if (bss) return bss;
    if (action === "GetSubscriptionSeatDetails") {
      seatUrls.push(requestUrl(input).href);
      return Response.json({
        Success: true,
        Data: {
          Total: 8,
          Items: [
            {
              Status: "NORMAL",
              AssignedStatus: "ASSIGNED",
              EndTime: 1799892000000,
              EquityList: [
                {
                  EquityType: "CREDITS",
                  CycleSurplusValue: 249775.518392,
                  CycleTotalValue: 250000,
                },
              ],
            },
          ],
        },
      });
    }
    if (action === "ListSubscriptionSharedPackages")
      return Response.json({ Success: true, Data: { Total: 0, Items: [] } });
    throw new Error(`unexpected action: ${action}`);
  });
  const rows = await report(
    [],
    {},
    {
      ALIBABA_CLOUD_ACCESS_KEY_ID: "fixture-id",
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: "fixture-secret",
    },
  );
  expect(seatUrls[0]).toContain("StatusList.1=NORMAL");
  expect(rows.team_plan).toMatchObject({
    status: "pass",
    reason: null,
    structured: {
      seats: {
        total: 8,
        page_rows: 1,
        rows: [{ equities: [{ type: "CREDITS", remaining: 249775.518392, total: 250000 }] }],
      },
      shared_packages: { total: 0, page_rows: 0 },
    },
  });
  expect(rows.team_plan.headline).toMatch(/2\/2|已核验 2\/2/);
});

test("shared package remains readable when the seat query fails, without pooling distinct equities", async () => {
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const action = new Headers(init?.headers).get("x-acs-action");
    const bss = bssFixtureResponse(action);
    if (bss) return bss;
    if (requestUrl(input).pathname.endsWith("/seat-detail"))
      return Response.json(
        { Success: false, Code: "Forbidden", Message: "seat denied" },
        { status: 403 },
      );
    return Response.json({
      Success: true,
      Data: {
        Total: 2,
        Items: [
          {
            Status: "NORMAL",
            EquityList: [
              { EquityType: "CREDITS", CycleSurplusValue: 0 },
              { EquityType: "SPN", CycleSurplusValue: 12 },
            ],
          },
        ],
      },
    });
  });
  const rows = await report([
    "--access-key-id",
    "fixture-id",
    "--access-key-secret",
    "fixture-secret",
  ]);
  expect(rows.team_plan.structured?.shared_packages).toMatchObject({
    total: 2,
    page_rows: 1,
    rows: [
      {
        equities: [
          { type: "CREDITS", remaining: 0 },
          { type: "SPN", remaining: 12 },
        ],
      },
    ],
  });
  expect(rows.team_plan.reason).toBe("no_permission");
});

test.each(["visible", "partial", "absent", "ambiguous"] as const)(
  "workspace %s: share resolution, isolate failures, preserve independent evidence",
  async (mode) => {
    const telemetryAgents: unknown[] = [];
    let pages = 0;
    const now = Date.now();
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (url, init) => {
      const api = requestUrl(url).searchParams.get("api")!;
      if (typeof init?.body !== "string") throw new Error("Expected Console gateway form data");
      const { Data: data } = JSON.parse(new URLSearchParams(init.body).get("params")!);
      if (api.includes("loginInfo")) {
        return Response.json({
          loginStatus: "ALIYUN_LOGINED",
          aliyun: {
            uid: "1692010951092723",
            parentUid: "1692010951092723",
            sessionInfo: JSON.stringify({ accountFrozen: "0", userType: "ACCOUNT" }),
          },
        });
      }
      if (api.includes("/tokenplan/personal/api/v2/subscription")) {
        return Response.json({
          instanceCode: "sfm_tokenplansolo_public_cn-fixture",
          specCode: "pro",
          remainingDays: 349,
          startTime: 1785219265000,
          endTime: 1827417600000,
          autoRenewFlag: false,
          status: "VALID",
        });
      }
      if (api.includes("listMyWorkSpaces")) {
        pages++;
        const page = data.reqDTO.pageNo;
        if (mode === "partial") return Response.json({ list: [{ workspaceId: "other" }] });
        if (mode === "absent") return Response.json({ list: [], total: 0 });
        return Response.json({
          list: [
            page === 1 && mode !== "ambiguous"
              ? { workspaceId: "other" }
              : { workspaceId: "target", tenantId: 22 },
          ],
          total: 2,
        });
      }
      if (api.includes("telemetry")) {
        telemetryAgents.push(data.cornerstoneParam.switchAgent);
        if (api.endsWith("getMonitorData"))
          return Response.json({
            data: [
              {
                aggMethod: "sum_pm",
                metricName: "model_call_count",
                points: [{ timestamp: now, value: 0 }],
              },
            ],
          });
        if (api.endsWith("getTelemetrySlrStatus")) return Response.json({ data: { result: true } });
        if (api.endsWith("getTelemetryGroupStatus"))
          return Response.json({ data: [{ workspaceId: "target", telemetryStatus: "disable" }] });
        return Response.json({ openStatus: true, instanceStatus: "Ready" });
      }
      if (api.endsWith("queryFreeTierQuota"))
        return Response.json({
          data: {
            data: {
              freeTierQuotas: [
                {
                  model: "fixture",
                  quotaStatus: "VALID",
                  quotaInitTotal: 12,
                  quotaTotal: 0,
                  quotaValidityPeriod: now + 60000,
                },
              ],
            },
          },
        });
      if (api.endsWith("queryFreeTierOnlyStatus"))
        return mode === "partial"
          ? Response.json({}, { status: 403 })
          : Response.json({
              data: { data: { freeTierOnlyStatuses: [{ model: "fixture", freeTierOnly: true }] } },
            });
      if (api.endsWith("/usage"))
        return Response.json({ per1MonthPercentage: 0.5, per1MonthResetTime: now });
      throw new Error(`unexpected request: ${api}`);
    });
    const rows = await report(["--model", "fixture", "--workspace-id", "target"], {
      access_token: "fixture-console",
      console_switch_agent: 11,
    });
    expect(rows.workspace.structured).toMatchObject({
      site: "domestic",
      region: "cn-beijing",
      visible: mode === "visible" ? true : mode === "absent" ? false : null,
    });
    expect(pages).toBe(mode === "visible" || mode === "ambiguous" ? 2 : 1);
    if (mode === "visible") {
      expect(telemetryAgents.length).toBeGreaterThan(2);
      expect(new Set(telemetryAgents)).toEqual(new Set([22]));
      expect(rows.recent_usage.structured).toMatchObject({
        pressure_percent: null,
        samples: [{ value: 0, timestamp: now }],
      });
      expect(rows.log_delivery.suggestion).toContain("new requests");
    } else {
      expect(telemetryAgents).toHaveLength(0);
      for (const row of [rows.recent_usage, rows.log_delivery, rows.monitor_delivery])
        expect(row.reason).toBe("not_run");
    }
    expect(rows.personal_subscription).toMatchObject({
      status: "pass",
      reason: null,
      structured: {
        status: "VALID",
        spec_code: "pro",
        remaining_days: 349,
        auto_renew: false,
      },
    });
    expect(rows.personal_usage.structured).toMatchObject({ windows: { per1MonthResetTime: now } });
    expect(rows.free_tier.structured).toMatchObject({
      sample: [
        {
          model: "fixture",
          remaining: 0,
          expires_at: now + 60000,
          auto_stop: mode === "partial" ? null : true,
        },
      ],
    });
  },
);

test("OAuth console_enabled without a cached session does not mint Console tokens", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    const url = requestUrl(input);
    if (url.pathname.includes("generateAccessToken")) {
      throw new Error("doctor account must not mint console tokens");
    }
    return Response.json({ Success: true, Data: { Total: 0, Items: [] } });
  });
  const rows = await report([], {
    language: "en-US",
    aliyun_oauth: {
      client_id: "4001958595402383681",
      scope: "openid /internal/bailian/cli",
      oauth_base_url: "https://oauth.aliyun.com",
      authorization_url: "https://signin.aliyun.com/oauth2/v1/auth",
      modelstudio_host: "modelstudio.cn-beijing.aliyuncs.com",
      console_gateway: "https://bailian.console.aliyun.com",
      console_region: "cn-beijing",
      console_site: "domestic",
      session_ref: "6f1c9a2e-4b7d-4e1a-9c3f-2a5d8e7b1c40",
      console_enabled: true,
      openapi_enabled: true,
      access_token_expires_at: Date.now() + 60_000,
    },
  });
  expect(rows.identity).toMatchObject({
    status: "unknown",
    reason: "not_run",
  });
  expect(rows.identity.headline).toMatch(/console|会话|未换取|未配置/i);
  expect(
    fetch.mock.calls.every((call) => !requestUrl(call[0]).pathname.includes("generateAccessToken")),
  ).toBe(true);
});

test("without --model, free_tier queries only the first catalog page", async () => {
  const queried: string[][] = [];
  let modelListPages = 0;
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (url, init) => {
    const api = requestUrl(url).searchParams.get("api") ?? "";
    if (api.includes("listFoundationModels")) {
      modelListPages += 1;
      const models = Array.from({ length: 25 }, (_, index) => ({
        model: `fixture-model-${index + 1}`,
      }));
      return Response.json({
        data: { DataV2: { data: { data: { total: 80, list: models } } } },
      });
    }
    if (api.endsWith("queryFreeTierQuota")) {
      if (typeof init?.body !== "string") throw new Error("Expected Console gateway form data");
      const { Data: data } = JSON.parse(new URLSearchParams(init.body).get("params")!);
      const models = data.queryFreeTierQuotaRequest.models as string[];
      queried.push(models);
      return Response.json({
        data: {
          data: {
            freeTierQuotas: models.slice(0, 1).map((model) => ({
              model,
              quotaStatus: "VALID",
              quotaInitTotal: 10,
              quotaTotal: 4,
              quotaValidityPeriod: Date.now() + 60_000,
            })),
          },
        },
      });
    }
    if (api.endsWith("queryFreeTierOnlyStatus")) {
      return Response.json({
        data: {
          data: { freeTierOnlyStatuses: [{ model: "fixture-model-1", freeTierOnly: true }] },
        },
      });
    }
    if (api.includes("loginInfo")) {
      return Response.json({
        loginStatus: "ALIYUN_LOGINED",
        aliyun: { uid: "1692010951092723", parentUid: "1692010951092723" },
      });
    }
    return Response.json({}, { status: 403 });
  });
  const rows = await report([], { access_token: "fixture-console", language: "en-US" });
  expect(modelListPages).toBe(1);
  expect(queried).toHaveLength(1);
  expect(queried[0]).toHaveLength(20);
  expect(queried[0]?.[0]).toBe("fixture-model-1");
  expect(rows.free_tier.structured).toMatchObject({
    catalog: 80,
    catalog_queried: 20,
    sampled: true,
  });
  expect(rows.free_tier.headline).toMatch(/sample|抽样|at least|至少/i);
});

test("BSS QueryAccountBalance fills account.funds; negative available warns without claiming arrears", async () => {
  const bssHosts: string[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const action = new Headers(init?.headers).get("x-acs-action");
    if (action === "QueryAccountBalance" || action === "QueryBillOverview")
      bssHosts.push(requestUrl(input).host);
    if (action === "QueryAccountBalance") {
      return Response.json({
        Success: true,
        Data: {
          AvailableAmount: "-3.20",
          AvailableCashAmount: "0.00",
          CreditAmount: "0.00",
          Currency: "CNY",
        },
      });
    }
    if (action === "QueryBillOverview") {
      return Response.json({
        Success: true,
        Data: { BillingCycle: "2026-12", Items: { Item: [] } },
      });
    }
    if (action === "GetSubscriptionSeatDetails" || action === "ListSubscriptionSharedPackages")
      return Response.json({ Success: true, Data: { Total: 0, Items: [] } });
    throw new Error(`unexpected action: ${action}`);
  });
  const rows = await report(
    [],
    { console_site: "domestic" },
    {
      ALIBABA_CLOUD_ACCESS_KEY_ID: "fixture-id",
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: "fixture-secret",
    },
  );
  expect(bssHosts.length).toBeGreaterThan(0);
  expect(bssHosts.every((host) => host === "business.aliyuncs.com")).toBe(true);
  expect(rows.funds).toMatchObject({
    status: "warn",
    reason: null,
    structured: { available_amount: -3.2, currency: "CNY", action: "QueryAccountBalance" },
  });
  expect(rows.funds.headline).toMatch(/negative|为负/);
  expect(JSON.stringify(rows.funds)).not.toMatch(/repay|欠费|top up|充值/);
});

test("BSS QueryBillOverview outstanding warns; international site uses SE host", async () => {
  const bssHosts: string[] = [];
  const cycles: string[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const action = new Headers(init?.headers).get("x-acs-action");
    if (action === "QueryAccountBalance" || action === "QueryBillOverview")
      bssHosts.push(requestUrl(input).host);
    if (action === "QueryAccountBalance") {
      return Response.json({
        Success: true,
        Data: { AvailableAmount: "1.00", AvailableCashAmount: "1.00", Currency: "USD" },
      });
    }
    if (action === "QueryBillOverview") {
      const billingCycle = requestUrl(input).searchParams.get("BillingCycle") ?? "";
      cycles.push(billingCycle);
      return Response.json({
        Success: true,
        Data: {
          BillingCycle: billingCycle,
          Items: {
            Item: [{ OutstandingAmount: 4.25, ProductCode: "sfm" }],
          },
        },
      });
    }
    if (action === "GetSubscriptionSeatDetails" || action === "ListSubscriptionSharedPackages")
      return Response.json({ Success: true, Data: { Total: 0, Items: [] } });
    throw new Error(`unexpected action: ${action}`);
  });
  const rows = await report(
    [],
    { console_site: "international" },
    {
      ALIBABA_CLOUD_ACCESS_KEY_ID: "fixture-id",
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: "fixture-secret",
    },
  );
  expect(bssHosts.length).toBeGreaterThan(0);
  expect(bssHosts.every((host) => host === "business.ap-southeast-1.aliyuncs.com")).toBe(true);
  expect(cycles).toHaveLength(2);
  expect(rows.repayment).toMatchObject({
    status: "warn",
    reason: null,
    structured: { outstanding_amount: 8.5, action: "QueryBillOverview" },
  });
  expect(rows.repayment.suggestion ?? "").toMatch(/billing console|费用与成本/);
  expect(rows.repayment.suggestion ?? "").not.toMatch(/auth login|top-up|充值/);
});
