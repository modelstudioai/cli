import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { createOutputReporter, displayWidth } from "bailian-cli-runtime";
import { renderTrendText } from "../../src/commands/shared/usage-billing-trend.ts";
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
    PlainApiKey: "sk-sp-placeholder-one-time-key",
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
  pageResponse?: (token?: string) => unknown;
  effectiveHost?: string;
  catalogRead?: (name: string) => Promise<unknown>;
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
    name: "usage overview",
    command: commands.usageOverview,
    flags: { start: "2026-09-01", end: "2026-09-07", granularity: "day" },
    want: {
      period: { start: "2026-09-01", end: "2026-09-07" },
      requestedPeriod: { start: "2026-09-01", end: "2026-09-07" },
      adjusted: false,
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
      promoTotalCredits: 100,
      promoUsedCredits: 25,
    },
    want: {
      per5HourPercentage: 0.43,
      per1WeekPercentage: 0.13,
      per1WeekResetTime: now + 7200000,
      hasQuotaData: true,
      promoStatus: "reported",
      promoTotalCredits: 100,
      promoUsedCredits: 25,
      promoRemainingCredits: 75,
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
    want: { keyId: "key-test", delivered: true },
    text: "key-test",
  },
  {
    name: "token-plan assign-seats",
    command: commands.tokenPlanAssignSeats,
    flags: { workspaceId: "ws-test", seatType: "pro", accountId: ["one", "two"] },
    response: assignmentResponse,
    want: { verified: ["one", "two"], unresolved: [] },
    text: "BatchAssignSeats",
  },
  {
    name: "token-plan add-member",
    command: commands.tokenPlanAddMember,
    flags: { accountName: "Demo", orgId: "org-test", specType: "pro" },
    response: memberResponse,
    want: { accountId: "account-test", seatAssigned: true },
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
let quotaRead: ((api: string, models: string[]) => unknown) | undefined;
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
  quotaRead = undefined;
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
  const privateDir =
    scenario.command === commands.tokenPlanCreateKey
      ? mkdtempSync(join(tmpdir(), "tp-output-"))
      : undefined;
  const secretFile = privateDir ? join(privateDir, "key") : undefined;
  const client = {
    baseUrl: REGIONS.cn,
    resolveOpenApiHost: (host: string) => scenario.effectiveHost ?? host,
    console: async (api: string, data: Record<string, unknown>) => {
      calls.push({ api, data: structuredClone(data) });
      if (failure) {
        throw new BailianError("Original console failure", ExitCode.GENERAL);
      }
      if (api === MODEL_LIST_API && scenario.catalogRead)
        return scenario.catalogRead((data.input as { name: string }).name);
      if (api === MODEL_LIST_API)
        return emptyModelList
          ? { list: [], total: 0 }
          : modelList
            ? { list: modelList, total: modelList.length }
            : { list: [{ model: "qwen-test", capabilities: ["TG"] }], total: 1 };
      if (api.endsWith(".queryFreeTierQuotaAsynV2")) {
        const request = data.queryFreeTierQuotaRequestV2 as { models?: string[] };
        if (quotaRead && request.models) return quotaRead(api, request.models);
        if (scenario.response !== undefined) return structuredClone(scenario.response);
        const models = emptyModelList
          ? []
          : (request.models ?? ["qwen-test"]).filter((model) => model !== "qwen-paid");
        return {
          data: {
            data: {
              freeTierQuotas: models.map((model) => ({
                ...quota,
                model,
                modelTypes: ["Text"],
                freeTierOnly: model !== "qwen-test" || !alreadyOff,
              })),
            },
          },
        };
      }
      if (
        api.includes("batchActivateFreeTierOnly") ||
        api.includes("batchDeactivateFreeTierOnly")
      ) {
        if (batchHandler) return batchHandler(api, data);
        return structuredClone(batchResult);
      }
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
      if (api.endsWith("/subscription")) return { status: "VALID", specCode: "pro" };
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
      if (options.action === "GetOrganization") return { Data: { OrgId: "org-test" } };
      if (options.action === "GetTokenPlanAccountDetail")
        return {
          Data: {
            AccountId: "admin",
            OrgMemberships: [
              {
                OrgId: "org-test",
                RoleCode: "ORG_OWNER",
                Workspaces: [{ WorkspaceId: "ws-test" }],
              },
            ],
          },
        };
      if (options.action === "GetSeatSubscriptionSummary")
        return {
          Data: {
            ProductCode: "sfm_tokenplanteams_dp_cn",
            SubscriptionGroupList: [
              {
                SpecType: "pro",
                SubscriptionTotalNumber: 2,
                SubscriptionAssignedNumber: 0,
                EquityList: [{ EquityType: "CREDITS", TotalValue: 100, SurplusValue: 100 }],
              },
            ],
          },
        };
      if (
        options.action === "GetSubscriptionSeatDetails" &&
        scenario.command !== commands.tokenPlanListSeats
      ) {
        if (scenario.command === commands.tokenPlanCreateKey)
          return { Data: { Total: 1, Items: [seat] } };
        const posted = openCalls.some((call) => call.method === "POST" && call.path !== "/");
        const accounts =
          scenario.command === commands.tokenPlanAddMember
            ? ["account-test", null]
            : ["one", "two"];
        return {
          Data: {
            Total: 2,
            Items: accounts.map((id, index) => ({
              ...seat,
              SeatId: "seat-" + index,
              AssignedStatus: posted && id ? "ASSIGNED" : "UNASSIGNED",
              AccountId: posted ? id : undefined,
            })),
          },
        };
      }
      return structuredClone(scenario.response);
    },
    openApiJson: async (options: Record<string, unknown>) => {
      openCalls.push(structuredClone(options));
      if (failure) throw new BailianError("Original OpenAPI failure", ExitCode.GENERAL);
      if (scenario.pageResponse) {
        const params = options.queryParams as { nextToken?: string };
        return { success: true, data: scenario.pageResponse(params.nextToken) };
      }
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
      if (options.action === "ListBillingDetails")
        return { success: true, data: { list: [], totalCount: 0 } };
      if (
        options.action === "ListBillingDimensionValues" ||
        options.action === "ListModelUsageDimensionValues"
      )
        return { success: true, data: [] };
      return structuredClone(modelUsageOverviewResponse);
    },
  };
  let exitCode = 0;
  try {
    try {
      const context = {
        settings,
        flags: secretFile ? { ...scenario.flags, secretFile } : scenario.flags,
        client,
        localize,
        output: reporter.output,
        identity: { binName: "bl", version: "test", clientName: "test", npmPackage: "test" },
      };
      if (scenario.command.prepare) {
        const prepared = await scenario.command.prepare(context as never);
        if (display.dryRun) reporter.output.result(prepared.preview);
        else
          await scenario.command.run({
            ...context,
            prepared: prepared.data,
            confirmed: true,
          } as never);
      } else await scenario.command.run(context as never);
      if (secretFile && !display.dryRun) {
        expect(readFileSync(secretFile, "utf8").trim()).toBe(keyResponse.Data.PlainApiKey);
        expect(statSync(secretFile).mode & 0o077).toBe(0);
      }
    } catch (error) {
      exitCode = reporter.error(error);
    }
    return { stdout, stderr, strayOut, strayErr, exitCode };
  } finally {
    if (privateDir) rmSync(privateDir, { recursive: true, force: true });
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
    if (display.format === "json" && scenario.name.includes("token-plan")) {
      expect(JSON.parse(result.stdout)).toMatchObject({
        schemaVersion: 1,
        queriedAt: expect.any(String),
        ...(scenario.want as object),
      });
    } else if (display.format === "json") expect(JSON.parse(result.stdout)).toEqual(scenario.want);
    else expect(result.stdout).toContain(scenario.text);
    expect(result.stdout + result.stderr).not.toMatch(
      /placeholder-one-time-key|placeholder-\*\*\*/,
    );
    expect(calls.length + openCalls.length).toBeGreaterThan(0);
  },
);
test.each(cases)("$name dry-run returns a plan without mutations", async (scenario) => {
  const result = await invoke(scenario, { format: "json", quiet: true, dryRun: true });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.strayOut).toBe("");
  expect(result.strayErr).toBe("");
  expect(JSON.parse(result.stdout)).toBeTypeOf("object");
  expect(calls).toEqual([]);
  if (scenario.command.prepare)
    expect(openCalls.map((row) => row.action)).toEqual([
      "GetOrganization",
      "GetTokenPlanAccountDetail",
      "GetSubscriptionSeatDetails",
      "GetSeatSubscriptionSummary",
    ]);
  else expect(openCalls).toEqual([]);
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
  "benefit free-tier dry-run without --model marks unresolved full scope in %s",
  async (format) => {
    const result = await invoke(
      { ...cases[0]!, command: commands.benefitFreeTier, flags: {} },
      { format, quiet: true, dryRun: true },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.strayOut + result.strayErr).toBe("");
    expect(calls).toEqual([]);
    const preview = {
      api: "zeldaEasy.bailian-commerce.freeTrial.queryFreeTierQuotaAsynV2",
      scope: "all",
      models_resolved: false,
      data: {
        queryFreeTierQuotaRequestV2: {
          needOverviewInfo: false,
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
test("OpenAPI parameters stay unchanged and one-time key stays private", async () => {
  const scenario = cases.find((item) => item.name === "token-plan create-key")!;
  const result = await invoke(scenario, { format: "json", quiet: true });
  expect(JSON.parse(result.stdout).keyId).toBe("key-test");
  expect(result.stdout).not.toMatch(/PlainApiKey|MaskedApiKey|placeholder/);
  expect(openCalls.map((call) => call.action)).toEqual([
    "GetTokenPlanAccountDetail",
    "GetSubscriptionSeatDetails",
    "CreateTokenPlanKey",
    "GetSubscriptionSeatDetails",
  ]);
  expect(openCalls[2]).toMatchObject({
    action: "CreateTokenPlanKey",
    method: "POST",
    version: "2026-02-10",
    queryParams: { AccountId: "account-test", WorkspaceId: "ws-test", Description: "Test key" },
  });
  expect(result.stderr).not.toContain("placeholder-one-time-key");
});

test.each(["text", "json"] as const)(
  "usage models keeps OpenAPI filter params and result in %s",
  async (format) => {
    modelRows = [
      {
        dimensions: [
          {
            code: "MODEL_NAME",
            value: "qwen-test",
            attributes: [
              { code: "MODEL_CATEGORY", value: "Text", name: "Text" },
              { code: "MODEL_CATEGORY", value: "Audio", name: "Audio" },
            ],
          },
        ],
        metrics: [
          { metricCode: "MODEL_USAGE_CALL_COUNT", value: "3" },
          { metricCode: "TOKEN", value: "8" },
        ],
      },
    ];
    const result = await invoke(
      {
        ...cases[2]!,
        command: commands.usageModels,
        flags: {
          model: " qwen-test, qwen-other,qwen-test ",
          start: "2026-09-01",
          end: "2026-09-07",
          modelCategory: "Text",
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
        pagination: { total: 1, page: 1, pageSize: 20, totalPages: 1, hasMore: false },
        items: [
          {
            model: "qwen-test",
            modelCategory: "Text / Audio",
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
      expect(result.stdout).toContain("Text / Audio");
    }
  },
);
test.each(["text", "json"] as const)(
  "empty overview and models remain successful in %s",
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
        metrics: [],
      });
    else {
      expect(overview.stdout).toContain("Time Range: 2026-09-01 ~ 2026-09-07");
      expect(overview.stdout).toContain("No usage data found.");
    }
    modelRows = [];
    const model = await invoke(
      {
        ...cases[2]!,
        command: commands.usageModels,
        flags: { model: "qwen-test", start: "2026-09-01", end: "2026-09-07" },
      },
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

test("named enable preflights the switch state before submitting changes", async () => {
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeQuotaOnly,
      flags: { model: "qwen-test", on: true },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).items).toEqual([{ model: "qwen-test", status: "skipped" }]);
  expect(calls.some((call) => call.api.includes("batchActivate"))).toBe(false);
});

test("all-model enable skips active models and still enables the remaining ones", async () => {
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeQuotaOnly,
      flags: { all: true, on: true },
      response: {
        data: {
          data: {
            freeTierQuotas: [
              { ...quota, model: "enabled", freeTierOnly: true },
              { ...quota, model: "pending", freeTierOnly: false },
            ],
          },
        },
      },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(
    calls.filter((call) => call.api.includes("batchActivate")).map((call) => call.data),
  ).toEqual([{ BatchActivateFreeTierOnlyRequest: { models: ["pending"] } }]);
  expect(JSON.parse(result.stdout).items).toEqual([
    { model: "enabled", status: "skipped" },
    { model: "pending", status: "confirmed" },
  ]);
});

test.each([
  ["browse", commands.benefitFreeTier, { all: true }],
  ["enable", commands.benefitFreeQuotaOnly, { all: true, on: true }],
  ["disable", commands.benefitFreeQuotaOnly, { all: true, off: true }],
] as const)(
  "missing V2 quota list stops %s before partial output or writes",
  async (_name, command, flags) => {
    const result = await invoke(
      {
        ...cases[1]!,
        command,
        flags,
        response: { data: { data: {} } },
      },
      { format: "json", quiet: true },
    );
    expect(result.exitCode).toBe(ExitCode.GENERAL);
    expect(result.stderr).toMatch(/quota|额度/i);
    expect(result.stdout).toBe("");
    expect(calls.some((call) => call.api.includes("batch"))).toBe(false);
  },
);

test.each([
  { model: "only-name" },
  { ...quota, model: " " },
  { ...quota, quotaTotal: null },
  { ...quota, freeTierOnly: "false" },
])("incomplete quota row %j prevents all switch changes", async (row) => {
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeQuotaOnly,
      flags: { all: true, off: true },
      response: { freeTierQuotas: [{ ...quota, freeTierOnly: true }, row] },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  expect(result.stderr).toMatch(/quota|额度/i);
  expect(calls.some((call) => call.api.includes("batch"))).toBe(false);
});

test("no changes are made if all switches are already enabled", async () => {
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeQuotaOnly,
      flags: { all: true, on: true },
      response: { freeTierQuotas: [{ ...quota, freeTierOnly: true }] },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).items).toEqual([{ model: quota.model, status: "skipped" }]);
  expect(calls.some((call) => call.api.includes("batch"))).toBe(false);
});

test("benefit reports each model and stops after the first rejection", async () => {
  quotaRead = (_api, models) => ({
    data: {
      data: { freeTierQuotas: models.map((model) => ({ ...quota, model, freeTierOnly: false })) },
    },
  });
  batchHandler = (_api, data) => {
    const model = (data.BatchActivateFreeTierOnlyRequest as { models: string[] }).models[0];
    return model === "first"
      ? { successModels: ["first"] }
      : { failureModels: [{ failureModelId: model, errorCode: "Rejected" }] };
  };
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeQuotaOnly,
      flags: { model: "first,second,third", on: true },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).not.toBe(0);
  expect(JSON.parse(result.stdout).items).toEqual([
    { model: "first", status: "confirmed" },
    { model: "second", status: "failed" },
    { model: "third", status: "not_attempted" },
  ]);
});

function mockCatalog(count: number) {
  const names = Array.from({ length: count }, (_, index) => `test-model-${index}`);
  modelList = [{ items: names.map((model) => ({ model, capabilities: ["TG"] })) }];
  return names;
}

function quotaResponse(models: string[]) {
  return {
    data: {
      data: { freeTierQuotas: models.map((model) => ({ ...quota, model, freeTierOnly: true })) },
    },
  };
}

test.each([commands.benefitFreeTier, commands.usageFree])(
  "quota reads cap model arrays at 100, keep order and never run more than two batches (case %#)",
  async (command) => {
    const names = mockCatalog(405);
    const sizes: number[] = [];

    let active = 0;
    let peak = 0;
    quotaRead = async (api, models) => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      expect(api).toMatch(/queryFreeTierQuotaAsynV2$/);
      sizes.push(models.length);
      return quotaResponse(models);
    };
    const flags = { model: names.join(","), all: true };
    const result = await invoke({ ...cases[0]!, command, flags }, { format: "json" });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(sizes).toEqual([100, 100, 100, 100, 5]);
    expect(peak).toBe(2);

    const payload = JSON.parse(result.stdout);
    expect(
      (payload.freeTier ?? payload.items ?? payload).map((row: { model: string }) => row.model),
    ).toEqual(names);
    expect(calls.filter((call) => call.api === MODEL_LIST_API)).toHaveLength(1);
  },
);

test.each(["模型数量不能超过 25 个", "一次最多支持 25 个模型", "Model list size exceeds 25"])(
  "only the oversized batch splits down to 25 (%s)",
  async (message) => {
    const names = mockCatalog(101);
    const sizes: number[] = [];
    quotaRead = (_api, models) => {
      sizes.push(models.length);
      if (models.length > 25) throw new BailianError(message);
      return quotaResponse(models);
    };
    const result = await invoke(
      {
        ...cases[0]!,
        command: commands.benefitFreeTier,
        flags: { model: names.join(","), all: true },
      },
      { format: "json" },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(sizes.sort((left, right) => left - right)).toEqual([1, 25, 25, 25, 25, 50, 50, 100]);
    expect(JSON.parse(result.stdout).items.map((row: { model: string }) => row.model)).toEqual(
      names,
    );
  },
);

test("a failed single model is reported separately from successful rows after splitting", async () => {
  const names = mockCatalog(3);
  const requests: string[][] = [];
  quotaRead = (_api, models) => {
    requests.push(models);
    if (models.includes("test-model-0")) throw new BailianError("Too many models in request");
    return quotaResponse(models);
  };
  const result = await invoke(
    {
      ...cases[0]!,
      command: commands.benefitFreeTier,
      flags: { model: names.join(","), all: true },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  expect(requests.filter((models) => models.length === 1 && models[0] === names[0])).toHaveLength(
    1,
  );
  expect(JSON.parse(result.stdout).items.map((row: { model: string }) => row.model)).toEqual(
    names.slice(1),
  );
  expect(result.stderr).toContain("test-model-0");
  expect(result.stderr).toContain("Too many models in request");
});

test.each([
  new BailianError("Invalid parameter models"),
  new BailianError("Too many models per minute"),
  new BailianError("Model quota exceeded"),
  new BailianError("Too many requests for model", ExitCode.GENERAL, undefined, {
    api: { httpStatus: 429 },
  }),
  new BailianError("Not authorized", ExitCode.AUTH),
])("an unrelated failure is passed through once ($message)", async (error) => {
  const names = mockCatalog(3);
  const requests: string[][] = [];
  quotaRead = (_api, models) => {
    requests.push(models);
    throw error;
  };
  const result = await invoke(
    {
      ...cases[0]!,
      command: commands.benefitFreeTier,
      flags: { model: names.join(","), all: true },
    },
    { format: "json" },
  );
  expect(result.exitCode).toBe(error.exitCode);
  expect(result.stderr).toContain(error.message);
  expect(result.stdout).toBe("");
  expect(requests).toEqual([names]);
});

test.each([commands.benefitFreeQuotaOnly, commands.usageFreetier])(
  "a failed status batch prevents any switch changes (case %#)",
  async (command) => {
    const names = mockCatalog(101);
    const sizes: number[] = [];
    quotaRead = (_api, models) => {
      sizes.push(models.length);
      if (models.length === 1) throw new BailianError("Status unavailable");
      return {
        data: {
          data: {
            freeTierQuotas: models.map((model) => ({ ...quota, model, freeTierOnly: true })),
          },
        },
      };
    };
    const result = await invoke(
      { ...cases[1]!, command, flags: { model: names.join(","), off: true } },
      { format: "json" },
    );
    expect(sizes).toEqual([100, 1]);
    expect(result.exitCode).toBe(ExitCode.GENERAL);
    expect(result.stderr).toContain("Status unavailable");
    expect(calls.some((call) => call.api.includes("batchDeactivate"))).toBe(false);
  },
);

test("usage free --all reads quota and switch state together", async () => {
  modelList = [
    { model: "qwen-paid", capabilities: ["TG"] },
    { model: "qwen-test", capabilities: ["TG"] },
  ];
  const result = await invoke(
    { ...cases[0]!, flags: { all: true } },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(calls.slice(1)).toEqual([
    {
      api: "zeldaEasy.bailian-commerce.freeTrial.queryFreeTierQuotaAsynV2",
      data: {
        queryFreeTierQuotaRequestV2: {
          needOverviewInfo: false,
          needFreeTierOnlyStatus: true,
          returnUnissuedModels: false,
        },
      },
    },
  ]);
  expect(JSON.parse(result.stdout)).toEqual(cases[0]!.want);
});

test("usage free skips the status lookup when no quota matches --expiring", async () => {
  const result = await invoke(
    { ...cases[0]!, flags: { expiring: "7" } },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([]);
  expect(calls.some((call) => call.api.endsWith(".queryFreeTierOnlyStatus"))).toBe(false);
});

test("usage freetier --off --all preserves the released skipped list for repeated catalog rows", async () => {
  alreadyOff = true;
  modelList = [{ model: "qwen-test" }, { model: "qwen-test" }];
  const result = await invoke(
    { ...cases[1]!, flags: { all: true, off: true } },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ processed: [], skipped: ["qwen-test", "qwen-test"] });
  expect(calls.some((call) => call.api.includes("batchDeactivate"))).toBe(false);
});

test("usage free previews the V2 payload", async () => {
  const result = await invoke(
    { ...cases[0]!, flags: { model: "qwen-test" } },
    { format: "json", quiet: true, dryRun: true },
  );
  expect(JSON.parse(result.stdout)).toMatchObject({
    api: "zeldaEasy.bailian-commerce.freeTrial.queryFreeTierQuotaAsynV2",
    data: { queryFreeTierQuotaRequestV2: { models: ["qwen-test"] } },
  });
});
test.each([
  [1000, "low"],
  [500, "medium"],
  [200, "high"],
  [0, "exhausted"],
] as const)("benefit usage band with %i left", async (remaining, band) => {
  const previous = quota.quotaTotal;
  try {
    quota.quotaTotal = remaining;
    const result = await invoke(
      { ...cases[0]!, command: commands.benefitFreeTier },
      { format: "json", quiet: true },
    );
    expect(JSON.parse(result.stdout).items[0]).toMatchObject({ usageBand: band, remaining });
  } finally {
    quota.quotaTotal = previous;
  }
});

const quotaRecords = [
  { ...quota, model: "fresh", quotaTotal: 900, quotaTotalPercentage: 90, freeTierOnly: false },
  { ...quota, model: "half", quotaTotal: 500, quotaTotalPercentage: 50, freeTierOnly: false },
  { ...quota, model: "near-limit", quotaTotal: 200, quotaTotalPercentage: 20, freeTierOnly: true },
  { ...quota, model: "empty", quotaTotal: 0, quotaTotalPercentage: 0, freeTierOnly: false },
  { ...quota, model: "stopped", quotaTotal: 0, quotaTotalPercentage: 0, freeTierOnly: true },
  { ...quota, model: "unknown", quotaStatus: "UNKNOWN", quotaTotal: 0, quotaInitTotal: 0 },
];
const queryQuota = async (
  flags: Record<string, unknown>,
  format: "text" | "json" = "json",
  records = quotaRecords,
) => {
  const scenario = {
    ...cases[0]!,
    command: commands.benefitFreeTier,
    flags,
    response: {
      data: {
        data: {
          freeTierQuotas: records.map((record) => ({ modelTypes: ["Vision", "Voice"], ...record })),
        },
      },
    },
  };
  const result = await invoke(scenario, { format, quiet: true });
  expect(result.exitCode, result.stderr).toBe(0);
  return result.stdout;
};
test.each([
  [{ all: true }, ["fresh", "half", "near-limit"]],
  [{ quotaStatus: "available" }, ["fresh", "half", "near-limit"]],
  [{ quotaStatus: "used-50-to-80" }, ["half"]],
  [{ quotaStatus: "used-80-plus" }, ["near-limit"]],
  [{ quotaStatus: "exhausted-or-expired" }, ["empty", "stopped", "unknown"]],
  [{ quotaStatus: "all" }, ["fresh", "half", "near-limit", "empty", "stopped", "unknown"]],
  [{ quotaStatus: "all", freeQuotaOnly: "off" }, ["fresh", "half"]],
  [{ quotaStatus: "all", freeQuotaOnly: "on" }, ["near-limit", "stopped"]],
  [{ freeQuotaOnly: "unsupported" }, ["empty", "unknown"]],
  [{ model: "half,unknown", modelType: "audio", quotaStatus: "all" }, ["half", "unknown"]],
  [{ quotaStatus: "used-80-plus", freeQuotaOnly: "off" }, []],
] as const)(
  "quota selection %j matches console status and usage boundaries",
  async (flags, expected) => {
    const rows = JSON.parse(await queryQuota(flags)).items as { model: string }[];
    expect(rows.map((row) => row.model).sort()).toEqual([...expected].sort());
  },
);
test("model type, status and stop state narrow the same rows in text and JSON", async () => {
  const flags = {
    modelType: "vision",
    quotaStatus: "exhausted-or-expired",
    freeQuotaOnly: "unsupported",
  };
  const rows = JSON.parse(await queryQuota(flags)).items;
  expect(rows).toHaveLength(2);
  expect(rows).toContainEqual(
    expect.objectContaining({ model: "empty", autoStop: "unsupported", type: "Vision" }),
  );
  const text = await queryQuota(flags, "text");
  expect(text).toContain("empty");
  expect(text).toContain("Unsupported");
  expect(text).not.toContain("stopped");
  expect(text).not.toContain("fresh");
  expect(text).not.toContain("near-limit");
});

test("expanding a filtered list preserves the current query", async () => {
  const records = Array.from({ length: 21 }, (_, index) => ({
    ...quota,
    model: "spent-" + index,
    quotaTotal: 0,
    quotaTotalPercentage: 0,
    freeTierOnly: false,
  }));
  const flags = { quotaStatus: "exhausted-or-expired" };
  const page = await queryQuota(flags, "text", records);
  expect(page).toContain("--all");
  expect(page).not.toContain("benefit free-tier --all");
  expect(page).not.toContain("spent-20");
  const expanded = await queryQuota({ ...flags, all: true }, "text", records);
  expect(expanded).toContain("spent-20");
});
test("an expired model with a positive balance can still have auto-stop enabled", async () => {
  const records = [
    {
      ...quota,
      model: "expired",
      quotaStatus: "UNKNOWN",
      quotaValidityPeriod: now - 1000,
      quotaTotalPercentage: 75,
      freeTierOnly: true,
    },
  ];
  const rows = JSON.parse(
    await queryQuota({ quotaStatus: "exhausted-or-expired", freeQuotaOnly: "on" }, "json", records),
  );
  expect(rows.items).toEqual([
    expect.objectContaining({ model: "expired", autoStop: true, usageBand: null }),
  ]);
  expect(JSON.parse(await queryQuota({ quotaStatus: "available" }, "json", records)).items).toEqual(
    [],
  );
});

test.each([
  [undefined, "47", "MEDIA_DURATION"],
  ["call-count", "47", "MEDIA_DURATION"],
  ["pdf-page-count", "47", "MEDIA_DURATION"],
  [undefined, "0", "MEDIA_DURATION"],
  [undefined, "", "TOKEN"],
  ["token", "47", "TOKEN"],
  ["image-count", "47", "IMAGE_COUNT"],
] as const)(
  "breakdown resolves metric %s with duration %j to %s",
  async (metric, value, expected) => {
    overviewResult = {
      success: true,
      data: {
        metrics: [
          { usageCategory: "TOOL_USAGE", metricCode: "TOOL_CALL_COUNT", groups: [{ value: "2" }] },
          { usageCategory: "MODEL_USAGE", metricCode: "TOKEN", groups: [{ value: null }] },
          { usageCategory: "MODEL_USAGE", metricCode: "MEDIA_DURATION", groups: [{ value }] },
        ],
      },
    };
    const result = await invoke(
      {
        ...cases[2]!,
        command: commands.usageBreakdown,
        flags: { model: "video-model", metric, start: "2026-09-01", end: "2026-09-07" },
      },
      { format: "json", quiet: true },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    const trends = openCalls.filter((request) => request.action === "GetModelUsageTrend");
    expect(trends[0]?.queryParams).toMatchObject({ metricCode: expected });
    expect(openCalls).toHaveLength(6);
  },
);

test.each([
  ["usage models", commands.usageModels],
  ["billing details", commands.billingDetails],
] as const)(
  "%s jumps across cursor windows without losing filters or exposing tokens",
  async (name, command) => {
    const flags = {
      page: 8,
      pageSize: 1,
      start: "2026-09-01",
      end: "2026-09-07",
      workspaceId: "ws-test",
      ...(name === "billing details"
        ? { sort: "period:asc", zeroFilter: "true" }
        : { modelCategory: "Text" }),
    };
    const target = {
      modelName: "item-eight",
      dimensions: [{ code: "MODEL_NAME", value: "item-eight" }],
    };
    const pageResponse = (token?: string) => {
      const base = { totalCount: 11, list: [{ modelName: "intermediate" }] };
      if (!token)
        return {
          ...base,
          nextToken: "token-two",
          nextTokens: ["token-two", "token-three", "token-four", "token-five", "token-six"],
        };
      if (token === "token-six")
        return { ...base, nextTokens: ["token-seven", "token-eight", "token-nine"] };
      if (token === "token-eight") return { ...base, list: [target], nextToken: "token-nine" };
      throw new Error("Unexpected cursor");
    };
    const scenario = { ...cases[2]!, command, flags, pageResponse };
    const result = await invoke(scenario, { format: "json", quiet: true });
    expect(result.exitCode, result.stderr).toBe(0);
    const data = JSON.parse(result.stdout);
    expect(data.pagination).toEqual({
      page: 8,
      pageSize: 1,
      total: 11,
      totalPages: 11,
      hasMore: true,
    });
    expect(data.items).toHaveLength(1);
    expect(data.items[0].model ?? data.items[0].modelName).toBe("item-eight");
    expect(data).not.toHaveProperty("list");
    expect(result.stdout).not.toMatch(/token-|nextToken|maxResults|intermediate/);
    const first = openCalls[0]?.queryParams;
    expect(first).toMatchObject({ maxResults: 1 });
    expect(openCalls.map((request) => request.queryParams)).toEqual([
      first,
      { ...(first as object), nextToken: "token-six" },
      { ...(first as object), nextToken: "token-eight" },
    ]);
    const human = await invoke(scenario, { format: "text" });
    expect(human.stdout).toContain("item-eight");
    expect(human.stdout).toContain("--page 9 --page-size 1");
    expect(human.stdout).not.toMatch(/token-|next-token|intermediate/);
  },
);

test("a single cursor can reach the last page and detects repeated cursors", async () => {
  const scenario = {
    ...cases[2]!,
    command: commands.billingDetails,
    flags: { page: 3, pageSize: 1 },
  };
  const last = await invoke(
    {
      ...scenario,
      pageResponse: (token) => ({
        totalCount: 3,
        list: [{ modelName: token ?? "one" }],
        nextToken: token === "three" ? undefined : token ? "three" : "two",
      }),
    },
    { format: "json" },
  );
  expect(last.exitCode, last.stderr).toBe(0);
  expect(JSON.parse(last.stdout)).toMatchObject({
    items: [{ modelName: "three" }],
    pagination: { page: 3, totalPages: 3, hasMore: false },
  });
  for (const nextToken of ["repeat", undefined]) {
    const bad = await invoke(
      { ...scenario, pageResponse: () => ({ list: [{}], totalCount: 3, nextToken }) },
      { format: "json" },
    );
    expect(bad.exitCode).toBe(ExitCode.GENERAL);
    expect(bad.stdout).toBe("");
    expect(bad.stderr).not.toContain('"repeat"');
  }
});

test("an out-of-range page returns no rows and skips further requests", async () => {
  const result = await invoke(
    {
      ...cases[2]!,
      command: commands.usageModels,
      flags: { page: 100, pageSize: 1, start: "2026-09-01", end: "2026-09-07" },
      pageResponse: () => ({ totalCount: 2, list: [{}], nextToken: "two" }),
    },
    { format: "json" },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(openCalls).toHaveLength(1);
  expect(JSON.parse(result.stdout)).toMatchObject({
    items: [],
    pagination: { page: 100, total: 2, totalPages: 2, hasMore: false },
  });
});

test("quota pagination applies after filtering and sorting in JSON and text", async () => {
  const flags = { page: 2, pageSize: 1 };
  const data = JSON.parse(await queryQuota(flags));
  expect(data.pagination).toEqual({ page: 2, pageSize: 1, total: 3, totalPages: 3, hasMore: true });
  expect(data.items.map((row: { model: string }) => row.model)).toEqual(["half"]);
  const text = await queryQuota(flags, "text");
  expect(text).toContain("half");
  expect(text).not.toMatch(/near-limit|fresh/);
  expect(text).toContain("--page 3 --page-size 1");
  const all = JSON.parse(await queryQuota({ all: true }));
  expect(all.items).toHaveLength(3);
  expect(all.pagination).toMatchObject({ page: 1, total: 3, totalPages: 1, hasMore: false });
  const empty = JSON.parse(await queryQuota({ page: 4, pageSize: 1 }));
  expect(empty.items).toEqual([]);
  expect(empty.pagination).toMatchObject({ total: 3, hasMore: false });
});

const queryCases = [
  {
    name: "usage overview",
    command: commands.usageOverview,
    flags: { model: "qwen-test" },
    action: "GetModelUsageOverview",
  },
  {
    name: "usage models",
    command: commands.usageModels,
    flags: { modelCategory: "Text" },
    action: "ListModelUsageSummary",
  },
  {
    name: "usage trend",
    command: commands.usageTrend,
    flags: { metric: "token" },
    action: "GetModelUsageTrend",
  },
  {
    name: "usage breakdown",
    command: commands.usageBreakdown,
    flags: { model: "qwen-test" },
    action: "GetModelUsageOverview",
  },
  {
    name: "usage dimensions",
    command: commands.usageDimensions,
    flags: { dimension: "model" },
    action: "ListModelUsageDimensionValues",
  },
  {
    name: "billing overview",
    command: commands.billingOverview,
    flags: { zeroFilter: "false" },
    action: "GetBillingOverview",
  },
  {
    name: "billing trend",
    command: commands.billingTrend,
    flags: { groupBy: "api-key-id" },
    action: "GetBillingTrend",
  },
  {
    name: "billing details",
    command: commands.billingDetails,
    flags: { sort: "period:asc" },
    action: "ListBillingDetails",
  },
  {
    name: "billing breakdown",
    command: commands.billingBreakdown,
    flags: { model: "qwen-test" },
    action: "GetBillingUsageBreakdown",
  },
  {
    name: "billing dimensions",
    command: commands.billingDimensions,
    flags: { dimension: "model-name" },
    action: "ListBillingDimensionValues",
  },
];
test.each(queryCases)("$name sends the same OpenAPI query as the preview", async (entry) => {
  const scenario = {
    ...cases[2]!,
    ...entry,
    flags: {
      ...entry.flags,
      start: "2026-09-01",
      end: "2026-09-07",
      workspaceId: "ws-test",
      regionId: "cn-beijing",
    },
  };
  const preview = await invoke(scenario, { format: "json", quiet: true, dryRun: true });
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(openCalls).toHaveLength(0);
  const plan = JSON.parse(preview.stdout);
  const requests = plan.requests ?? [plan];
  const result = await invoke(scenario, { format: "json", quiet: true });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).period).toEqual({ start: "2026-09-01", end: "2026-09-07" });
  expect(calls).toHaveLength(0);
  expect(openCalls).toHaveLength(requests.length);
  expect(openCalls[0]?.action).toBe(entry.action);
  for (const [index, request] of openCalls.entries()) {
    const url = new URL(requests[index].endpoint);
    expect(request).toMatchObject({
      action: requests[index].action,
      method: "GET",
      host: "modelstudio.cn-beijing.aliyuncs.com",
      path: url.pathname,
    });
    const params = request.queryParams as Record<string, string | number>;
    expect(
      Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
    ).toEqual(Object.fromEntries(url.searchParams));
    expect(JSON.parse(String(params.filter)).dimensions).toContainEqual(
      expect.objectContaining({ code: "WORKSPACE_ID", values: ["ws-test"] }),
    );
  }
});
test.each(["text", "json"] as const)(
  "billing details preserves zero quantities, units and payable amounts in %s",
  async (format) => {
    const row = {
      modelName: "qwen-test",
      billQuantity: 0,
      stepQuantityUnit: "tokens",
      requireAmount: "0.00",
      currency: "CNY",
    };
    const result = await invoke(
      {
        ...cases[2]!,
        command: commands.billingDetails,
        response: { success: true, data: { list: [row] } },
      },
      { format, quiet: true },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    if (format === "json") expect(JSON.parse(result.stdout).items).toEqual([row]);
    else expect(result.stdout).toMatch(/qwen-test.*\b0\s+tokens\s+0\.00\s+CNY/);
  },
);

test("usage trend renders scalar totals including zero and distinguishes missing samples", async () => {
  const result = await invoke(
    {
      ...cases[2]!,
      command: commands.usageTrend,
      flags: { start: "2026-09-01", end: "2026-09-03" },
      response: {
        success: true,
        data: {
          resultByTime: [
            { period: "2026-09-01", total: "34" },
            { period: "2026-09-02", total: "0" },
            { period: "2026-09-03", total: null },
          ],
        },
      },
    },
    { format: "text", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toMatch(/2026-09-01\s+34/);
  expect(result.stdout).toMatch(/2026-09-02\s+0/);
  expect(result.stdout).toMatch(/2026-09-03\s+-/);
});

test("usage trend shows period totals and ranks groups using the full period total", async () => {
  const data = {
    metricCode: "TOKEN",
    metricName: "Tokens",
    unit: "tokens",
    total: "2000000",
    groupByTotal: [
      { key: "ws-small", value: "100000" },
      { key: "ws-a", name: "研发空间", value: "1000000" },
    ],
    resultByTime: [
      { period: "20260901", total: "800000", periodDetails: [{ key: "ws-a", value: "40" }] },
      { period: "20260902", total: "1200000" },
    ],
    historyPeriod: { total: "95" },
  };
  const scenario = {
    ...cases[2]!,
    command: commands.usageTrend,
    flags: { start: "2026-09-01", end: "2026-09-02", groupBy: "workspace", metric: "token" },
    response: { success: true, data },
  };
  const text = await invoke(scenario, { format: "text" });
  expect(text.exitCode, text.stderr).toBe(0);
  expect(text.stdout).toContain("2,000,000 tokens");
  expect(text.stdout).toContain("Workspace");
  expect(text.stdout).toMatch(/2026-09-01\s+800,000\s+█/);
  expect(text.stdout).toMatch(/研发空间\s+1,000,000\s+50\.00%/);
  expect(text.stdout).toMatch(/ws-small\s+100,000\s+5\.00%/);
  expect(text.stdout.indexOf("研发空间")).toBeLessThan(text.stdout.indexOf("ws-small"));
  const json = await invoke(scenario, { format: "json" });
  expect(JSON.parse(json.stdout)).toEqual({
    period: { start: "2026-09-01", end: "2026-09-02" },
    requestedPeriod: { start: "2026-09-01", end: "2026-09-02" },
    adjusted: false,
    metricCode: "TOKEN",
    metricName: "Tokens",
    unit: "tokens",
    total: data.total,
    groupBy: "WORKSPACE_ID",
    groupByTotal: data.groupByTotal,
    resultByTime: data.resultByTime,
    historyPeriod: data.historyPeriod,
  });
});

test("billing trend reports the Top N limit and shares against the server amount, retaining decimal precision", async () => {
  const data = {
    costTotals: { amount: "100.0000", currency: "CNY" },
    groupByTotal: [
      { key: "small", amount: "3.5000" },
      { name: "large", amount: "40.0000" },
    ],
    resultByTime: [
      { period: "2026-09-01", total: { amount: "0.00", currency: "CNY" } },
      {
        period: "2026-09-02",
        total: { amount: "100.0000", currency: "CNY" },
        periodDetails: [{ key: "small", amount: "3.5000" }],
      },
    ],
    historyPeriod: { costTotals: { amount: "150" } },
  };
  const scenario = {
    ...cases[2]!,
    command: commands.billingTrend,
    flags: { start: "2026-09-01", end: "2026-09-02", topNum: "2" },
    response: { success: true, data },
  };
  const text = await invoke(scenario, { format: "text" });
  expect(text.exitCode, text.stderr).toBe(0);
  expect(text.stdout).toContain("100.00 CNY");
  expect(text.stdout).toMatch(/2026-09-01 +0\.00$/m);
  expect(text.stdout).toContain("Base model");
  expect(text.stdout).toMatch(/Top 2$/m);
  expect(text.stdout).toMatch(/large\s+40\.00\s+40\.00%/);
  expect(text.stdout).toMatch(/small\s+3\.50\s+3\.50%/);
  expect(text.stdout.indexOf("large")).toBeLessThan(text.stdout.indexOf("small"));
  const json = await invoke(scenario, { format: "json" });
  expect(JSON.parse(json.stdout)).toEqual({
    ...data,
    period: { start: "2026-09-01", end: "2026-09-02" },
    groupBy: "BASE_MODEL",
  });
});

test("billing trend separates the remainder from ranked models and preserves raw JSON", async () => {
  const data = {
    costTotals: { amount: "40.309433640000", currency: "CNY" },
    groupByTotal: [
      { key: "DIMENSION_GROUP_OTHERS_VALUE", name: "Others", amount: "20.309433640000" },
      { key: "small", amount: "8.0000" },
      { key: "large", amount: "12" },
    ],
    resultByTime: [{ period: "20260901", total: { amount: "40.309433640000" } }],
  };
  const scenario = {
    ...cases[2]!,
    command: commands.billingTrend,
    flags: { start: "2026-09-01", end: "2026-09-01", topNum: "2" },
    response: { success: true, data },
  };
  const text = await invoke(scenario, { format: "text" });
  expect(text.exitCode, text.stderr).toBe(0);
  expect(text.stdout).toContain("40.30943364 CNY");
  expect(text.stdout).toMatch(/2026-09-01 +40\.30943364 +█/);
  expect(text.stdout).toContain("Top 2 + Others");
  expect(text.stdout).toMatch(/large +12\.00 .*\nsmall +8\.00 .*\nOthers +20\.30943364 +50\.38%/);
  const json = await invoke(scenario, { format: "json" });
  expect(JSON.parse(json.stdout)).toMatchObject(data);
});

test("trend formats compact periods only in date fields and keeps exact numeric strings", () => {
  const options = {
    kind: "billing" as const,
    locale: "zh-CN" as const,
    period: { start: "20260901", end: "20260902" },
    total: "9007199254740993.00000000000100",
    limit: 1,
    groupBy: "WORKSPACE_ID",
    points: [
      { label: "202609", value: "-1234.50" },
      { label: "2026090115", value: "0.00000000000100" },
      { label: "202609021530", value: "0" },
    ],
    groups: [{ key: "ws-real", label: "Others", value: "12345" }],
  };
  const output = renderTrendText(options, 80);
  expect(output).toContain("2026-09-01 ~ 2026-09-02");
  expect(output).toContain("9,007,199,254,740,993.000000000001");
  expect(output).toMatch(/2026-09 +-1,234\.50/);
  expect(output).toMatch(/2026-09-01 15:00 +0\.000000000001 /);
  expect(output).toMatch(/2026-09-02 15:30 +0\.00/);
  expect(output).not.toContain("+ 其他");
  const grouped = renderTrendText({
    ...options,
    groups: [
      { key: "20260901", label: "20260901", value: "12345" },
      { key: "DIMENSION_GROUP_OTHERS_VALUE", label: "其他", value: "20" },
    ],
  });
  expect(grouped).toContain("前 1 组 + 其他");
  expect(grouped).toMatch(/20260901 +12,345\.00/);
});

test("trend keeps available group rows when amounts are masked or the denominator is zero", async () => {
  for (const amount of ["0.00", undefined]) {
    const result = await invoke(
      {
        ...cases[2]!,
        command: commands.billingTrend,
        flags: { start: "2026-09-01", end: "2026-09-02", groupBy: "workspace" },
        response: {
          success: true,
          data: {
            costTotals: { amount, currency: "CNY" },
            groupByTotal: [
              { name: "masked" },
              { key: "refund", amount: "-5.00" },
              { key: "zero", amount: "0.00" },
            ],
            resultByTime: [],
          },
        },
      },
      { format: "text" },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/masked +- +-$/m);
    expect(result.stdout).toMatch(/refund +-5\.00 +-$/m);
    expect(result.stdout).toMatch(/zero +0\.00 +-$/m);
    expect(result.stdout).not.toMatch(/NaN|Infinity|%/);
  }
});

test("narrow Chinese output wraps long labels without losing names or amounts", () => {
  vi.stubEnv("NO_COLOR", "1");
  const label = "研发事业部国际站客户体验业务空间-01";
  const output = renderTrendText(
    {
      kind: "usage",
      locale: "zh-CN",
      period: { start: "2026-09-01 00:00", end: "2026-09-01 23:59" },
      metric: "调用次数",
      unit: "次",
      total: "100",
      limit: 1,
      groupBy: "WORKSPACE_ID",
      points: [{ label: "2026-09-01 15:00", value: "100" }],
      groups: [{ label, value: "92" }],
    },
    28,
  );
  expect(output).toContain("按业务空间汇总");
  expect(output).toContain("100 次");
  expect(output).toContain("92.00%");
  expect(output.replaceAll("\n", "")).toContain(label);
  for (const line of output.split("\n")) expect(displayWidth(line)).toBeLessThanOrEqual(28);
});

const usageDates = { start: "2026-10-01", end: "2026-10-02" };
test.each([
  commands.usageOverview,
  commands.usageModels,
  commands.usageTrend,
  commands.usageBreakdown,
  commands.usageDimensions,
  commands.billingOverview,
  commands.billingDetails,
  commands.billingTrend,
  commands.billingBreakdown,
  commands.billingDimensions,
])(
  "regional query %# rejects an OAuth endpoint conflicting with an explicit region",
  async (command) => {
    const scenario = {
      ...cases[2]!,
      command,
      effectiveHost: "modelstudio.cn-beijing.aliyuncs.com",
      flags: {
        ...usageDates,
        model: "qwen-test",
        dimension: "workspace",
        regionId: "ap-southeast-1",
      },
    };
    for (const dryRun of [true, false]) {
      const result = await invoke(scenario, { format: "json", quiet: true, dryRun });
      expect(result.exitCode, result.stderr).toBe(ExitCode.USAGE);
      expect(result.stderr).toContain("ap-southeast-1");
      expect(openCalls).toHaveLength(0);
    }
  },
);
test.each([
  ["modelstudio.ap-southeast-1.aliyuncs.com", "ap-southeast-1"],
  ["modelstudio-pre.aliyuncs.com", "cn-beijing"],
  ["modelstudio-pre.ap-southeast-1.aliyuncs.com", "ap-southeast-1"],
  ["modelstudio.us-east-1.aliyuncs.com", "us-east-1"],
])("preview and live billing both follow the resolved host %s", async (effectiveHost, regionId) => {
  const scenario = {
    ...cases[2]!,
    command: commands.billingDetails,
    effectiveHost,
    flags: usageDates,
    response: { success: true, data: { list: [], totalCount: 0 } },
  };
  const preview = await invoke(scenario, { format: "json", dryRun: true, quiet: true });
  const plan = JSON.parse(preview.stdout);
  expect(new URL(plan.endpoint).hostname).toBe(effectiveHost);
  expect(plan.regionId).toBe(regionId);
  expect(plan.query.regionId).toBe(regionId);
  const result = await invoke(scenario, { format: "json", quiet: true });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(openCalls[0]).toMatchObject({ host: effectiveHost, queryParams: { regionId } });
});
test("empty batch usage trend keeps a usage title when no metric is available", async () => {
  overviewResult = { success: true, data: { metrics: [{ metricCode: "MODEL_USAGE_CALL_COUNT" }] } };
  const result = await invoke(
    {
      ...cases[2]!,
      command: commands.usageTrend,
      flags: { ...usageDates, inferenceType: "batch" },
    },
    { format: "text" },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toContain("Usage trend");
  expect(result.stdout).toContain("No trend data found.");
  expect(result.stdout).not.toContain("Billing trend");
  expect(openCalls.map((request) => request.action)).toEqual(["GetModelUsageOverview"]);
});
test.each([
  [undefined, "IMAGE_COUNT", "IMAGE_COUNT"],
  [undefined, undefined, null],
  ["token", "IMAGE_COUNT", "TOKEN"],
] as const)("batch trend with %s and %s resolves %s", async (metric, available, expected) => {
  overviewResult = {
    success: true,
    data: {
      metrics: [
        { metricCode: "MODEL_USAGE_CALL_COUNT" },
        ...(available ? [{ metricCode: available }] : []),
      ],
    },
  };
  const result = await invoke(
    {
      ...cases[2]!,
      command: commands.usageTrend,
      flags: { ...usageDates, inferenceType: "batch", metric, workspaceId: "ws-a", model: "img" },
      response: { success: true, data: { resultByTime: [] } },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  if (expected === null) {
    expect(openCalls.map((row) => row.action)).toEqual(["GetModelUsageOverview"]);
    expect(JSON.parse(result.stdout)).toMatchObject({
      metricCode: null,
      groupByTotal: [],
      resultByTime: [],
    });
    return;
  }
  expect(openCalls.map((row) => row.action)).toEqual(
    metric ? ["GetModelUsageTrend"] : ["GetModelUsageOverview", "GetModelUsageTrend"],
  );
  const last = openCalls.at(-1)?.queryParams as Record<string, unknown>;
  expect(last.metricCode).toBe(expected);
  expect(openCalls[0]?.queryParams).toMatchObject({
    filter: last.filter,
    timePeriod: last.timePeriod,
  });
  expect(JSON.parse(result.stdout).metricCode).toBe(expected);
});
test.each([{}, { freeTierQuotas: {} }, { freeTierQuotas: [{ model: "named" }] }])(
  "named quota rejects malformed %j",
  async (data) => {
    const result = await invoke(
      {
        ...cases[0]!,
        command: commands.benefitFreeTier,
        flags: { model: "named" },
        response: { data: { data } },
      },
      { format: "json", quiet: true },
    );
    expect(result.exitCode).toBe(ExitCode.GENERAL);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("quota");
  },
);
test("a valid empty list for a named quota still succeeds", async () => {
  const result = await invoke(
    {
      ...cases[0]!,
      command: commands.benefitFreeTier,
      flags: { model: "none" },
      response: { data: { data: { freeTierQuotas: [] } } },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout).items).toEqual([]);
});
test("disable all skips unsupported models but disables an exhausted model still on", async () => {
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeQuotaOnly,
      flags: { all: true, off: true },
      response: {
        data: {
          data: {
            freeTierQuotas: [
              { ...quota, quotaTotal: 0, model: "unknown", quotaStatus: "UNKNOWN" },
              { ...quota, quotaTotal: 0, model: "enabled", freeTierOnly: true },
            ],
          },
        },
      },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(
    calls.filter((call) => call.api.includes("batchDeactivate")).map((call) => call.data),
  ).toEqual([{ BatchDeactivateFreeTierOnlyRequest: { models: ["enabled"] } }]);
});
test.each([
  {},
  { freeTierQuotas: [] },
  { freeTierQuotas: [{ ...quota, model: "first", freeTierOnly: true }] },
  {
    freeTierQuotas: [
      { ...quota, model: "first", freeTierOnly: true },
      { ...quota, model: "second", freeTierOnly: "false" },
    ],
  },
])("partial switch preflight %j blocks every write", async (data) => {
  quotaRead = () => ({ data: { data } });
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeQuotaOnly,
      flags: { model: "first,second", off: true },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  expect(calls.some((call) => call.api.includes("batch"))).toBe(false);
});
test("all-model operation must resolve missing state before submitting the first eligible model", async () => {
  quotaRead = () => ({ data: { data: { freeTierQuotas: [] } } });
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeQuotaOnly,
      flags: { all: true, on: true },
      response: {
        data: {
          data: {
            freeTierQuotas: [
              { ...quota, freeTierOnly: false },
              { ...quota, model: "missing" },
            ],
          },
        },
      },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  expect(calls.some((call) => call.api.includes("batch"))).toBe(false);
});

test("legacy disable also stops before writes if the status list omits a model", async () => {
  quotaRead = () => ({
    data: { data: { freeTierQuotas: [{ ...quota, model: "first", freeTierOnly: true }] } },
  });
  const result = await invoke(
    { ...cases[1]!, flags: { model: "first,second", off: true } },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  expect(result.stderr).toContain("second");
  expect(calls.some((call) => call.api.includes("batch"))).toBe(false);
});
test("recover a missing status before changing any switches", async () => {
  const requests: string[][] = [];
  quotaRead = (_api, models) => {
    requests.push(models);
    return {
      data: { data: { freeTierQuotas: [{ ...quota, model: "probe", freeTierOnly: true }] } },
    };
  };
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeQuotaOnly,
      flags: { all: true, on: true },
      response: {
        data: {
          data: {
            freeTierQuotas: [
              { ...quota, freeTierOnly: false },
              { ...quota, model: "probe" },
            ],
          },
        },
      },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(requests).toEqual([["probe"]]);
  expect(JSON.parse(result.stdout).items).toEqual([
    { model: quota.model, status: "confirmed" },
    { model: "probe", status: "skipped" },
  ]);
});

test("a conflicting duplicate status in a V2 response prevents all writes", async () => {
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeQuotaOnly,
      flags: { all: true, off: true },
      response: {
        freeTierQuotas: [
          { ...quota, freeTierOnly: true },
          { ...quota, freeTierOnly: false },
        ],
      },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  expect(result.stderr).toMatch(/quota|额度/i);
  expect(calls.some((call) => call.api.includes("batch"))).toBe(false);
});
test("a known switch state from a duplicate V2 row supersedes an omitted state", async () => {
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeTier,
      flags: { all: true },
      response: { freeTierQuotas: [quota, { ...quota, freeTierOnly: true }] },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(0);
  expect(
    JSON.parse(result.stdout).items.map((item: { autoStop: boolean }) => item.autoStop),
  ).toEqual([true]);
  expect(quota).not.toHaveProperty("freeTierOnly");
});
test("an account-wide V2 response without the requested model produces no matching rows", async () => {
  const result = await invoke(
    {
      ...cases[0]!,
      command: commands.benefitFreeTier,
      flags: { model: "requested" },
      response: quotaResponse(["unrequested"]),
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).items).toEqual([]);
});
test.each([commands.usageModels, commands.billingDetails])(
  "missing first or subsequent list fails for %#",
  async (command) => {
    for (const page of [1, 2]) {
      const result = await invoke(
        {
          ...cases[2]!,
          command,
          flags: { ...usageDates, page, pageSize: 1 },
          pageResponse: (token) =>
            page === 2 && !token ? { list: [{}], totalCount: 2, nextToken: "two" } : {},
        },
        { format: "json", quiet: true },
      );
      expect(result.exitCode).toBe(ExitCode.GENERAL);
      expect(result.stdout).toBe("");
    }
    const empty = await invoke(
      {
        ...cases[2]!,
        command,
        flags: usageDates,
        pageResponse: () => ({ list: [], totalCount: 0 }),
      },
      { format: "json", quiet: true },
    );
    expect(empty.exitCode).toBe(0);
    expect(JSON.parse(empty.stdout).items).toEqual([]);
  },
);
test.each([commands.usageDimensions, commands.billingDimensions])(
  "malformed candidate payload cannot look like an empty list %#",
  async (command) => {
    const result = await invoke(
      {
        ...cases[2]!,
        command,
        flags: { ...usageDates, dimension: "workspace" },
        response: { success: true, data: {} },
      },
      { format: "json", quiet: true },
    );
    expect(result.exitCode).toBe(ExitCode.GENERAL);
    expect(result.stdout).toBe("");
  },
);
test("missing quota percentage still applies the usage band from the balance", async () => {
  const result = await queryQuota({ quotaStatus: "used-80-plus" }, "json", [
    { ...quotaRecords[2]!, quotaTotalPercentage: undefined },
  ]);
  expect(JSON.parse(result).items[0]?.usageBand).toBe("high");
});

test.each([
  [{ data: { success: true, data: null } }, "unconfirmed"],
  [{ data: { success: true } }, "unconfirmed"],
  [{ data: { DataV2: { data: { success: true, data: null } } } }, "unconfirmed"],
  [{ data: { success: true, data: { success: false, successModels: ["first"] } } }, "failed"],
  [{ success: false, data: { success: true, successModels: ["first"] } }, "failed"],
  [{ success: true, successModels: ["other"] }, "unconfirmed"],
  [{ success: true, successModels: ["first"], successCount: 0 }, "unconfirmed"],
  [{ success: true, failureModels: "invalid" }, "unconfirmed"],
] as const)("an invalid switch result %j stops later writes", async (response, state) => {
  batchResult = response;
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeQuotaOnly,
      flags: { model: "first,second", off: true },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  if (state === "unconfirmed") expect(result.stderr).toContain("could not confirm");
  expect(JSON.parse(result.stdout).items).toEqual([
    { model: "first", status: state },
    { model: "second", status: "not_attempted" },
  ]);
  expect(calls.filter((call) => call.api.includes("batchDeactivate"))).toHaveLength(1);
});

test.each([
  { success: true, failureModels: [] },
  { data: { success: true, data: { successModels: ["first"] } } },
  { data: { DataV2: { data: { success: true, data: { successCount: 1 } } } } },
])("valid switch confirmation %j remains supported", async (response) => {
  batchResult = response;
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeQuotaOnly,
      flags: { model: "first", off: true },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).items).toEqual([{ model: "first", status: "confirmed" }]);
});

test("quota lookup resolves omitted switch values before filtering and paging", async () => {
  quotaRead = (_api, models) => quotaResponse(models);
  const records = [
    { ...quota, model: "enabled" },
    { ...quota, model: "empty", quotaTotal: 0 },
    { ...quota, model: "known", freeTierOnly: false },
    { ...quota, model: "unissued", quotaStatus: "UNKNOWN", quotaInitTotal: 0, quotaTotal: 0 },
  ];
  const result = JSON.parse(
    await queryQuota({ quotaStatus: "all", freeQuotaOnly: "on", pageSize: 1 }, "json", records),
  );
  expect(result.pagination.total).toBe(2);
  expect(result.items[0]).toMatchObject({ model: "empty", autoStop: true });
  expect(
    calls.map((call) => (call.data.queryFreeTierQuotaRequestV2 as { models?: string[] }).models),
  ).toEqual([undefined, ["enabled", "empty"]]);
});

test("a named quota never reports a missing switch as off", async () => {
  let reads = 0;
  quotaRead = () => ({
    freeTierQuotas: [{ ...quota, model: "first", freeTierOnly: reads++ === 0 ? undefined : true }],
  });
  const result = await invoke(
    {
      ...cases[0]!,
      command: commands.benefitFreeTier,
      flags: { model: "first", freeQuotaOnly: "off" },
      response: { data: { data: { freeTierQuotas: [{ ...quota, model: "first" }] } } },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).items).toEqual([]);
  expect(calls.filter((call) => call.api.endsWith("AsynV2"))).toHaveLength(2);
});

test.each(["empty", "conflict"])(
  "incomplete status lookup (%s) cannot produce a successful quota filter",
  async (mode) => {
    quotaRead = () => ({
      data: {
        data: {
          freeTierQuotas:
            mode === "empty"
              ? []
              : [
                  { ...quota, model: "first", freeTierOnly: true },
                  { ...quota, model: "first", freeTierOnly: false },
                ],
        },
      },
    });
    const result = await invoke(
      {
        ...cases[0]!,
        command: commands.benefitFreeTier,
        flags: { freeQuotaOnly: "off" },
        response: { data: { data: { freeTierQuotas: [{ ...quota, model: "first" }] } } },
      },
      { format: "json", quiet: true },
    );
    expect(result.exitCode).toBe(ExitCode.GENERAL);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("first");
  },
);

test.each([true, false, undefined])(
  "disable all checks an exhausted model with omitted status (%s)",
  async (enabled) => {
    quotaRead = () => ({
      data: {
        data: {
          freeTierQuotas:
            enabled === undefined ? [] : [{ ...quota, model: "empty", freeTierOnly: enabled }],
        },
      },
    });
    const result = await invoke(
      {
        ...cases[1]!,
        command: commands.benefitFreeQuotaOnly,
        flags: { all: true, off: true },
        response: {
          data: {
            data: {
              freeTierQuotas: [
                { ...quota, model: "first", freeTierOnly: true },
                { ...quota, model: "empty", quotaTotal: 0 },
              ],
            },
          },
        },
      },
      { format: "json", quiet: true },
    );
    expect(calls.filter((call) => call.api.endsWith("AsynV2"))).toHaveLength(2);
    expect(result.exitCode).toBe(enabled === undefined ? ExitCode.GENERAL : 0);
    const writes = calls.filter((call) => call.api.includes("batchDeactivate"));
    expect(writes).toHaveLength(enabled === undefined ? 0 : enabled ? 2 : 1);
    if (enabled)
      expect(JSON.parse(result.stdout).items[1]).toEqual({ model: "empty", status: "confirmed" });
  },
);

test.each([401, 403, 429])(
  "catalog HTTP %i stops queued lookups in the quota command",
  async (httpStatus) => {
    const visited: string[] = [];
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const result = await invoke(
      {
        ...cases[0]!,
        command: commands.benefitFreeTier,
        flags: { model: "first,second,third,fourth" },
        catalogRead: async (name) => {
          visited.push(name);
          if (name === "first")
            throw new BailianError("catalog rejected", ExitCode.GENERAL, undefined, {
              api: { httpStatus },
            });
          await pending;
          return { list: [], total: 0 };
        },
      },
      { format: "json", quiet: true },
    );
    release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(result.exitCode).toBe(ExitCode.GENERAL);
    expect(result.stderr).toContain("catalog rejected");
    expect(visited).toEqual(["first", "second"]);
    expect(calls.every((call) => call.api === MODEL_LIST_API)).toBe(true);
  },
);

test("billing details retain per-row dates and money on narrow terminals", async () => {
  vi.stubEnv("NO_COLOR", "1");
  const longName = "研发团队国际站账单核对测试工作空间".repeat(4);
  const rows = [
    {
      billingDate: "2026-09-01",
      billingMonth: "2026-09",
      modelName: "model-1",
      workSpaceName: longName,
      amountTypeName: "Input",
      billQuantity: 0,
      stepQuantityUnit: "tokens",
      requireAmount: "0.000123",
      currency: "CNY",
    },
    {
      billingDate: "2026-09-02",
      modelName: "model-2",
      workSpaceName: longName,
      amountTypeName: "Output over a very long input and output context",
      billQuantity: "1200123456.789",
      stepQuantityUnit: "tokens",
      requireAmount: "1.00",
      currency: "CNY",
    },
  ];
  const scenario = {
    ...cases[2]!,
    command: commands.billingDetails,
    flags: { start: "2026-09-01", end: "2026-09-03" },
    response: { success: true, data: { list: rows } },
  };
  const text = await invoke(scenario, { format: "text" });
  expect(text.exitCode, text.stderr).toBe(0);
  const lines = text.stdout.split("\n");
  expect(lines.slice(1).join("\n")).toContain("2026-09-01");
  expect(text.stdout).toContain("2026-09-02");
  expect(text.stdout).toContain("0.000123");
  expect(text.stdout).toContain("1200123456.789 tokens");
  expect(text.stdout).toContain("Output");
  expect(text.stdout.replaceAll("\n", "")).toContain(longName);
  for (const line of lines)
    expect(displayWidth(line)).toBeLessThanOrEqual(process.stdout.columns || 80);
  const json = await invoke(scenario, { format: "json" });
  expect(JSON.parse(json.stdout).items).toEqual(rows);
});

test("monthly billing details display the billing month", async () => {
  const result = await invoke(
    {
      ...cases[2]!,
      command: commands.billingDetails,
      flags: { granularity: "month", start: "2026-06", end: "2026-09" },
      response: {
        success: true,
        data: {
          list: [{ billingMonth: "2026-08", billingDate: "2026-08-12", requireAmount: "12.50" }],
        },
      },
    },
    { format: "text" },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toMatch(/2026-08\s+/);
});

test("billing overview shows percentage shares and keeps the raw JSON ratios", async () => {
  const groups = [
    { key: "a", percentage: "0.250000" },
    { key: "b", percentage: "0" },
    { key: "c", percentage: "0.123456" },
    { key: "d" },
  ];
  const scenario = {
    ...cases[2]!,
    command: commands.billingOverview,
    response: { success: true, data: { groups } },
  };
  const text = await invoke(scenario, { format: "text" });
  expect(text.stdout).toContain("25.00%");
  expect(text.stdout).toMatch(/\s0\.00%/);
  expect(text.stdout).toContain("12.35%");
  expect(text.stdout).not.toMatch(/NaN|Infinity/);
  const json = await invoke(scenario, { format: "json" });
  expect(JSON.parse(json.stdout).groups).toEqual(groups);
});

test("quota switch discovery can include enabled models with exhausted balances", async () => {
  const result = JSON.parse(
    await queryQuota({ freeQuotaOnly: "on", quotaStatus: "all", all: true }),
  );
  expect(result.items.map((row: { model: string }) => row.model)).toEqual([
    "stopped",
    "near-limit",
  ]);
});

test("very narrow details keep dates, option names and numeric values intact", async () => {
  const initial = Object.getOwnPropertyDescriptor(process.stdout, "columns");
  Object.defineProperty(process.stdout, "columns", { value: 24, configurable: true });
  try {
    const result = await invoke(
      {
        ...cases[2]!,
        command: commands.billingDetails,
        flags: { start: "2026-09-01", end: "2026-09-03", pageSize: 1 },
        response: {
          success: true,
          data: {
            list: [
              {
                billingDate: "2026-09-02",
                billQuantity: "1234567.123456",
                stepQuantityUnit: "tokens",
                requireAmount: "0.000012",
                currency: "CNY",
              },
            ],
            totalCount: 2,
            nextToken: "next",
          },
        },
      },
      { format: "text" },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    for (const value of [
      "2026-09-03",
      "2026-09-02",
      "1234567.123456 tokens",
      "0.000012 CNY",
      "--page-size",
    ])
      expect(result.stdout).toContain(value);
    for (const line of result.stdout.split("\n"))
      expect(displayWidth(line)).toBeLessThanOrEqual(24);
  } finally {
    if (initial) Object.defineProperty(process.stdout, "columns", initial);
    else Reflect.deleteProperty(process.stdout, "columns");
  }
});

test("model list includes media duration and keeps non-token units", async () => {
  const metrics = [
    { metricCode: "MODEL_USAGE_CALL_COUNT", value: "4" },
    { metricCode: "MEDIA_DURATION", unit: "seconds", value: "47" },
    { metricCode: "PDF_PAGE_COUNT", metricName: "PDF pages", unit: "pages", value: "0" },
  ];
  modelRows = [{ dimensions: [{ code: "MODEL_NAME", value: "video-model" }], metrics }];
  const scenario = { ...cases[2]!, command: commands.usageModels };
  const text = await invoke(scenario, { format: "text" });
  expect(text.stdout).toContain("47");
  expect(text.stdout).toContain("seconds");
  expect(text.stdout).toContain("PDF pages");
  const json = await invoke(scenario, { format: "json" });
  expect(JSON.parse(json.stdout).items[0].metrics).toEqual(metrics);
});

test("usage breakdown renders the requested section without JSON syntax", async () => {
  const scenario = {
    ...cases[2]!,
    command: commands.usageBreakdown,
    flags: { ...usageDates, model: "video", section: "summary" },
  };
  const text = await invoke(scenario, { format: "text" });
  expect(text.exitCode, text.stderr).toBe(0);
  expect(text.stdout).toContain("Successful Calls");
  expect(text.stdout).not.toContain('"metrics"');
  expect(
    JSON.parse((await invoke(scenario, { format: "json" })).stdout).sections.summary.metrics[0]
      .value,
  ).toBe("3");
});

test("billing breakdown keeps the metric amount separate from the quantities", async () => {
  const usageMetrics = [
    {
      metricName: "Media",
      requireAmount: "28.20",
      amountTypes: [
        { amountTypeName: "720P", billQuantity: "47.000000", unit: "seconds" },
        { amountType: "HD", billQuantity: "0", unit: "seconds" },
      ],
    },
  ];
  const scenario = {
    ...cases[2]!,
    command: commands.billingBreakdown,
    flags: { ...usageDates, model: "video" },
    response: { success: true, data: { requireAmount: "28.20", currency: "CNY", usageMetrics } },
  };
  const text = await invoke(scenario, { format: "text" });
  expect(text.exitCode, text.stderr).toBe(0);
  expect(text.stdout).toMatch(/720P.*47.*seconds/);
  expect(text.stdout).toMatch(/HD.*0.*seconds/);
  expect(JSON.parse((await invoke(scenario, { format: "json" })).stdout).usageMetrics).toEqual(
    usageMetrics,
  );
});

test("compact quota output preserves names, balances and state in 42 columns", async () => {
  const original = Object.getOwnPropertyDescriptor(process.stdout, "columns");
  Object.defineProperty(process.stdout, "columns", { value: 42, configurable: true });
  try {
    const text = await queryQuota({ quotaStatus: "all", pageSize: 5 }, "text");
    expect(text).toContain("near-limit");
    expect(text).toContain("ON");
    for (const line of text.split("\n")) expect(displayWidth(line)).toBeLessThanOrEqual(42);
  } finally {
    if (original) Object.defineProperty(process.stdout, "columns", original);
    else Reflect.deleteProperty(process.stdout, "columns");
  }
});

test("account switch dry-run states the proposed action without sending a change", async () => {
  const scenario = {
    ...cases[1]!,
    command: commands.benefitFreeQuotaOnly,
    flags: { model: "video", on: true },
  };
  const text = await invoke(scenario, { format: "text", dryRun: true });
  expect(text.exitCode, text.stderr).toBe(0);
  expect(text.stdout).toContain("Dry run");
  expect(text.stdout).toContain("video");
  expect(text.stdout).toContain("ON");
  expect(calls).toHaveLength(0);
});

test("usage and billing titles and headers use terminal colors only for interactive output", async () => {
  const original = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
  try {
    vi.stubEnv("NO_COLOR", undefined);
    vi.stubEnv("FORCE_COLOR", undefined);
    vi.stubEnv("COLORTERM", "truecolor");
    const output = await invoke(cases[2]!, { format: "text" });
    expect(output.stdout).toContain("\x1b[38;2;147;51;234m");
    expect(output.stdout).toContain("48;2;0;150;160m");
    vi.stubEnv("NO_COLOR", "1");
    expect((await invoke(cases[2]!, { format: "text" })).stdout).not.toContain("\x1b[");
  } finally {
    if (original) Object.defineProperty(process.stdout, "isTTY", original);
    else Reflect.deleteProperty(process.stdout, "isTTY");
  }
});

test("billing detail removes padding zeros while retaining fractional charges and raw JSON", async () => {
  const row = {
    modelName: "video",
    billQuantity: "47.000000000000",
    stepQuantityUnit: "seconds",
    requireAmount: "0.000030000000",
    currency: "CNY",
  };
  const scenario = {
    ...cases[2]!,
    command: commands.billingDetails,
    response: { success: true, data: { list: [row] } },
  };
  const text = await invoke(scenario, { format: "text" });
  expect(text.stdout).toMatch(/47\s+seconds\s+0\.00003\s+CNY/);
  expect(JSON.parse((await invoke(scenario, { format: "json" })).stdout).items).toEqual([row]);
});

test("breakdown avoids repeating equal metric totals and shows trend points", async () => {
  const metric = {
    metricCode: "MEDIA_DURATION",
    metricName: "Duration",
    unit: "seconds",
    value: "47",
    usageCategory: "MODEL_USAGE",
    groups: [{ name: "720P", value: "47" }],
  };
  overviewResult = { success: true, data: { metrics: [metric] } };
  const result = await invoke(
    {
      ...cases[2]!,
      command: commands.usageBreakdown,
      flags: { ...usageDates, model: "video", section: "model-usage" },
      response: {
        success: true,
        data: {
          metricCode: "MEDIA_DURATION",
          metricName: "Duration",
          unit: "seconds",
          total: "47",
          resultByTime: [{ period: "20261001", total: "15" }],
          groupByTotal: [{ name: "720P", value: "47" }],
        },
      },
    },
    { format: "text" },
  );
  expect(result.stdout).toContain("2026-10-01");
  expect(result.stdout).toMatch(/720P\s+47/);
  expect(result.stdout.match(/47\s+seconds/g)).toHaveLength(1);
});

test("an ANSI quota header is measured only by its visible columns", async () => {
  const columns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
  const terminal = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  Object.defineProperty(process.stdout, "columns", { value: 120, configurable: true });
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
  try {
    vi.stubEnv("COLORTERM", "truecolor");
    vi.stubEnv("NO_COLOR", undefined);
    vi.stubEnv("FORCE_COLOR", undefined);
    const wide = await queryQuota({ quotaStatus: "all" }, "text");
    expect(wide).toMatch(/Model.*Type.*Remaining.*Auto-Stop/);
    expect(wide).toContain("\x1b[32mON");
    vi.stubEnv("NO_COLOR", "1");
    expect(await queryQuota({ quotaStatus: "all" }, "text")).not.toContain("\x1b[");
  } finally {
    if (columns) Object.defineProperty(process.stdout, "columns", columns);
    else Reflect.deleteProperty(process.stdout, "columns");
    if (terminal) Object.defineProperty(process.stdout, "isTTY", terminal);
    else Reflect.deleteProperty(process.stdout, "isTTY");
  }
});

test("a grouped trend does not hide the itemization rolled up under Others", async () => {
  const metric = {
    metricCode: "MEDIA_DURATION",
    metricName: "Duration",
    unit: "seconds",
    value: "47",
    usageCategory: "MODEL_USAGE",
    groups: [
      { name: "HD", value: "15" },
      { name: "Low", value: "32" },
    ],
  };
  overviewResult = { success: true, data: { metrics: [metric] } };
  const result = await invoke(
    {
      ...cases[2]!,
      command: commands.usageBreakdown,
      flags: { ...usageDates, model: "video", section: "model-usage" },
      response: {
        success: true,
        data: {
          metricCode: "MEDIA_DURATION",
          metricName: "Duration",
          unit: "seconds",
          total: "47.000",
          groupByTotal: [
            { name: "HD", value: "15" },
            { key: "DIMENSION_GROUP_OTHERS_VALUE", value: "32" },
          ],
        },
      },
    },
    { format: "text" },
  );
  expect(result.stdout).toMatch(/Low\s+32/);
  expect(result.stdout.match(/47(?:\.000)?\s+seconds/g)).toHaveLength(1);
});
test("control characters in cell values do not leak into quota alerts or tables", async () => {
  const records = [{ ...quotaRecords[2]!, model: "example\u0007\u0008\u0000\nmodel" }];
  const text = await queryQuota({ all: true }, "text", records);
  expect(text).toContain("example model");
  expect(text).not.toContain("\u0007");
  expect(text).not.toContain("\u0008");
  expect(text).not.toContain("\u0000");
  const json = JSON.parse(await queryQuota({ all: true }, "json", records));
  expect(json.items[0].model).toBe(records[0].model);
});

test("implicit token units share one header without duplicate columns", async () => {
  modelRows = ["tokens", undefined, "Tokens"].map((unit, index) => ({
    dimensions: [{ code: "MODEL_NAME", value: "text-" + index }],
    metrics: [{ metricCode: "TOKEN", unit, value: "45" }],
  }));
  const text = await invoke({ ...cases[2]!, command: commands.usageModels }, { format: "text" });
  expect(text.stdout.match(/\bToken\b/g)).toHaveLength(1);
});
test("billing item rows duplicated in the total and a metric are displayed once", async () => {
  const amounts = [{ amountType: "720P", billQuantity: "47", unit: "seconds" }];
  const result = await invoke(
    {
      ...cases[2]!,
      command: commands.billingBreakdown,
      flags: { ...usageDates, model: "movie" },
      response: {
        success: true,
        data: {
          usageMetrics: [{ metricCode: "MEDIA_DURATION", amountTypes: amounts }],
          amountTypes: [...amounts, { amountType: "SD", billQuantity: "10" }],
        },
      },
    },
    { format: "text" },
  );
  expect(result.stdout.match(/720P/g)).toHaveLength(1);
  expect(result.stdout).toContain("SD");
});
test("billing breakdown JSON does not run display logic on unknown nested data", async () => {
  const result = await invoke(
    {
      ...cases[2]!,
      command: commands.billingBreakdown,
      flags: { ...usageDates, model: "movie" },
      response: { success: true, data: { usageMetrics: [null] } },
    },
    { format: "json" },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).usageMetrics).toEqual([null]);
});

test("V2 account reads filter categories locally in one request", async () => {
  const result = await invoke(
    {
      ...cases[0]!,
      command: commands.benefitFreeTier,
      flags: { modelType: "audio,embedding", all: true },
      response: {
        freeTierQuotas: ["Voice", "Vector", "Text", "Realtime"].map((model) => ({
          ...quota,
          model,
          freeTierOnly: true,
          modelTypes: [model],
        })),
      },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(calls).toHaveLength(1);
  expect(
    JSON.parse(result.stdout)
      .items.map((row: { type: string }) => row.type)
      .sort(),
  ).toEqual(["Audio", "Audio", "Embedding"]);
});
test("named switch writes stay scoped when V2 returns the entire account", async () => {
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeQuotaOnly,
      flags: { model: "wanted", off: true },
      response: quotaResponse(["other", "wanted"]),
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(
    calls.filter((call) => call.api.includes("batchDeactivate")).map((call) => call.data),
  ).toEqual([{ BatchDeactivateFreeTierOnlyRequest: { models: ["wanted"] } }]);
});

test("V2 exhausted, expired and realtime rows preserve CLI bands and categories", async () => {
  const result = await invoke(
    {
      ...cases[0]!,
      command: commands.benefitFreeTier,
      flags: { quotaStatus: "all", all: true },
      response: {
        freeTierQuotas: [
          {
            ...quota,
            model: "qwen-omni-realtime",
            modelTypes: ["Realtime"],
            quotaStatus: "EXHAUST",
            quotaTotal: 0,
            freeTierOnly: true,
          },
          {
            ...quota,
            model: "expired",
            modelTypes: ["Voice", "Realtime"],
            quotaStatus: "EXPIRED",
            freeTierOnly: false,
          },
        ],
      },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        model: "qwen-omni-realtime",
        type: "Multimodal",
        usageBand: "exhausted",
        autoStop: true,
      }),
      expect.objectContaining({
        model: "expired",
        type: "Audio",
        usageBand: null,
        remainingPercent: null,
      }),
    ]),
  );
});

test("legacy full query reads V2 once and only returns catalog matches", async () => {
  const names = mockCatalog(405);
  const result = await invoke(
    { ...cases[0]!, flags: { all: true }, response: quotaResponse(["outside", ...names]) },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(calls.filter((call) => call.api.endsWith("AsynV2"))).toHaveLength(1);
  expect(JSON.parse(result.stdout).map((item: { model: string }) => item.model)).toEqual(names);
});
test.each([commands.benefitFreeQuotaOnly, commands.usageFreetier])(
  "a named disable rejects unrelated V2 rows before any write (%#)",
  async (command) => {
    const result = await invoke(
      {
        ...cases[1]!,
        command,
        flags: { model: "absent", off: true },
        response: quotaResponse(["other"]),
      },
      { format: "json", quiet: true },
    );
    expect(result.exitCode).toBe(ExitCode.GENERAL);
    expect(calls.some((call) => call.api.includes("batch"))).toBe(false);
  },
);

test.each([
  { returned: [], overview: undefined },
  { returned: ["first"], overview: undefined },
  {
    returned: ["first", "first"],
    overview: { availableQuotaModelCount: 2, exhaustedOrExpiredModelCount: 0 },
  },
  {
    returned: ["first"],
    overview: { availableQuotaModelCount: 0, exhaustedOrExpiredModelCount: 1 },
  },
  { returned: ["first"], overview: { availableQuotaModelCount: 1 } },
])(
  "legacy disable-all blocks writes on unverifiable V2 coverage %#",
  async ({ returned, overview }) => {
    modelList = [{ model: "first" }, { model: "second" }];
    const result = await invoke(
      {
        ...cases[1]!,
        flags: { all: true, off: true },
        response: {
          ...quotaResponse(returned).data.data,
          freeTierQuotaOverview: overview,
        },
      },
      { format: "json", quiet: true },
    );
    expect(result.exitCode).toBe(ExitCode.GENERAL);
    expect(result.stderr).toContain("second");
    expect(calls.some((call) => call.api.includes("batch"))).toBe(false);
  },
);

test("an unrecognized quota status cannot silently pass disable-all reconciliation", async () => {
  modelList = [{ model: "first" }, { model: "second" }];
  const result = await invoke(
    {
      ...cases[1]!,
      flags: { all: true, off: true },
      response: {
        freeTierQuotas: [
          { ...quota, model: "first", quotaStatus: "SUSPENDED", freeTierOnly: true },
        ],
        freeTierQuotaOverview: { availableQuotaModelCount: 0, exhaustedOrExpiredModelCount: 0 },
      },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  expect(calls.some((call) => call.api.includes("batch"))).toBe(false);
});

test("legacy disable-all reconciles issued quotas before excluding catalog-only models", async () => {
  modelList = [{ model: "first" }, { model: "no-grant" }];
  const result = await invoke(
    {
      ...cases[1]!,
      flags: { all: true, off: true },
      response: {
        freeTierQuotas: [
          { ...quota, model: "first", freeTierOnly: true },
          { ...quota, model: "outside", quotaStatus: "EXPIRED", quotaTotal: 0, freeTierOnly: true },
        ],
        freeTierQuotaOverview: { availableQuotaModelCount: 1, exhaustedOrExpiredModelCount: 1 },
      },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(calls[1]?.data).toMatchObject({ queryFreeTierQuotaRequestV2: { needOverviewInfo: true } });
  expect(calls.filter((call) => call.api.includes("batch")).map((call) => call.data)).toEqual([
    { BatchDeactivateFreeTierOnlyRequest: { models: ["first"] } },
  ]);
});

test.each([{}, { modelType: "text" }])(
  "named quota reads ignore malformed unrelated rows %#",
  async (filters) => {
    const result = await invoke(
      {
        ...cases[0]!,
        command: commands.benefitFreeTier,
        flags: { model: "qwen-test", ...filters },
        response: {
          freeTierQuotas: [
            { model: "other", quotaTotal: null },
            { ...quota, modelTypes: ["Text"], freeTierOnly: true },
          ],
        },
      },
      { format: "json", quiet: true },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).items).toMatchObject([{ model: "qwen-test", autoStop: true }]);
  },
);

test("legacy disable-all keeps exhausted models already off in skipped", async () => {
  modelList = [{ model: "qwen-test" }];
  const result = await invoke(
    {
      ...cases[1]!,
      flags: { all: true, off: true },
      response: {
        freeTierQuotas: [{ ...quota, quotaStatus: "EXHAUST", quotaTotal: 0, freeTierOnly: false }],
      },
    },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ processed: [], skipped: ["qwen-test"] });
  expect(calls.some((call) => call.api.includes("batch"))).toBe(false);
});

test("a failed Console envelope with quota data cannot authorize a switch change", async () => {
  const result = await invoke(
    {
      ...cases[1]!,
      command: commands.benefitFreeQuotaOnly,
      flags: { model: "target", off: true },
      response: {
        data: {
          DataV2: {
            data: {
              success: false,
              errorCode: "Forbidden",
              errorMsg: "quota read denied",
              data: { freeTierQuotas: [{ ...quota, model: "target", freeTierOnly: true }] },
            },
          },
        },
      },
    },
    { format: "json", quiet: true },
  );
  expect(calls.some((call) => call.api.includes("batch"))).toBe(false);
  expect(result.exitCode).toBe(ExitCode.GENERAL);
  expect(result.stderr).toContain("quota read denied");
});
