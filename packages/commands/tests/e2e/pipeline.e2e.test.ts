import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseStdoutJson, runCommandHelp, runCommandE2e } from "./helpers.ts";
import { PIPELINE_ROUTES } from "./topic-routes.ts";

describe("e2e: pipeline", () => {
  let tempDir: string;
  let chatBasicPath: string;
  let invalidPipelinePath: string;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "bailian-cli-pipeline-"));
    chatBasicPath = join(tempDir, "chat-basic.json");
    await writeFile(
      chatBasicPath,
      JSON.stringify({
        version: "workflow/v1",
        inputs: {
          type: "object",
          properties: {
            message: { type: "string", default: "Hello from the demo pipeline." },
          },
          additionalProperties: false,
        },
        steps: [
          {
            id: "chat",
            type: "text/chat",
            input: {
              message: { $input: "/message" },
              system: "You are a concise assistant for pipeline demos.",
              temperature: 0.2,
            },
          },
        ],
      }),
    );

    invalidPipelinePath = join(tempDir, "invalid-dependency-pipeline.json");
    await writeFile(
      invalidPipelinePath,
      JSON.stringify({
        version: "workflow/v1",
        steps: [
          {
            id: "chat",
            type: "text/chat",
            input: { message: { $from: "later", path: "/data/value" } },
          },
          {
            id: "later",
            type: "text/chat",
            dependsOn: ["chat"],
            input: { message: "hello" },
          },
        ],
      }),
    );
  });

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  test("pipeline --help passes the example workflow via --file", async () => {
    const { stderr } = await runCommandHelp(PIPELINE_ROUTES, ["pipeline", "--help"]);
    expect(stderr).toContain("bl pipeline validate --file workflow.yaml");
    expect(stderr).toContain("bl pipeline run --file workflow.yaml --dry-run --output json");
  });

  test("pipeline run --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(PIPELINE_ROUTES, [
      "pipeline",
      "run",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/pipeline run|--input|--input-file|--events|--concurrency/i);
    expect(stderr).not.toMatch(/--session-(?:dir|id)/i);
  });

  test("pipeline validate --help 正常退出", async () => {
    const { stderr, exitCode } = await runCommandHelp(PIPELINE_ROUTES, [
      "pipeline",
      "validate",
      "--help",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/pipeline validate|workflow\.json|output json/i);
  });

  test("pipeline validate --output json 校验合法 workflow", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(PIPELINE_ROUTES, [
      "pipeline",
      "validate",
      "--file",
      chatBasicPath,
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const data = parseStdoutJson<{ valid?: boolean; issues?: string[] }>(stdout);
    expect(data.valid).toBe(true);
    expect(data.issues).toEqual([]);
  });

  test("pipeline validate 使用 config 输出格式", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(
      PIPELINE_ROUTES,
      ["pipeline", "validate", "--file", chatBasicPath],
      {
        DASHSCOPE_OUTPUT: "text",
      },
    );
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toBe("Pipeline definition is valid.\n");
  });

  test("pipeline validate 拒绝非法依赖 workflow", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(PIPELINE_ROUTES, [
      "pipeline",
      "validate",
      "--file",
      invalidPipelinePath,
      "--output",
      "json",
    ]);
    expect(exitCode).toBe(1);
    expect(JSON.parse(stderr)).toMatchObject({
      error: { code: 1, message: "Pipeline validation failed." },
    });
    const data = parseStdoutJson<{ valid?: boolean; issues?: string[] }>(stdout);
    expect(data.valid).toBe(false);
    expect(data.issues?.join("\n")).toMatch(/pipeline graph contains cycle/i);
  });

  test("pipeline run 缺少 --file 时报用法错误并退出 (2)", async () => {
    const { stderr, exitCode } = await runCommandE2e(PIPELINE_ROUTES, [
      "pipeline",
      "run",
      "--quiet",
    ]);
    expect(exitCode, stderr).toBe(2);
    expect(stderr).toMatch(/Usage: bl pipeline run --file <path>|--file/i);
  });

  test("pipeline run --dry-run --output json 仅输出计划", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(PIPELINE_ROUTES, [
      "pipeline",
      "run",
      "--file",
      chatBasicPath,
      "--input",
      '{"message":"hello"}',
      "--dry-run",
      "--output",
      "json",
    ]);
    expect(exitCode, stderr).toBe(0);
    const report = parseStdoutJson<{
      status?: string;
      version?: string;
      steps?: Array<{
        id?: string;
        type?: string;
        status?: string;
        input?: Record<string, unknown>;
      }>;
    }>(stdout);
    expect(report.status).toBe("planned");
    expect(report.version).toBe("workflow/v1");
    expect(report.steps?.[0]).toMatchObject({
      id: "chat",
      type: "text/chat",
      status: "planned",
      input: { message: "hello" },
    });
  });

  test("pipeline run 使用 config 输出格式", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(
      PIPELINE_ROUTES,
      ["pipeline", "run", "--file", chatBasicPath, "--input", '{"message":"hello"}', "--dry-run"],
      { DASHSCOPE_OUTPUT: "text" },
    );
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toMatch(/Pipeline planned/);
    expect(stdout).toMatch(/\[~\] chat \(text\/chat\) — planned/);
  });

  test("pipeline run --verbose 打印总步数和当前步骤序号", async () => {
    const { stderr, exitCode } = await runCommandE2e(PIPELINE_ROUTES, [
      "pipeline",
      "run",
      "--file",
      chatBasicPath,
      "--input",
      '{"message":"hello"}',
      "--dry-run",
      "--verbose",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(stderr).toMatch(/\[pipeline\.started\] 1 step/);
    expect(stderr).toMatch(/\[step\.planned\] 1\/1 chat \(text\/chat\)/);
  });

  test("pipeline run --events jsonl 在 dry-run 下输出生命周期事件", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(PIPELINE_ROUTES, [
      "pipeline",
      "run",
      "--file",
      chatBasicPath,
      "--input",
      '{"message":"hello"}',
      "--dry-run",
      "--events",
      "jsonl",
      "--output",
      "text",
    ]);
    expect(exitCode, stderr).toBe(0);
    const events = stdout
      .trim()
      .split("\n")
      .map((line) =>
        parseStdoutJson<{ type?: string; step?: { id?: string; type?: string } }>(line),
      );
    expect(events.map((event) => event.type)).toEqual([
      "pipeline.started",
      "step.input.resolved",
      "step.planned",
      "pipeline.planned",
    ]);
    expect(events[1]?.step).toMatchObject({ id: "chat", type: "text/chat" });
  });

  test.each(["flag", "environment", "profile"] as const)(
    "pipeline rejects JSON/event conflicts from %s before reading workflow",
    async (source) => {
      const configDir = await mkdtemp(join(tmpdir(), "bl-pipeline-events-json-"));
      try {
        await writeFile(
          join(configDir, "config.json"),
          JSON.stringify({
            language: "en-US",
            ...(source === "profile" ? { output: "json" } : {}),
          }),
        );
        const result = await runCommandE2e(
          PIPELINE_ROUTES,
          [
            "pipeline",
            "run",
            "--file",
            "/does/not/exist/pipeline.json",
            "--events",
            "jsonl",
            ...(source === "flag" ? ["--output", "json"] : []),
          ],
          {
            BAILIAN_CONFIG_DIR: configDir,
            DASHSCOPE_OUTPUT: source === "environment" ? "json" : "",
          },
        );
        expect(result.exitCode).toBe(2);
        expect(result.stdout).toBe("");
        expect(JSON.parse(result.stderr)).toMatchObject({
          error: {
            code: 2,
            message: "Lifecycle events cannot be combined with JSON result output.",
            hint: "Use --output text --events jsonl for the lifecycle stream, or --output json without --events for the final report.",
          },
        });
      } finally {
        await rm(configDir, { recursive: true, force: true });
      }
    },
  );

  test("pipeline run 拒绝未知 events format", async () => {
    const { stdout, stderr, exitCode } = await runCommandE2e(PIPELINE_ROUTES, [
      "pipeline",
      "run",
      "--file",
      chatBasicPath,
      "--dry-run",
      "--events",
      "bogus",
    ]);
    expect(exitCode).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toMatch(/--events (?:must be one of: |必须为以下值之一：)jsonl/i);
  });

  test("pipeline image/generate dry-run 继承 Profile watermark=false", async () => {
    const configDir = await mkdtemp(join(tmpdir(), "bl-pipeline-wm-"));
    const workflowPath = join(configDir, "image-generate.json");
    try {
      await writeFile(
        join(configDir, "config.json"),
        JSON.stringify({ api_key: "sk-test-placeholder", watermark: false }, null, 2) + "\n",
      );
      await writeFile(
        workflowPath,
        JSON.stringify({
          version: "workflow/v1",
          steps: [{ id: "gen", type: "image/generate", input: { prompt: "A cat" } }],
        }),
      );
      const { stdout, stderr, exitCode } = await runCommandE2e(
        PIPELINE_ROUTES,
        ["pipeline", "run", "--file", workflowPath, "--dry-run", "--output", "json"],
        { BAILIAN_CONFIG_DIR: configDir, DASHSCOPE_API_KEY: "", DASHSCOPE_BASE_URL: "" },
      );
      expect(exitCode, stderr).toBe(0);
      const report = parseStdoutJson<{
        status?: string;
        steps?: Array<{ type?: string; input?: { watermark?: boolean; prompt?: string } }>;
      }>(stdout);
      expect(report.status).toBe("planned");
      expect(report.steps?.[0]).toMatchObject({
        type: "image/generate",
        input: { prompt: "A cat", watermark: false },
      });
    } finally {
      await rm(configDir, { recursive: true, force: true });
    }
  });

  test("pipeline 步骤显式 watermark=true 覆盖 Profile false", async () => {
    const configDir = await mkdtemp(join(tmpdir(), "bl-pipeline-wm-ov-"));
    const workflowPath = join(configDir, "image-generate.json");
    try {
      await writeFile(
        join(configDir, "config.json"),
        JSON.stringify({ api_key: "sk-test-placeholder", watermark: false }, null, 2) + "\n",
      );
      await writeFile(
        workflowPath,
        JSON.stringify({
          version: "workflow/v1",
          steps: [
            {
              id: "gen",
              type: "image/generate",
              input: { prompt: "A cat", watermark: true },
            },
          ],
        }),
      );
      const { stdout, stderr, exitCode } = await runCommandE2e(
        PIPELINE_ROUTES,
        ["pipeline", "run", "--file", workflowPath, "--dry-run", "--output", "json"],
        { BAILIAN_CONFIG_DIR: configDir, DASHSCOPE_API_KEY: "", DASHSCOPE_BASE_URL: "" },
      );
      expect(exitCode, stderr).toBe(0);
      const report = parseStdoutJson<{
        steps?: Array<{ input?: { watermark?: boolean } }>;
      }>(stdout);
      expect(report.steps?.[0]?.input?.watermark).toBe(true);
    } finally {
      await rm(configDir, { recursive: true, force: true });
    }
  });
});
