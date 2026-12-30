/**
 * Offline output/protocol contract for `monitor summary`.
 * Only the real Client's transport is replaced; no external service is contacted.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  BailianError,
  buildSettings,
  Client,
  httpTransport,
  type LocalizedText,
} from "bailian-cli-core";
import { createOutputReporter } from "bailian-cli-runtime";
import { enterIsolatedHome } from "e2e/isolation";
import monitorSummary from "../../src/commands/monitor/summary.ts";

const identity = { binName: "bl", version: "test", clientName: "test", npmPackage: "test" };

const statisticApi = "zeldaEasy.bailian-telemetry.platform-model.getModelStatistic";
const modelListApi = "zeldaEasy.bailian-telemetry.platform-model.listModelStatisticData";
const errorCodeApi = "zeldaEasy.bailian-telemetry.platform-model.getModelErrorCodeStatisticData";
const metricsApi = "zeldaEasy.bailian-telemetry.platform-model.getModelMonitorDataWithOss";
const alertRulesApi = "zeldaEasy.bailian-telemetry.alertRule.listAlertRules";
const alertHistoriesApi = "zeldaEasy.bailian-telemetry.alertRule.listAlertHistories";
const alertTemplatesApi = "zeldaEasy.bailian-telemetry.alertTemplate.listAlertTemplates";
const serviceStatusApi = "zeldaEasy.bailian-telemetry.activate.getTelemetryServiceStatus";
const slrStatusApi = "zeldaEasy.bailian-telemetry.activate.getTelemetrySlrStatus";
const groupStatusApi = "zeldaEasy.bailian-telemetry.telemetryGroup.getTelemetryGroupStatus";
const auditLogsApi = "zeldaEasy.bailian-telemetry.platform-model.listModelLogs";
const inferenceLogsApi = "zeldaEasy.bailian-telemetry.model.listModelLogs";
const originLogApi = "zeldaEasy.bailian-telemetry.model.getModelOriginLog";
const quotaCatalogApi = "zeldaHttp.dashscopeModel./zelda/api/v1/modelCenter/listFoundationModels";
const quotaHistoryApi = "zeldaEasy.broadscope-platform.modelInstance.listModelLimitApplications";
const workspaceApi = "zeldaEasy.bailian-dash-workspace.space.listMyWorkSpaces";

const overviewPayload = {
  resourceCount: 2,
  callCount: 1000,
  callSuccessCount: 900,
  callFailedCount: 100,
  call4xxErrorCount: 100,
  call5xxErrorCount: 0,
  avgCallDuration: 120,
  avgFirstTokenDuration: 40,
};
const modelRowsPayload = {
  list: [
    {
      model: "model-a",
      callCount: 800,
      callSuccessCount: 710,
      callFailedCount: 90,
      callFailedPercent: 0.1125,
      call4xxErrorCount: 90,
      call5xxErrorCount: 0,
    },
    {
      model: "model-b",
      callCount: 200,
      callSuccessCount: 190,
      callFailedCount: 10,
      callFailedPercent: 0.05,
      call4xxErrorCount: 0,
      call5xxErrorCount: 10,
    },
  ],
  totalCount: 2,
};
const globalErrorsPayload = [
  // The live API sends httpStatusCode as a number.
  { httpStatusCode: 429, errorCode: null, callCount: 60, callPercent: 0.6 },
  {
    httpStatusCode: 429,
    errorCode: "Throttling.ResourceExhausted",
    callCount: 30,
    callPercent: 0.3,
  },
  { httpStatusCode: 429, errorCode: "limit_requests", callCount: 10, callPercent: 0.1 },
];
const modelBErrorsPayload = [
  { httpStatusCode: 500, errorCode: "InternalError", callCount: 10, callPercent: 1 },
];

// Daily buckets are stamped with the interval END: this one ends at 12-11 00:00 Beijing.
const peakDayStart = Date.UTC(2026, 11, 10, 16, 0);

// The report speaks the machine's local timezone, so expectations are derived
// from the host offset rather than hard-coded Beijing values (CI runs in UTC).
const hostOffsetMs = -new Date(peakDayStart).getTimezoneOffset() * 60_000;
const expectedPeakDay = new Date(peakDayStart + hostOffsetMs).toISOString().slice(0, 10);
const expectedDayStartMs =
  Math.floor((peakDayStart + hostOffsetMs) / 86_400_000) * 86_400_000 - hostOffsetMs;
const localMidnightModulo = ((-hostOffsetMs % 86_400_000) + 86_400_000) % 86_400_000;
const dailySeries = [
  {
    metricName: "model_call_failed_count",
    aggMethod: "sum",
    step: 86400,
    points: [
      { timestamp: peakDayStart, value: 40 },
      { timestamp: peakDayStart + 86_400_000, value: 50 },
    ],
  },
  {
    metricName: "model_call_429_count",
    aggMethod: "sum",
    step: 86400,
    points: [{ timestamp: peakDayStart, value: 90 }],
  },
];
const hourlySeries = [
  {
    metricName: "model_call_429_count",
    aggMethod: "sum",
    step: 3600,
    points: [{ timestamp: Date.UTC(2026, 11, 11, 3, 0), value: 12 }],
  },
];
const trendSeries = [
  {
    metricName: "model_call_count",
    aggMethod: "sum",
    step: 86400,
    points: [{ timestamp: peakDayStart, value: 1000 }],
  },
];

interface ObservedCall {
  api: string;
  data: Record<string, unknown>;
  reqDTO: Record<string, unknown>;
}

let calls: ObservedCall[] = [];
let rejectedApi: string | undefined;
let throttledApi: string | undefined;
let throttleHits = 0;
let originBody: { request?: string; response?: string } | undefined;
let pollTaskId = false;
let isolated: ReturnType<typeof enterIsolatedHome>;

function payloadFor(api: string, data: Record<string, unknown>): unknown {
  const reqDTO = (data.reqDTO ?? {}) as Record<string, unknown>;
  switch (api) {
    case statisticApi:
      return overviewPayload;
    case modelListApi:
      return modelRowsPayload;
    case errorCodeApi: {
      const models = reqDTO.models as string[] | undefined;
      if (models?.[0] === "model-b") return modelBErrorsPayload;
      return globalErrorsPayload;
    }
    case metricsApi: {
      // The async-task polling path is covered by one dedicated controlled-timer test.
      if (pollTaskId && !reqDTO.asyncTaskId) return { taskId: "task-fixture" };
      const step = reqDTO.step as number;
      const filters = (reqDTO.metricFilters ?? []) as Array<{
        metricName: string;
        aggMethod: string;
      }>;
      const names = filters.map((filter) => filter.metricName);
      if (filters.some((filter) => filter.aggMethod === "sum_pm")) {
        return {
          originData: [
            {
              aggMethod: "sum_pm",
              metricName: "model_call_count",
              points: [{ value: 10, timestamp: 1 }],
            },
            {
              aggMethod: "sum_pm",
              metricName: "model_usage",
              labels: { usage_type: "total_tokens", unit: "tokens" },
              points: [{ value: 2000, timestamp: 1 }],
            },
          ],
        };
      }
      // The WithOss API wraps small payloads in originData.
      if (step === 3600) return { originData: hourlySeries };
      if (names.includes("model_call_failed_count")) return { originData: dailySeries };
      return { originData: trendSeries };
    }
    case alertRulesApi:
      return {
        list: [{ ruleId: "r1", name: "coverage", enabled: true, resourceIds: ["model-b"] }],
        totalCount: 1,
      };
    case alertHistoriesApi:
    case alertTemplatesApi:
      return { list: [], totalCount: 0 };
    case serviceStatusApi:
      return { openStatus: true, instanceStatus: "Ready" };
    case slrStatusApi:
      return true;
    case groupStatusApi: {
      const telemetryType = reqDTO.telemetryType as string;
      if (telemetryType === "Monitor") return [{ telemetryStatus: "disable" }];
      if (telemetryType === "AuditLog") return [{ telemetryStatus: "enable" }];
      return [{ telemetryStatus: "disable" }];
    }
    case quotaCatalogApi:
      return {
        list: [
          {
            model: "model-a",
            qpmInfo: {
              "model-default": {
                count_limit: 600,
                count_limit_period: 60,
                usage_limit: 100000,
                usage_limit_period: 60,
                usage_limit_field: "total_tokens",
                type: "model",
              },
            },
          },
          {
            model: "model-b",
            qpmInfo: {
              "model-default": {
                count_limit: 300,
                count_limit_period: 60,
                usage_limit: 50000,
                usage_limit_period: 60,
                usage_limit_field: "total_tokens",
                type: "model",
              },
            },
          },
        ],
        total: 2,
      };
    case quotaHistoryApi:
      return {
        records: [
          { deployedModel: "model-a", usageLimit: 100000, gmtCreate: "2026-12-01 10:00:00" },
        ],
        items: 1,
      };
    case auditLogsApi:
      return {
        list: [
          {
            originLog: {
              request_id: "req-audit-1",
              model: "model-a",
              status_code: 429,
              apikey_id: "key-1",
              client_ip: "10.0.0.1",
              error_code: "limit_requests",
              error_message: "Requests rate limit exceeded",
            },
          },
        ],
        totalCount: 1,
      };
    case inferenceLogsApi:
      return {
        list: [
          {
            modelRequestId: "req-infer-1",
            model: "model-a",
            httpStatusCode: 429,
            errorCode: "Throttling.ResourceExhausted",
            errorMessage: "Allocated quota exceeded",
            supportedInferenceLog: true,
          },
        ],
        totalCount: 1,
      };
    case originLogApi:
      return { originLog: originBody ?? {} };
    case workspaceApi:
      return {
        list: [
          {
            workspaceId: "ws-fixture",
            agentName: "fixture",
            defaultAgent: true,
            tenantId: "7654321",
          },
        ],
        total: 1,
      };
    default:
      throw new Error(`Unexpected API: ${api}`);
  }
}

beforeEach(() => {
  isolated = enterIsolatedHome();
  calls = [];
  rejectedApi = undefined;
  throttledApi = undefined;
  throttleHits = 0;
  originBody = undefined;
  pollTaskId = false;
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected unmocked HTTP"));
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    if (typeof init?.body !== "string") throw new Error("Expected form-encoded Console request");
    const form = new URLSearchParams(init.body);
    const params = JSON.parse(form.get("params")!) as {
      Api: string;
      Data: { cornerstoneParam: Record<string, unknown>; [key: string]: unknown };
    };
    const { cornerstoneParam, ...data } = params.Data;
    void cornerstoneParam;
    calls.push({ api: params.Api, data, reqDTO: (data.reqDTO ?? {}) as Record<string, unknown> });
    if (throttledApi === params.Api && throttleHits === 0) {
      throttleHits += 1;
      return Response.json({
        data: {
          requestId: "fixture-throttled-request",
          DataV2: {
            data: {
              success: false,
              errorCode: "BailianGateway.FlowControl.Throttled",
              errorMsg: "Please try again later",
              data: null,
            },
          },
        },
      });
    }
    if (rejectedApi === params.Api) {
      return Response.json({
        data: {
          requestId: "fixture-rejected-request",
          DataV2: {
            data: {
              success: false,
              errorCode: "Fixture.OriginalRejected",
              errorMsg: "原始服务错误 / original service rejection",
              data: null,
            },
          },
        },
      });
    }
    const payload = payloadFor(params.Api, data);
    return Response.json({
      code: "200",
      httpStatusCode: "200",
      requestId: "outer-request-fixture",
      successResponse: true,
      data: {
        success: true,
        httpStatus: 200,
        errorCode: "",
        errorMsg: "",
        api: params.Api,
        DataV2: {
          ret: ["SUCCESS::ok"],
          data: {
            code: "200",
            data: payload,
            success: true,
            failed: false,
            requestId: "inner-request-fixture",
            httpStatusCode: 200,
          },
        },
      },
    });
  });
});

afterEach(() => {
  try {
    expect(globalThis.fetch).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    isolated.restore();
  }
});

interface Display {
  format?: "text" | "json";
  language?: "en-US" | "zh-CN";
  workspaceId?: string;
  dryRun?: boolean;
  quiet?: boolean;
}

async function invoke(flags: Record<string, unknown>, display: Display = {}) {
  let stdout = "";
  let stderr = "";
  let thrown: unknown;
  const language = display.language ?? "zh-CN";
  const configPath = join(isolated.configDir, "config.json");
  const config = { language, telemetry: false };
  const savedConfig = JSON.stringify(config);
  writeFileSync(configPath, savedConfig);
  const settings = buildSettings({
    flags: {
      output: display.format ?? "json",
      quiet: display.quiet,
      dryRun: display.dryRun,
      consoleRegion: "cn-beijing",
      consoleSite: "domestic",
      workspaceId: display.workspaceId,
    },
    file: config,
    env: {},
    configPath,
  });
  const localize = (text: LocalizedText) => (typeof text === "string" ? text : text[language]);
  const reporter = createOutputReporter({
    settings,
    localize,
    stdout: { write: (chunk) => (stdout += chunk) },
    stderr: { write: (chunk) => (stderr += chunk) },
  });
  const client = new Client({
    identity,
    settings,
    baseUrl: "https://api.example.invalid",
    ...(display.dryRun
      ? {}
      : {
          consoleCred: {
            token: "fixture-console-token",
            source: "flag" as const,
            region: "cn-beijing",
            site: "domestic" as const,
          },
        }),
    debug: (diagnostic) => reporter.output.debug(diagnostic),
  });
  let exitCode = 0;
  try {
    await monitorSummary.run({
      flags,
      settings,
      identity,
      localize,
      client,
      output: reporter.output,
    } as never);
  } catch (error) {
    thrown = error;
    exitCode = reporter.error(error);
  }
  expect(JSON.parse(readFileSync(configPath, "utf8"))).toEqual(config);
  return { stdout, stderr, thrown, exitCode };
}

function parseReport(stdout: string) {
  return JSON.parse(stdout) as {
    headline: string;
    summary: string;
    totals: { callCount?: number; failureRate: number | null; status: string };
    models: Array<{ model: string; level: string; cause: { key: string }; peakDay: string | null }>;
    recommendations: Array<{
      actionSteps: string[];
      links: string[];
      diagnostics: Array<{ contentAvailable: boolean }>;
    }>;
    todos: Array<{ priority: string }>;
    coverage: {
      deliverySwitch: boolean | null;
      alertRules: { count: number | null; uncoveredFailedModels: string[] };
      sampling: { rowsPerModel: number; fullScan: boolean };
    };
    analysis: {
      fetchErrors: Array<{ source: string; message: string }>;
      validation: string[];
      depth: string;
      depthPromoted: boolean;
      deepDiveMissing: string[];
    };
    handoff: { drilldown: string[] };
  };
}

test("standard depth fans out the documented reads and reports a grounded classification", async () => {
  const { stdout, stderr, exitCode } = await invoke({ days: 7 });
  expect(exitCode, stderr).toBe(0);
  const report = parseReport(stdout);

  expect(report.totals.callCount).toBe(1000);
  expect(report.totals.failureRate).toBe(0.1);
  expect(report.models.map((finding) => finding.model)).toEqual(["model-a", "model-b"]);
  expect(report.models[0]?.cause.key).toBe("quota_exhausted");
  expect(report.models[0]?.level).toBe("alert");
  expect(report.models[0]?.peakDay).toBe(expectedPeakDay);
  expect(report.models[1]?.cause.key).toBe("platform_error");
  expect((report.models[0] as unknown as { share429: number | null }).share429).toBe(1);
  expect(report.recommendations[0]?.actionSteps).toHaveLength(6);
  expect(report.recommendations[0]?.links).toEqual([
    "https://help.aliyun.com/zh/model-studio/rate-limit",
  ]);
  expect(report.coverage.alertRules.uncoveredFailedModels).toEqual(["model-a"]);
  expect(report.coverage.deliverySwitch).toBe(false);
  expect(report.analysis.validation).toEqual([]);
  expect(report.analysis.fetchErrors).toEqual([]);
  expect(report.handoff.drilldown[0]).toContain("bl monitor errors --model model-a");

  // Protocol: server-side failure sorting, batched daily metrics, explicit hourly window.
  const modelCall = calls.find((call) => call.api === modelListApi)!;
  expect(modelCall.reqDTO.sortField).toBe("callFailedCount");
  expect(modelCall.reqDTO.sortOrder).toBe("DESC");
  expect(modelCall.reqDTO.maxResults).toBe(50);

  const dailyCall = calls.find(
    (call) =>
      call.api === metricsApi &&
      call.reqDTO.step === 86400 &&
      (call.reqDTO.models as string[])?.[0] === "model-a",
  )!;
  expect(
    (dailyCall.reqDTO.metricFilters as Array<{ metricName: string }>).map(
      (filter) => filter.metricName,
    ),
  ).toEqual(["model_call_failed_count", "model_call_429_count"]);
  // The daily probe queries whole calendar days in the host's local timezone.
  const dailyStart = dailyCall.reqDTO.startTime as number;
  const dailyEnd = dailyCall.reqDTO.endTime as number;
  expect(dailyStart % 86_400_000).toBe(localMidnightModulo);
  expect(dailyEnd % 86_400_000).toBe(localMidnightModulo);
  expect((dailyEnd - dailyStart) % 86_400_000).toBe(0);

  const hourlyCall = calls.find(
    (call) =>
      call.api === metricsApi &&
      call.reqDTO.step === 3600 &&
      (call.reqDTO.models as string[])?.[0] === "model-a",
  )!;
  expect(hourlyCall.reqDTO.startTime).toBe(expectedDayStartMs);
  expect(hourlyCall.reqDTO.endTime).toBe(expectedDayStartMs + 86_400_000);
  // The reported peak hour is the interval start, not the platform's right edge.
  const peakHour = (report.models[0] as unknown as { peakHour: { timestamp: number } | null })
    .peakHour;
  expect(peakHour?.timestamp).toBe(Date.UTC(2026, 11, 11, 2, 0));

  // standard depth must not sample logs or fetch bodies.
  expect(calls.some((call) => call.api === auditLogsApi)).toBe(false);
  expect(calls.some((call) => call.api === originLogApi)).toBe(false);
  // Quota pressure is restricted to the drilled models.
  const quotaCalls = calls.filter((call) => call.api === metricsApi && call.reqDTO.step === 60);
  expect(quotaCalls.map((call) => call.reqDTO.models)).toEqual([["model-a"], ["model-b"]]);
  for (const { reqDTO } of quotaCalls) {
    expect(reqDTO.metricFilters).toEqual([
      { metricName: "model_call_count", aggMethod: "sum_pm" },
      { metricName: "model_usage", aggMethod: "sum_pm" },
    ]);
    expect(Number(reqDTO.endTime) - Number(reqDTO.startTime)).toBe(5 * 60_000);
  }
});

test("quick depth only runs the first layer and declares the evidence gap", async () => {
  const { stdout, exitCode } = await invoke({ days: 7, depth: "quick" });
  expect(exitCode).toBe(0);
  const report = parseReport(stdout);
  expect(report.analysis.depth).toBe("quick");
  const apis = new Set(calls.map((call) => call.api));
  expect(apis).toEqual(new Set([statisticApi, modelListApi, errorCodeApi, metricsApi]));
  expect(report.models[0]?.cause.key).toBe("quota_exhausted");
});

test("deep depth samples both status families in one call and fetches bodies", async () => {
  originBody = { request: '{"input":"fixture"}', response: '{"code":"Throttling"}' };
  const { stdout, exitCode } = await invoke({ days: 7, depth: "deep", sample: 2 });
  expect(exitCode).toBe(0);
  const report = parseReport(stdout);
  const auditCall = calls.find((call) => call.api === auditLogsApi)!;
  expect(auditCall.reqDTO.statusCodeTypes).toEqual(["CLIENT_ERROR", "SERVER_ERROR"]);
  expect(auditCall.reqDTO.maxResults).toBe(2);
  const inferenceCall = calls.find((call) => call.api === inferenceLogsApi)!;
  expect(inferenceCall.reqDTO.statusCodeTypes).toEqual(["CLIENT_ERROR", "SERVER_ERROR"]);
  expect(typeof inferenceCall.reqDTO.startTime).toBe("string");
  expect(calls.some((call) => call.api === originLogApi)).toBe(true);
  const diagnostics = report.recommendations[0]?.diagnostics ?? [];
  expect(diagnostics.some((row) => row.contentAvailable)).toBe(true);
  expect(report.analysis.validation).toEqual([]);
});

test("a rejected source keeps the report, passes the server message through and warns", async () => {
  rejectedApi = alertRulesApi;
  const { stdout, stderr, exitCode } = await invoke({ days: 7 });
  expect(exitCode).toBe(0);
  const report = parseReport(stdout);
  expect(report.analysis.fetchErrors.length).toBeGreaterThan(0);
  expect(report.analysis.fetchErrors[0]?.message).toContain("original service rejection");
  expect(report.models.length).toBe(2);
  expect(report.coverage.alertRules.count).toBeNull();
  const warnings = stderr
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { warning?: { code?: string } });
  expect(warnings.some((record) => record.warning?.code === "MONITOR_SUMMARY_PARTIAL")).toBe(true);
});

test("--fail-on alert prints the report first and then exits non-zero", async () => {
  const { stdout, exitCode, thrown } = await invoke({ days: 7, failOn: "alert" });
  expect(exitCode).toBe(1);
  expect(parseReport(stdout).models[0]?.level).toBe("alert");
  expect(thrown).toBeInstanceOf(BailianError);
});

test("--fail-on none keeps exit code 0 even with alert findings", async () => {
  const { exitCode } = await invoke({ days: 7 });
  expect(exitCode).toBe(0);
});

test("dry-run plans the reads without any HTTP request", async () => {
  const { stdout, exitCode } = await invoke({ days: 7, depth: "deep" }, { dryRun: true });
  expect(exitCode).toBe(0);
  expect(calls).toHaveLength(0);
  const plan = JSON.parse(stdout) as { command: string; planned: Array<{ stage: string }> };
  expect(plan.command).toBe("monitor.summary");
  expect(plan.planned.some((entry) => entry.stage === "S4")).toBe(true);
});

test("text output renders the headline, failing models and todos", async () => {
  const { stdout, exitCode } = await invoke({ days: 7 }, { format: "text" });
  expect(exitCode).toBe(0);
  expect(stdout).toContain("稳定性研判摘要");
  expect(stdout).toContain("model-a");
  expect(stdout).toContain("待办清单");
  expect(stdout).toContain("证据缺口");
});

test("text mode announces each step on stderr; JSON mode keeps stdout a single document", async () => {
  const textRun = await invoke({ days: 7, depth: "deep", sample: 1 }, { format: "text" });
  expect(textRun.exitCode).toBe(0);
  expect(textRun.stderr).toContain("[1/5]");
  expect(textRun.stderr).toContain("首层取数");
  expect(textRun.stderr).toContain("下钻 model-a");
  expect(textRun.stderr).toContain("交叉核对");
  expect(textRun.stderr).toContain("峰值时段");
  expect(textRun.stderr).toContain("采样 model-a");

  const jsonRun = await invoke({ days: 7, depth: "deep", sample: 1 });
  expect(jsonRun.exitCode).toBe(0);
  expect(jsonRun.stderr).not.toContain("[1/5]");
  expect(() => JSON.parse(jsonRun.stdout)).not.toThrow();
});

test("--workspace-id reaches every inner read that accepts it", async () => {
  const { exitCode } = await invoke(
    { days: 7, depth: "deep", sample: 1 },
    { workspaceId: "ws-fixture" },
  );
  expect(exitCode).toBe(0);
  const scoped = calls.filter((call) => call.api !== workspaceApi);
  expect(scoped.length).toBeGreaterThan(0);
  for (const call of scoped) {
    if (call.api === quotaCatalogApi) continue; // account-level public catalog
    if (call.api === quotaHistoryApi) continue; // account-level limit applications
    const reqDTO = call.reqDTO;
    expect(reqDTO.workspaceId, `${call.api} workspaceId`).toBe("ws-fixture");
  }
  const audit = calls.find((call) => call.api === auditLogsApi)!;
  expect(audit.reqDTO.filterWorkspaceId).toBe("ws-fixture");
  const inference = calls.find((call) => call.api === inferenceLogsApi)!;
  expect(inference.reqDTO.filterWorkspaceId).toBe("ws-fixture");
  const quotaMonitor = calls.find((call) => call.api === metricsApi && call.reqDTO.step === 60)!;
  expect(quotaMonitor.reqDTO.workspaceId).toBe("ws-fixture");
  expect(quotaMonitor.reqDTO).not.toHaveProperty("filterWorkspaceId");
  const origin = calls.find((call) => call.api === originLogApi);
  if (origin) expect(origin.reqDTO.filterWorkspaceId).toBe("ws-fixture");
});

test("english locale resolves report prose to en-US", async () => {
  const { stdout, exitCode } = await invoke({ days: 7 }, { language: "en-US" });
  expect(exitCode).toBe(0);
  const report = parseReport(stdout);
  expect(report.headline).toContain("failures concentrate on model-a");
});

test("explicit workspace binds the query identity and reports pinning honestly", async () => {
  const { stdout, stderr, exitCode } = await invoke({ days: 7 }, { workspaceId: "ws-fixture" });
  expect(exitCode).toBe(0);
  expect(calls[0]?.api).toBe(workspaceApi);
  const report = parseReport(stdout) as unknown as { scope: { workspaceResolution: string } };
  // Fixture rows carry no workspaceId, so the platform-pinning branch stays off.
  expect(report.scope.workspaceResolution).toBe("explicit");
  expect(stderr).not.toContain("MONITOR_SUMMARY_WORKSPACE_PINNED");
});

test("telemetry async-task polling re-issues with asyncTaskId (controlled timers)", async () => {
  pollTaskId = true;
  vi.useFakeTimers();
  try {
    const pending = invoke({ days: 7, depth: "quick" });
    // Each poll waits 500ms; advance instead of sleeping in real time.
    for (let round = 0; round < 8; round += 1) {
      await vi.advanceTimersByTimeAsync(500);
    }
    const { stdout, exitCode } = await pending;
    expect(exitCode).toBe(0);
    const metricsCalls = calls.filter((call) => call.api === metricsApi);
    expect(metricsCalls.length).toBe(2);
    expect(metricsCalls[0]?.reqDTO.asyncTaskId).toBeUndefined();
    expect(metricsCalls[1]?.reqDTO.asyncTaskId).toBe("task-fixture");
    expect(parseReport(stdout).totals.callCount).toBe(1000);
  } finally {
    vi.useRealTimers();
  }
});

test("gateway flow control retries the same read once and then succeeds", async () => {
  throttledApi = alertRulesApi;
  vi.useFakeTimers();
  try {
    const pending = invoke({ days: 7 });
    for (let round = 0; round < 4; round += 1) {
      await vi.advanceTimersByTimeAsync(600);
    }
    const { stdout, exitCode } = await pending;
    expect(exitCode).toBe(0);
    const report = parseReport(stdout);
    expect(report.analysis.fetchErrors).toEqual([]);
    expect(report.coverage.alertRules.count).toBe(1);
    expect(calls.filter((call) => call.api === alertRulesApi)).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

test("--out archives the JSON report and never overwrites an existing file", async () => {
  const target = join(isolated.configDir, "summary-report.json");
  const first = await invoke({ days: 7, out: target });
  expect(first.exitCode, first.stderr).toBe(0);
  expect(existsSync(target)).toBe(true);
  const archived = JSON.parse(readFileSync(target, "utf8")) as {
    schemaVersion: number;
    headline: string;
  };
  expect(archived.schemaVersion).toBe(1);
  expect(archived.headline).toBe(parseReport(first.stdout).headline);

  const second = await invoke({ days: 7, out: target });
  expect(second.exitCode).toBe(2);
  expect(second.stderr).toContain("文件已存在");
});

test("--out with --dry-run writes nothing", async () => {
  const target = join(isolated.configDir, "dry-run-report.json");
  const { exitCode } = await invoke({ days: 7, out: target }, { dryRun: true });
  expect(exitCode).toBe(0);
  expect(existsSync(target)).toBe(false);
});

test("--depth deep --sample 0 disables sampling but keeps the extra deep evidence", async () => {
  const { stdout, exitCode } = await invoke({ days: 7, depth: "deep", sample: 0 });
  expect(exitCode).toBe(0);
  expect(calls.some((call) => call.api === auditLogsApi)).toBe(false);
  expect(calls.some((call) => call.api === inferenceLogsApi)).toBe(false);
  expect(calls.some((call) => call.api === originLogApi)).toBe(false);
  // Extra deep reads still run.
  expect(calls.some((call) => call.api === quotaHistoryApi)).toBe(true);
  expect(calls.some((call) => call.api === alertHistoriesApi)).toBe(true);
  expect(calls.some((call) => call.api === alertTemplatesApi)).toBe(true);
  expect(calls.some((call) => call.api === quotaCatalogApi)).toBe(true);
  const report = parseReport(stdout);
  expect(report.coverage.sampling.rowsPerModel).toBe(0);
  expect(report.analysis.deepDiveMissing.join(" ")).toContain("--sample 0");
  expect(report.recommendations.every((entry) => entry.diagnostics.length === 0)).toBe(true);
});

test("non-deep runs report zero sampled rows instead of the default", async () => {
  const { stdout, exitCode } = await invoke({ days: 7 });
  expect(exitCode).toBe(0);
  expect(parseReport(stdout).coverage.sampling.rowsPerModel).toBe(0);
});

test("--sample without --depth promotes to deep and says so", async () => {
  const { stdout, stderr, exitCode } = await invoke({ days: 7, sample: 2 });
  expect(exitCode).toBe(0);
  const report = parseReport(stdout);
  expect(report.analysis.depth).toBe("deep");
  expect(report.analysis.depthPromoted).toBe(true);
  expect(report.coverage.sampling.rowsPerModel).toBe(2);
  expect(calls.some((call) => call.api === auditLogsApi)).toBe(true);
  expect(calls.some((call) => call.api === quotaHistoryApi)).toBe(true);
  const warnings = stderr
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { warning?: { code?: string } });
  expect(warnings.some((record) => record.warning?.code === "MONITOR_SUMMARY_DEPTH_PROMOTED")).toBe(
    true,
  );
});

test("--start-time overriding --days is announced instead of silently dropped", async () => {
  const { stderr, exitCode } = await invoke({
    days: 7,
    startTime: "2026-12-10T00:00:00+08:00",
    endTime: "2026-12-17T00:00:00+08:00",
  });
  expect(exitCode).toBe(0);
  expect(stderr).toContain("MONITOR_SUMMARY_DAYS_IGNORED");
});

test("naive timestamps are local and the report labels the same local offset", async () => {
  const { stdout, exitCode } = await invoke({
    startTime: "2026-12-16T00:00:00",
    endTime: "2026-12-17T00:00:00",
  });
  expect(exitCode).toBe(0);
  const report = parseReport(stdout) as unknown as {
    period: { timezone: string; start: string; end: string };
  };
  // Local midnight in, local offset out — the same convention the log commands print.
  expect(report.period.start.startsWith("2026-12-16T00:00:00")).toBe(true);
  expect(report.period.end.startsWith("2026-12-17T00:00:00")).toBe(true);
  expect(report.period.start.endsWith(report.period.timezone)).toBe(true);
  expect(report.period.timezone).toMatch(/^[+-]\d{2}:\d{2}$/);
});

test("--api-key-id narrows audit and inference sampling alike", async () => {
  const { exitCode } = await invoke({ days: 7, depth: "deep", sample: 1, apiKeyId: "key-1" });
  expect(exitCode).toBe(0);
  const audit = calls.find((call) => call.api === auditLogsApi)!;
  expect(audit.reqDTO.apikeyIds).toEqual(["key-1"]);
  const inference = calls.find((call) => call.api === inferenceLogsApi)!;
  expect(inference.reqDTO.apikeyId).toBe("key-1");
});

test("--concurrent 1 serializes the first layer in plan order", async () => {
  const { exitCode } = await invoke({ days: 7, depth: "quick", concurrent: 1 });
  expect(exitCode).toBe(0);
  expect(calls.slice(0, 4).map((call) => call.api)).toEqual([
    statisticApi,
    modelListApi,
    errorCodeApi,
    metricsApi,
  ]);
});
