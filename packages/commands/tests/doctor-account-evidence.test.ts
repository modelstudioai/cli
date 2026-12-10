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
  expect(Object.values(rows).every((check) => check.reason === "not_run")).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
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
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (_url, init) => {
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toContain("ACS3");
    const action = headers.get("x-acs-action")!;
    actions.push(action);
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
  ]);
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
});

test("shared package remains readable when the seat query fails, without pooling distinct equities", async () => {
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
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
    expect(rows.personal_subscription.reason).toBe("not_run");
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
