import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UsageBreakdown, UsageTrendResponse } from "@openagentpack/sdk";
import { httpTransport, REGIONS } from "bailian-cli-core";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  isDashScopeE2EReady,
  parseStdoutJson,
  runCommandE2e,
  runCommandHelp,
  runCommandInProcess,
} from "./helpers.ts";
import { MANAGED_AGENT_USAGE_ROUTES as ROUTES } from "./topic-routes.ts";

const API_KEY = "sk-managed-usage-test-only";
const START = "2026-11-02T10:15:30+08:00";
const END = "2026-11-02T14:00:01+08:00";
const RANGE = { start_time: START, end_time: END };
const QUERY_RANGE = {
  start_time: "2026-11-02T10:00:00+08:00",
  end_time: "2026-11-02T15:00:00+08:00",
};
const TIME_ARGS = ["--start-time", START, "--end-time", END];
const WORKSPACE_ARGS = ["--dimension", "workspace", ...TIME_ARGS];
const AGENT_ARGS = ["--dimension", "agent", "--agent-id", "agent_one", ...TIME_ARGS];
const SESSION_ARGS = ["--dimension", "session", "--session-id", "sesn_one"];
const PAGE_TOKEN = "cursor+/=&opaque";
const VERSION = " v1 ";

const MODEL_USAGE = {
  input_tokens: { value: 100, unit: "tokens" },
  output_tokens: { value: 40, unit: "tokens" },
  total_tokens: { value: 140, unit: "tokens" },
  cache_read_tokens: { value: 0, unit: "tokens" },
  cache_creation_tokens: { value: null, unit: "tokens" },
  cache_hit_ratio: { value: 0, unit: "ratio" },
};
const CALL_COUNT = { value: 2, unit: "count" };
const ZERO_COUNT = { value: 0, unit: "count" };
const USAGE = {
  total: {
    ...MODEL_USAGE,
    model_call_count: CALL_COUNT,
    tool_call_count: CALL_COUNT,
    builtin_tool_call_count: ZERO_COUNT,
    mcp_tool_call_count: CALL_COUNT,
    custom_tool_call_count: ZERO_COUNT,
    turns: CALL_COUNT,
    steps: CALL_COUNT,
    interrupt_error_count: ZERO_COUNT,
    model_failed_count: ZERO_COUNT,
    tool_failed_count: ZERO_COUNT,
    runtime_ms: { value: 800, unit: "ms" },
  },
  models: [
    {
      model_name: "qwen-plus",
      usage: { ...MODEL_USAGE, call_count: CALL_COUNT, failed_count: ZERO_COUNT },
    },
  ],
  tools: [
    {
      source: "mcp",
      tool_name: "search",
      usage: { call_count: CALL_COUNT, failed_count: ZERO_COUNT },
    },
  ],
} satisfies UsageBreakdown;
const SUMMARY = {
  request_id: "req-summary",
  data: { query_range: QUERY_RANGE, data_updated_at: END, usage: USAGE },
};
const EMPTY_SESSION = {
  request_id: "req-empty-session",
  data: {
    data_updated_at: null,
    usage: {
      total: Object.fromEntries(
        Object.entries(USAGE.total).map(([name, metric]) => [name, { ...metric, value: null }]),
      ),
      models: [],
      tools: [],
    },
  },
};
const TREND = {
  request_id: "req-trend",
  data: {
    query_range: QUERY_RANGE,
    granularity: "hour",
    data_updated_at: END,
    points: [
      { start_time: QUERY_RANGE.start_time, end_time: "2026-11-02T11:00:00+08:00", usage: USAGE },
    ],
    has_more: true,
    next_page_token: PAGE_TOKEN,
  },
} satisfies UsageTrendResponse;
const LAST_PAGE = {
  request_id: "req-last",
  data: { ...TREND.data, points: [], has_more: false, next_page_token: null },
};
const SPARSE_TREND = {
  ...TREND,
  data: {
    ...TREND.data,
    points: [
      ...TREND.data.points,
      {
        start_time: "2026-11-02T13:00:00+08:00",
        end_time: "2026-11-02T14:00:00+08:00",
        usage: {
          ...USAGE,
          total: {
            ...USAGE.total,
            total_tokens: { value: 0, unit: "tokens" },
            tool_call_count: { value: null, unit: "count" },
          },
        },
      },
    ],
  },
} satisfies UsageTrendResponse;
const OFFLINE_ENV = {
  DASHSCOPE_API_KEY: "",
  BAILIAN_API_KEY: "",
  DASHSCOPE_BASE_URL: "",
  BAILIAN_BASE_URL: "",
  BAILIAN_WORKSPACE_ID: "",
  BAILIAN_E2E: "0",
  BAILIAN_PRE: "0",
  NODE_OPTIONS: undefined,
  HTTP_PROXY: "",
  HTTPS_PROXY: "",
  ALL_PROXY: "",
  http_proxy: "",
  https_proxy: "",
  all_proxy: "",
  NO_PROXY: "127.0.0.1,localhost",
};
const directories: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.closeAllConnections();
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "bl-usage-e2e-"));
  directories.push(directory);
  return directory;
}

async function gateway(responseBody: unknown, status = 200) {
  const received: { method?: string; path?: string; authorization?: string; body: unknown }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    received.push({
      method: request.method,
      path: request.url,
      authorization: request.headers.authorization,
      body: body ? JSON.parse(body) : null,
    });
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(responseBody));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a local TCP port");
  return { baseUrl: `http://127.0.0.1:${address.port}`, received };
}

const QUERIES = [
  {
    label: "workspace summary",
    action: "summary",
    args: WORKSPACE_ARGS,
    body: { dimension: "workspace", time_range: RANGE },
    response: SUMMARY,
  },
  {
    label: "agent version summary",
    action: "summary",
    args: [...AGENT_ARGS, "--agent-version", VERSION, "--granularity", "hour"],
    body: {
      dimension: "agent",
      agent_id: "agent_one",
      agent_version: VERSION,
      time_range: RANGE,
      granularity: "hour",
    },
    response: SUMMARY,
  },
  {
    label: "session lifetime summary with no records",
    action: "summary",
    args: SESSION_ARGS,
    body: { dimension: "session", session_id: "sesn_one" },
    response: EMPTY_SESSION,
    // Verify the fresh CLI process uses the supplied API Key outside a project.
    runInSubprocess: true,
  },
  {
    label: "workspace trend with another page",
    action: "trend",
    args: [...WORKSPACE_ARGS, "--workspace-id", "ws-query", "--granularity", "hour"],
    body: { dimension: "workspace", time_range: RANGE, granularity: "hour" },
    response: TREND,
  },
  {
    label: "agent version trend with opaque cursor",
    action: "trend",
    args: [
      ...AGENT_ARGS,
      "--agent-version",
      VERSION,
      "--page-size",
      "100",
      "--page-token",
      PAGE_TOKEN,
    ],
    body: {
      dimension: "agent",
      agent_id: "agent_one",
      agent_version: VERSION,
      time_range: RANGE,
      page_size: 100,
      page_token: PAGE_TOKEN,
    },
    response: LAST_PAGE,
  },
];

describe("e2e: managed-agent usage", () => {
  test.each(["summary", "trend"])("%s help exposes its supported API Key flags", async (action) => {
    const command = ["managed-agent", "usage", action, "--help"];
    const english = await runCommandHelp(ROUTES, command);
    const directory = temporaryDirectory();
    writeFileSync(join(directory, "config.json"), JSON.stringify({ language: "zh-CN" }));
    const chinese = await runCommandE2e(ROUTES, command, {
      ...OFFLINE_ENV,
      BAILIAN_CONFIG_DIR: directory,
    });
    expect(english.stderr).toContain("Authentication: API Key");
    expect(english.stderr).toContain("deprecated");
    expect(english.stderr).not.toContain("deprecated and ignored");
    expect(chinese.stderr).toContain("已废弃");
    expect(chinese.stderr).not.toContain("传入的值会被忽略");
    expect(english.stderr).toContain("--base-url");
    expect(english.stderr).not.toContain("--workspace-id ws-example");
    expect(chinese.stderr).toContain("鉴权方式：");
    expect(chinese.stderr).toContain("用量");
    for (const help of [english, chinese]) {
      expect(help.exitCode).toBe(0);
      expect(help.stderr).toContain(`bl managed-agent usage ${action}`);
      for (const flag of [
        "--dimension",
        "--workspace-id",
        "--agent-id",
        "--agent-version",
        "--start-time",
        "--end-time",
        "--granularity",
      ])
        expect(help.stderr).toContain(flag);
      for (const flag of ["--yes", "--console-site", "--provider", "--file"])
        expect(help.stderr).not.toContain(flag);
      if (action === "trend") {
        expect(help.stderr).toContain("--page-token");
        expect(help.stderr).toContain("--page-size");
        expect(help.stderr).not.toContain("--session-id");
      } else {
        expect(help.stderr).toContain("--session-id");
        expect(help.stderr).not.toContain("--page-token");
        expect(help.stderr).not.toContain("--page-size");
      }
    }
  });

  test.each(QUERIES)(
    "$label uses the SDK once and preserves the entire response",
    async (query) => {
      const { baseUrl, received } = await gateway(query.response);
      const cwd = temporaryDirectory();
      const runCommand = query.runInSubprocess ? runCommandE2e : runCommandInProcess;
      const result = await runCommand(
        ROUTES,
        ["managed-agent", "usage", query.action, ...query.args, "--output", "json"],
        { ...OFFLINE_ENV, DASHSCOPE_API_KEY: API_KEY, DASHSCOPE_BASE_URL: baseUrl },
        { cwd },
      );
      expect(result.exitCode, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(query.response);
      expect(received).toEqual([
        {
          method: "POST",
          authorization: `Bearer ${API_KEY}`,
          path: `/api/v1/agentstudio/usage/${query.action}`,
          body: query.body,
        },
      ]);
      expect(readdirSync(cwd)).toEqual([]);
    },
  );

  test.each([
    {
      label: "summary shows totals and breakdowns",
      action: "summary",
      args: WORKSPACE_ARGS,
      response: SUMMARY,
      language: "en-US",
      expected: [
        "Managed Agent Usage Summary",
        `${QUERY_RANGE.start_time} → ${QUERY_RANGE.end_time}`,
        "Request ID  req-summary",
        /Cache-read tokens +│ +0\n/,
        /Cache-creation tokens +│ +—\n/,
        /Cache hit rate +│ +0%\n/,
        "Model breakdown",
        /qwen-plus +│ +100 +│ +40 +│ +140 +│ +2 +│ +0/,
        "Tool breakdown",
        /mcp +│ +search +│ +2 +│ +0/,
      ],
    },
    {
      label: "session summary with no measurements",
      action: "summary",
      args: SESSION_ARGS,
      response: EMPTY_SESSION,
      language: "en-US",
      expected: ["Managed Agent Usage Summary", "No usage data found.", "req-empty-session"],
    },
    {
      label: "Chinese trend shows sparse buckets and the next cursor",
      action: "trend",
      args: WORKSPACE_ARGS,
      response: SPARSE_TREND,
      language: "zh-CN",
      expected: [
        "托管 Agent 用量趋势",
        "统计粒度  小时",
        /2026-11-02T10:00:00\+08:00 +│ +2026-11-02T11:00:00\+08:00 +│ +140 +│ +2 +│ +2/,
        /2026-11-02T13:00:00\+08:00 +│ +2026-11-02T14:00:00\+08:00 +│ +0 +│ +2 +│ +—/,
        `下一页游标 (--page-token)  ${PAGE_TOKEN}`,
      ],
      absent: "2026-11-02T12:00:00+08:00",
    },
    {
      label: "empty trend page shows its empty state",
      action: "trend",
      args: WORKSPACE_ARGS,
      response: LAST_PAGE,
      language: "en-US",
      expected: ["Managed Agent Usage Trend", "No usage buckets found.", "req-last"],
      absent: "--page-token",
    },
  ])("$label in text output", async ({ action, args, response, language, expected, absent }) => {
    const { baseUrl, received } = await gateway(response);
    const configDir = temporaryDirectory();
    writeFileSync(join(configDir, "config.json"), JSON.stringify({ language }));
    const result = await runCommandInProcess(
      ROUTES,
      ["managed-agent", "usage", action, ...args, "--output", "text"],
      {
        ...OFFLINE_ENV,
        DASHSCOPE_API_KEY: API_KEY,
        DASHSCOPE_BASE_URL: baseUrl,
        BAILIAN_CONFIG_DIR: configDir,
        NO_COLOR: "1",
      },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(received).toHaveLength(1);
    for (const pattern of expected) expect(result.stdout).toMatch(pattern);
    if (absent) expect(result.stdout).not.toContain(absent);
  });

  test.each([
    { action: "summary", format: "json" },
    { action: "summary", format: "text" },
    { action: "trend", format: "json" },
  ])(
    "$action dry-run previews the $format request without credentials or HTTP",
    async ({ action, format }) => {
      const { baseUrl, received } = await gateway({});
      const args = action === "summary" ? SESSION_ARGS : WORKSPACE_ARGS;
      const request =
        action === "summary"
          ? { dimension: "session", session_id: "sesn_one" }
          : { dimension: "workspace", time_range: RANGE };
      const result = await runCommandInProcess(
        ROUTES,
        [
          "managed-agent",
          "usage",
          action,
          ...args,
          "--base-url",
          baseUrl,
          "--dry-run",
          "--output",
          format,
        ],
        OFFLINE_ENV,
      );
      expect(result.exitCode, result.stderr).toBe(0);
      expect(parseStdoutJson(result.stdout)).toMatchObject({
        operation: `usage.${action}`,
        provider: "bailian",
        base_url: `${baseUrl}/api/v1/agentstudio`,
        request,
      });
      expect(received).toEqual([]);
    },
  );

  test("the configured URL wins over the Console workspace in previews and requests", async () => {
    const configDir = temporaryDirectory();
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify({
        api_key: API_KEY,
        base_url: "https://ws-query.cn-beijing.maas.aliyuncs.com",
        workspace_id: "ws-profile",
      }),
    );
    const env = { ...OFFLINE_ENV, BAILIAN_CONFIG_DIR: configDir };
    const args = [
      "managed-agent",
      "usage",
      "summary",
      ...SESSION_ARGS,
      "--workspace-id",
      "ws-query",
      "--output",
      "json",
    ];
    const baseUrl = "https://ws-query.cn-beijing.maas.aliyuncs.com/api/v1/agentstudio";
    const fetchSpy = vi.spyOn(httpTransport, "fetch").mockResolvedValueOnce(Response.json(SUMMARY));

    const preview = await runCommandInProcess(ROUTES, [...args, "--dry-run"], env);
    expect(preview.exitCode, preview.stderr).toBe(0);
    expect(parseStdoutJson(preview.stdout)).toMatchObject({ base_url: baseUrl });
    expect(fetchSpy).not.toHaveBeenCalled();

    const query = await runCommandInProcess(ROUTES, args, env);
    expect(query.exitCode, query.stderr).toBe(0);
    expect(fetchSpy).toHaveBeenCalledExactlyOnceWith(
      `${baseUrl}/usage/summary`,
      expect.objectContaining({ method: "POST" }),
    );
  });

  test.each([
    {
      label: "matching regional endpoint",
      baseUrl: "https://ws-query.ap-southeast-1.maas.aliyuncs.com",
      expectedOrigin: "https://ws-query.ap-southeast-1.maas.aliyuncs.com",
      pre: "0",
    },
    {
      label: "pre-release without a configured model URL",
      baseUrl: "",
      expectedOrigin: "https://trial.cn-beijing.pre-maas.aliyuncs.com",
      pre: "1",
    },
  ])("uses the correct endpoint for $label", async ({ baseUrl, expectedOrigin, pre }) => {
    const result = await runCommandInProcess(
      ROUTES,
      ["managed-agent", "usage", "trend", ...WORKSPACE_ARGS, "--dry-run", "--output", "json"],
      {
        ...OFFLINE_ENV,
        DASHSCOPE_BASE_URL: baseUrl,
        BAILIAN_WORKSPACE_ID: "ws-query",
        BAILIAN_PRE: pre,
      },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseStdoutJson(result.stdout)).toMatchObject({
      base_url: `${expectedOrigin}/api/v1/agentstudio`,
    });
  });

  test.each(["summary", "trend"])(
    "%s ignores a conflicting deprecated workspace and sends the query to the selected endpoint",
    async (action) => {
      const fetchSpy = vi
        .spyOn(httpTransport, "fetch")
        .mockResolvedValueOnce(Response.json(action === "summary" ? SUMMARY : TREND));
      const args = action === "summary" ? SESSION_ARGS : WORKSPACE_ARGS;
      const result = await runCommandInProcess(
        ROUTES,
        [
          "managed-agent",
          "usage",
          action,
          ...args,
          "--workspace-id",
          "ws-query",
          "--output",
          "json",
        ],
        {
          ...OFFLINE_ENV,
          DASHSCOPE_API_KEY: API_KEY,
          DASHSCOPE_BASE_URL: "https://ws-other.cn-beijing.maas.aliyuncs.com",
        },
      );
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toContain("MODEL_WORKSPACE_ID_DEPRECATED");
      expect(fetchSpy).toHaveBeenCalledExactlyOnceWith(
        `https://ws-other.cn-beijing.maas.aliyuncs.com/api/v1/agentstudio/usage/${action}`,
        expect.objectContaining({ method: "POST" }),
      );
    },
  );

  test("a public model gateway is preserved for the service", async () => {
    const result = await runCommandInProcess(
      ROUTES,
      ["managed-agent", "usage", "summary", ...SESSION_ARGS, "--dry-run", "--output", "json"],
      { ...OFFLINE_ENV, DASHSCOPE_BASE_URL: REGIONS.cn },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseStdoutJson(result.stdout)).toMatchObject({
      base_url: REGIONS.cn + "/api/v1/agentstudio",
    });
  });

  test.each([
    { label: "missing dimension", action: "summary", args: [] },
    { label: "unknown dimension", action: "summary", args: ["--dimension", "Session"] },
    {
      label: "missing start",
      action: "summary",
      args: ["--dimension", "workspace", "--end-time", END],
    },
    {
      label: "missing end",
      action: "trend",
      args: ["--dimension", "workspace", "--start-time", START],
    },
    { label: "missing agent ID", action: "summary", args: ["--dimension", "agent", ...TIME_ARGS] },
    {
      label: "workspace with agent version",
      action: "summary",
      args: [...WORKSPACE_ARGS, "--agent-version", "1"],
    },
    {
      label: "agent with session ID",
      action: "summary",
      args: [...AGENT_ARGS, "--session-id", "sesn_one"],
    },
    {
      label: "blank agent version",
      action: "trend",
      args: [...AGENT_ARGS, "--agent-version", " "],
    },
    {
      label: "blank session ID",
      action: "summary",
      args: ["--dimension", "session", "--session-id", " "],
    },
    { label: "session with time range", action: "summary", args: [...SESSION_ARGS, ...TIME_ARGS] },
    {
      label: "session with granularity",
      action: "summary",
      args: [...SESSION_ARGS, "--granularity", "day"],
    },
    {
      label: "session with agent ID",
      action: "summary",
      args: [...SESSION_ARGS, "--agent-id", "agent_one"],
    },
    { label: "trend for session", action: "trend", args: ["--dimension", "session", ...TIME_ARGS] },
    {
      label: "incorrect granularity",
      action: "trend",
      args: [...WORKSPACE_ARGS, "--granularity", "minute"],
    },
    {
      label: "missing timezone",
      action: "summary",
      args: ["--dimension", "workspace", "--start-time", "2026-11-02T10:15:30", "--end-time", END],
    },
    {
      label: "fractional seconds",
      action: "summary",
      args: [
        "--dimension",
        "workspace",
        "--start-time",
        "2026-11-02T01:15:30.000Z",
        "--end-time",
        END,
      ],
    },
    {
      label: "nonexistent date",
      action: "trend",
      args: ["--dimension", "workspace", "--start-time", "2026-02-30T00:00:00Z", "--end-time", END],
    },
    {
      label: "inverted instants",
      action: "summary",
      args: ["--dimension", "workspace", "--start-time", "2026-11-02T08:00:00Z", "--end-time", END],
    },
    {
      label: "summary pagination",
      action: "summary",
      args: [...WORKSPACE_ARGS, "--page-token", PAGE_TOKEN],
    },
    { label: "zero page size", action: "trend", args: [...WORKSPACE_ARGS, "--page-size", "0"] },
    { label: "oversized page", action: "trend", args: [...WORKSPACE_ARGS, "--page-size", "101"] },
    {
      label: "non-integer page size",
      action: "trend",
      args: [...WORKSPACE_ARGS, "--page-size", "1.5"],
    },
    { label: "empty cursor", action: "trend", args: [...WORKSPACE_ARGS, "--page-token", " "] },
  ])("$label is a CLI usage error before authentication", async ({ action, args }) => {
    const result = await runCommandInProcess(
      ROUTES,
      ["managed-agent", "usage", action, ...args, "--workspace-id", "ws-test", "--output", "json"],
      OFFLINE_ENV,
    );
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toBeTruthy();
  });

  test("service failures retain their original message", async () => {
    const message = "查询明细超过限制 (service-provided message)";
    const { baseUrl } = await gateway(
      { code: "query_limit_exceeded", message, request_id: "req-fail" },
      400,
    );
    const result = await runCommandInProcess(
      ROUTES,
      ["managed-agent", "usage", "summary", ...WORKSPACE_ARGS, "--output", "json"],
      { ...OFFLINE_ENV, DASHSCOPE_API_KEY: API_KEY, DASHSCOPE_BASE_URL: baseUrl },
    );
    expect(result.exitCode, result.stderr).toBe(1);
    const errors = result.stderr
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((diagnostic) => diagnostic.error !== undefined);
    expect(errors).toHaveLength(1);
    expect(errors[0].error).toMatchObject({
      message,
      request_id: "req-fail",
      http_status: 400,
      api_code: "query_limit_exceeded",
    });
    expect(result.stderr).not.toContain(API_KEY);
  });
});

test.skipIf(!isDashScopeE2EReady() || !process.env.BAILIAN_WORKSPACE_ID?.trim())(
  "live: query the last complete UTC hour for this workspace",
  async () => {
    const hourMs = 60 * 60 * 1000;
    const endMs = Math.floor(Date.now() / hourMs) * hourMs;
    const timestamp = (instant: number) => new Date(instant).toISOString().replace(".000Z", "Z");
    const result = await runCommandE2e(ROUTES, [
      "managed-agent",
      "usage",
      "summary",
      "--dimension",
      "workspace",
      "--start-time",
      timestamp(endMs - hourMs),
      "--end-time",
      timestamp(endMs),
      "--granularity",
      "hour",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(parseStdoutJson(result.stdout)).toMatchObject({
      request_id: expect.any(String),
      data: {
        usage: { total: expect.any(Object), models: expect.any(Array), tools: expect.any(Array) },
      },
    });
  },
);
