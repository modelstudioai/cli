import type { CapabilityCatalog } from "bailian-cli-core";
import { createCli } from "bailian-cli-runtime";
import { buildIsolatedCliEnv } from "e2e/isolation";
import { runInProcess } from "e2e/in-process";
import { expect, test } from "vite-plus/test";
import { parseStdoutJson, type RunCliResult } from "./helpers.ts";
import { loadRouteCommands } from "./harness/routes.ts";
import { E2E_HARNESS_IDENTITY } from "./harness/identity.ts";
import { withHarnessUpdateFixture } from "./harness/update-fixture.ts";
import { CAPABILITY_ROUTES } from "./topic-routes.ts";

/**
 * E2E for the capability reach read entries.
 *
 * This builds its own CLI instance instead of reusing the shared harness options: the reach
 * stage writes markers to stderr, and wiring it into the global harness would pollute output
 * assertions in other topics. The catalog is a local fixture, so only the "offline read +
 * claim records it" contract is verified, never the product list content.
 */
const fixtureCatalog: CapabilityCatalog = {
  version: "9.9.9",
  entries: [
    {
      id: "text-chat",
      name: { "en-US": "Text chat", "zh-CN": "文本对话" },
      summary: { "en-US": "Chat with text models", "zh-CN": "和文本模型对话" },
      commandPath: "text chat",
      argTemplate: "--message <question>",
      t1Rank: 1,
    },
    {
      id: "image-generate",
      name: { "en-US": "Image generation", "zh-CN": "图片生成" },
      summary: { "en-US": "Generate images from text", "zh-CN": "用文字生成图片" },
      commandPath: "image generate",
      argTemplate: "--prompt <description>",
      t1Rank: 2,
    },
  ],
};

async function runReachCli(
  args: string[],
  envOverrides: NodeJS.ProcessEnv = {},
): Promise<RunCliResult> {
  const isolated = buildIsolatedCliEnv({ overrides: envOverrides });
  try {
    const commands = await loadRouteCommands(CAPABILITY_ROUTES);
    return await runInProcess(
      () =>
        withHarnessUpdateFixture(() =>
          createCli(commands, {
            ...E2E_HARNESS_IDENTITY,
            capabilityReach: { catalog: fixtureCatalog },
          }).run(args),
        ),
      args,
      { env: isolated.env, entrypoint: "capability-e2e" },
    );
  } finally {
    isolated.dispose();
  }
}

interface ListResult {
  status: string;
  version?: string;
  read_command?: string;
  count?: number;
  capabilities?: { id: string; name: string; summary: string; entry: string }[];
}

interface UpdatesResult {
  status: string;
  reason?: string;
  changes?: unknown[];
}

test("capability list --help 正常退出", async () => {
  const { stderr, exitCode } = await runReachCli(["capability", "list", "--help"]);
  expect(exitCode, stderr).toBe(0);
  expect(stderr).toMatch(/capability|catalog/i);
});

test("capability list 离线返回完整清单且不消费触达机会", async () => {
  const first = await runReachCli(["capability", "list", "--output", "json"]);
  expect(first.exitCode, first.stderr).toBe(0);
  const payload = parseStdoutJson<ListResult>(first.stdout);
  expect(payload.status).toBe("ok");
  expect(payload.version).toBe("9.9.9");
  expect(payload.count).toBe(2);
  expect(payload.capabilities?.map((item) => item.id)).toEqual(["text-chat", "image-generate"]);
  expect(payload.capabilities?.[0]?.entry).toBe("bl text chat --message <question>");
  expect(first.stdout).not.toContain("CAPABILITY_REACH");

  // Repeated reads never change state: the list is a pull, not a push.
  const second = await runReachCli(["capability", "list", "--output", "json"]);
  expect(parseStdoutJson<ListResult>(second.stdout).count).toBe(2);
});

test("capability updates 在无可信旧快照时静默返回空结果", async () => {
  const { stdout, stderr, exitCode } = await runReachCli([
    "capability",
    "updates",
    "--output",
    "json",
  ]);
  expect(exitCode, stderr).toBe(0);
  const payload = parseStdoutJson<UpdatesResult>(stdout);
  expect(payload.status).toBe("none");
  expect(payload.reason).toBe("no-delta");
  expect(payload.changes).toEqual([]);
});

test("capability 入口不需要鉴权也不联网", async () => {
  // The isolated environment carries no credentials at all; the command must still succeed by reading the local list offline.
  const { exitCode, stderr } = await runReachCli(["capability", "list"]);
  expect(exitCode, stderr).toBe(0);
});

test("缺参路径不存在的子命令按用法错误退出", async () => {
  const { exitCode } = await runReachCli(["capability", "missing", "--output", "json"]);
  expect(exitCode).toBe(2);
});
