import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "vite-plus/test";
import { runCommandE2e, runCommandHelp, runCommandInProcess, parseStdoutJson } from "../helpers.ts";

const routes = { "memory sync": "memorySync" } as const;
const command = ["memory", "sync"];
const offline = { DASHSCOPE_API_KEY: "", BAILIAN_API_KEY: "", BAILIAN_WORKSPACE_ID: "" };

test("help, introspection and argument parsing expose only explicit sources", async () => {
  const help = await runCommandHelp(routes, [...command, "--help"]);
  const schema = await runCommandInProcess(routes, [...command, "--introspect"], offline);
  expect(schema.exitCode, schema.stderr).toBe(0);
  expect(help.stderr).toContain("--file");
  expect(help.stderr).toContain("--dir");
  expect(help.stderr).not.toContain("--agent");
  const { commands } = parseStdoutJson<{ commands: { flags: Record<string, unknown> }[] }>(
    schema.stdout,
  );
  expect(commands[0].flags).toHaveProperty("--file");
  expect(commands[0].flags).toHaveProperty("--dir");
  expect(commands[0].flags).not.toHaveProperty("--agent");
  for (const sources of [[], ["--dir", ".", "--file", "unread.md"]]) {
    const result = await runCommandInProcess(
      routes,
      [...command, "--user-id", "example", "--dry-run", ...sources],
      offline,
    );
    expect(result.exitCode, result.stderr).toBe(2);
    expect(result.stderr).toContain("--file");
    expect(result.stderr).toContain("--dir");
  }
  for (const agent of [
    "codex",
    "antigravity-rules",
    "claude",
    "qwen",
    "gemini",
    "openclaw",
    "qwenwork",
    "qoder-app",
    "qoder-ide",
    "workbuddy-code",
  ]) {
    const result = await runCommandInProcess(
      routes,
      [...command, "--user-id", "example", "--agent", agent, "--file", "unread.md", "--dry-run"],
      offline,
    );
    expect(result.exitCode, result.stderr).toBe(2);
    expect(result.stderr).toContain("--agent");
    expect(result.stdout).toBe("");
  }
});

test("explicit file and directory sync select only the requested project's memory", async () => {
  const root = await mkdtemp(join(tmpdir(), "bl-sync-projects-"));
  try {
    for (const project of ["alpha", "beta"]) {
      await mkdir(join(root, project));
      await writeFile(join(root, project, "memory.md"), project);
    }
    for (const [flag, path, marker] of [
      ["--file", join(root, "alpha", "memory.md"), "alpha"],
      ["--dir", join(root, "beta"), "beta"],
    ]) {
      const result = await runCommandInProcess(
        routes,
        [
          ...command,
          flag,
          path,
          "--base-url",
          "https://ws-offline.cn-beijing.maas.aliyuncs.com",
          "--user-id",
          "example",
          "--dry-run",
          "--output",
          "json",
        ],
        offline,
      );
      expect(result.exitCode, result.stderr).toBe(0);
      const body = parseStdoutJson<{
        summary: { planned_adds: number; attempted_adds: number };
        items: { request: { custom_content: string } }[];
      }>(result.stdout);
      expect(body).toMatchObject({ target: { workspace_id: "ws-offline" } });
      expect(body.summary).toEqual({ planned_adds: 1, attempted_adds: 0 });
      expect(body.items.map((item) => item.request.custom_content)).toEqual([marker]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("parse extraction options and preview a native path without credentials", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bl-sync-"));
  try {
    const path = join(dir, "项目 notes.txt");
    await writeFile(path, "\uFEFF保留此偏好。\r\n第二行");
    const args = [
      ...command,
      "--base-url",
      "https://trial.cn-beijing.maas.aliyuncs.com",
      "--user-id",
      "example",
      "--file",
      path,
      "--dry-run",
      "--output",
      "json",
    ];
    for (const { flags, extract } of [
      { flags: [], extract: false },
      { flags: ["--extract"], extract: true },
      { flags: ["--extract", "true"], extract: true },
      { flags: ["--extract", "false"], extract: false },
    ]) {
      const result = await runCommandE2e(routes, [...args, ...flags], offline);
      expect(result.exitCode, result.stderr).toBe(0);
      const body = parseStdoutJson<{
        extract: boolean;
        items: { request: unknown }[];
        summary: unknown;
      }>(result.stdout);
      expect(body).not.toHaveProperty("target.workspace_id");
      expect(body.extract).toBe(extract);
      expect(body.summary).toEqual({ planned_adds: 1, attempted_adds: 0 });
      expect(body.items[0].request).toEqual({
        user_id: "example",
        ...(extract
          ? { messages: [{ role: "user", content: "保留此偏好。\n第二行" }] }
          : { custom_content: "保留此偏好。\n第二行" }),
      });
    }
    for (const flags of [
      ["--extract", "other"],
      ["--extract", "--dir", dir],
    ]) {
      const result = await runCommandE2e(routes, [...args, ...flags], offline);
      expect(result.exitCode, result.stderr).toBe(2);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
