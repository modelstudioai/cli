import { Client } from "bailian-cli-core";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi, afterEach } from "vite-plus/test";
import { runCommandHelp, runCommandInProcess } from "./helpers.ts";
import { USAGE_ROUTES } from "./topic-routes.ts";

describe("usage and billing analysis", () => {
  test.each(["usage", "billing"])(
    "%s previews current and previous periods without credentials",
    async (kind) => {
      const result = await runCommandInProcess(USAGE_ROUTES, [
        kind,
        "analyze",
        "--start",
        "2026-12-10",
        "--end",
        "2026-12-16",
        "--analysis-model",
        "qwen-plus",
        "--dry-run",
        "--output",
        "json",
      ]);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        model: "qwen-plus",
        previousPeriod: { start: "2026-12-03", end: "2026-12-09" },
        inferenceCalls: 0,
      });
    },
  );
  test.each([
    ["--days", "0"],
    ["--days", "32"],
    ["--start", "2026-12-10"],
    ["--workspace-id", " "],
    ["--input", "-", "--days", "7"],
    ["--input", "-", "--model", "sample"],
  ])("rejects invalid scope %j before auth", async (...args) => {
    const result = await runCommandInProcess(USAGE_ROUTES, [
      "usage",
      "analyze",
      ...args,
      "--dry-run",
    ]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(result.stderr).toContain(args[0]);
  });
});

const period = { start: "2026-12-10", end: "2026-12-16" };
const credentials = [
  "--api-key",
  "fake-model-key",
  "--base-url",
  "https://ws-test.cn-beijing.maas.aliyuncs.com",
  "--access-key-id",
  "fake-access-key",
  "--access-key-secret",
  "fake-secret",
];
const json = ["--output", "json"];
const dateArgs = ["--start", period.start, "--end", period.end];
const metrics = [{ metricCode: "MODEL_USAGE_CALL_COUNT", unit: "times", value: "4" }];

afterEach(() => vi.restoreAllMocks());

test.each(["billing", "usage"])("%s documents both auth domains", async (kind) => {
  const help = await runCommandHelp(USAGE_ROUTES, [kind, "analyze", "--help"]);
  expect(help.stderr).toMatch(/API Key.*OpenAPI/);
  expect(help.stderr).toContain("--analysis-model");
  expect(help.stderr).toContain("--report");
  expect(help.stderr).not.toContain("--report-mode");
  expect(help.stderr.includes("--budget")).toBe(kind === "billing");
});

test("one Chat request for a combined input, with no OpenAPI credentials, no raw labels or unrecognized fields", async () => {
  const folder = mkdtempSync(join(tmpdir(), "analysis-test-"));
  const file = join(folder, "input.json");
  const query = vi
    .spyOn(Client.prototype, "openApiJson")
    .mockRejectedValue(new Error("extra read"));
  const chat = vi.spyOn(Client.prototype, "requestJson").mockResolvedValue({
    choices: [
      {
        message: {
          content: JSON.stringify({ findings: [{ text: "Check M1", evidence: ["F2"] }] }),
        },
      },
    ],
    usage: { total_tokens: 88 },
  });
  try {
    writeFileSync(
      file,
      JSON.stringify({
        usage: { period, items: [{ model: "private-model", metrics }] },
        billing: {
          period,
          totalAmount: "12.50",
          currency: "CNY",
          groupBy: "BASE_MODEL",
          groups: [{ key: "private-model", amount: "12.50" }],
        },
        note: "private-data",
      }),
    );
    const args = [
      "billing",
      "analyze",
      "--input",
      file,
      "--question",
      "Check private-model ws-account sk-abcdef",
      "--budget",
      "15",
      ...json,
    ];
    const preview = await runCommandInProcess(USAGE_ROUTES, [...args, "--dry-run"]);
    expect(preview.exitCode, preview.stderr).toBe(0);
    expect(chat).not.toHaveBeenCalled();
    const result = await runCommandInProcess(USAGE_ROUTES, [
      ...args,
      "--api-key",
      "fake-model-key",
      "--base-url",
      "https://ws-test.cn-beijing.maas.aliyuncs.com",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      analysis: "Check private-model",
      status: "ok",
      conclusion: "Check private-model",
      nextSteps: expect.arrayContaining([
        expect.not.objectContaining({ command: expect.any(String) }),
      ]),
      facts: { billing: { budgetRemaining: 2.5 } },
      usage: { total_tokens: 88 },
    });
    expect(result.stderr).toContain("ANALYSIS_INFERENCE");
    expect(query).not.toHaveBeenCalled();
    expect(chat).toHaveBeenCalledTimes(1);
    const request = chat.mock.calls[0]![0];
    expect(request.body).toMatchObject({
      stream: false,
      enable_search: false,
      enable_thinking: false,
    });
    expect(JSON.stringify(request.body)).not.toMatch(
      /private-model|private-data|ws-account|sk-abcdef/,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
test("real auth middleware, pagination, consistent filters, and no extra inference", async () => {
  const query = vi.spyOn(Client.prototype, "openApiJson").mockImplementation(async (options) => {
    const params = options.queryParams!;
    const next = Boolean(params.nextToken);
    const data =
      options.action === "GetModelUsageTrend"
        ? {
            metricCode: "MODEL_USAGE_CALL_COUNT",
            total: "8",
            groupByTotal: [{ key: "ws-private", value: "8" }],
            resultByTime: [{ period: "2026-12-12", total: "8" }],
          }
        : {
            list: [
              { dimensions: [{ code: "MODEL_NAME", value: next ? "second" : "first" }], metrics },
            ],
            totalCount: 2,
            nextTokens: next ? [] : ["cursor"],
          };
    return { Success: true, data };
  });
  const chat = vi
    .spyOn(Client.prototype, "requestJson")
    .mockResolvedValue({ choices: [{ message: { content: "Done" } }] });
  const result = await runCommandInProcess(USAGE_ROUTES, [
    "usage",
    "analyze",
    ...dateArgs,
    "--model",
    "first,second",
    "--group-by",
    "workspace",
    "--workspace-id",
    "ws-private",
    "--analysis-model",
    "chosen",
    ...credentials,
    ...json,
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(query).toHaveBeenCalledTimes(5);
  for (const [request] of query.mock.calls) {
    expect(String(request.queryParams?.filter)).toContain("ws-private");
    expect(String(request.queryParams?.filter)).toContain("second");
  }
  expect(chat).toHaveBeenCalledTimes(1);
  expect(chat.mock.calls[0]![0].body).toMatchObject({ model: "chosen" });
  expect(JSON.stringify(chat.mock.calls)).not.toContain("ws-private");
  expect(JSON.parse(result.stdout).facts.usage.distributions[0]).toMatchObject({
    dimension: "WORKSPACE_ID",
    groups: [{ sharePercent: 100 }],
  });
});
test.each([
  { data: { list: [], totalCount: 0 } },
  { data: { list: [], totalCount: 2, nextToken: "stale" } },
  { success: false, message: "rejected" },
])("bad or empty OpenAPI data never reaches Chat", async (response) => {
  vi.spyOn(Client.prototype, "openApiJson").mockResolvedValue({ RequestId: "test", ...response });
  const chat = vi.spyOn(Client.prototype, "requestJson").mockRejectedValue(new Error("unexpected"));
  const result = await runCommandInProcess(USAGE_ROUTES, [
    "usage",
    "analyze",
    ...dateArgs,
    ...credentials,
    ...json,
  ]);
  expect(result.exitCode).not.toBe(0);
  expect(chat).not.toHaveBeenCalled();
});

test("analyze defaults to Max even with a configured general text model", async () => {
  const folder = mkdtempSync(join(tmpdir(), "analysis-profile-"));
  try {
    writeFileSync(join(folder, "config.json"), JSON.stringify({ default_text_model: "qwen-plus" }));
    const result = await runCommandInProcess(
      USAGE_ROUTES,
      ["usage", "analyze", "--dry-run", ...json],
      { BAILIAN_CONFIG_DIR: folder },
    );
    expect(JSON.parse(result.stdout).model).toBe("qwen4-max");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
test("live billing fetches relevant trends once, keeps filters on next steps and does not invent pricing", async () => {
  const queries = vi.spyOn(Client.prototype, "openApiJson").mockImplementation(async (options) => {
    const params = options.queryParams!;
    const data =
      options.action === "GetBillingTrend"
        ? {
            costTotals: { amount: "7", currency: "CNY" },
            groupByTotal: [{ key: "custom-model", amount: 7 }],
          }
        : options.action === "GetModelUsageTrend"
          ? {
              metricCode: params.metricCode,
              total: "4",
              resultByTime: [{ period: "20261212", total: "4" }],
            }
          : {
              list: [
                {
                  dimensions: [{ code: "MODEL_NAME", value: "custom-model" }],
                  metrics: [
                    ...metrics,
                    { metricCode: "MEDIA_DURATION", unit: "seconds", value: "4" },
                  ],
                },
              ],
              totalCount: 1,
            };
    return { Success: true, data };
  });
  const chat = vi.spyOn(Client.prototype, "requestJson").mockResolvedValue({
    choices: [
      {
        message: {
          content: JSON.stringify({
            findings: [{ text: "The price increased.", evidence: ["F1"] }],
            checks: ["billing-details", "sources"],
          }),
        },
      },
    ],
  });
  const result = await runCommandInProcess(USAGE_ROUTES, [
    "billing",
    "analyze",
    ...dateArgs,
    "--model",
    "custom-model",
    "--workspace-id",
    "ws-example",
    ...credentials,
    ...json,
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(
    queries.mock.calls
      .filter(([request]) => request.action === "GetModelUsageTrend")
      .map(([request]) => request.queryParams?.metricCode),
  ).toEqual(["MODEL_USAGE_CALL_COUNT", "MEDIA_DURATION"]);
  expect(chat).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(chat.mock.calls)).not.toContain("ws-example");
  const data = JSON.parse(result.stdout);
  expect(data.status).toBe("partial");
  expect(data.conclusion).toBeNull();
  expect(data.nextSteps[0].command).toContain("--base-model custom-model");
  expect(data.nextSteps[0].command).toContain("--workspace-id ws-example");
  expect(data.nextSteps[0].command).not.toContain("fake-");
  expect(data.nextSteps[1].command).not.toContain("billing trend");
  expect(data.nextSteps[1].command).toContain("--model custom-model");
  expect(data.limitations.join(" ")).toMatch(/price|pricing/i);
});

test("duration-only checks keep the source metric", async () => {
  vi.spyOn(Client.prototype, "openApiJson").mockImplementation(async (options) => ({
    Success: true,
    data:
      options.action === "GetModelUsageTrend"
        ? {
            metricCode: "MEDIA_DURATION",
            total: "30",
            resultByTime: Array.from({ length: 7 }, (_, index) => ({
              period: "202612" + (index + 10),
              total: index === 1 ? "30" : "0",
            })),
          }
        : {
            list: [
              {
                dimensions: [{ code: "MODEL_NAME", value: "movie" }],
                metrics: [{ metricCode: "MEDIA_DURATION", unit: "seconds", value: "30" }],
              },
            ],
            totalCount: 1,
          },
  }));
  vi.spyOn(Client.prototype, "requestJson").mockResolvedValue({
    choices: [{ message: { content: '{"checks":["sources","peak-day"]}' } }],
  });
  const result = await runCommandInProcess(USAGE_ROUTES, [
    "usage",
    "analyze",
    ...dateArgs,
    ...credentials,
    ...json,
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(
    JSON.parse(result.stdout).nextSteps.map((step: { command: string }) => step.command),
  ).toEqual([
    expect.stringContaining("--metric media-duration"),
    expect.stringContaining("--metric media-duration"),
  ]);
});

test("live billing recovers a named model under Other in both periods without inflating the bill", async () => {
  const calls = vi.spyOn(Client.prototype, "openApiJson").mockImplementation(async (opts) => {
    const params = opts.queryParams!;
    const current = String(params.timePeriod).includes(period.start);
    if (opts.action === "GetBillingTrend") {
      const targeted = String(params.filter).includes("BASE_MODEL");
      const charge = current ? 4 : 2;
      return {
        Success: true,
        data: {
          costTotals: { amount: targeted ? charge : 100, currency: "CNY" },
          groupByTotal: targeted
            ? [{ key: "low-model", amount: charge }]
            : [
                { key: "major", amount: 90 },
                { key: "DIMENSION_GROUP_OTHERS_VALUE", amount: 10 },
              ],
        },
      };
    }
    if (opts.action === "GetModelUsageTrend")
      return { Success: true, data: { total: 4, resultByTime: [] } };
    return {
      Success: true,
      data: {
        list: [{ dimensions: [{ code: "MODEL_NAME", value: "low-model" }], metrics }],
        totalCount: 1,
      },
    };
  });
  const chat = vi
    .spyOn(Client.prototype, "requestJson")
    .mockResolvedValue({ choices: [{ message: { content: "{}" } }] });
  const result = await runCommandInProcess(USAGE_ROUTES, [
    "billing",
    "analyze",
    ...dateArgs,
    "--question",
    "low-model 花了多少？",
    "--workspace-id",
    "ws-original",
    "--api-key-id",
    "key-original",
    ...credentials,
    ...json,
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  const data = JSON.parse(result.stdout);
  expect(data.facts.billing.groups).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "low-model", current: 4, previous: 2, delta: 2 }),
      expect.objectContaining({ name: "Other", current: 6 }),
    ]),
  );
  expect(data.facts.billing.current).toBe(100);
  const extras = calls.mock.calls.filter(([req]) =>
    String(req.queryParams?.filter).includes("BASE_MODEL"),
  );
  expect(extras).toHaveLength(2);
  for (const [req] of extras) {
    const filter = String(req.queryParams?.filter);
    for (const item of ["ws-original", "key-original", "postpaid", "low-model"])
      expect(filter).toContain(item);
  }
  expect(chat).toHaveBeenCalledOnce();
  expect(JSON.stringify(chat.mock.calls)).not.toContain("low-model");
});

test("uses billing candidates for a billed model absent from online usage, preserving missing prior values", async () => {
  const requests = vi.spyOn(Client.prototype, "openApiJson").mockImplementation(async (opts) => {
    const params = opts.queryParams!;
    if (opts.action === "ListBillingDimensionValues")
      return { Success: true, data: [{ value: "offline-only-2026-11-30" }] };
    if (opts.action === "GetBillingTrend") {
      const targeted = String(params.filter).includes("BASE_MODEL");
      const current = String(params.timePeriod).includes(period.start);
      return {
        Success: true,
        data: {
          costTotals: { amount: targeted ? (current ? 3 : 0) : 100, currency: "CNY" },
          groupByTotal: targeted
            ? current
              ? [{ key: "offline-only-2026-11-30", amount: 3 }]
              : []
            : [
                { key: "offline-only", amount: 93 },
                { key: "DIMENSION_GROUP_OTHERS_VALUE", amount: 7 },
              ],
        },
      };
    }
    return { Success: true, data: { list: [], totalCount: 0 } };
  });
  vi.spyOn(Client.prototype, "requestJson").mockResolvedValue({
    choices: [{ message: { content: "{}" } }],
  });
  const result = await runCommandInProcess(USAGE_ROUTES, [
    "billing",
    "analyze",
    ...dateArgs,
    "--question",
    "offline-only-2026-11-30 的费用",
    ...credentials,
    ...json,
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  const group = JSON.parse(result.stdout).facts.billing.groups.find(
    (row: { name: string }) => row.name === "offline-only-2026-11-30",
  );
  expect(group?.current).toBe(3);
  expect(group?.previous).toBeUndefined();
  expect(JSON.stringify(requests.mock.calls)).not.toContain("的费用");
});

test("fetches active tool usage trends with the same model filters", async () => {
  const metricCode = "TOOL_CALL_COUNT";
  const calls = vi.spyOn(Client.prototype, "openApiJson").mockImplementation(async (opts) => {
    if (opts.action === "GetModelUsageTrend")
      return {
        Success: true,
        data: {
          metricCode,
          total: 7,
          resultByTime: Array.from({ length: 7 }, (_, index) => ({
            period: "202612" + (index + 10),
            total: 1,
            periodDetails: [{ key: "tool-model", value: 1 }],
          })),
        },
      };
    return {
      Success: true,
      data: {
        list: [
          {
            dimensions: [{ code: "MODEL_NAME", value: "tool-model" }],
            metrics: [{ metricCode, unit: "times", value: 7 }],
          },
        ],
        totalCount: 1,
      },
    };
  });
  vi.spyOn(Client.prototype, "requestJson").mockResolvedValue({
    choices: [{ message: { content: "{}" } }],
  });
  const result = await runCommandInProcess(USAGE_ROUTES, [
    "usage",
    "analyze",
    ...dateArgs,
    "--model",
    "tool-model",
    ...credentials,
    ...json,
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).facts.usage.modelPeaks).toContainEqual(
    expect.objectContaining({ name: "tool-model", value: 1 }),
  );
  const trends = calls.mock.calls.filter(([req]) => req.action === "GetModelUsageTrend");
  expect(trends).toHaveLength(1);
  expect(String(trends[0]?.[0].queryParams?.filter)).toContain("tool-model");
});

test.each([true, false])(
  "billing peak follows the recovered daily groups (details present: %s)",
  async (hasDetails) => {
    const other = "DIMENSION_GROUP_OTHERS_VALUE";
    const top = Array.from({ length: 10 }, (_, index) => ({ key: "model-" + index, amount: 10 }));
    vi.spyOn(Client.prototype, "openApiJson").mockImplementation(
      async ({ action, queryParams }) => {
        if (action === "ListModelUsageSummary")
          return { Success: true, data: { list: [], totalCount: 0 } };
        if (action === "ListBillingDimensionValues")
          return { Success: true, data: [{ value: "extra-model" }] };
        expect(action).toBe("GetBillingTrend");
        const targeted = String(queryParams?.filter).includes("BASE_MODEL");
        const day = JSON.parse(String(queryParams?.timePeriod)).start;
        const groups = targeted
          ? [{ key: "extra-model", amount: 8 }]
          : [...top, { key: other, amount: 13 }];
        const total = { amount: targeted ? 8 : 113, currency: "CNY" };
        return {
          Success: true,
          data: {
            costTotals: total,
            groupByTotal: groups,
            resultByTime:
              targeted && !hasDetails
                ? []
                : [
                    {
                      period: targeted ? day : day.replaceAll("-", ""),
                      total,
                      periodDetails: structuredClone(groups),
                    },
                  ],
          },
        };
      },
    );
    const chat = vi
      .spyOn(Client.prototype, "requestJson")
      .mockResolvedValue({ choices: [{ message: { content: "{}" } }] });
    const result = await runCommandInProcess(USAGE_ROUTES, [
      "billing",
      "analyze",
      "--start",
      period.start,
      "--end",
      period.start,
      "--question",
      "extra-model 的费用？",
      ...credentials,
      ...json,
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    const { facts, highlights } = JSON.parse(result.stdout);
    expect(facts.billing.groups).toContainEqual(
      expect.objectContaining({ name: "Other", current: 5 }),
    );
    expect(facts.billing.peak.amount).toBe(113);
    expect(facts.billing.peak.leader).toEqual(
      hasDetails ? { name: "model-0", amount: 10 } : undefined,
    );
    expect(highlights.join(" ")).not.toContain("Other  13");
    expect(chat).toHaveBeenCalledTimes(1);
    const request = chat.mock.calls[0]![0].body as { messages: { content: string }[] };
    const evidence = Object.values(JSON.parse(request.messages[1]!.content).evidence) as {
      kind: string;
      amount: number;
    }[];
    expect(
      evidence.filter((row) => row.kind === "bill-peak-group").map((row) => row.amount),
    ).toEqual(hasDetails ? [10] : []);
  },
);
