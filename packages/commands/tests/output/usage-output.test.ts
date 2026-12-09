import { beforeEach, afterEach, expect, test, vi } from "vite-plus/test";
import {
  BailianError,
  buildSettings,
  ExitCode,
  MODEL_LIST_API,
  REGIONS,
  type AnyCommand,
  type LocalizedText,
} from "bailian-cli-core";
import { createOutputReporter } from "bailian-cli-runtime";
import * as commands from "bailian-cli-commands";
const now = new Date(2026, 0, 8).getTime();
const batch = { success: true, failureModels: [] };
const quota = {
  model: "qwen-test",
  quotaInitTotal: 1000,
  quotaTotal: 750,
  quotaValidityPeriod: 0,
  quotaStatus: "VALID",
};
const stat = { modelCount: 1, callSuccessCount: 3, usages: [] };
const seat = {
  SeatId: "seat-test",
  SpecType: "pro",
  Status: "NORMAL",
  AssignedStatus: "ASSIGNED",
  AccountId: "account-test",
};
const seatsResponse = { Success: true, Data: { Items: [seat], Total: 9, PageNo: 2, PageSize: 3 } };
const keyResponse = {
  Success: true,
  Data: {
    ApiKeyId: "key-test",
    MaskedApiKey: "placeholder-***",
    PlainApiKey: "placeholder-one-time-key",
    Description: "Test key",
  },
};
const memberResponse = {
  Success: true,
  RequestId: "request-test",
  Data: { AccountId: "account-test", SeatAssigned: true },
};
const assignmentResponse = { Success: true, Code: "OK", Message: "Assigned" };
interface Scenario {
  name: string;
  command: AnyCommand;
  flags: Record<string, unknown>;
  want: unknown;
  text: string;
  response?: unknown;
}
const cases: Scenario[] = [
  {
    name: "usage free",
    command: commands.usageFree,
    flags: { model: "qwen-test" },
    want: [
      {
        model: "qwen-test",
        type: "Text",
        remaining: 750,
        total: 1000,
        usagePercent: 25,
        remainingPercent: 75,
        expires: null,
        autoStop: true,
      },
    ],
    text: "qwen-test",
  },
  {
    name: "usage freetier",
    command: commands.usageFreetier,
    flags: { model: "qwen-test" },
    want: [batch],
    text: 'Enabled auto-stop for "qwen-test".',
  },
  {
    name: "usage stats",
    command: commands.usageStats,
    flags: { start: "2026-09-01", end: "2026-09-07", granularity: "day" },
    want: {
      period: { start: "2026-09-01", end: "2026-09-07" },
      requestedPeriod: { start: "2026-09-01", end: "2026-09-07" },
      adjusted: false,
      successfulCalls: "3",
      modelsCalled: null,
      metrics: [
        {
          metricCode: "MODEL_USAGE_CALL_COUNT",
          metricName: "Successful Calls",
          value: "3",
          unit: "times",
          groups: [],
        },
      ],
    },
    text: "Successful Calls",
  },
  {
    name: "usage summary",
    command: commands.usageSummary,
    flags: { start: "2026-09-01", end: "2026-09-07", granularity: "day" },
    want: {
      period: { start: "2026-09-01", end: "2026-09-07" },
      requestedPeriod: { start: "2026-09-01", end: "2026-09-07" },
      adjusted: false,
      freeTier: {
        total: 1,
        shown: 1,
        items: [
          {
            model: "qwen-test",
            type: "Text",
            remaining: 750,
            total: 1000,
            remainingPercent: 75,
            autoStop: true,
          },
        ],
      },
      usage: {
        successfulCalls: "3",
        metrics: [
          {
            metricCode: "MODEL_USAGE_CALL_COUNT",
            metricName: "Successful Calls",
            value: "3",
            unit: "times",
            groups: [],
          },
        ],
      },
    },
    text: "Model Usage Overview",
  },
  {
    name: "usage token-plan",
    command: commands.usageTokenPlan,
    flags: {},
    want: { per1MonthPercentage: 0.25, per1MonthResetTime: now + 3600000, hasQuotaData: true },
    text: "25% used",
  },
  {
    name: "usage token-plan multiple windows",
    command: commands.usageTokenPlan,
    flags: {},
    response: {
      per1WeekPercentage: 0.13,
      per1WeekResetTime: now + 7200000,
      per5HourPercentage: 0.43,
    },
    want: {
      per5HourPercentage: 0.43,
      per1WeekPercentage: 0.13,
      per1WeekResetTime: now + 7200000,
      hasQuotaData: true,
    },
    text: "5-hour quota",
  },
  {
    name: "usage token-plan missing quota data",
    command: commands.usageTokenPlan,
    flags: {},
    response: {},
    want: { hasQuotaData: false },
    text: "The monthly limit may be unlimited",
  },
  {
    name: "usage token-plan zero usage",
    command: commands.usageTokenPlan,
    flags: {},
    response: { per5HourPercentage: 0 },
    want: { per5HourPercentage: 0, hasQuotaData: true },
    text: "0% used",
  },
  {
    name: "usage token-plan reset without usage",
    command: commands.usageTokenPlan,
    flags: {},
    response: { per1DayResetTime: now + 3600000 },
    want: { per1DayResetTime: now + 3600000, hasQuotaData: false },
    text: "The 1-day limit may be unlimited",
  },
  {
    name: "usage coding-plan",
    command: commands.usageCodingPlan,
    flags: {},
    want: {
      instanceType: "pro",
      per5Hour: { usedQuota: 25, totalQuota: 100, percentage: 0.25 },
      perWeek: {},
      perBillMonth: {},
    },
    text: "Coding Plan Usage (pro)",
  },
  {
    name: "token-plan list-seats",
    command: commands.tokenPlanListSeats,
    flags: { pageNo: 2, pageSize: 3, status: ["NORMAL"], queryAssigned: "true" },
    response: seatsResponse,
    want: seatsResponse,
    text: "Total: 9 | Page: 2 | PageSize: 3",
  },
  {
    name: "token-plan create-key",
    command: commands.tokenPlanCreateKey,
    flags: { accountId: "account-test", workspaceId: "ws-test", description: "Test key" },
    response: keyResponse,
    want: keyResponse,
    text: "PlainApiKey (shown once): placeholder-one-time-key",
  },
  {
    name: "token-plan assign-seats",
    command: commands.tokenPlanAssignSeats,
    flags: { workspaceId: "ws-test", seatType: "pro", accountId: ["one", "two"] },
    response: assignmentResponse,
    want: assignmentResponse,
    text: "Seats assigned successfully.",
  },
  {
    name: "token-plan add-member",
    command: commands.tokenPlanAddMember,
    flags: { accountName: "Demo", orgId: "org-test", specType: "pro" },
    response: memberResponse,
    want: memberResponse,
    text: "account-test",
  },
  {
    name: "token-plan harness-quota",
    command: commands.tokenPlanHarnessQuota,
    flags: { type: "official_tool" },
    want: {
      generatedAt: now,
      items: [
        {
          planCode: "code-test",
          title: "Test harness",
          type: "official_tool",
          status: "issuing",
          quotaUnit: "requests",
        },
      ],
    },
    text: "Quota is being issued",
  },
];
let calls: Array<{ api: string; data: Record<string, unknown> }> = [];
let openCalls: Record<string, unknown>[] = [];
let failure = false;
let alreadyOff = false;
let emptyModelList = false;
let modelList: unknown[] | undefined;
let batchResult: unknown = batch;
let batchHandler: ((api: string, data: Record<string, unknown>) => unknown) | undefined;
const modelUsageOverviewResponse = {
  success: true,
  data: {
    metrics: [
      {
        metricCode: "MODEL_USAGE_CALL_COUNT",
        metricName: "Successful Calls",
        value: "3",
        unit: "times",
        groups: [],
      },
    ],
  },
};
let overviewResult: unknown = modelUsageOverviewResponse;
let modelRows: unknown[] = [
  { model: "qwen-test", callSuccessCount: 3, usage: { input_tokens: 2 } },
];
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  calls = [];
  openCalls = [];
  failure = false;
  alreadyOff = false;
  emptyModelList = false;
  modelList = undefined;
  batchResult = batch;
  batchHandler = undefined;
  overviewResult = modelUsageOverviewResponse;
  modelRows = [{ model: "qwen-test", callSuccessCount: 3, usage: { input_tokens: 2 } }];
});
async function invoke(
  scenario: Scenario,
  display: { format: "text" | "json"; quiet?: boolean; verbose?: boolean; dryRun?: boolean },
) {
  let stdout = "",
    stderr = "",
    strayOut = "",
    strayErr = "";
  const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    strayOut += String(chunk);
    return true;
  });
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    strayErr += String(chunk);
    return true;
  });
  const settings = buildSettings({
    flags: {
      output: display.format,
      quiet: display.quiet,
      verbose: display.verbose,
      dryRun: display.dryRun,
    },
    env: {},
    file: { workspace_id: "ws-test" },
    configPath: "/tmp/usage-output/config.json",
  });
  const localize = (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]);
  const reporter = createOutputReporter({
    settings,
    localize,
    stdout: {
      write(chunk) {
        stdout += chunk;
      },
    },
    stderr: {
      write(chunk) {
        stderr += chunk;
      },
    },
  });
  const client = {
    baseUrl: REGIONS.cn,
    resolveOpenApiHost: (host: string) => host,
    console: async (api: string, data: Record<string, unknown>) => {
      calls.push({ api, data: structuredClone(data) });
      if (failure) {
        // usage summary probes console free-tier first; AUTH lets it fall through to OpenAPI.
        if (scenario.name === "usage summary") {
          throw new BailianError("Original console failure", ExitCode.AUTH);
        }
        throw new BailianError("Original console failure", ExitCode.GENERAL);
      }
      if (api === MODEL_LIST_API)
        return emptyModelList
          ? { list: [], total: 0 }
          : modelList
            ? { list: modelList, total: modelList.length }
            : { list: [{ model: "qwen-test", capabilities: ["TG"] }], total: 1 };
      if (api.includes("queryFreeTierQuota"))
        return {
          data: {
            data: {
              freeTierQuotas: emptyModelList ? [] : [{ ...quota, freeTierOnly: !alreadyOff }],
            },
          },
        };
      if (api.includes("queryFreeTierOnlyStatus"))
        return {
          data: {
            data: { freeTierOnlyStatuses: [{ model: "qwen-test", freeTierOnly: !alreadyOff }] },
          },
        };
      if (
        api.includes("batchActivateFreeTierOnly") ||
        api.includes("batchDeactivateFreeTierOnly")
      ) {
        if (batchHandler) return batchHandler(api, data);
        return structuredClone(batchResult);
      }
      if (api.includes("getModelUsageStatistic")) return structuredClone(overviewResult);
      if (api.includes("listModelUsageStatisticData"))
        return { list: structuredClone(modelRows), totalCount: modelRows.length };
      if (api.endsWith("/usage"))
        return scenario.response === undefined
          ? { per1MonthPercentage: 0.25, per1MonthResetTime: now + 3600000 }
          : structuredClone(scenario.response);
      if (api.includes("queryCodingPlanInstanceInfoV2"))
        return {
          codingPlanInstanceInfos: [
            {
              status: "VALID",
              instanceType: "pro",
              codingPlanQuotaInfo: { per5HourUsedQuota: 25, per5HourTotalQuota: 100 },
            },
          ],
        };
      if (api.endsWith("token-plan.detail"))
        return {
          items: [
            {
              type: "official_tool",
              hasResourcePack: true,
              planCodes: ["code-test"],
              title: "Test harness",
              quotaUnit: "requests",
            },
          ],
        };
      if (api.includes("queryTokenPlanEquityInfo")) return { tokenPlanEquityInfos: [] };
      throw new Error(`Unexpected API: ${api}`);
    },
    openApiQueryJson: async (options: Record<string, unknown>) => {
      openCalls.push(structuredClone(options));
      if (failure) throw new BailianError("Original OpenAPI failure", ExitCode.GENERAL);
      return structuredClone(scenario.response);
    },
    openApiJson: async (options: Record<string, unknown>) => {
      openCalls.push(structuredClone(options));
      if (failure) throw new BailianError("Original OpenAPI failure", ExitCode.GENERAL);
      const path = typeof options.path === "string" ? options.path : "";
      if (
        options.action === "GetModelUsageOverview" ||
        path.includes("GetModelUsageOverview") ||
        path.includes("/modelstudio/model-usage/overview")
      ) {
        return structuredClone(overviewResult);
      }
      if (
        options.action === "ListModelUsageSummary" ||
        path.includes("ListModelUsageSummary") ||
        path.includes("/modelstudio/model-usage/summary")
      ) {
        return {
          success: true,
          data: {
            list: structuredClone(modelRows),
            totalCount: modelRows.length,
          },
        };
      }
      if (scenario.response !== undefined) return structuredClone(scenario.response);
      return structuredClone(modelUsageOverviewResponse);
    },
  };
  let exitCode = 0;
  try {
    try {
      await scenario.command.run({
        settings,
        flags: scenario.flags,
        client,
        localize,
        output: reporter.output,
        identity: { binName: "bl", version: "test", clientName: "test", npmPackage: "test" },
      } as never);
    } catch (error) {
      exitCode = reporter.error(error);
    }
    return { stdout, stderr, strayOut, strayErr, exitCode };
  } finally {
    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  }
}
const matrix = cases.flatMap((scenario) =>
  (["text", "json"] as const).flatMap((format) =>
    [false, true].flatMap((quiet) =>
      [false, true].map((verbose) => ({ scenario, name: scenario.name, format, quiet, verbose })),
    ),
  ),
);
test.each(matrix)(
  "$name complete result channel: $format q=$quiet v=$verbose",
  async ({ scenario, ...display }) => {
    const result = await invoke(scenario, display);
    expect(result.exitCode, result.stderr + result.strayErr).toBe(0);
    expect(result.strayOut).toBe("");
    expect(result.strayErr).toBe("");
    if (display.format === "json") expect(JSON.parse(result.stdout)).toEqual(scenario.want);
    else expect(result.stdout).toContain(scenario.text);
    expect(result.stderr).not.toContain("placeholder-one-time-key");
    expect(calls.length + openCalls.length).toBeGreaterThan(0);
  },
);
test.each(cases)("$name dry-run is one JSON result without API calls", async (scenario) => {
  const result = await invoke(scenario, { format: "json", quiet: true, dryRun: true });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.strayOut).toBe("");
  expect(result.strayErr).toBe("");
  expect(JSON.parse(result.stdout)).toBeTypeOf("object");
  expect(calls).toEqual([]);
  expect(openCalls).toEqual([]);
});

test.each(["text", "json"] as const)(
  "auto-stop --all dry-run marks unresolved full scope in %s",
  async (format) => {
    const result = await invoke(
      { ...cases[1]!, flags: { all: true } },
      { format, quiet: true, dryRun: true },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.strayOut + result.strayErr).toBe("");
    expect(calls).toEqual([]);
    const preview = {
      api: "zeldaEasy.bailian-commerce.freeTrial.batchActivateFreeTierOnly",
      scope: "all",
      models_resolved: false,
      data: { BatchActivateFreeTierOnlyRequest: { models: [] } },
    };
    if (format === "json") expect(JSON.parse(result.stdout)).toMatchObject(preview);
    else {
      expect(result.stdout).toContain("scope: all");
      expect(result.stdout).toContain("models_resolved: false");
    }
  },
);

test.each(["text", "json"] as const)(
  "usage free dry-run without --model marks unresolved full scope in %s",
  async (format) => {
    const result = await invoke({ ...cases[0]!, flags: {} }, { format, quiet: true, dryRun: true });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.strayOut + result.strayErr).toBe("");
    expect(calls).toEqual([]);
    const preview = {
      api: "zeldaEasy.bailian-commerce.freeTrial.queryFreeTierQuotaAsyn",
      scope: "all",
      models_resolved: false,
      data: {
        queryFreeTierQuotaRequest: {
          modelTypes: ["Text", "Vision", "Multimodal", "Audio", "Embedding"],
          needFreeTierOnlyStatus: true,
          returnUnissuedModels: false,
        },
      },
    };
    if (format === "json") expect(JSON.parse(result.stdout)).toMatchObject(preview);
    else {
      expect(result.stdout).toContain("scope: all");
      expect(result.stdout).toContain("models_resolved: false");
    }
  },
);
test.each(cases)("$name failure is one structured error", async (scenario) => {
  failure = true;
  const result = await invoke(scenario, { format: "json", quiet: true });
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.strayOut).toBe("");
  expect(result.strayErr).toBe("");
  expect(JSON.parse(result.stderr).error.message).toContain(
    scenario.command.auth === "openapi" ? "Original OpenAPI" : "Original console",
  );
});
test.each([false, true])(
  "auto-stop off quiet=%s returns processed responses and no unstructured stderr",
  async (quiet) => {
    const base = cases[1]!;
    const result = await invoke(
      { ...base, flags: { model: "qwen-test", off: true } },
      { format: "json", quiet },
    );
    expect(result.exitCode).toBe(0);
    expect(result.strayOut).toBe("");
    expect(result.strayErr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({
      processed: [{ model: "qwen-test", result: batch }],
      skipped: [],
    });
    expect(result.stderr).toBe("");
  },
);
test("auto-stop already-off skip is retained in the JSON report", async () => {
  alreadyOff = true;
  const base = cases[1]!;
  const result = await invoke(
    { ...base, flags: { model: "qwen-test", off: true } },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(0);
  expect(result.strayOut).toBe("");
  expect(result.strayErr).toBe("");
  expect(JSON.parse(result.stdout)).toEqual({ processed: [], skipped: ["qwen-test"] });
  expect(calls.some((call) => call.api.includes("batchDeactivate"))).toBe(false);
});
test("auto-stop enable failure retains raw result, warning, and non-zero exit", async () => {
  batchResult = { failureModels: [{ failureModelId: "qwen-test", errorCode: "Rejected" }] };
  const result = await invoke(cases[1]!, { format: "json", quiet: true });
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  expect(JSON.parse(result.stdout)).toEqual([batchResult]);
  expect(result.strayOut).toBe("");
  expect(result.strayErr).toBe("");
  const stderrLines = result.stderr.trim().split("\n");
  expect(JSON.parse(stderrLines[0]!).warning).toMatchObject({
    code: "FREETIER_OPERATION_FAILED",
    details: { model: "qwen-test", error_code: "Rejected" },
  });
  expect(JSON.parse(stderrLines[1]!).error.message).toContain(
    "Failed to enable auto-stop for 1 model(s): qwen-test",
  );
});

test.each(["text", "json"] as const)(
  "auto-stop --off failure omits Disabled success copy and exits non-zero in %s",
  async (format) => {
    batchResult = { failureModels: [{ failureModelId: "qwen-test", errorCode: "Rejected" }] };
    const result = await invoke(
      { ...cases[1]!, flags: { model: "qwen-test", off: true } },
      { format, quiet: true },
    );
    expect(result.exitCode).toBe(ExitCode.GENERAL);
    expect(result.strayOut + result.strayErr).toBe("");
    expect(result.stdout).not.toContain("Disabled auto-stop");
    expect(result.stderr).toContain("Failed to disable auto-stop for");
    expect(result.stderr).toContain("qwen-test");
    expect(result.stderr).toContain("Failed to disable auto-stop for 1 model(s): qwen-test");
    if (format === "json") {
      expect(JSON.parse(result.stdout)).toEqual({
        processed: [{ model: "qwen-test", result: batchResult }],
        skipped: [],
      });
      expect(result.stderr).toContain("FREETIER_OPERATION_FAILED");
    } else {
      expect(result.stdout).toBe("");
    }
  },
);
test("OpenAPI parameters and one-time key disclosure stay unchanged", async () => {
  const scenario = cases.find((item) => item.name === "token-plan create-key")!;
  const result = await invoke(scenario, { format: "json", quiet: true });
  expect(JSON.parse(result.stdout).Data.PlainApiKey).toBe("placeholder-one-time-key");
  expect(openCalls[0]).toMatchObject({
    action: "CreateTokenPlanKey",
    method: "POST",
    version: "2026-02-10",
    queryParams: { AccountId: "account-test", WorkspaceId: "ws-test", Description: "Test key" },
  });
  expect(result.stderr).not.toContain("placeholder-one-time-key");
});

test.each(["text", "json"] as const)(
  "per-model stats keep OpenAPI filter params and result in %s",
  async (format) => {
    modelRows = [
      {
        dimensions: [{ code: "MODEL_NAME", value: "qwen-test" }],
        attributes: [{ code: "MODEL_CATEGORY", value: "Text", name: "Text" }],
        metrics: [
          { metricCode: "MODEL_USAGE_CALL_COUNT", value: "3" },
          { metricCode: "TOKEN", value: "8" },
        ],
      },
    ];
    const result = await invoke(
      {
        ...cases[2]!,
        flags: {
          model: " qwen-test, qwen-other,qwen-test ",
          start: "2026-09-01",
          end: "2026-09-07",
          type: "Text",
        },
      },
      { format, quiet: true },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.strayOut + result.strayErr).toBe("");
    expect(openCalls[0]).toMatchObject({
      action: "ListModelUsageSummary",
      method: "GET",
      path: "/modelstudio/model-usage/summary",
    });
    const queryParams = openCalls[0]?.queryParams as Record<string, string>;
    expect(JSON.parse(queryParams.filter)).toMatchObject({
      dimensions: expect.arrayContaining([
        expect.objectContaining({
          code: "MODEL_NAME",
          values: ["qwen-test", "qwen-other"],
        }),
        expect.objectContaining({
          code: "MODEL_CATEGORY",
          values: ["Text"],
        }),
      ]),
    });
    if (format === "json")
      expect(JSON.parse(result.stdout)).toMatchObject({
        period: { start: "2026-09-01", end: "2026-09-07" },
        totalCount: 1,
        items: [
          {
            model: "qwen-test",
            modelCategory: "Text",
            metrics: [
              { metricCode: "MODEL_USAGE_CALL_COUNT", value: "3" },
              { metricCode: "TOKEN", value: "8" },
            ],
          },
        ],
      });
    else {
      expect(result.stdout).toContain("qwen-test");
      expect(result.stdout).toContain("Total: 1");
    }
  },
);
test.each(["text", "json"] as const)(
  "empty stats views remain successful in %s",
  async (format) => {
    overviewResult = { success: true, data: { metrics: [] } };
    const overview = await invoke(cases[2]!, { format, quiet: true });
    expect(overview.exitCode, overview.stderr).toBe(0);
    expect(overview.strayOut + overview.strayErr).toBe("");
    if (format === "json")
      expect(JSON.parse(overview.stdout)).toEqual({
        period: { start: "2026-09-01", end: "2026-09-07" },
        requestedPeriod: { start: "2026-09-01", end: "2026-09-07" },
        adjusted: false,
        successfulCalls: null,
        modelsCalled: null,
        metrics: [],
      });
    else {
      expect(overview.stdout).toContain("Time Range: 2026-09-01 ~ 2026-09-07");
      expect(overview.stdout).toContain("No usage data found.");
    }
    modelRows = [];
    const model = await invoke(
      { ...cases[2]!, flags: { model: "qwen-test", start: "2026-09-01", end: "2026-09-07" } },
      { format, quiet: true },
    );
    expect(model.exitCode, model.stderr).toBe(0);
    expect(model.strayOut + model.strayErr).toBe("");
    if (format === "json") expect(JSON.parse(model.stdout).items).toEqual([]);
    else expect(model.stdout).toContain("No usage data found.");
  },
);
test.each(["text", "json"] as const)(
  "mixed off operations preserve skips, deduplication and raw results in %s",
  async (format) => {
    alreadyOff = true;
    const result = await invoke(
      { ...cases[1]!, flags: { off: true, model: "qwen-test,qwen-other,qwen-test" } },
      { format, quiet: true },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.strayOut + result.strayErr + result.stderr).toBe("");
    expect(calls.map((call) => call.api)).toHaveLength(2);
    expect(calls[1]!.data).toEqual({
      BatchDeactivateFreeTierOnlyRequest: { models: ["qwen-other"] },
    });
    if (format === "json")
      expect(JSON.parse(result.stdout)).toEqual({
        processed: [{ model: "qwen-other", result: batch }],
        skipped: ["qwen-test"],
      });
    else expect(result.stdout).toBe('Disabled auto-stop for "qwen-other".\n');
  },
);
test.each(["text", "json"] as const)(
  "timeout warnings keep the result then exit TIMEOUT in %s",
  async (format) => {
    batchResult = { taskId: "task-test" };
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const pending = invoke(cases[1]!, { format, quiet: true });
      await vi.runAllTimersAsync();
      const result = await pending;
      expect(result.exitCode).toBe(ExitCode.TIMEOUT);
      expect(result.strayOut + result.strayErr).toBe("");
      expect(calls).toHaveLength(20);
      expect(calls[1]!.data).toEqual({ BatchActivateFreeTierOnlyRequest: { taskId: "task-test" } });
      expect(result.stderr).toContain(
        "Timed out waiting to confirm enable auto-stop for 1 model(s): qwen-test",
      );
      if (format === "json") {
        expect(JSON.parse(result.stdout)).toEqual([null]);
        expect(result.stderr).toContain("FREETIER_OPERATION_TIMEOUT");
      } else {
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain('Operation timed out for "qwen-test".');
      }
    } finally {
      vi.useRealTimers();
    }
  },
);

test.each(["text", "json"] as const)(
  "auto-stop --off timeout omits Disabled success copy and exits TIMEOUT in %s",
  async (format) => {
    batchResult = { taskId: "task-test" };
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const pending = invoke(
        { ...cases[1]!, flags: { model: "qwen-test", off: true } },
        { format, quiet: true },
      );
      await vi.runAllTimersAsync();
      const result = await pending;
      expect(result.exitCode).toBe(ExitCode.TIMEOUT);
      expect(result.stdout).not.toContain("Disabled auto-stop");
      expect(result.stderr).toContain("Operation timed out for");
      expect(result.stderr).toContain("qwen-test");
      expect(result.stderr).toContain(
        "Timed out waiting to confirm disable auto-stop for 1 model(s): qwen-test",
      );
      if (format === "json") {
        expect(JSON.parse(result.stdout)).toEqual({
          processed: [{ model: "qwen-test", result: null }],
          skipped: [],
        });
        expect(result.stderr).toContain("FREETIER_OPERATION_TIMEOUT");
      } else {
        expect(result.stdout).toBe("");
      }
    } finally {
      vi.useRealTimers();
    }
  },
);

test("auto-stop fail-fast stops after the first model failure", async () => {
  batchResult = { failureModels: [{ failureModelId: "qwen-a", errorCode: "Rejected" }] };
  const result = await invoke(
    { ...cases[1]!, flags: { model: "qwen-a,qwen-b,qwen-c", off: true } },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  expect(calls.filter((call) => call.api.includes("batchDeactivate"))).toHaveLength(1);
  expect(calls.find((call) => call.api.includes("batchDeactivate"))!.data).toEqual({
    BatchDeactivateFreeTierOnlyRequest: { models: ["qwen-a"] },
  });
  expect(JSON.parse(result.stdout)).toEqual({
    processed: [{ model: "qwen-a", result: batchResult }],
    skipped: [],
  });
  expect(result.stderr).toContain("Failed to disable auto-stop for 1 model(s): qwen-a");
});

test("auto-stop empty success list is not treated as success", async () => {
  batchResult = { successCount: 0, successModels: [], failureModels: [] };
  const result = await invoke(
    { ...cases[1]!, flags: { model: "qwen-test", off: true } },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  expect(result.stdout).not.toContain("Disabled auto-stop");
  expect(JSON.parse(result.stdout)).toEqual({
    processed: [{ model: "qwen-test", result: batchResult }],
    skipped: [],
  });
  expect(result.stderr).toContain("FREETIER_OPERATION_FAILED");
  expect(result.stderr).toContain("was not confirmed by the server");
  expect(result.stderr).toContain("Failed to disable auto-stop for 1 model(s): qwen-test");
});

test("auto-stop network error keeps prior confirmed progress", async () => {
  let mutateCalls = 0;
  batchHandler = () => {
    mutateCalls += 1;
    if (mutateCalls === 1) {
      return {
        success: true,
        successCount: 1,
        successModels: ["qwen-test"],
        failureModels: [],
      };
    }
    throw new BailianError("Upstream network failure", ExitCode.NETWORK);
  };
  const result = await invoke(
    { ...cases[1]!, flags: { model: "qwen-test,qwen-other" } },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(ExitCode.NETWORK);
  expect(mutateCalls).toBe(2);
  expect(JSON.parse(result.stdout)).toEqual([
    {
      success: true,
      successCount: 1,
      successModels: ["qwen-test"],
      failureModels: [],
    },
  ]);
  expect(result.stderr).toContain("Upstream network failure");
  expect(result.stderr).toContain("FREETIER_PARTIAL_PROGRESS");
  expect(result.stderr).toContain("Confirmed enable auto-stop for 1 model(s): qwen-test");
  expect(result.stderr).toContain("qwen-other");
  expect(result.stderr).toContain("outcome is unconfirmed");
  expect(result.stderr).toContain("Later models were not executed");
});

test.each([
  { off: false, want: [] },
  { off: true, want: { processed: [], skipped: [] } },
] as const)(
  "auto-stop --all with zero models still emits empty JSON (off=$off)",
  async ({ off, want }) => {
    emptyModelList = true;
    const result = await invoke(
      { ...cases[1]!, flags: { all: true, ...(off ? { off: true } : {}) } },
      { format: "json", quiet: true },
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(want);
    expect(calls.some((call) => call.api.includes("batchActivate"))).toBe(false);
    expect(calls.some((call) => call.api.includes("batchDeactivate"))).toBe(false);
  },
);

test("auto-stop --all enables only models with a valid free quota", async () => {
  modelList = [
    { model: "qwen-paid", capabilities: ["TG"] },
    { model: "qwen-test", capabilities: ["TG"] },
  ];
  const result = await invoke(
    { ...cases[1]!, flags: { all: true } },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  const activated = calls
    .filter((call) => call.api.includes("batchActivate"))
    .map((call) => call.data);
  expect(activated).toEqual([{ BatchActivateFreeTierOnlyRequest: { models: ["qwen-test"] } }]);
});

test("auto-stop transport error preserves cause.code and verbose ERROR_STACK", async () => {
  let mutateCalls = 0;
  batchHandler = () => {
    mutateCalls += 1;
    if (mutateCalls === 1) {
      return {
        success: true,
        successCount: 1,
        successModels: ["qwen-test"],
        failureModels: [],
      };
    }
    const cause = Object.assign(new Error("getaddrinfo ENOTFOUND example.invalid"), {
      code: "ENOTFOUND",
    });
    throw new TypeError("fetch failed", { cause });
  };
  const result = await invoke(
    { ...cases[1]!, flags: { model: "qwen-test,qwen-other" } },
    { format: "json", quiet: true, verbose: true },
  );
  expect(result.exitCode).toBe(ExitCode.NETWORK);
  expect(JSON.parse(result.stdout)).toHaveLength(1);
  const stderrLines = result.stderr
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(
    stderrLines.some(
      (line) => line.debug && (line.debug as { code?: string }).code === "ERROR_STACK",
    ),
  ).toBe(true);
  const errorLine = stderrLines.find((line) => line.error) as {
    error: { cause?: { code?: string; message?: string } };
  };
  expect(errorLine.error.cause?.code).toBe("ENOTFOUND");
  expect(result.stderr).toContain("FREETIER_PARTIAL_PROGRESS");
});
