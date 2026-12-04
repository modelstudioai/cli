import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "vite-plus/test";
import { runCommandE2e, runCommandHelp, parseStdoutJson } from "../helpers.ts";

const routes = { "memory sync": "memorySync" } as const;
const command = ["memory", "sync"];
const offline = { DASHSCOPE_API_KEY: "", BAILIAN_API_KEY: "", BAILIAN_WORKSPACE_ID: "" };

test("native help and introspection agree on the platform-specific sources", async () => {
  const help = await runCommandHelp(routes, [...command, "--help"]);
  const schema = await runCommandE2e(routes, [...command, "--introspect"], offline);
  expect(schema.exitCode, schema.stderr).toBe(0);
  for (const output of [help.stderr, schema.stdout]) {
    expect(output).toContain("antigravity-rules");
    expect(output.includes("qoder-app")).toBe(process.platform === "darwin");
  }
});

test("parse extraction options and preview a native path without credentials", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bl-sync-"));
  try {
    const path = join(dir, "项目 notes.txt");
    await writeFile(path, "\uFEFF保留此偏好。\r\n第二行");
    const args = [
      ...command,
      "--workspace-id",
      "offline",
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
