import { describe, expect, test } from "vite-plus/test";
import {
  SUMMARY_THRESHOLDS,
  buildSummaryReport,
  calendarDayTotals,
  classifyModel,
  ceilDayMs,
  dayWindowMs,
  dayStartMs,
  formatOffsetIso,
  isSporadic,
  metricPoints,
  normalizeAlertRules,
  normalizeErrorCodeRows,
  normalizeLogSample,
  normalizeModelRows,
  peakCalendarDay,
  peakSeriesPoint,
  severityLevel,
  topError,
  unwrapRows,
  validateSummaryReport,
  type CrossEvidence,
  type ErrorCodeRow,
  type MonitorSeries,
  type SourceResult,
  type SummaryEvidence,
  type SummaryRequest,
} from "../src/monitor-summary/index.ts";

const DOCS = {
  rate_limit: "https://help.aliyun.com/zh/model-studio/rate-limit",
  error_code: "https://help.aliyun.com/zh/model-studio/error-code",
  model_telemetry: "https://help.aliyun.com/zh/model-studio/model-telemetry",
  model_monitoring: "https://help.aliyun.com/zh/model-studio/model-monitoring",
  model_deployment: "https://help.aliyun.com/zh/model-studio/model-deployment-introduction",
  cloud_monitor:
    "https://help.aliyun.com/zh/cms/cloudmonitor-2-0/integrate-the-model-studio-metrics-and-logs-with-cloud-monitor",
} as const;

const localize = (text: string | { "en-US": string; "zh-CN": string }) =>
  typeof text === "string" ? text : text["zh-CN"];

function ok<T>(source: string, data: T): SourceResult<T> {
  return { source, status: "ok", data, attempts: 1, elapsedMs: 1 };
}

function unknown<T>(
  source: string,
  reason: "timeout" | "no_permission" | "not_run",
): SourceResult<T> {
  return { source, status: "unknown", reasonCode: reason, attempts: 0, elapsedMs: 0 };
}

const REQUEST: SummaryRequest = {
  startTime: Date.UTC(2026, 11, 9, 16, 0, 0),
  endTime: Date.UTC(2026, 11, 16, 16, 0, 0),
  timezone: "+08:00",
  timezoneOffsetMinutes: 480,
  depth: "standard",
  top: 5,
  sample: 3,
  concurrent: 4,
  filters: {},
};

function crossFixture(): CrossEvidence {
  return {
    alertRules: ok("S3.alertRules", [
      { ruleId: "r1", name: "rule", enabled: true, models: ["model-b"] },
    ]),
    alertHistories: unknown("S4.alertHistories", "not_run"),
    alertTemplates: unknown("S4.alertTemplates", "not_run"),
    logStatus: ok("S3.logStatus", {
      slrAuthorized: true,
      auditServiceOpen: true,
      inferenceServiceOpen: true,
      auditSwitch: true,
      inferenceSwitch: false,
    }),
    delivery: ok("S3.delivery", {
      cmsSlrAuthorized: true,
      serviceOpen: true,
      deliverySwitch: false,
    }),
    quotaPressure: ok("S3.quotaPressure", []),
    quotaHistory: unknown("S4.quotaHistory", "not_run"),
    catalog: unknown("S4.catalog", "not_run"),
  };
}

function evidenceFixture(overrides: Partial<SummaryEvidence> = {}): SummaryEvidence {
  const errors: ErrorCodeRow[] = [
    { httpStatusCode: "429", errorCode: null, callCount: 60, callPercent: 0.6 },
    {
      httpStatusCode: "429",
      errorCode: "Throttling.ResourceExhausted",
      callCount: 30,
      callPercent: 0.3,
    },
    { httpStatusCode: "429", errorCode: "limit_requests", callCount: 10, callPercent: 0.1 },
  ];
  return {
    overview: ok("S1.overview", {
      resourceCount: 2,
      callCount: 1000,
      callSuccessCount: 900,
      callFailedCount: 100,
      call4xxErrorCount: 100,
      call5xxErrorCount: 0,
    }),
    models: ok("S1.models", [
      { model: "model-a", callCount: 800, callFailedCount: 90, callFailedPercent: 0.1125 },
      { model: "model-b", callCount: 200, callFailedCount: 10, callFailedPercent: 0.05 },
    ]),
    globalErrors: ok("S1.errors", errors),
    trend: ok("S1.trend", [
      {
        metricName: "model_call_count",
        aggMethod: "sum",
        step: 86400,
        points: [{ timestamp: REQUEST.startTime, value: 1000 }],
      },
    ] satisfies MonitorSeries[]),
    drilled: ["model-a", "model-b"],
    perModel: {
      "model-a": {
        errors: ok("S2.errors:model-a", errors),
        daily: ok("S2.daily:model-a", [
          {
            metricName: "model_call_failed_count",
            points: [
              // Platform daily buckets are stamped with the interval END (midnight).
              { timestamp: Date.UTC(2026, 11, 10, 16, 0), value: 40 },
              { timestamp: Date.UTC(2026, 11, 11, 16, 0), value: 50 },
            ],
          },
        ] satisfies MonitorSeries[]),
        hourly429: ok("S2.hourly429:model-a", [
          {
            metricName: "model_call_429_count",
            points: [{ timestamp: Date.UTC(2026, 11, 11, 3, 0), value: 12 }],
          },
        ] satisfies MonitorSeries[]),
        audit: ok("S4.audit:model-a", [
          normalizeLogSample({
            modelRequestId: "req-1",
            model: "model-a",
            apikeyId: "key-1",
            httpStatusCode: 429,
            errorMessage: "Requests rate limit exceeded",
          }),
        ]),
        inference: ok("S4.inference:model-a", []),
        bodies: ok("S4.bodies:model-a", []),
      },
      "model-b": {
        errors: ok("S2.errors:model-b", [
          { httpStatusCode: "500", errorCode: "InternalError", callCount: 10, callPercent: 1 },
        ]),
        daily: unknown("S2.daily:model-b", "timeout"),
        hourly429: unknown("S2.hourly429:model-b", "timeout"),
        audit: unknown("S4.audit:model-b", "not_run"),
        inference: unknown("S4.inference:model-b", "not_run"),
        bodies: unknown("S4.bodies:model-b", "not_run"),
      },
    },
    cross: crossFixture(),
    workspacePinned: false,
    alertRulesTruncated: false,
    skipped: [],
    notRun: [],
    ...overrides,
  };
}

function build(evidence: SummaryEvidence, request: SummaryRequest = REQUEST) {
  return buildSummaryReport({
    request,
    evidence,
    docs: DOCS,
    localize,
    language: "zh-CN",
    timing: { elapsedMs: 1000 },
    calls: { planned: 10, executed: 10, retried: 0, failed: 0 },
    drilldownCommands: [],
    now: REQUEST.endTime,
  });
}

describe("monitor-summary normalize", () => {
  test("unwrapRows accepts bare arrays and result/list/data wrappers", () => {
    expect(unwrapRows([{ callCount: 1 }])).toHaveLength(1);
    expect(unwrapRows({ result: [{ callCount: 1 }] })).toHaveLength(1);
    expect(unwrapRows({ list: [{ callCount: 1 }] })).toHaveLength(1);
    expect(unwrapRows({ data: [{ callCount: 1 }] })).toHaveLength(1);
    expect(unwrapRows(null)).toEqual([]);
  });

  test("error codes normalize empty and 'null' spellings to null", () => {
    const rows = normalizeErrorCodeRows({
      list: [
        { httpStatusCode: 429, errorCode: "", callCount: 5 },
        { httpStatusCode: "429", errorCode: "null", callCount: 3 },
        { httpStatusCode: "400", errorCode: "InvalidParameter", callCount: 2 },
      ],
    });
    expect(rows[0]?.errorCode).toBeNull();
    expect(rows[1]?.errorCode).toBeNull();
    expect(rows[2]?.errorCode).toBe("InvalidParameter");
  });

  test("numeric http status codes from the live API are preserved", () => {
    const rows = normalizeErrorCodeRows({
      list: [
        {
          httpStatusCode: 429,
          errorCode: "Throttling.ServiceOverloaded",
          callCount: 10,
          callPercent: 1,
        },
      ],
    });
    expect(rows[0]?.httpStatusCode).toBe("429");
  });

  test("model rows keep the platform fraction口径", () => {
    const rows = normalizeModelRows({
      list: [{ model: "model-a", callCount: 10, callFailedCount: 1, callFailedPercent: 0.1 }],
    });
    expect(rows[0]?.callFailedPercent).toBe(0.1);
  });

  test("metric points merge label series and sort ascending", () => {
    const points = metricPoints(
      [
        {
          metricName: "model_call_count",
          points: [
            { timestamp: 200, value: 2 },
            { timestamp: 100, value: 1 },
          ],
        },
        {
          metricName: "model_call_count",
          labels: { apikey: "k" },
          points: [{ timestamp: 100, value: 4 }],
        },
        { metricName: "model_call_429_count", points: [{ timestamp: 100, value: 99 }] },
      ],
      "model_call_count",
    );
    expect(points).toEqual([
      { timestamp: 100, value: 5 },
      { timestamp: 200, value: 2 },
    ]);
  });

  test("daily buckets are interval-end stamped and belong to the day they cover", () => {
    // [12-10 00:00, 12-11 00:00) and [12-11 00:00, 12-12 00:00) Beijing time.
    const points = [
      { timestamp: Date.UTC(2026, 11, 10, 16, 0), value: 40 },
      { timestamp: Date.UTC(2026, 11, 11, 16, 0), value: 50 },
    ];
    expect(calendarDayTotals(points, 480)).toEqual([
      { day: "2026-12-10", count: 40 },
      { day: "2026-12-11", count: 50 },
    ]);
    expect(peakCalendarDay(points, 480)).toBe("2026-12-11");
    expect(peakCalendarDay([{ timestamp: 1, value: 0 }], 480)).toBeNull();
  });

  test("query-aligned rolling buckets fall back to the day they started in", () => {
    // `--days` grids align to the query time (13:56 Beijing), not to midnight.
    const points = [{ timestamp: Date.UTC(2026, 11, 16, 5, 56), value: 100 }];
    expect(calendarDayTotals(points, 480)).toEqual([{ day: "2026-12-15", count: 100 }]);
  });

  test("day boundaries round down/up in the requested offset", () => {
    const noon = Date.UTC(2026, 11, 16, 4, 0); // 12-16 12:00 Beijing
    expect(dayStartMs(noon, 480)).toBe(Date.UTC(2026, 11, 15, 16, 0));
    expect(ceilDayMs(noon, 480)).toBe(Date.UTC(2026, 11, 16, 16, 0));
    const midnight = Date.UTC(2026, 11, 16, 16, 0);
    expect(ceilDayMs(midnight, 480)).toBe(midnight);
  });

  test("day window is an explicit calendar-day range in the requested offset", () => {
    const window = dayWindowMs("2026-12-11", 480);
    expect(formatOffsetIso(window.startTime, 480)).toBe("2026-12-11T00:00:00+08:00");
    expect(formatOffsetIso(window.endTime, 480)).toBe("2026-12-12T00:00:00+08:00");
  });

  test("peak point ignores zero buckets", () => {
    expect(
      peakSeriesPoint([
        { timestamp: 1, value: 0 },
        { timestamp: 2, value: 3 },
      ]),
    ).toEqual({ timestamp: 2, value: 3 });
    expect(peakSeriesPoint([{ timestamp: 1, value: 0 }])).toBeNull();
  });

  test("audit samples read originLog metadata and mark content availability", () => {
    const sample = normalizeLogSample({
      originLog: {
        request_id: "req-9",
        status_code: "429",
        apikey_id: "key-9",
        client_ip: "1.2.3.4",
      },
    });
    expect(sample.requestId).toBe("req-9");
    expect(sample.httpStatus).toBe(429);
    expect(sample.apiKeyId).toBe("key-9");
    expect(sample.clientIp).toBe("1.2.3.4");
    expect(sample.contentAvailable).toBe(false);
    expect(normalizeLogSample({ request: "{}" }).contentAvailable).toBe(true);
  });

  test("alert rules normalize resourceIds into model coverage", () => {
    const rules = normalizeAlertRules({
      list: [{ ruleId: "r1", enabled: true, resourceIds: ["model-a", 3] }],
    });
    expect(rules[0]?.models).toEqual(["model-a"]);
  });
});

describe("monitor-summary classification", () => {
  const classify = (errors: ErrorCodeRow[], message = "", inCatalog: boolean | null = true) =>
    classifyModel({
      inCatalog,
      errors,
      // Samples must carry the same error code as the top row to be used as evidence.
      samples: message
        ? [
            {
              contentAvailable: false,
              errorCode: topError(errors)?.errorCode ?? undefined,
              errorMessage: message,
            },
          ]
        : [],
    });

  test("only the most frequent error code decides", () => {
    const rows: ErrorCodeRow[] = [
      { httpStatusCode: "400", errorCode: "InvalidParameter", callCount: 1 },
      { httpStatusCode: "429", errorCode: "limit_requests", callCount: 100 },
    ];
    expect(topError(rows)?.errorCode).toBe("limit_requests");
    expect(classify(rows).key).toBe("rate_overload");
  });

  test("priority table covers every cause key", () => {
    expect(classify([], "", false).key).toBe("model_not_found");
    expect(classify([{ httpStatusCode: "400", errorCode: "Arrearage", callCount: 5 }]).key).toBe(
      "arrearage",
    );
    expect(
      classify(
        [{ httpStatusCode: "400", errorCode: "InvalidParameter", callCount: 5 }],
        "The product is not activated",
      ).key,
    ).toBe("not_activated");
    expect(
      classify([{ httpStatusCode: "401", errorCode: "InvalidApiKey", callCount: 5 }]).key,
    ).toBe("permission");
    expect(
      classify([{ httpStatusCode: "400", errorCode: "ASR_RESPONSE_HAVE_NO_WORDS", callCount: 5 }])
        .key,
    ).toBe("audio_content");
    expect(
      classify([{ httpStatusCode: "400", errorCode: "UNSUPPORTED_FORMAT", callCount: 5 }]).key,
    ).toBe("format");
    expect(
      classify([{ httpStatusCode: "429", errorCode: "Throttling.ResourceExhausted", callCount: 5 }])
        .key,
    ).toBe("quota_exhausted");
    expect(
      classify([{ httpStatusCode: "429", errorCode: "Throttling.ServiceOverloaded", callCount: 5 }])
        .key,
    ).toBe("rate_overload");
    expect(
      classify([{ httpStatusCode: "500", errorCode: "InternalError", callCount: 5 }]).key,
    ).toBe("platform_error");
    expect(
      classify([{ httpStatusCode: "400", errorCode: "InvalidParameter", callCount: 5 }]).key,
    ).toBe("param_mismatch");
    expect(classify([{ httpStatusCode: "400", errorCode: null, callCount: 5 }]).key).toBe(
      "no_detail",
    );
  });

  test("URL errors are routed by raw message before the parameter branch", () => {
    const rows: ErrorCodeRow[] = [
      { httpStatusCode: "400", errorCode: "InvalidParameter", callCount: 5 },
    ];
    expect(classify(rows, "url error, please check url").key).toBe("url_endpoint");
    const fileResult = classify(rows, "The provided URL does not appear to be valid");
    expect(fileResult.key).toBe("url_file");
    expect(fileResult.urlFields).toEqual(["image_url", "video_url"]);
  });

  test("429 without a code splits by sub-code family", () => {
    const quotaDominant: ErrorCodeRow[] = [
      { httpStatusCode: "429", errorCode: null, callCount: 100 },
      { httpStatusCode: "429", errorCode: "Throttling.UserInputToken", callCount: 60 },
      { httpStatusCode: "429", errorCode: "limit_requests", callCount: 40 },
    ];
    const quota = classify(quotaDominant);
    expect(quota.key).toBe("quota_exhausted");
    expect(quota.detail).toBe("quota_family");

    const rateDominant: ErrorCodeRow[] = [
      { httpStatusCode: "429", errorCode: null, callCount: 100 },
      { httpStatusCode: "429", errorCode: "limit_requests", callCount: 90 },
      { httpStatusCode: "429", errorCode: "insufficient_quota", callCount: 10 },
    ];
    expect(classify(rateDominant).key).toBe("rate_overload");

    const noSignal: ErrorCodeRow[] = [{ httpStatusCode: "429", errorCode: null, callCount: 100 }];
    expect(classify(noSignal).key).toBe("throttling_unspecified");
  });

  test("severity and sporadic thresholds", () => {
    expect(severityLevel(0.05, 1)).toBe("alert");
    expect(severityLevel(0.001, 10000)).toBe("alert");
    expect(severityLevel(0.01, 1)).toBe("warning");
    expect(severityLevel(0.001, 100)).toBe("warning");
    expect(severityLevel(0.001, 99)).toBe("info");
    expect(isSporadic(0.009, 99)).toBe(true);
    expect(isSporadic(0.02, 1)).toBe(false);
    expect(isSporadic(0.001, 100)).toBe(false);
  });
});

describe("monitor-summary report", () => {
  test("assembles findings, recommendations and sorted todos", () => {
    const report = build(evidenceFixture());
    expect(report.schemaVersion).toBe(1);
    expect(report.command).toBe("monitor.summary");
    expect(report.language).toBe("zh-CN");
    expect(report.totals.failureRate).toBe(0.1);
    expect(report.models.map((finding) => finding.model)).toEqual(["model-a", "model-b"]);
    expect(report.models[0]?.cause.key).toBe("quota_exhausted");
    expect(report.models[0]?.level).toBe("alert");
    expect(report.models[0]?.peakDay).toBe("2026-12-11");
    expect(report.models[0]?.peakHour?.undersampled).toBe(true);
    expect(report.models[1]?.cause.key).toBe("platform_error");
    expect(report.recommendations[0]?.actionSteps).toHaveLength(6);
    expect(report.recommendations[0]?.links).toEqual([DOCS.rate_limit]);
    expect(report.todos.length).toBeLessThanOrEqual(SUMMARY_THRESHOLDS.todosMax);
    const order = report.todos.map((todo) => todo.priority);
    expect(order).toEqual([...order].sort());
    expect(report.analysis.validation).toEqual([]);
    expect(report.coverage.alertRules.uncoveredFailedModels).toEqual(["model-a"]);
    expect(report.coverage.deliverySwitch).toBe(false);
    expect(report.analysis.deepDiveMissing.join(" ")).toContain("限流余量");
    expect(report.coverage.sampling.rowsPerModel).toBe(0);
  });

  test("missing data stays unknown and is never zero-filled", () => {
    const evidence = evidenceFixture({
      overview: unknown("S1.overview", "no_permission"),
      trend: unknown("S1.trend", "timeout"),
    });
    const report = build(evidence);
    expect(report.totals.status).toBe("unknown");
    expect(report.totals.callCount).toBeUndefined();
    expect(report.totals.failureRate).toBeNull();
    expect(report.trend.points).toEqual([]);
    expect(report.headline).toContain("总量不可用");
    expect(report.analysis.fetchErrors).toEqual([]);
    expect(report.models[1]?.missing).toContain("timeout");
  });

  test("server failures are recorded verbatim in fetchErrors", () => {
    const evidence = evidenceFixture();
    evidence.cross.quotaPressure = {
      source: "S3.quotaPressure",
      status: "unknown",
      reasonCode: "fetch_error",
      error: { exitCode: 1, apiCode: "Throttling", requestId: "req-x", message: "server said no" },
      attempts: 1,
      elapsedMs: 2,
    };
    const report = build(evidence);
    expect(report.analysis.fetchErrors).toEqual([
      {
        source: "S3.quotaPressure",
        exitCode: 1,
        apiCode: "Throttling",
        requestId: "req-x",
        message: "server said no",
      },
    ]);
  });

  test("quick depth reports the evidence gap instead of pretending to drill", () => {
    const evidence = evidenceFixture({ drilled: ["model-a"], perModel: {} });
    const report = build(evidence, { ...REQUEST, depth: "quick" });
    expect(report.analysis.deepDiveMissing.join(" ")).toContain("quick");
    expect(report.models[0]?.status).toBe("unknown");
    expect(report.recommendations[0]?.diagnostics).toEqual([]);
  });

  test("diagnostics always carry contentAvailable", () => {
    const report = build(evidenceFixture());
    const diagnostics = report.recommendations[0]?.diagnostics ?? [];
    expect(diagnostics.length).toBeGreaterThan(0);
    for (const diagnostic of diagnostics) {
      expect(typeof diagnostic.contentAvailable).toBe("boolean");
    }
    expect(diagnostics[0]?.contentAvailable).toBe(false);
  });

  test("workspace pinning is surfaced in scope and coverage", () => {
    const report = build(evidenceFixture({ workspacePinned: true }), {
      ...REQUEST,
      workspaceId: "ws-x",
    });
    expect(report.scope.workspaceResolution).toBe("platform-pinned");
    expect(report.coverage.workspaceResolution).toBe("platform-pinned");
  });

  test("validate flags contract violations", () => {
    const report = build(evidenceFixture());
    const broken = structuredClone(report);
    broken.recommendations[0]!.actionSteps = ["only one"];
    broken.recommendations[0]!.links = ["https://example.invalid/not-whitelisted"];
    broken.todos = Array.from({ length: 9 }, (_, index) => ({
      priority: "P2" as const,
      title: `t${index}`,
      action: "a",
      owner: "business_dev" as const,
      ownerLabel: "业务研发",
      evidence: "e",
      links: [],
    }));
    const violations = validateSummaryReport(broken, DOCS);
    expect(violations.some((item) => item.includes("actionSteps"))).toBe(true);
    expect(violations.some((item) => item.includes("not whitelisted"))).toBe(true);
    expect(violations.some((item) => item.includes("exceeds"))).toBe(true);
  });
});
