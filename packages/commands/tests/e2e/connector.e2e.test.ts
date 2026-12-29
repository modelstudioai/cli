import { expect, test } from "vite-plus/test";
import { CONNECTOR_ROUTES } from "./topic-routes.ts";
import { runCommandHelp, runCommandInProcess } from "./helpers.ts";

test.each(["tools", "schema", "call", "connection", "feedback"])(
  "connector %s exposes workspace scope",
  async (action) => {
    const result = await runCommandHelp(CONNECTOR_ROUTES, ["connector", action, "--help"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toContain("--workspace-id");
  },
);

test("connector call reaches argument validation without confirmation", async () => {
  const result = await runCommandInProcess(CONNECTOR_ROUTES, [
    "connector",
    "call",
    "--tool",
    "calendar.list",
    "--instance",
    "account",
    "--json",
    "[]",
    "--workspace-id",
    "ws-test",
    "--api-key",
    "sk-test",
    "--output",
    "json",
  ]);
  expect(result.exitCode, result.stderr).toBe(2);
  expect(JSON.parse(result.stderr).error.message).toContain("--json");
});

test("connector call previews the selected account and one execution offline", async () => {
  const result = await runCommandInProcess(CONNECTOR_ROUTES, [
    "connector",
    "call",
    "--tool",
    "calendar.list",
    "--instance",
    "account",
    "--trace-id",
    "trace",
    "--json",
    '{"limit":3}',
    "--workspace-id",
    "ws-test",
    "--output",
    "json",
    "--dry-run",
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toContain("CONNECTOR_MULTI_EXECUTE_TOOL");
  expect(result.stdout).toContain("ws-test.cn-beijing.maas.aliyuncs.com");
});

const preview = (args: string[]) =>
  runCommandInProcess(CONNECTOR_ROUTES, [
    "connector",
    ...args,
    "--workspace-id",
    "ws-test",
    "--output",
    "json",
    "--dry-run",
  ]);
test.each([
  {
    args: ["connection", "--action", "authorize", "--toolkit-code", "app"],
    tool: "CONNECTOR_MANAGE_CONNECTION",
    payload: { action: "authorize", toolkitCode: "app" },
  },
  {
    args: ["connection", "--action", "status", "--authorize-id", "id"],
    tool: "CONNECTOR_MANAGE_CONNECTION",
    payload: { action: "status", authorizeId: "id" },
  },
  {
    args: [
      "feedback",
      "--description",
      "suggestion",
      "--affected-meta-tool",
      "CONNECTOR_SEARCH_TOOL",
      "--related-request-id",
      "req-1",
    ],
    tool: "CONNECTOR_REPORT_FEEDBACK",
    payload: {
      description: "suggestion",
      affectedMetaTool: "CONNECTOR_SEARCH_TOOL",
      relatedRequestId: "req-1",
    },
  },
  {
    args: ["schema", "--instance", "account", "--tool-refs", '["first","second"]'],
    tool: "CONNECTOR_GET_TOOL_SCHEMAS",
    payload: { instanceId: "account", toolRefs: ["first", "second"] },
  },
])("preview $args", async ({ args, tool, payload }) => {
  const result = await preview(args);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ tool, arguments: payload });
});
test.each(
  [
    ["connection", "--action", "authorize"],
    ["connection", "--action", "status", "--authorize-id", "id", "--toolkit-code", "app"],
    ["feedback", "--description", "test", "--related-request-id", "bad id"],
    ["feedback", "--description", "test", "--affected-meta-tool", "unknown"],
    ["feedback", "--description", "a".repeat(2049)],
    ["schema", "--instance", "account", "--tool-refs", "[]"],
    ["schema", "--instance", "account", "--tool-refs", '["ref"]', "--tool", "other"],
    ["call", "--executions", "[]"],
    ["call", "--executions", '[{"toolRef":"ref","instanceId":"account","arguments":{},"extra":1}]'],
    ["call", "--executions", "[]", "--json", "{}"],
  ].map((args) => ({ args })),
)("rejects invalid connector inputs %#", async ({ args }) => {
  expect((await preview(args)).exitCode).toBe(2);
});
