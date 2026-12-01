import { expect, test } from "vite-plus/test";
import { parseStdoutJson, runCommandE2e, runCommandHelp, runCommandInProcess } from "./helpers.ts";
import { MANAGED_AGENT_ROUTES } from "./topic-routes.ts";

const route = ["managed-agent", "tui"];
const env = { DASHSCOPE_API_KEY: "test-managed-tui-key" };

test("prints TUI usage and Agent, Session, and project selectors", async () => {
  const result = await runCommandHelp(MANAGED_AGENT_ROUTES, [...route, "--help"]);
  expect(result.stderr).toContain("--agent <id>");
  expect(result.stderr).toContain("--session <id>");
  expect(result.stderr).toContain("--workspace-id <id>");
});

test("dry-run returns the selected IDs without launching an interactive runtime", async () => {
  const result = await runCommandInProcess(
    MANAGED_AGENT_ROUTES,
    [
      ...route,
      "--agent",
      "agent_example",
      "--session",
      "sess_example",
      "--dry-run",
      "--output",
      "json",
    ],
    env,
  );
  expect(result.exitCode).toBe(0);
  expect(parseStdoutJson(result.stdout)).toMatchObject({
    agent: "agent_example",
    session: "sess_example",
  });
});

test.skipIf(!["darwin", "linux"].includes(process.platform))(
  "rejects piped input without fetching or starting a runtime",
  async () => {
    const result = await runCommandE2e(MANAGED_AGENT_ROUTES, [...route, "--project", "."], env);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr + result.stdout).toMatch(/interactive terminal|交互式终端/);
    expect(result.stderr + result.stdout).not.toMatch(/downloading|正在下载/i);
  },
);
