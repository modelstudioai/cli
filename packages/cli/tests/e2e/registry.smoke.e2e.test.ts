import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { captureRegistryHelp, deriveGroupPaths } from "e2e/registry-smoke";
import { CommandRegistry, resolve } from "bailian-cli-runtime";
import { commands, commandAliases } from "../../src/commands.ts";
import { runCli } from "./helpers.ts";

const commandPaths = Object.keys(commands).sort();
const groupPaths = deriveGroupPaths(commandPaths);
const registry = new CommandRegistry(commands, "bl");
const isolatedConfigDir = mkdtempSync(join(tmpdir(), "bl-registry-smoke-"));

afterAll(() => rmSync(isolatedConfigDir, { recursive: true, force: true }));

function runCliSmoke(args: string[]) {
  return runCli(args, { BAILIAN_CONFIG_DIR: isolatedConfigDir });
}

describe("e2e: bl registry smoke", () => {
  test("Batch 仅注册 convert，prepare 不保留别名或可执行路径", async () => {
    expect(resolve(["batch", "convert", "--help"], registry)).toMatchObject({
      kind: "help",
      path: ["batch", "convert"],
    });
    expect(commands).not.toHaveProperty("batch prepare");
    expect(commandAliases).not.toHaveProperty("batch prepare");
    const removed = await runCliSmoke(["batch", "prepare", "--help"]);
    expect(removed.exitCode).toBe(2);
  });
  test("knowledge init is registered with read-only preparation and billing risk", () => {
    expect(commands["knowledge init"]).toMatchObject({
      auth: "apiKey",
      risk: { reason: "billing" },
      prepare: expect.any(Function),
    });
    expect(captureRegistryHelp(registry, ["knowledge", "init"])).toContain("--state-file");
  });
  test("knowledge introspect bypasses required flags and emits only product-correct JSON", async () => {
    const { stdout, stderr, exitCode } = await runCliSmoke([
      "knowledge",
      "create",
      "--introspect",
      "--quiet",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    const schema = JSON.parse(stdout);
    expect(schema).toMatchObject({ bin: "bl", scope: ["knowledge", "create"] });
    expect(schema.commands).toHaveLength(1);
    expect(schema.commands[0].usage).toMatch(/^bl knowledge create /);
    expect(schema.commands[0].risk).toBeUndefined();
    expect(schema.commands[0].notes).toContainEqual({
      "en-US": expect.stringContaining("running-time charges"),
      "zh-CN": expect.stringContaining("按运行时长计费"),
    });
  });

  test("根帮助展示 bl、逐命令鉴权域与全局 flag", async () => {
    const { stderr, exitCode } = await runCliSmoke(["--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/\bbl\b/i);
    expect(stderr).not.toMatch(/COMMAND\s+AUTH\s+DESCRIPTION/);
    expect(stderr).toMatch(/app call\s+\[API Key\]\s+\[Deprecated\] Call a Bailian application/);
    expect(stderr).toMatch(/app list\s+\[Console\]\s+\[Deprecated\] List Bailian applications/);
    expect(stderr).toMatch(/token-plan create-key\s+\[AK\/SK\]\s+Create a Token Plan API key/);
    expect(stderr).not.toContain("token-plan reset-card");
    expect(stderr).toMatch(/config show\s+\[No Auth\]\s+Display current configuration/);
    expect(stderr).toMatch(/--base-url/);
    expect(stderr).toMatch(/--console-region/);
    expect(stderr).toMatch(/--console-site/);
    expect(stderr).toMatch(/--console-switch-agent/);
    expect(stderr).toMatch(/--biz-from/);
    expect(stderr).not.toMatch(/^\s*--region\s/m);
  });

  test("分组帮助按叶子命令展示不同鉴权域", async () => {
    const { stderr, exitCode } = await runCliSmoke(["app", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/app call\s+\[API Key\]\s+\[Deprecated\] Call a Bailian application/);
    expect(stderr).toMatch(/app list\s+\[Console\]\s+\[Deprecated\] List Bailian applications/);
  });

  test.each([
    [["text", "chat"], "API Key"],
    [["app", "list"], "Console"],
    [["token-plan", "list-seats"], "AK/SK"],
    [["config", "show"], "No Auth"],
  ] as const)("%s --help 明确展示鉴权域 %s", async (commandPath, authLabel) => {
    const { stderr, exitCode } = await runCliSmoke([...commandPath, "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toContain(`Authentication: ${authLabel}`);
  });

  test("monitor quota check --help:Flags 含 console 域鉴权 flag,Global Flags 全量列出", async () => {
    const { stderr, exitCode } = await runCliSmoke(["monitor", "quota", "check", "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/Global Flags:/);
    expect(stderr).toMatch(/--console-region <region>/);
    expect(stderr).toMatch(/--model <model>/);
    expect(stderr).toMatch(/--period <minutes>/);
    expect(stderr).toMatch(/--output <text\|json>/);
    expect(stderr).not.toMatch(/API region \(default: cn-beijing\)/);
  });

  test.each([
    [["quota", "list"], "monitor quota list"],
    [["alert", "template", "create"], "monitor alert template create"],
    [["log", "inference", "get"], "monitor log inference get"],
  ])("旧路径 %s 仍可执行并标记废弃、指向 %s", async (oldPath, newPath) => {
    // --help 不需要凭证；废弃说明会随 notes 一起渲染。
    const { stderr, exitCode } = await runCliSmoke([...oldPath, "--help"]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/\[Deprecated\]/);
    expect(stderr).toContain(`use \`bl ${newPath}\` instead`);
    expect(commandAliases[oldPath.join(" ")]).toBeDefined();
    expect(commands).not.toHaveProperty(oldPath.join(" "));
  });

  test.each(commandPaths)("已注册命令 %s --help 成功", (path) => {
    const commandPath = path.split(" ");

    expect(resolve([...commandPath, "--help"], registry)).toMatchObject({
      kind: "help",
      path: commandPath,
    });
    expect(captureRegistryHelp(registry, commandPath)).toContain(`Usage: bl ${path}`);
  });

  test.each(groupPaths)("命令分组 %s --help 成功", (path) => {
    const commandPath = path.split(" ");

    expect(resolve([...commandPath, "--help"], registry)).toMatchObject({
      kind: "help",
      path: commandPath,
    });
    expect(captureRegistryHelp(registry, commandPath)).toContain(
      `Usage: bl ${path} <command> [flags]`,
    );
  });
});

test("removed retrieve command is rejected", async () => {
  const { exitCode } = await runCliSmoke(["knowledge", "retrieve", "--help"]);
  expect(exitCode).toBe(2);
});
