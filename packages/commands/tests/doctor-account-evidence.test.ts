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

function rejectUnexpectedRequest(input: Parameters<typeof httpTransport.fetch>[0]): never {
  throw new Error(`unexpected request: ${requestUrl(input).href}`);
}

function requestData(
  input: Parameters<typeof httpTransport.fetch>[0],
  init?: Parameters<typeof httpTransport.fetch>[1],
): Record<string, unknown> {
  const serialized =
    typeof init?.body === "string"
      ? init.body
      : init?.body instanceof URLSearchParams
        ? init.body.toString()
        : (requestUrl(input).searchParams.get("params") ?? "{}");
  const parsed = JSON.parse(new URLSearchParams(serialized).get("params") ?? serialized) as {
    Data?: Record<string, unknown> & { reqDTO?: Record<string, unknown> };
    reqDTO?: Record<string, unknown>;
  };
  return parsed.Data?.reqDTO ?? parsed.reqDTO ?? parsed.Data ?? parsed;
}

async function reportEnvelope(args: string[], file: ConfigFile = {}, env: NodeJS.ProcessEnv = {}) {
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
        DASHSCOPE_BASE_URL: undefined,
        BAILIAN_SECURITY_TOKEN: undefined,
        ALIBABA_CLOUD_SECURITY_TOKEN: undefined,
        BAILIAN_WORKSPACE_ID: undefined,
        BAILIAN_PRE: undefined,
        BAILIAN_MODELSTUDIO_REGION: undefined,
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
  return result;
}

async function report(args: string[], file: ConfigFile = {}, env: NodeJS.ProcessEnv = {}) {
  const result = await reportEnvelope(args, file, env);
  return Object.fromEntries(
    result.findings.map((check) => [
      (check.id ?? check.label).slice("account.".length),
      { ...check, reason: check.reasonCode },
    ]),
  );
}

test("an unknown audit instance state is not reported as an unmet prerequisite", async () => {
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (url, init) => {
    const api = requestUrl(url).searchParams.get("api") ?? "";
    if (api.includes("listMyWorkSpaces"))
      return Response.json({ list: [{ workspaceId: "target", tenantId: 22 }], total: 1 });
    if (api.endsWith("getTelemetrySlrStatus")) return Response.json({ data: { result: true } });
    if (api.endsWith("getTelemetryGroupStatus"))
      return Response.json({ data: [{ workspaceId: "target", telemetryStatus: "enable" }] });
    if (api.endsWith("getTelemetryServiceStatus")) {
      const data = requestData(url, init);
      return data.serviceType === "ModelAuditLog"
        ? Response.json({ openStatus: true })
        : Response.json({ openStatus: true, instanceStatus: "Ready" });
    }
    if (api.includes("loginInfo"))
      return Response.json({ loginStatus: "ALIYUN_LOGINED", aliyun: { uid: "1692010951092723" } });
    return rejectUnexpectedRequest(url);
  });
  const rows = await report(["--workspace-id", "target"], {
    access_token: "fixture-console",
    language: "en-US",
  });
  expect(rows.log_delivery).toMatchObject({
    status: "unknown",
    reason: "inconclusive",
    structured: { audit_prerequisite_met: null, audit_prerequisite_verified: false },
  });
  expect(rows.log_delivery.headline).toContain("audit prerequisite unverified");
});

test.each([
  ["missing", {}],
  ["null", { result: null }],
  ["string", { result: "true" }],
])(
  "an unknown SLS authorization (%s) is not reported as unauthorized",
  async (_label, slrPayload) => {
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
      const api = requestUrl(url).searchParams.get("api") ?? "";
      if (api.includes("listMyWorkSpaces"))
        return Response.json({ list: [{ workspaceId: "target", tenantId: 22 }], total: 1 });
      if (api.endsWith("getTelemetrySlrStatus")) return Response.json({ data: slrPayload });
      if (api.endsWith("getTelemetryGroupStatus"))
        return Response.json({ data: [{ workspaceId: "target", telemetryStatus: "enable" }] });
      if (api.endsWith("getTelemetryServiceStatus"))
        return Response.json({ openStatus: true, instanceStatus: "Ready" });
      if (api.includes("loginInfo"))
        return Response.json({
          loginStatus: "ALIYUN_LOGINED",
          aliyun: { uid: "1692010951092723" },
        });
      return rejectUnexpectedRequest(url);
    });
    const rows = await report(["--workspace-id", "target"], {
      access_token: "fixture-console",
      language: "en-US",
    });
    expect(rows.log_delivery).toMatchObject({
      status: "unknown",
      reason: "inconclusive",
      structured: {
        slr_authorized: null,
        audit_prerequisite_met: null,
        audit_prerequisite_verified: false,
      },
    });
    expect(rows.log_delivery.headline).toContain("SLS authorization unknown");
    expect(rows.log_delivery.headline).not.toContain("SLS not authorized");
    expect(rows.log_delivery.suggestion).toContain(
      "Confirm the service-linked role authorization state first.",
    );
    expect(rows.log_delivery.suggestion).not.toContain("Authorize the service-linked role.");
  },
);

test("the report window is also the window used by minute sampling", async () => {
  const now = Date.parse("2026-12-24T10:00:00.000Z");
  vi.spyOn(Date, "now").mockReturnValue(now);
  const sampleWindows: Array<{ start: number; end: number }> = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (url, init) => {
    const api = requestUrl(url).searchParams.get("api") ?? "";
    if (api.includes("listMyWorkSpaces"))
      return Response.json({ list: [{ workspaceId: "target", tenantId: 22 }], total: 1 });
    if (api.endsWith("getMonitorData")) {
      const data = requestData(url, init);
      sampleWindows.push({
        start: data.startTime as number,
        end: data.endTime as number,
      });
      return Response.json({
        data: [
          {
            aggMethod: "sum_pm",
            metricName: "model_call_count",
            points: [{ timestamp: now - 60_000, value: 1 }],
          },
        ],
      });
    }
    return rejectUnexpectedRequest(url);
  });
  const envelope = await reportEnvelope(["--model", "fixture", "--workspace-id", "target"], {
    access_token: "fixture-console",
    language: "en-US",
  });
  expect(envelope.window).toMatchObject({ start: now - 5 * 60_000, end: now });
  expect(sampleWindows).toEqual([{ start: now - 5 * 60_000, end: now }]);
  expect(envelope.findings.find((check) => check.id === "account.recent_usage")).toMatchObject({
    scope: "Selected model, last five minutes",
    structured: { window_start: now - 5 * 60_000, window_end: now },
  });
});

const signingConfig = { access_key_id: "fixture-id", access_key_secret: "fixture-secret" };

test("account overview uses the signing identity, selected workspace and seven calendar days", async () => {
  const now = new Date(2026, 11, 24, 10, 30).getTime();
  vi.spyOn(Date, "now").mockReturnValue(now);
  const requests: URL[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    const url = requestUrl(input);
    if (url.pathname !== "/modelstudio/model-usage/overview") return rejectUnexpectedRequest(input);
    requests.push(url);
    return Response.json({
      data: {
        metrics: [
          { metricCode: "TOKEN", value: "30" },
          {
            metricCode: "MODEL_USAGE_CALL_COUNT",
            value: "4",
            groups: [{ key: "partial", value: "2" }],
          },
        ],
      },
    });
  });
  const envelope = await reportEnvelope(["--workspace-id", "target"], {
    ...signingConfig,
    language: "zh-CN",
  });
  const row = envelope.findings.find((check) => check.id === "account.recent_usage")!;
  expect(row).toMatchObject({
    status: "pass",
    reasonCode: null,
    structured: { window_days: 7, total_calls: 4, source: "GetModelUsageOverview" },
  });
  expect(row.structured).not.toHaveProperty("success");
  expect(row.structured).not.toHaveProperty("models");
  expect(row.headline).not.toContain("成功");
  expect(row.suggestion).toContain("usage overview");
  expect(row.suggestion).toContain("--workspace-id target");
  expect(envelope.window).toMatchObject({ start: new Date(2026, 11, 18).getTime(), end: now });
  expect(requests).toHaveLength(1);
  const params = requests[0]!.searchParams;
  expect(params.get("locale")).toBe("zh-CN");
  expect(params.get("granularity")).toBe("DAY");
  expect(JSON.parse(params.get("timePeriod")!)).toEqual({ start: "2026-12-18", end: "2026-12-24" });
  expect(JSON.parse(params.get("filter")!).dimensions).toEqual([
    { code: "WORKSPACE_ID", values: ["target"], selectType: "IN" },
    { code: "INFERENCE_TYPE", values: ["online"], selectType: "IN" },
  ]);
});

test.each([
  ["zero", ["0"], "pass"],
  ["missing", [], "unknown"],
  ["negative", ["-1"], "unknown"],
  ["fractional", ["1.5"], "unknown"],
  ["ambiguous", ["1", "5"], "unknown"],
] as const)(
  "recent usage reports %s call counts without inferring success",
  async (_label, values, status) => {
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
      if (requestUrl(input).pathname !== "/modelstudio/model-usage/overview")
        return rejectUnexpectedRequest(input);
      return Response.json({
        data: { metrics: values.map((value) => ({ metricCode: "MODEL_USAGE_CALL_COUNT", value })) },
      });
    });
    const { recent_usage: row } = await report([], signingConfig);
    expect(row.status).toBe(status);
    expect(row.structured?.total_calls).toBe(status === "pass" ? 0 : null);
    expect(row.suggestion).toContain("usage overview");
  },
);

test.each([
  ["https://ws-test.ap-southeast-1.maas.aliyuncs.com", "ap-southeast-1"],
  ["https://dashscope-us.aliyuncs.com", "us-east-1"],
])(
  "usage overview respects the region for %s and never falls back after denial",
  async (baseUrl, region) => {
    const requests: URL[] = [];
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      requests.push(url);
      if (url.pathname !== "/modelstudio/model-usage/overview")
        return rejectUnexpectedRequest(input);
      return Response.json({ Code: "Forbidden", Message: "Access denied" }, { status: 403 });
    });
    const rows = await report([], { ...signingConfig, base_url: baseUrl });
    expect(
      requests
        .filter((url) => url.pathname.endsWith("/model-usage/overview"))
        .map((url) => url.hostname),
    ).toEqual([`modelstudio.${region}.aliyuncs.com`]);
    expect(rows.recent_usage).toMatchObject({ status: "unknown", reason: "no_permission" });
    expect(rows.team_plan).toBeDefined();
  },
);

test("usage follow-up preserves a temporary US endpoint even with a domestic profile", async () => {
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    const url = requestUrl(input);
    if (
      url.hostname !== "modelstudio.us-east-1.aliyuncs.com" ||
      url.pathname !== "/modelstudio/model-usage/overview"
    )
      return rejectUnexpectedRequest(input);
    return Response.json({
      data: { metrics: [{ metricCode: "MODEL_USAGE_CALL_COUNT", value: "7" }] },
    });
  });
  const rows = await report(["--base-url", "https://dashscope-us.aliyuncs.com"], signingConfig);
  expect(rows.recent_usage.status).toBe("pass");
  expect(rows.recent_usage.suggestion).toContain("--region-id us-east-1");
});

test.each([",", "ws-first,ws-second", "  "])(
  "usage never broadens an invalid workspace %j",
  async (workspace) => {
    const requests: URL[] = [];
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
      requests.push(requestUrl(input));
      return rejectUnexpectedRequest(input);
    });
    const rows = await report([], signingConfig, { BAILIAN_WORKSPACE_ID: workspace });
    expect(requests.some((url) => url.pathname.endsWith("/model-usage/overview"))).toBe(false);
    expect(rows.recent_usage).toMatchObject({ status: "unknown", reason: "not_run" });
  },
);

test("incomplete signing configuration cannot fall back to legacy usage", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("unexpected request"));
  const rows = await report([], { access_key_id: "incomplete" });
  expect(rows.recent_usage).toMatchObject({ status: "unknown", reason: "inconclusive" });
  expect(fetch).not.toHaveBeenCalled();
});

test("dry run with configured credentials keeps 10 rows without network calls", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("unexpected query"));
  const rows = await report(["--dry-run", "--model", "fixture"], { access_token: "fixture" });
  expect(Object.values(rows)).toHaveLength(10);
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
    return rejectUnexpectedRequest(url);
  });
  const envelope = await reportEnvelope([], { access_token: "fixture-console", language: "en-US" });
  const identity = envelope.findings.find((check) => check.id === "account.identity");
  expect(identity).toMatchObject({
    status: "pass",
    reasonCode: null,
    structured: {
      is_main_account: true,
      user_type: "ACCOUNT",
      account_frozen: false,
      login_status: "ALIYUN_LOGINED",
    },
  });
  expect(identity?.headline).toContain("1692...2723");
  expect(identity?.headline).toMatch(/main account/);
  // The report is persisted and can be attached to a ticket, so only the masked
  // form may survive into the machine fields.
  expect(JSON.stringify(identity?.structured)).not.toContain("1692010951092723");
  expect(identity?.structured).toMatchObject({
    uid_masked: "1692...2723",
    parent_uid_masked: "1692...2723",
  });
  expect(JSON.stringify(identity)).not.toMatch(/sessionCreateTimeStamp|kuv_/);
  expect(identity?.conclusion).toEqual({
    "en-US": expect.stringContaining("main account"),
    "zh-CN": expect.stringContaining("主账号"),
  });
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
    return rejectUnexpectedRequest(url);
  });
  const rows = await report([], { access_token: "fixture-console", language: "zh-CN" });
  expect(rows.identity.status).toBe("pass");
  expect(rows.identity.structured).toMatchObject({
    is_main_account: false,
    uid_masked: "2217...0123",
    parent_uid_masked: "1692...2723",
  });
  expect(rows.identity.headline).toContain("子账号");
  expect(JSON.stringify(rows.identity.structured)).not.toContain("2217656298530123");
  expect(JSON.stringify(rows.identity)).not.toContain("secret-session-blob-must-not-appear");
});

test("loginInfo without parentUid leaves the relation unverified in English", async () => {
  // Coercing an absent parentUid to the current uid made `uid === parentUid` true, so
  // every sub-account whose response omitted the field was labelled a main account in
  // a report that is persisted and attached to tickets. The same verdict has to hold
  // in both locales, so this case pins the English wording and the zh-CN case below
  // pins the Chinese one.
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const api = requestUrl(url).searchParams.get("api") ?? "";
    if (api.includes("loginInfo")) {
      return Response.json({
        loginStatus: "ALIYUN_LOGINED",
        aliyun: { uid: "2217656298530123" },
      });
    }
    return rejectUnexpectedRequest(url);
  });
  const rows = await report([], { access_token: "fixture-console", language: "en-US" });
  expect(rows.identity.status).toBe("unknown");
  expect(rows.identity.reason).toBe("inconclusive");
  expect(rows.identity.structured).toMatchObject({
    is_main_account: null,
    parent_uid_masked: null,
    uid_masked: "2217...0123",
  });
  expect(rows.identity.headline).toContain("main-account relation unverified");
  expect(rows.identity.headline).not.toMatch(/main account|sub-account/);
  expect(JSON.stringify(rows.identity.evidence)).toContain("no parentUid");
});

test("loginInfo 缺少 parentUid 时不推断主账号", async () => {
  // Coercing an absent parentUid to the current uid makes `uid === parentUid` true,
  // so every sub-account whose response omits the field was reported as a main
  // account, and the persisted said so too.
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const api = requestUrl(url).searchParams.get("api") ?? "";
    if (api.includes("loginInfo")) {
      return Response.json({
        loginStatus: "ALIYUN_LOGINED",
        aliyun: { uid: "2217656298530123", sessionInfo: JSON.stringify({ userType: "SUB" }) },
      });
    }
    return rejectUnexpectedRequest(url);
  });
  const rows = await report([], { access_token: "fixture-console", language: "zh-CN" });
  expect(rows.identity.status).toBe("unknown");
  expect(rows.identity.reason).toBe("inconclusive");
  expect(rows.identity.structured).toMatchObject({
    is_main_account: null,
    parent_uid_masked: null,
    uid_masked: "2217...0123",
  });
  expect(rows.identity.headline).toContain("主账号关系未核验");
  expect(rows.identity.headline).not.toContain("主账号 uid");
  expect(JSON.stringify(rows.identity.evidence)).toContain("未返回 parentUid");
});

test("a frozen account without parentUid stays a warning rather than unknown", async () => {
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const api = requestUrl(url).searchParams.get("api") ?? "";
    if (api.includes("loginInfo")) {
      return Response.json({
        loginStatus: "ALIYUN_LOGINED",
        aliyun: {
          uid: "2217656298530123",
          sessionInfo: JSON.stringify({ accountFrozen: "1" }),
        },
      });
    }
    return rejectUnexpectedRequest(url);
  });
  const rows = await report([], { access_token: "fixture-console", language: "en-US" });
  expect(rows.identity.status).toBe("warn");
  expect(rows.identity.reason).toBeNull();
  expect(rows.identity.structured).toMatchObject({
    is_main_account: null,
    parent_uid_masked: null,
    account_frozen: true,
  });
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

test("incomplete static signing configuration is inconclusive, not absent", async () => {
  const fetch = vi
    .spyOn(httpTransport, "fetch")
    .mockRejectedValue(new Error("unexpected network request"));
  const rows = await report(
    ["--model", "fixture", "--api-key", "fixture-key"],
    { access_key_id: "fixture-id", language: "en-US" },
    { BAILIAN_ACCESS_KEY_SECRET: undefined, ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined },
  );
  expect(rows.model_limits).toMatchObject({
    status: "unknown",
    reason: "inconclusive",
    structured: { planned_source: null, auth_domain: null, limits: [] },
  });
  expect(rows.model_limits.structured).not.toHaveProperty("source");
  expect(rows.team_plan).toMatchObject({ status: "unknown", reason: "inconclusive" });
  expect(rows.team_plan.headline).toContain("signing configuration could not be verified");
  expect(fetch).not.toHaveBeenCalled();
});

test("a model without any limit credential reports no planned or actual source", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("unexpected request"));
  const rows = await report(["--model", "fixture"], { language: "en-US" });
  expect(rows.model_limits).toMatchObject({
    status: "unknown",
    reason: "not_run",
    structured: { planned_source: null, auth_domain: null, limits: [] },
  });
  expect(rows.model_limits.structured).not.toHaveProperty("source");
  expect(fetch).not.toHaveBeenCalled();
});

test("OpenAPI signing configuration is not described as a Console AK/SK session", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("unexpected request"));
  const rows = await report(["--model", "fixture"], {
    access_key_id: "fixture-access-key",
    access_key_secret: "fixture-access-secret",
    language: "en-US",
  });
  for (const row of [rows.recent_usage, rows.log_delivery, rows.monitor_delivery]) {
    expect(row).toMatchObject({ status: "unknown", reason: "not_run" });
    expect(row.headline).toContain("OpenAPI credentials configured");
    expect(row.headline).not.toMatch(/AK\/SK/i);
    expect(JSON.stringify(row.headlineI18n)).not.toMatch(/AK\/SK/i);
  }
  expect(fetch).toHaveBeenCalled();
  for (const [input] of fetch.mock.calls) {
    expect(requestUrl(input).hostname).toBe("modelstudio.cn-beijing.aliyuncs.com");
  }
});

test.each([undefined, "space-a"])(
  "explicit model key reaches the model domain; account limits dedupe across workspaces (workspace=%s)",
  async (workspaceId) => {
    const fetch = vi
      .spyOn(httpTransport, "fetch")
      .mockResolvedValueOnce(
        Response.json({
          output: {
            total: 5,
            quotas: [
              {
                model: "fixture",
                workspaceId: "space-a",
                modelLimit: { requestLimit: 7, requestLimitPeriod: 60 },
                workspaceLimit: { requestLimit: 5, requestLimitPeriod: 60 },
              },
              {
                model: "fixture",
                workspaceId: "space-a",
                modelLimit: { request_limit: 7, request_limit_period: 60 },
              },
              {
                model: "fixture",
                workspaceId: "space-b",
                modelLimit: { requestLimit: 7, requestLimitPeriod: 60 },
                workspaceLimit: { requestLimit: 5, requestLimitPeriod: 60 },
              },
              {
                model: "fixture",
                modelLimit: { requestLimit: 7, requestLimitPeriod: 60 },
              },
              {
                model: "fixture",
                workspaceId: "space-c",
                modelLimit: { requestLimit: 8, requestLimitPeriod: 60 },
              },
            ],
          },
        }),
      )
      .mockRejectedValue(new Error("unexpected additional request"));
    const rows = await report(
      [
        "--api-key",
        "fixture-key",
        "--model",
        "fixture",
        ...(workspaceId ? ["--workspace-id", workspaceId] : []),
      ],
      {},
      { BAILIAN_WORKSPACE_ID: undefined },
    );
    expect(rows.model_limits.status).toBe("pass");
    expect(rows.model_limits.structured).toMatchObject({
      source: "models/limits",
      auth_domain: "apiKey",
    });
    const workspaceRows = workspaceId ? ["space-a"] : ["space-a", "space-b"];
    expect(rows.model_limits.structured?.limits).toEqual([
      {
        scope: "account",
        workspace: null,
        requests: 7,
        request_period_seconds: 60,
        usage: null,
        usage_period_seconds: null,
        usage_unit: null,
      },
      ...workspaceRows.map((workspace) => ({
        scope: "workspace",
        workspace,
        requests: 5,
        request_period_seconds: 60,
        usage: null,
        usage_period_seconds: null,
        usage_unit: null,
      })),
      {
        scope: "account",
        workspace: null,
        requests: 8,
        request_period_seconds: 60,
        usage: null,
        usage_period_seconds: null,
        usage_unit: null,
      },
    ]);
    expect(rows.team_plan.reason).toBe("not_run");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(requestUrl(fetch.mock.calls[0][0]).pathname).toBe("/api/v1/models/limits");
  },
);

test("standalone AK/SK signs both team reads; a denied shared package does not hide seat evidence", async () => {
  const actions: string[] = [];
  const seatUrls: string[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toContain("ACS3");
    const action = headers.get("x-acs-action")!;
    actions.push(action);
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
    if (action === "GetSubscriptionSeatDetails")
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
    return rejectUnexpectedRequest(input);
  });
  const rows = await report(
    ["--model", "fixture", "--workspace-id", "space"],
    {},
    {
      ALIBABA_CLOUD_ACCESS_KEY_ID: "fixture-id",
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: "fixture-secret",
    },
  );
  // Billing (BSS) fields are not part of this report, so no BSS action is signed.
  expect(actions.sort()).toEqual([
    "GetSubscriptionSeatDetails",
    "ListModelLimits",
    "ListSubscriptionSharedPackages",
  ]);
  expect(rows.funds).toBeUndefined();
  expect(rows.repayment).toBeUndefined();
  expect(rows.model_limits.structured).toMatchObject({
    source: "ListModelLimits",
    auth_domain: "openapi",
  });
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
});

test("team seat probe requests NORMAL only so RELEASE rows do not force inconclusive", async () => {
  const seatUrls: string[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const action = new Headers(init?.headers).get("x-acs-action");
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
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    const pathname = requestUrl(input).pathname;
    if (pathname.endsWith("/seat-detail"))
      return Response.json(
        { Success: false, Code: "Forbidden", Message: "seat denied" },
        { status: 403 },
      );
    if (pathname.endsWith("/shared-packages"))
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
    return rejectUnexpectedRequest(input);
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

test("an unattributable base URL stops the team plan and usage rows instead of borrowing cn data", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    // Rejecting rather than serving a seat payload matters: a fake answer would let a
    // regressed gate produce a plausible count instead of failing here.
    return rejectUnexpectedRequest(input);
  });
  const rows = await report(
    [],
    { language: "en-US", base_url: "https://gateway.example.invalid" },
    {
      ALIBABA_CLOUD_ACCESS_KEY_ID: "fixture-id",
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: "fixture-secret",
    },
  );
  expect(fetch).not.toHaveBeenCalled();
  expect(rows.team_plan).toMatchObject({
    status: "unknown",
    reason: "inconclusive",
    structured: { total: null, seats: null, shared_packages: null, site_unresolved: true },
  });
  expect(rows.recent_usage).toMatchObject({
    status: "unknown",
    reason: "inconclusive",
    structured: { site_unresolved: true },
  });
  expect(rows.team_plan.headline).toContain("could not be determined");
  expect(rows.team_plan.subchecks?.map((sub) => [sub.name, sub.status])).toEqual([
    ["seats", "unknown"],
    ["shared_packages", "unknown"],
  ]);
});

test.each(["visible", "visible-no-total", "partial", "absent", "ambiguous"] as const)(
  "workspace %s: share resolution, isolate failures, preserve independent evidence",
  async (mode) => {
    const telemetryAgents: unknown[] = [];
    let pages = 0;
    const now = Date.now();
    const DAY_MS = 86_400_000;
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
          // Relative to the case clock: an absolute end date turns this row red on
          // the day the fixture expires, which is a calendar bug, not a regression.
          startTime: now - 30 * DAY_MS,
          endTime: now + 349 * DAY_MS,
          autoRenewFlag: false,
          status: "VALID",
        });
      }
      if (api.includes("listMyWorkSpaces")) {
        pages++;
        const page = data.reqDTO.pageNo;
        if (mode === "partial") return Response.json({ list: [{ workspaceId: "other" }] });
        if (mode === "absent") return Response.json({ list: [], total: 0 });
        if (mode === "visible-no-total")
          return Response.json({ list: [{ workspaceId: "target", tenantId: 22 }] });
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
        if (api.endsWith("getTelemetryServiceStatus"))
          return Response.json({ openStatus: true, instanceStatus: "Ready" });
        throw new Error(`unexpected telemetry request: ${api}`);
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
      visible:
        mode === "visible" || mode === "visible-no-total" ? true : mode === "absent" ? false : null,
    });
    expect(pages).toBe(mode === "visible" || mode === "ambiguous" ? 2 : 1);
    if (mode === "visible" || mode === "visible-no-total") {
      expect(telemetryAgents.length).toBeGreaterThan(2);
      expect(new Set(telemetryAgents)).toEqual(new Set([22]));
      expect(rows.recent_usage.structured).toMatchObject({
        pressure_percent: null,
        samples: [{ value: 0, timestamp: now }],
      });
      expect(rows.log_delivery.suggestion).toContain("new requests");
      expect(rows.log_delivery.suggestion).toContain("--workspace-id target");
      expect(rows.monitor_delivery.suggestion).toContain(
        "bl monitor delivery status --workspace-id target",
      );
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
  const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("unexpected request"));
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
    return rejectUnexpectedRequest(url);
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

test("an unstated catalog total is reported as unknown, not as the page length", async () => {
  // The service returned a full page but no total. Inventing `20/20` would claim
  // this key can see the whole catalog, which is exactly the precision the field
  // withholds.
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const api = requestUrl(url).searchParams.get("api") ?? "";
    if (api.includes("listFoundationModels")) {
      return Response.json({
        data: {
          DataV2: {
            data: {
              data: {
                list: Array.from({ length: 20 }, (_unused, index) => ({
                  model: `fixture-model-${index + 1}`,
                })),
              },
            },
          },
        },
      });
    }
    if (api.endsWith("queryFreeTierQuota")) {
      return Response.json({
        data: {
          data: {
            freeTierQuotas: [
              {
                model: "fixture-model-1",
                quotaStatus: "VALID",
                quotaInitTotal: 10,
                quotaTotal: 4,
                quotaValidityPeriod: Date.now() + 60_000,
              },
            ],
          },
        },
      });
    }
    if (api.endsWith("queryFreeTierOnlyStatus")) {
      return Response.json({ data: { data: { freeTierOnlyStatuses: [] } } });
    }
    return rejectUnexpectedRequest(url);
  });
  const rows = await report([], { access_token: "fixture-console", language: "en-US" });
  expect(rows.free_tier.structured).toMatchObject({
    catalog: null,
    catalog_queried: 20,
    sampled: true,
  });
  expect(rows.free_tier.headline).toMatch(/catalog size unknown|总数未知/);
  expect(rows.free_tier.headline).not.toMatch(/20\/20/);
});

test.each([
  ["grouped total", 80, true],
  ["total smaller than rows read", 3, false],
] as const)(
  "a %s is preserved without becoming a model denominator",
  async (_label, total, grouped) => {
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
      const api = requestUrl(url).searchParams.get("api") ?? "";
      if (api.includes("listFoundationModels")) {
        const models = Array.from({ length: 20 }, (_unused, index) => ({
          model: `fixture-model-${index + 1}`,
        }));
        return Response.json({
          data: {
            DataV2: {
              data: {
                data: { total, list: grouped ? [{ items: models }] : models },
              },
            },
          },
        });
      }
      if (api.endsWith("queryFreeTierQuota")) {
        return Response.json({
          data: {
            data: {
              freeTierQuotas: [
                {
                  model: "fixture-model-1",
                  quotaStatus: "VALID",
                  quotaInitTotal: 10,
                  quotaTotal: 4,
                  quotaValidityPeriod: Date.now() + 60_000,
                },
              ],
            },
          },
        });
      }
      if (api.endsWith("queryFreeTierOnlyStatus"))
        return Response.json({ data: { data: { freeTierOnlyStatuses: [] } } });
      return rejectUnexpectedRequest(url);
    });
    const rows = await report([], { access_token: "fixture-console", language: "en-US" });
    expect(rows.free_tier.structured).toMatchObject({
      catalog: null,
      catalog_reported_total: total,
      catalog_queried: 20,
      sampled: true,
    });
    expect(rows.free_tier.headline).toContain("model count not confirmed");
    expect(rows.free_tier.headline).not.toContain("total not reported");
    expect(rows.free_tier.headline).not.toContain("catalog size unknown");
    expect(rows.free_tier.headline).not.toMatch(/20\/80|20\/3/);
    expect(rows.free_tier.evidence?.join(" ")).toContain("model count not confirmed");
  },
);

test.each([
  ["missing", undefined, 1, "at least 1", "至少 1", "pass", null],
  ["valid zero", 0, 0, "0", "0", "pass", 0],
  ["valid positive", 5, 1, "5", "5", "pass", 5],
] as const)(
  "model-limit headline stays bilingual when server total is %s",
  async (_label, total, rows, countEn, countZh, status, structuredTotal) => {
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) =>
      requestUrl(input).pathname.endsWith("/models/limits")
        ? Response.json({
            output: {
              total,
              quotas: Array.from({ length: rows }, (_unused, index) => ({
                model: `fixture-${index}`,
              })),
            },
          })
        : rejectUnexpectedRequest(input),
    );
    const args = ["--api-key", "fixture-key"];
    const english = await report(args, { language: "en-US" });
    const chinese = await report(args, { language: "zh-CN" });
    const expected = {
      "en-US": `${countEn} limit row(s) visible to this key`,
      "zh-CN": `当前 Key 可见限流记录 ${countZh} 条`,
    };
    expect(english.model_limits.headlineI18n).toEqual(expected);
    expect(chinese.model_limits.headlineI18n).toEqual(expected);
    expect(english.model_limits.headline).toBe(expected["en-US"]);
    expect(chinese.model_limits.headline).toBe(expected["zh-CN"]);
    expect(english.model_limits.status).toBe(status);
    expect(chinese.model_limits.status).toBe(status);
    expect(english.model_limits.structured).toMatchObject({
      total: structuredTotal,
      rows_read: rows,
    });
    expect(chinese.model_limits.structured).toMatchObject({
      total: structuredTotal,
      rows_read: rows,
    });
  },
);

test.each([
  ["zero with returned rows", 0, 1],
  ["negative with returned rows", -1, 1],
  ["invalid with returned rows", "invalid", 1],
  ["smaller than returned rows", 1, 2],
] as const)(
  "model-limit total %s is inconclusive instead of an exact count",
  async (_label, total, rows) => {
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) =>
      requestUrl(input).pathname.endsWith("/models/limits")
        ? Response.json({
            output: {
              total,
              quotas: Array.from({ length: rows }, (_unused, index) => ({
                model: `fixture-${index}`,
              })),
            },
          })
        : rejectUnexpectedRequest(input),
    );
    const args = ["--api-key", "fixture-key"];
    const english = await report(args, { language: "en-US" });
    const chinese = await report(args, { language: "zh-CN" });
    const expected = {
      "en-US": `at least ${rows} limit row(s) visible to this key`,
      "zh-CN": `当前 Key 可见限流记录 至少 ${rows} 条`,
    };
    expect(english.model_limits.headlineI18n).toEqual(expected);
    expect(chinese.model_limits.headlineI18n).toEqual(expected);
    for (const row of [english.model_limits, chinese.model_limits]) {
      expect(row.status).toBe("unknown");
      expect(row.reason).toBe("inconclusive");
      expect(row.structured).toMatchObject({ total: null, rows_read: rows });
    }
    expect(english.model_limits.evidence?.join(" ")).toContain("only the lower bound");
    expect(chinese.model_limits.evidence?.join(" ")).toContain("仅展示本页下限");
  },
);

test("no measurable quota rows produce unknown counts, not exact zeroes", async () => {
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    const url = requestUrl(input);
    const api = url.searchParams.get("api") ?? "";
    if (api.includes("listMyWorkSpaces")) return Response.json({ list: [], total: 0 });
    if (api.endsWith("queryFreeTierQuota"))
      return Response.json({ data: { data: { freeTierQuotas: [] } } });
    if (api.endsWith("getMonitorData")) return Response.json({ data: [] });
    if (url.pathname.endsWith("/models/limits"))
      return Response.json({ output: { total: 0, quotas: [] } });
    throw new Error(`unexpected request: ${api || url.pathname}`);
  });
  const rows = await report(["--model", "fixture", "--api-key", "fixture-key"], {
    access_token: "fixture-console",
    language: "en-US",
  });
  expect(rows.free_tier).toMatchObject({
    status: "unknown",
    reason: "no_data",
    structured: { active: null, exhausted: null, expired: null, sample: [] },
  });
});

test("a zero balance with no stated end date is counted, not left between the two buckets", async () => {
  const now = Date.now();
  const models = ["zero-without-expiry", "healthy", "lapsed", "unrecognized-status"];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    const url = requestUrl(input);
    const api = url.searchParams.get("api") ?? "";
    if (api.includes("listMyWorkSpaces")) return Response.json({ list: [], total: 0 });
    if (api.includes("listFoundationModels")) {
      return Response.json({
        data: {
          DataV2: { data: { data: { list: models.map((model) => ({ model })) } } },
        },
      });
    }
    if (api.endsWith("queryFreeTierQuota"))
      return Response.json({
        data: {
          data: {
            freeTierQuotas: [
              // Drained with no readable validity window. The earlier derivation called
              // this row unhealthy yet never `exhausted`, so the headline warned over a
              // zero count.
              {
                model: "zero-without-expiry",
                quotaStatus: "VALID",
                quotaInitTotal: 10,
                quotaTotal: 0,
              },
              {
                model: "healthy",
                quotaStatus: "VALID",
                quotaInitTotal: 10,
                quotaTotal: 8,
                quotaValidityPeriod: now + 60_000,
              },
              {
                model: "lapsed",
                quotaStatus: "INVALID",
                quotaInitTotal: 10,
                quotaTotal: 6,
                quotaValidityPeriod: now - 60_000,
              },
              // A positive balance whose status means nothing to us stays unjudged.
              {
                model: "unrecognized-status",
                quotaStatus: "SUSPENDED",
                quotaInitTotal: 10,
                quotaTotal: 6,
                quotaValidityPeriod: now + 60_000,
              },
            ],
          },
        },
      });
    if (api.endsWith("queryFreeTierOnlyStatus"))
      return Response.json({ data: { data: { freeTierOnlyStatuses: [] } } });
    return rejectUnexpectedRequest(url);
  });
  const rows = await report([], { access_token: "fixture-console", language: "en-US" });
  const structured = rows.free_tier.structured as Record<string, unknown>;
  // Every count and the warning come off one per-row state table, so they cannot
  // disagree: one spent, one lapsed, one still active, one unjudgeable.
  expect(structured).toMatchObject({
    active: 1,
    exhausted: 1,
    expired: 1,
    unclassified: 1,
    expiry_unknown_rows: 1,
  });
  expect(rows.free_tier.status).toBe("warn");
  expect(rows.free_tier.reason).toBeNull();
  expect(rows.free_tier.headline).toContain("1 used up");
  expect(rows.free_tier.headline).toContain("1 unclear");
  const sample = structured.sample as Array<Record<string, unknown>>;
  // The soft edge is carried per row instead of being hidden by the bucket name: a
  // zero balance with no expiry is still spent, and the reader can see it has no date.
  expect(sample.find((row) => row.model === "zero-without-expiry")).toMatchObject({
    remaining: 0,
    state: "exhausted",
    expires_at: null,
    expiry_known: false,
  });
  // The sample is a display bound, not a second verdict: the rows the reader has to
  // act on come first, so the still-active one is counted above without being shown.
  expect(sample.map((row) => row.model)).toEqual([
    "zero-without-expiry",
    "lapsed",
    "unrecognized-status",
  ]);
  expect(sample.at(-1)).toMatchObject({ state: "unknown", expiry_known: true });
});

test("a temporary credential is marked as unreplayable and never enters the report", async () => {
  const modelKey = "sk-doctor-flag-key-value";
  const accessKey = "LTAI-doctor-flag-access-key";
  const accessSecret = "doctor-flag-access-secret";
  const sent: Record<string, string>[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const url = requestUrl(input);
    sent.push(Object.fromEntries(new Headers(init?.headers ?? {})));
    const api = url.searchParams.get("api") ?? "";
    if (api.includes("listMyWorkSpaces")) return Response.json({ list: [], total: 0 });
    if (api.endsWith("queryFreeTierQuota"))
      return Response.json({ data: { data: { freeTierQuotas: [] } } });
    if (api.endsWith("getMonitorData")) return Response.json({ data: [] });
    if (url.pathname.endsWith("/models/limits"))
      return Response.json({ success: true, limits: [] });
    return rejectUnexpectedRequest(url);
  });
  const envelope = await reportEnvelope(
    ["--model", "fixture", "--api-key", modelKey],
    { access_token: "fixture-console", language: "en-US" },
    {
      ALIBABA_CLOUD_ACCESS_KEY_ID: accessKey,
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: accessSecret,
    },
  );
  // The printed re-run command names the Profile, not these values, so the copy would
  // silently sign as whatever the Profile holds. The report has to say so.
  expect(envelope.target).toMatchObject({
    credential_source: "temporary",
    requires_reentry: true,
  });
  const serialized = JSON.stringify(envelope);
  for (const secret of [modelKey, accessKey, accessSecret]) {
    expect(serialized).not.toContain(secret);
  }
  // The run really was online, so the absence above is a judgement and not an empty
  // report: the Profile's own Console session travelled, the flag key never appeared.
  expect(sent.some((headers) => headers.authorization === "Bearer fixture-console")).toBe(true);

  const profileRun = await reportEnvelope(["--model", "fixture"], {
    api_key: "sk-doctor-profile-key-value",
    access_key_id: "LTAI-doctor-profile-access-key",
    access_key_secret: "doctor-profile-access-secret",
    access_token: "fixture-console",
    language: "en-US",
  });
  expect(profileRun.target).toMatchObject({
    credential_source: "profile",
    requires_reentry: false,
  });
  expect(JSON.stringify(profileRun)).not.toContain("sk-doctor-profile-key-value");
});

test("a temporary credential adds a re-entry note to the text report only when it is needed", async () => {
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    const url = requestUrl(input);
    const api = url.searchParams.get("api") ?? "";
    if (api.includes("listMyWorkSpaces")) return Response.json({ list: [], total: 0 });
    if (api.endsWith("queryFreeTierQuota"))
      return Response.json({ data: { data: { freeTierQuotas: [] } } });
    if (api.endsWith("getMonitorData")) return Response.json({ data: [] });
    if (url.pathname.endsWith("/models/limits"))
      return Response.json({ success: true, limits: [] });
    return rejectUnexpectedRequest(url);
  });
  await withIsolatedHome(async (home, configDir) => {
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify({ language: "en-US", api_key: "sk-doctor-saved-key-value" }),
    );
    const env = {
      HOME: home,
      USERPROFILE: home,
      BAILIAN_CONFIG_DIR: configDir,
      DASHSCOPE_API_KEY: undefined,
      BAILIAN_ACCESS_KEY_ID: undefined,
      BAILIAN_ACCESS_KEY_SECRET: undefined,
      ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
      BAILIAN_WORKSPACE_ID: undefined,
      BAILIAN_PRE: undefined,
      HTTPS_PROXY: undefined,
      HTTP_PROXY: undefined,
    };
    const saved = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "account", "--model", "fixture"],
      env,
    );
    expect(saved.exitCode, saved.stderr).toBe(0);
    expect(saved.stdout).not.toMatch(/not saved in the Profile/);

    const temporary = await runCommandInProcess(
      DOCTOR_ROUTES,
      ["doctor", "account", "--model", "fixture", "--api-key", "sk-doctor-temp-key-value"],
      env,
    );
    expect(temporary.exitCode, temporary.stderr).toBe(0);
    expect(temporary.stdout).toMatch(/not saved in the Profile/);
    expect(temporary.stdout).not.toContain("sk-doctor-temp-key-value");
  });
});

test("team totals smaller than returned rows are withheld and inconclusive", async () => {
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (_input, init) => {
    const action = new Headers(init?.headers).get("x-acs-action");
    if (action !== "GetSubscriptionSeatDetails" && action !== "ListSubscriptionSharedPackages")
      throw new Error(`unexpected action: ${action}`);
    return Response.json({
      Success: true,
      Data: {
        Total: 1,
        Items: ["one", "two"].map((name) => ({
          Status: "NORMAL",
          AssignedStatus: "ASSIGNED",
          EndTime: 1_800_000_000_000,
          EquityList: [{ EquityType: name, CycleSurplusValue: 1, CycleTotalValue: 2 }],
        })),
      },
    });
  });
  const rows = await report(
    ["--access-key-id", "fixture-id", "--access-key-secret", "fixture-secret"],
    { language: "en-US" },
  );
  expect(rows.team_plan).toMatchObject({
    status: "unknown",
    reason: "inconclusive",
    structured: {
      total: null,
      seats: { total: null, page_rows: 2 },
      shared_packages: { total: null, page_rows: 2 },
    },
  });
  expect(rows.team_plan.evidence?.join(" ")).toContain("exact total was withheld");
});

test("unsupported telemetry regions are not applicable before missing Console sessions", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("unexpected request"));
  const rows = await report([], {
    language: "en-US",
    console_region: "eu-central-1",
    console_site: "international",
  });
  expect(rows.recent_usage).toMatchObject({ status: "unknown", reason: "not_run" });
  expect(rows.recent_usage.headline).toContain("OpenAPI");
  for (const row of [rows.log_delivery, rows.monitor_delivery]) {
    expect(row, JSON.stringify(row)).toMatchObject({ status: "unknown", reason: "not_applicable" });
    expect(row.headline).toContain("eu-central-1");
  }
  expect(fetch).not.toHaveBeenCalled();
});

test("a custom model endpoint without a Console session keeps telemetry not_run", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("unexpected request"));
  const rows = await report([], {
    language: "en-US",
    base_url: "https://gateway.example.invalid",
  });
  expect(rows.recent_usage).toMatchObject({ status: "unknown", reason: "not_run" });
  expect(rows.recent_usage.headline).toContain("OpenAPI");
  for (const row of [rows.log_delivery, rows.monitor_delivery]) {
    expect(row, JSON.stringify(row)).toMatchObject({ status: "unknown", reason: "not_run" });
    expect(row.headline).toContain("needs a console session");
  }
  expect(fetch).not.toHaveBeenCalled();
});

test("workspace prerequisite failures prevent telemetry queries and keep their own reason", async () => {
  const requested: string[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    const url = requestUrl(input);
    const api = url.searchParams.get("api") ?? url.pathname;
    requested.push(api);
    throw new Error(`fixture prerequisite failure: ${api}`);
  });
  const rows = await report(["--workspace-id", "target"], {
    access_token: "fixture-console",
    language: "en-US",
  });
  expect(rows.recent_usage).toMatchObject({ status: "unknown", reason: "not_run" });
  expect(rows.recent_usage.headline).toContain("OpenAPI");
  for (const row of [rows.log_delivery, rows.monitor_delivery]) {
    expect(row).toMatchObject({ status: "unknown", reason: "not_run" });
    expect(row.headline).toContain("no telemetry query sent");
    expect(row.evidence?.join(" ")).toContain("fixture prerequisite failure");
    expect(row.nextSteps).toEqual([expect.objectContaining({ risk: "read" })]);
  }
  expect(requested.some((api) => api.includes("telemetry") || api.includes("getMonitorData"))).toBe(
    false,
  );
});

test("workspace rows exceeding the total across pages withhold visibility", async () => {
  let page = 0;
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    const api = requestUrl(input).searchParams.get("api") ?? "";
    if (!api.includes("listMyWorkSpaces")) throw new Error(`unexpected request: ${api}`);
    page += 1;
    return Response.json({
      list:
        page === 1
          ? [
              { workspaceId: "target", tenantId: 22 },
              { workspaceId: "first", tenantId: 22 },
            ]
          : [
              { workspaceId: "second", tenantId: 22 },
              { workspaceId: "third", tenantId: 22 },
            ],
      total: 3,
    });
  });
  const rows = await report(["--workspace-id", "target"], {
    access_token: "fixture-console",
    language: "en-US",
  });
  expect(page).toBe(2);
  expect(rows.workspace).toMatchObject({
    status: "unknown",
    reason: "inconclusive",
    structured: { total: null, page_rows: 4, complete: false, visible: null },
  });
  expect(rows.workspace.headline).toContain("visibility unverified");
  expect(rows.workspace.evidence?.join(" ")).toContain("contradictory");
});

test("a contradictory workspace total is not persisted as an exact count", async () => {
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    const api = requestUrl(input).searchParams.get("api") ?? "";
    if (api.includes("listMyWorkSpaces"))
      return Response.json({
        list: [{ workspaceId: "target", tenantId: 22 }, { workspaceId: "other" }],
        total: 1,
      });
    throw new Error(`unexpected request: ${api}`);
  });
  const rows = await report(["--workspace-id", "target"], {
    access_token: "fixture-console",
    language: "en-US",
  });
  expect(rows.workspace).toMatchObject({
    status: "unknown",
    reason: "inconclusive",
    structured: { total: null, page_rows: 2, complete: false, visible: null },
  });
  expect(rows.workspace.headline).toContain("visibility unverified");
});
