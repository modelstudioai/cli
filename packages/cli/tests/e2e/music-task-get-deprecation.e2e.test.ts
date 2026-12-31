import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { captureRegistryHelp } from "e2e/registry-smoke";
import { CommandRegistry } from "bailian-cli-runtime";
import { commands } from "../../src/commands.ts";
import { parseStdoutJson, runCli } from "./helpers.ts";

// Product-level: the real bl command map wraps music task get as soon-deprecated.
const registry = new CommandRegistry(commands, "bl");
const isolatedConfigDir = mkdtempSync(join(tmpdir(), "bl-music-task-get-deprecation-"));

afterAll(() => rmSync(isolatedConfigDir, { recursive: true, force: true }));

function runCliIsolated(args: string[]) {
  return runCli(args, {
    BAILIAN_CONFIG_DIR: isolatedConfigDir,
    DASHSCOPE_QUIET: "0",
    DO_NOT_TRACK: "1",
    NO_UPDATE_NOTIFIER: "1",
  });
}

describe("e2e: image/music/video task deprecation", () => {
  test.each([
    ["music", "task", "get"],
    ["video", "task", "get"],
  ] as const)("%s %s %s help is marked deprecated soon and points to task get", (...path) => {
    const help = captureRegistryHelp(registry, [...path]);
    expect(help).toMatch(/Deprecated soon|即将废弃/);
    expect(help).toContain("task get");
  });

  test("image task help is marked deprecated soon and points to task get", () => {
    const help = captureRegistryHelp(registry, ["image", "task"]);
    expect(help).toMatch(/Deprecated soon|即将废弃/);
    expect(help).toContain("task get");
    expect(help).not.toContain("--out-dir");
  });

  test("task get help is not deprecated", () => {
    const help = captureRegistryHelp(registry, ["task", "get"]);
    expect(help).not.toMatch(/Deprecated soon|即将废弃/);
  });

  test("music task get --dry-run warns once on stderr in text mode", async () => {
    const result = await runCliIsolated([
      "music",
      "task",
      "get",
      "--task-id",
      "task-123",
      "--base-url",
      "https://ws-demo.cn-beijing.maas.aliyuncs.com",
      "--dry-run",
      "--output",
      "text",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toMatch(/deprecated soon|即将废弃/i);
    expect(result.stderr).toContain("task get");
    expect(result.stderr).not.toMatch(/Warning:\s*Warning:|警告:\s*警告：/);
  });

  test("image task --dry-run warns once on stderr in text mode", async () => {
    const result = await runCliIsolated([
      "image",
      "task",
      "--task-id",
      "task-123",
      "--dry-run",
      "--output",
      "text",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toMatch(/deprecated soon|即将废弃/i);
    expect(result.stderr).toContain("task get");
    expect(result.stderr).not.toMatch(/Warning:\s*Warning:|警告:\s*警告：/);
  });

  test("video task get --dry-run warns once on stderr in text mode", async () => {
    const result = await runCliIsolated([
      "video",
      "task",
      "get",
      "--task-id",
      "task-123",
      "--dry-run",
      "--output",
      "text",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toMatch(/deprecated soon|即将废弃/i);
    expect(result.stderr).toContain("task get");
    expect(result.stderr).not.toMatch(/Warning:\s*Warning:|警告:\s*警告：/);
  });

  test("music task get --dry-run keeps stdout JSON clean", async () => {
    const result = await runCliIsolated([
      "music",
      "task",
      "get",
      "--task-id",
      "task-123",
      "--base-url",
      "https://ws-demo.cn-beijing.maas.aliyuncs.com",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toMatch(/DEPRECATED_SOON_COMMAND|deprecated soon|即将废弃/i);
    expect(result.stderr).not.toMatch(/Warning:\s*Warning:|警告：.*警告：/);
    const data = parseStdoutJson<{ task_id: string }>(result.stdout);
    expect(data.task_id).toBe("task-123");
    expect(result.stdout).not.toMatch(/deprecated/i);
  });

  test("image task --dry-run keeps stdout JSON clean", async () => {
    const result = await runCliIsolated([
      "image",
      "task",
      "--task-id",
      "task-123",
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toMatch(/DEPRECATED_SOON_COMMAND|deprecated soon|即将废弃/i);
    const data = parseStdoutJson<{ task_id: string }>(result.stdout);
    expect(data.task_id).toBe("task-123");
    expect(result.stdout).not.toMatch(/deprecated/i);
  });
});
