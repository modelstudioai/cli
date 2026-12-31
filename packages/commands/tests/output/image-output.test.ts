import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { parse as parseYaml } from "yaml";
import { buildSettings, Client, type AnyCommand, type LocalizedText } from "bailian-cli-core";
import { createOutputReporter } from "bailian-cli-runtime";
import generate from "../../src/commands/image/generate.ts";
import imageTask from "../../src/commands/image/task.ts";
import edit from "../../src/commands/image/edit.ts";

let directory: string;
let server: Server;
let origin: string;
let scenario: "base64" | "success" | "submit-error" | "task-failed" | "empty" | "download-error";
let requests: Array<{ method: string; path: string; body: unknown; async: boolean }>;
let legacyResults: boolean;
let asyncImageShape: "default" | "results" | "mixed" | "both" | "partial-empty" | "all-empty";
let submissions: number;
let downloads: number;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "bl-image-output-"));
  scenario = "success";
  requests = [];
  submissions = 0;
  downloads = 0;
  legacyResults = false;
  asyncImageShape = "default";
  server = createServer(async (request, response) => {
    if (request.url?.startsWith("/files/")) {
      downloads++;
      if (scenario === "download-error") {
        response.writeHead(503).end("unavailable");
        return;
      }
      response.writeHead(200, { "content-length": "7" });
      response.write("pay");
      response.end("load");
      return;
    }
    let rawBody = "";
    for await (const chunk of request) rawBody += String(chunk);
    const asynchronous = request.headers["x-dashscope-async"] === "enable";
    requests.push({
      method: request.method!,
      path: request.url!,
      body: rawBody ? JSON.parse(rawBody) : undefined,
      async: asynchronous,
    });
    response.setHeader("content-type", "application/json");
    if (scenario === "submit-error") {
      response.writeHead(429).end(
        JSON.stringify({
          code: "ServiceLimit",
          message: "Original service failure",
          request_id: "request-test",
        }),
      );
      return;
    }
    if (request.method === "POST") {
      const submission = ++submissions;
      response.end(
        JSON.stringify({
          output: asynchronous
            ? { task_id: `task-${submission}` }
            : {
                choices:
                  scenario === "empty"
                    ? []
                    : [
                        {
                          message: {
                            content: [
                              {
                                image:
                                  scenario === "base64"
                                    ? "data:image/png;base64,cGF5bG9hZA=="
                                    : `${origin}/files/${submission}.png`,
                              },
                            ],
                          },
                        },
                      ],
              },
        }),
      );
      return;
    }
    const taskId = request.url!.split("/").at(-1)!;
    const taskNumber = taskId.slice(5);
    const fileUrl = `${origin}/files/${taskNumber}.png`;
    const choiceImage = { message: { content: [{ image: fileUrl }] } };
    const resultImage = { url: fileUrl };
    const ignoredImage = { url: `${origin}/files/ignored-${taskNumber}.png` };
    const useResults = legacyResults || asyncImageShape === "results";
    const images = taskImages(taskNumber, choiceImage, resultImage, ignoredImage, useResults);
    response.end(
      JSON.stringify({
        output: {
          task_id: taskId,
          task_status: scenario === "task-failed" ? "FAILED" : "SUCCEEDED",
          ...(scenario === "task-failed"
            ? { code: "TaskFailure", message: "Original task failure" }
            : images),
        },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected loopback address");
  origin = `http://127.0.0.1:${address.port}`;
});

test("image task passes through service failure and never downloads an unsuccessful task", async () => {
  scenario = "task-failed";
  const result = await invoke(
    imageTask,
    { taskId: "task-1", outDir: directory },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stderr).error.message).toBe("Original task failure");
  expect(downloads).toBe(0);
});

afterEach(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  rmSync(directory, { recursive: true, force: true });
});

function taskImages(
  taskNumber: string,
  choiceImage: { message: { content: Array<{ image: string }> } },
  resultImage: { url: string },
  ignoredImage: { url: string },
  useResults: boolean,
) {
  if (asyncImageShape === "all-empty") return { results: [] };
  if (asyncImageShape === "partial-empty") {
    return taskNumber === "2" ? { results: [] } : { results: [resultImage] };
  }
  if (asyncImageShape === "both") return { choices: [choiceImage], results: [ignoredImage] };
  if (asyncImageShape === "mixed") {
    return taskNumber === "1" ? { choices: [choiceImage] } : { results: [resultImage] };
  }
  if (useResults) return { results: scenario === "empty" ? [] : [resultImage] };
  return { choices: scenario === "empty" ? [] : [choiceImage] };
}

const commands = [
  { name: "generate", command: generate },
  { name: "edit", command: edit },
];
const modes = ["sync", "wait", "async"] as const;
const displays = (["text", "json"] as const).flatMap((format) =>
  [false, true].flatMap((verbose) => [false, true].map((tty) => ({ format, verbose, tty }))),
);

async function invoke(
  command: AnyCommand,
  flags: Record<string, unknown>,
  display: {
    format: "text" | "json";
    quiet: boolean;
    verbose?: boolean;
    tty?: boolean;
    dryRun?: boolean;
    chinese?: boolean;
  },
) {
  let stdout = "";
  let stderr = "";
  const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
  Object.defineProperty(process.stderr, "isTTY", {
    value: display.tty ?? false,
    configurable: true,
  });
  const settings = buildSettings({
    flags: {
      output: display.format,
      quiet: display.quiet,
      verbose: display.verbose,
      dryRun: display.dryRun,
    },
    env: {},
    file: { output_dir: directory, timeout: 2 },
    configPath: join(directory, "config.json"),
  });
  const localize = (text: LocalizedText) =>
    typeof text === "string" ? text : text[display.chinese ? "zh-CN" : "en-US"];
  const reporter = createOutputReporter({ settings, localize });
  const identity = { binName: "bl", version: "test", clientName: "test", npmPackage: "test" };
  const client = new Client({
    identity,
    settings,
    baseUrl: origin,
    apiCred: { token: "test-placeholder", baseUrl: origin, source: "flag" },
    debug: (diagnostic) => reporter.output.debug(diagnostic),
  });
  let exitCode = 0;
  try {
    try {
      await command.run({
        flags,
        settings,
        localize,
        identity,
        client,
        output: reporter.output,
      } as Parameters<AnyCommand["run"]>[0]);
    } catch (error) {
      exitCode = reporter.error(error);
    }
    return { stdout, stderr, exitCode };
  } finally {
    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
    if (ttyDescriptor) Object.defineProperty(process.stderr, "isTTY", ttyDescriptor);
    else Reflect.deleteProperty(process.stderr, "isTTY");
  }
}

function flagsFor(name: string, mode: (typeof modes)[number], concurrent = 2) {
  return {
    prompt: "A quiet lake",
    image: [`${origin}/source.png`],
    model: mode === "sync" ? "qwen-image-3.0" : "wan2.6-t2i",
    async: mode === "async",
    concurrent,
    pollInterval: 0,
    outPrefix: "fixed",
    outDir: join(directory, "explicit"),
    ...(name === "generate" ? { seed: 42, watermark: false } : {}),
  };
}

test("image edit previews a local file without requesting upload credentials or submitting", async () => {
  const localImage = join(directory, "source.png");
  writeFileSync(localImage, "local-only");
  const result = await invoke(
    edit,
    { ...flagsFor("edit", "sync", 1), model: "qwen-image-3.5", image: [localImage] },
    { format: "json", quiet: true, dryRun: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toContain("pending-upload");
  expect(requests).toEqual([]);
  expect(downloads).toBe(0);
});

test("image edit validates all local references before any upload or submission", async () => {
  const valid = join(directory, "local.png");
  writeFileSync(valid, "local");
  const result = await invoke(
    edit,
    { prompt: "blue", image: [valid, join(directory, "missing.png")], consistentEdit: true },
    { format: "json", quiet: true },
  );
  expect(result.exitCode).toBe(2);
  expect(requests).toHaveLength(0);
});

test("image task retrieves choices and saves images without submitting a new task", async () => {
  const result = await invoke(
    imageTask,
    { taskId: "task-1", outDir: directory },
    { format: "json", quiet: true },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(requests).toMatchObject([{ method: "GET", path: "/api/v1/tasks/task-1" }]);
  const data = JSON.parse(result.stdout);
  expect(data.task_status).toBe("SUCCEEDED");
  expect(data.urls).toHaveLength(1);
  expect(readFileSync(data.saved[0], "utf8")).toBe("payload");
  expect(downloads).toBe(1);
});

for (const entry of commands) {
  test(`${entry.name} 3.5 --async submits once without polling`, async () => {
    const result = await invoke(
      entry.command,
      {
        ...flagsFor(entry.name, "async", 1),
        model: "qwen-image-3.5",
        ...(entry.name === "edit" ? { consistentEdit: true } : {}),
      },
      { format: "json", quiet: true },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests).toMatchObject([
      {
        async: true,
        method: "POST",
        path: "/api/v1/services/aigc/image-generation/generation",
        body: {
          model: "qwen-image-3.5",
          parameters: entry.name === "edit" ? { consistent_edit: true } : {},
        },
      },
    ]);
    expect(JSON.parse(result.stdout)).toEqual({ task_ids: ["task-1"] });
    expect(downloads).toBe(0);
  });

  test(`${entry.name} saves a Base64 response without a network download`, async () => {
    scenario = "base64";
    const result = await invoke(
      entry.command,
      { ...flagsFor(entry.name, "sync", 1), model: "qwen-image-3.5", responseFormat: "b64_json" },
      { format: "json", quiet: true },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(requests).toMatchObject([{ body: { parameters: { response_format: "b64_json" } } }]);
    const data = JSON.parse(result.stdout);
    expect(data.urls[0]).toBe("data:image/png;base64,cGF5bG9hZA==");
    expect(readFileSync(data.saved[0], "utf8")).toBe("payload");
    expect(downloads).toBe(0);
  });

  test(`${entry.name} submits qwen-image-3.5 synchronously and saves the result`, async () => {
    const result = await invoke(
      entry.command,
      {
        ...flagsFor(entry.name, "sync", 1),
        model: undefined,
        size: "3:4",
        ...(entry.name === "edit" ? { consistentEdit: true } : {}),
      },
      { format: "json", quiet: true },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    const images = entry.name === "edit" ? [{ image: `${origin}/source.png` }] : [];
    expect(requests).toMatchObject([
      {
        method: "POST",
        path: "/api/v1/services/aigc/multimodal-generation/generation",
        async: false,
        body: {
          model: "qwen-image-3.5",
          input: { messages: [{ role: "user", content: [...images, { text: "A quiet lake" }] }] },
          parameters: {
            size: "1728*2368",
            prompt_extend: true,
            ...(entry.name === "edit" ? { consistent_edit: true } : {}),
          },
        },
      },
    ]);
    expect(downloads).toBe(1);
    expect(readFileSync(JSON.parse(result.stdout).saved[0], "utf8")).toBe("payload");
  });

  for (const mode of modes) {
    test.each(displays)(
      `${entry.name}/${mode} preserves results and requests: $format verbose=$verbose tty=$tty`,
      async (display) => {
        const runs = [];
        for (const quiet of [false, true]) {
          submissions = 0;
          requests = [];
          downloads = 0;
          const result = await invoke(entry.command, flagsFor(entry.name, mode), {
            ...display,
            quiet,
          });
          expect(result.exitCode, result.stderr).toBe(0);
          const data =
            display.format === "json" ? JSON.parse(result.stdout) : parseYaml(result.stdout);
          if (mode === "async") {
            expect(data).toEqual({ task_ids: ["task-1", "task-2"] });
            expect(downloads).toBe(0);
            expect(requests).toHaveLength(2);
          } else {
            const saved = [1, 2].map((number) =>
              join(directory, "explicit", `fixed_00${number}.png`),
            );
            expect(data).toEqual({
              urls: [1, 2].map((number) => `${origin}/files/${number}.png`),
              saved,
              total: 2,
              ...(entry.name === "generate" && mode === "wait"
                ? { task_ids: ["task-1", "task-2"] }
                : {}),
            });
            for (const path of saved) expect(readFileSync(path, "utf8")).toBe("payload");
            expect(downloads).toBe(2);
            expect(requests).toHaveLength(mode === "wait" ? 4 : 2);
          }
          const submitted = requests.filter((request) => request.method === "POST");
          expect(submitted).toHaveLength(2);
          expect(submitted.every((request) => request.async === (mode !== "sync"))).toBe(true);
          expect(submitted[0]!.path).toBe(
            mode === "sync"
              ? "/api/v1/services/aigc/multimodal-generation/generation"
              : "/api/v1/services/aigc/image-generation/generation",
          );
          expect(submitted[0]!.body).toMatchObject({
            model: mode === "sync" ? "qwen-image-3.0" : "wan2.6-t2i",
            input: {
              messages: [
                { role: "user", content: expect.arrayContaining([{ text: "A quiet lake" }]) },
              ],
            },
          });
          if (display.format === "json") {
            const diagnostics = result.stderr.trim()
              ? result.stderr
                  .trim()
                  .split("\n")
                  .map((line) => JSON.parse(line))
              : [];
            expect(diagnostics.every((record) => record.debug)).toBe(true);
            expect(diagnostics.length > 0).toBe(display.verbose);
          } else {
            expect(result.stderr.includes("[Model:")).toBe(!quiet);
            expect(result.stderr.includes("[Concurrent: 2")).toBe(!quiet);
            expect(result.stderr.includes("\rDownloading")).toBe(
              !quiet && display.tty && mode !== "async",
            );
          }
          runs.push({ stdout: result.stdout, requests: [...requests] });
        }
        expect(runs[1]).toEqual(runs[0]);
      },
    );
  }
}

for (const entry of commands) {
  test.each(["sync", "wait"] as const)(
    `${entry.name}/%s single image retains metadata and default output directory`,
    async (mode) => {
      const flags = flagsFor(entry.name, mode, 1);
      const { outDir: _outDir, ...defaultFlags } = flags;
      const result = await invoke(entry.command, defaultFlags, { format: "json", quiet: true });
      expect(result.exitCode, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        urls: [`${origin}/files/1.png`],
        saved: [join(directory, "images", "fixed.png")],
        total: 1,
        ...(entry.name === "generate" && mode === "wait" ? { task_id: "task-1" } : {}),
      });
    },
  );

  test(`${entry.name} retains the legacy task results response`, async () => {
    legacyResults = true;
    const result = await invoke(entry.command, flagsFor(entry.name, "wait", 1), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ urls: [`${origin}/files/1.png`], total: 1 });
    expect(downloads).toBe(1);
  });

  test.each(["submit-error", "task-failed", "empty", "download-error"] as const)(
    `${entry.name}/%s retains one terminal JSON error`,
    async (failure) => {
      scenario = failure;
      const mode = failure === "task-failed" ? "wait" : "sync";
      const result = await invoke(entry.command, flagsFor(entry.name, mode, 1), {
        format: "json",
        quiet: false,
        verbose: true,
        tty: true,
      });
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      const records = result.stderr
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const errors = records.filter((record) => record.error);
      expect(errors).toHaveLength(1);
      expect(records.every((record) => record.debug || record.error)).toBe(true);
      if (failure === "submit-error") {
        expect(errors[0].error).toMatchObject({
          message: "Original service failure",
          api_code: "ServiceLimit",
          request_id: "request-test",
          http_status: 429,
        });
      }
      if (failure === "task-failed")
        expect(errors[0].error.message).toContain("Original task failure");
      if (failure === "download-error") expect(errors[0].error.message).toContain("503");
      if (failure === "empty") expect(errors[0].error.message).toContain("no images");
    },
  );

  test(`${entry.name} localizes process info and retains TTY progress`, async () => {
    const result = await invoke(entry.command, flagsFor(entry.name, "sync", 1), {
      format: "text",
      quiet: false,
      chinese: true,
      tty: true,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("[模型：qwen-image-3.0]");
    expect(result.stderr).toContain("\rDownloading");
  });

  test(`${entry.name} dry-run preserves JSON quiet and input redaction`, async () => {
    const result = await invoke(
      entry.command,
      { ...flagsFor(entry.name, "sync"), image: ["data:image/png;base64,cGF5bG9hZA=="] },
      { format: "json", quiet: true, verbose: true, dryRun: true },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(requests).toEqual([]);
    expect(downloads).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      mode: "sync",
      request: { model: "qwen-image-3.0" },
    });
    expect(result.stdout).not.toContain("cGF5bG9hZA==");
  });
}

function savedPaths(count: number) {
  const paths: string[] = [];
  for (let index = 1; index <= count; index += 1) {
    paths.push(join(directory, "explicit", `fixed_${String(index).padStart(3, "0")}.png`));
  }
  return paths;
}

function fileUrls(numbers: number[]) {
  return numbers.map((number) => `${origin}/files/${number}.png`);
}

for (const entry of commands) {
  test(`${entry.name} async concurrent results keeps every task image`, async () => {
    asyncImageShape = "results";
    const snapshots = [];
    for (const format of ["json", "text"] as const) {
      submissions = 0;
      downloads = 0;
      const result = await invoke(entry.command, flagsFor(entry.name, "wait", 3), {
        format,
        quiet: true,
      });
      expect(result.exitCode, result.stderr).toBe(0);
      const data = format === "json" ? JSON.parse(result.stdout) : parseYaml(result.stdout);
      const saved = savedPaths(3);
      expect(data).toEqual({
        urls: fileUrls([1, 2, 3]),
        saved,
        total: 3,
        ...(entry.name === "generate" ? { task_ids: ["task-1", "task-2", "task-3"] } : {}),
      });
      for (const path of saved) expect(readFileSync(path, "utf8")).toBe("payload");
      expect(downloads).toBe(3);
      snapshots.push(data);
    }
    expect(snapshots[1]).toEqual(snapshots[0]);
  });

  test(`${entry.name} async mixed choices and results keeps both tasks`, async () => {
    asyncImageShape = "mixed";
    const result = await invoke(entry.command, flagsFor(entry.name, "wait", 2), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      urls: fileUrls([1, 2]),
      saved: savedPaths(2),
      total: 2,
      ...(entry.name === "generate" ? { task_ids: ["task-1", "task-2"] } : {}),
    });
    expect(downloads).toBe(2);
  });

  test(`${entry.name} async task with both fields keeps choices only`, async () => {
    asyncImageShape = "both";
    const result = await invoke(entry.command, flagsFor(entry.name, "wait", 2), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    const data = JSON.parse(result.stdout);
    expect(data.urls).toEqual(fileUrls([1, 2]));
    expect(data.total).toBe(2);
    expect(data.saved).toEqual(savedPaths(2));
    expect(JSON.stringify(data)).not.toContain("ignored-");
    expect(downloads).toBe(2);
  });

  test(`${entry.name} async partial empty results keeps the remaining images`, async () => {
    asyncImageShape = "partial-empty";
    const result = await invoke(entry.command, flagsFor(entry.name, "wait", 3), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      urls: fileUrls([1, 3]),
      saved: savedPaths(2),
      total: 2,
      ...(entry.name === "generate" ? { task_ids: ["task-1", "task-2", "task-3"] } : {}),
    });
    expect(downloads).toBe(2);
  });

  test(`${entry.name} async empty results still fails without images`, async () => {
    asyncImageShape = "all-empty";
    const result = await invoke(entry.command, flagsFor(entry.name, "wait", 2), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("All tasks completed but no images returned.");
    expect(downloads).toBe(0);
  });

  test(`${entry.name} async concurrent choices still collects every image`, async () => {
    const result = await invoke(entry.command, flagsFor(entry.name, "wait", 3), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      urls: fileUrls([1, 2, 3]),
      saved: savedPaths(3),
      total: 3,
      ...(entry.name === "generate" ? { task_ids: ["task-1", "task-2", "task-3"] } : {}),
    });
    expect(downloads).toBe(3);
  });
}
