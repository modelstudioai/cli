import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import * as delivery from "../../src/commands/shared/delivery.ts";

let directory: string;
let server: Server;
let origin: string;
let scenario:
  | "base64"
  | "success"
  | "submit-error"
  | "partial-submit"
  | "task-failed"
  | "task-canceled"
  | "empty"
  | "download-error"
  | "slow-peer"
  | "hung-submit"
  | "missing-task-id"
  | "all-missing-task-id";
let requests: Array<{ method: string; path: string; body: unknown; async: boolean }>;
let legacyResults: boolean;
let asyncImageShape:
  | "default"
  | "results"
  | "mixed"
  | "both"
  | "partial-empty"
  | "all-empty"
  | "multi-first";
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
      if (scenario === "hung-submit" && submission === 2) {
        await new Promise<void>((resolve) => {
          request.on("close", () => resolve());
        });
        return;
      }
      if (scenario === "partial-submit" && submission === 1) {
        response.writeHead(429).end(
          JSON.stringify({
            code: "ServiceLimit",
            message: "Original service failure",
            request_id: "request-test",
          }),
        );
        return;
      }
      if (
        asynchronous &&
        (scenario === "all-missing-task-id" || (scenario === "missing-task-id" && submission === 2))
      ) {
        response.end(JSON.stringify({ output: {}, request_id: `request-${submission}` }));
        return;
      }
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
          task_status:
            scenario === "task-failed"
              ? "FAILED"
              : scenario === "task-canceled"
                ? "CANCELED"
                : scenario === "slow-peer" && taskNumber === "2"
                  ? "RUNNING"
                  : "SUCCEEDED",
          ...(scenario === "task-failed"
            ? { code: "TaskFailure", message: "Original task failure" }
            : scenario === "slow-peer" && taskNumber === "2"
              ? {}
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
  if (asyncImageShape === "multi-first") {
    return taskNumber === "1"
      ? { results: [resultImage, { url: `${origin}/files/${taskNumber}-extra.png` }] }
      : { results: [resultImage] };
  }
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

/** Split the legacy result fields from artifacts[]. */
function splitArtifacts(data: Record<string, unknown> & { artifacts?: unknown }) {
  const { artifacts, ...legacy } = data;
  return { artifacts: artifacts as Array<Record<string, unknown>>, legacy };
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
    // Repeated runs in one test reuse the same names; --force keeps them deterministic.
    force: true,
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
            const { artifacts, legacy } = splitArtifacts(data);
            expect(legacy).toEqual({
              urls: [1, 2].map((number) => `${origin}/files/${number}.png`),
              saved,
              total: 2,
              ...(entry.name === "generate" && mode === "wait"
                ? { task_ids: ["task-1", "task-2"] }
                : {}),
            });
            expect(artifacts).toHaveLength(2);
            expect(artifacts.map((artifact) => artifact.status)).toEqual(["saved", "saved"]);
            expect(artifacts.map((artifact) => artifact.url)).toEqual(
              [1, 2].map((number) => `${origin}/files/${number}.png`),
            );
            expect(artifacts.map((artifact) => artifact.task_id)).toEqual(
              mode === "wait" ? ["task-1", "task-2"] : [undefined, undefined],
            );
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
          runs.push({
            stdout: result.stdout,
            requests: [...requests].sort((left, right) =>
              `${left.method} ${left.path}`.localeCompare(`${right.method} ${right.path}`),
            ),
          });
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
      const { artifacts, legacy } = splitArtifacts(JSON.parse(result.stdout));
      expect(legacy).toEqual({
        urls: [`${origin}/files/1.png`],
        saved: [join(directory, "images", "fixed.png")],
        total: 1,
        ...(entry.name === "generate" && mode === "wait" ? { task_id: "task-1" } : {}),
      });
      expect(artifacts).toHaveLength(1);
      expect(artifacts[0]).toMatchObject({ index: 0, status: "saved", format: "png", size: 7 });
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
      const records = result.stderr
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const errors = records.filter((record) => record.error);
      expect(errors).toHaveLength(1);
      expect(records.every((record) => record.debug || record.error)).toBe(true);
      if (failure === "submit-error") {
        expect(result.stdout).toBe("");
        expect(errors[0].error).toMatchObject({
          message: "Original service failure",
          api_code: "ServiceLimit",
          request_id: "request-test",
          http_status: 429,
        });
      }
      if (failure === "empty") {
        const { artifacts, legacy } = splitArtifacts(JSON.parse(result.stdout));
        expect(legacy).toEqual({});
        expect(artifacts).toHaveLength(1);
        expect(artifacts[0]).toMatchObject({
          status: "failed",
          stage: "generate",
        });
        expect(JSON.stringify(artifacts[0]!.error)).toContain("no URL");
      }
      // Task and download failures are reported per artifact before the summary error.
      if (failure === "task-failed" || failure === "download-error") {
        const { artifacts, legacy } = splitArtifacts(JSON.parse(result.stdout));
        expect(legacy).toEqual({});
        expect(artifacts).toHaveLength(1);
        expect(artifacts[0]).toMatchObject({
          status: "failed",
          stage: failure === "task-failed" ? "poll" : "download",
        });
        expect(JSON.stringify(artifacts[0]!.error)).toContain(
          failure === "task-failed" ? "Original task failure" : "503",
        );
        if (failure === "task-failed" && entry.name === "generate") {
          expect(artifacts[0]).toMatchObject({ task_id: "task-1" });
        }
      }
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
      const rawData = format === "json" ? JSON.parse(result.stdout) : parseYaml(result.stdout);
      const { artifacts, legacy: data } = splitArtifacts(rawData);
      expect(artifacts).toHaveLength(3);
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
    expect(splitArtifacts(JSON.parse(result.stdout)).legacy).toEqual({
      urls: fileUrls([1, 2]),
      saved: savedPaths(2),
      total: 2,
      ...(entry.name === "generate" ? { task_ids: ["task-1", "task-2"] } : {}),
    });
    expect(downloads).toBe(2);
  });

  test(`${entry.name} extra task images do not reuse the next request slot`, async () => {
    asyncImageShape = "multi-first";
    const result = await invoke(entry.command, flagsFor(entry.name, "wait", 2), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    const { artifacts, legacy } = splitArtifacts(JSON.parse(result.stdout));
    expect(artifacts).toHaveLength(3);
    const saved = (legacy as { saved: string[] }).saved;
    expect(new Set(saved).size).toBe(3);
    expect(saved[0]).toMatch(/fixed_001\.png$/);
    expect(saved[2]).toMatch(/fixed_002\.png$/);
    expect(saved[1]).not.toBe(saved[2]);
    for (const path of saved) expect(readFileSync(path, "utf8")).toBe("payload");
    expect(downloads).toBe(3);
  });

  test(`${entry.name} concurrent submit failure keeps empty stdout`, async () => {
    scenario = "submit-error";
    const result = await invoke(entry.command, flagsFor(entry.name, "sync", 2), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr).error).toMatchObject({
      message: "Original service failure",
      api_code: "ServiceLimit",
    });
  });

  test(`${entry.name} async task with both fields keeps choices only`, async () => {
    asyncImageShape = "both";
    const result = await invoke(entry.command, flagsFor(entry.name, "wait", 2), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    const data = splitArtifacts(JSON.parse(result.stdout)).legacy as {
      urls: string[];
      total: number;
      saved: string[];
    };
    expect(data.urls).toEqual(fileUrls([1, 2]));
    expect(data.total).toBe(2);
    expect(data.saved).toEqual(savedPaths(2));
    expect(JSON.stringify(data)).not.toContain("ignored-");
    expect(downloads).toBe(2);
  });

  test(`${entry.name} async partial empty results keeps the remaining images and reports the empty task`, async () => {
    asyncImageShape = "partial-empty";
    const result = await invoke(entry.command, flagsFor(entry.name, "wait", 3), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode).toBe(1);
    const { artifacts, legacy } = splitArtifacts(JSON.parse(result.stdout));
    expect(legacy).toEqual({});
    expect(artifacts).toHaveLength(3);
    expect(artifacts.map((artifact) => artifact.status)).toEqual(["saved", "failed", "saved"]);
    expect(artifacts[1]).toMatchObject({
      status: "failed",
      stage: "poll",
      task_id: "task-2",
    });
    expect(JSON.stringify(artifacts[1]!.error)).toContain("task-2");
    expect(downloads).toBe(2);
    expect(artifacts[0]?.path).toMatch(/fixed_001\.png$/);
    expect(artifacts[2]?.path).toMatch(/fixed_003\.png$/);
    expect(readFileSync(join(directory, "explicit", "fixed_001.png"), "utf8")).toBe("payload");
    expect(existsSync(join(directory, "explicit", "fixed_002.png"))).toBe(false);
    expect(readFileSync(join(directory, "explicit", "fixed_003.png"), "utf8")).toBe("payload");
  });

  test(`${entry.name} async empty results still fails without images`, async () => {
    asyncImageShape = "all-empty";
    const result = await invoke(entry.command, flagsFor(entry.name, "wait", 2), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode).toBe(1);
    const { artifacts, legacy } = splitArtifacts(JSON.parse(result.stdout));
    expect(legacy).toEqual({});
    expect(artifacts).toHaveLength(2);
    expect(artifacts.map((artifact) => artifact.task_id)).toEqual(["task-1", "task-2"]);
    expect(
      artifacts.every((artifact) => artifact.status === "failed" && artifact.stage === "poll"),
    ).toBe(true);
    expect(result.stderr).toContain("2 artifacts failed to save.");
    expect(downloads).toBe(0);
  });

  test(`${entry.name} async concurrent choices still collects every image`, async () => {
    const result = await invoke(entry.command, flagsFor(entry.name, "wait", 3), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(splitArtifacts(JSON.parse(result.stdout)).legacy).toEqual({
      urls: fileUrls([1, 2, 3]),
      saved: savedPaths(3),
      total: 3,
      ...(entry.name === "generate" ? { task_ids: ["task-1", "task-2", "task-3"] } : {}),
    });
    expect(downloads).toBe(3);
  });
}

for (const entry of commands) {
  test(`${entry.name} --force --out-prefix rejects a directory dest before any request`, async () => {
    mkdirSync(join(directory, "explicit", "fixed.png"), { recursive: true });
    const result = await invoke(
      entry.command,
      { ...flagsFor(entry.name, "sync", 1), force: true },
      { format: "json", quiet: true },
    );
    expect(result.exitCode).toBe(2);
    expect(requests).toEqual([]);
  });

  test(`${entry.name} never overwrites silently and replaces with --force`, async () => {
    const existing = join(directory, "explicit", "fixed.png");
    mkdirSync(join(directory, "explicit"), { recursive: true });
    writeFileSync(existing, "original");
    const flags = { ...flagsFor(entry.name, "sync", 1), force: false };

    const kept = await invoke(entry.command, flags, { format: "json", quiet: true });
    expect(kept.exitCode, kept.stderr).toBe(0);
    const keptResult = splitArtifacts(JSON.parse(kept.stdout));
    expect(readFileSync(existing, "utf8")).toBe("original");
    expect(keptResult.legacy.saved).toEqual([join(directory, "explicit", "fixed_1.png")]);
    expect(keptResult.artifacts[0]).toMatchObject({ status: "saved" });

    const replaced = await invoke(
      entry.command,
      { ...flags, force: true },
      { format: "json", quiet: true },
    );
    expect(replaced.exitCode, replaced.stderr).toBe(0);
    expect(splitArtifacts(JSON.parse(replaced.stdout)).legacy.saved).toEqual([existing]);
    expect(readFileSync(existing, "utf8")).toBe("payload");
  });

  test.each(["../escape", "nested/name", "..\\escape"])(
    `${entry.name} rejects out-prefix %s before any request`,
    async (outPrefix) => {
      const result = await invoke(
        entry.command,
        { ...flagsFor(entry.name, "sync", 1), outPrefix },
        { format: "json", quiet: true },
      );
      expect(result.exitCode).toBe(2);
      expect(requests).toEqual([]);
      expect(existsSync(join(directory, "escape.png"))).toBe(false);
    },
  );

  test(`${entry.name} --async ignores delivery flags`, async () => {
    const result = await invoke(
      entry.command,
      { ...flagsFor(entry.name, "async", 1), outPrefix: "../escape" },
      { format: "json", quiet: true },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ task_ids: ["task-1"] });
    expect(downloads).toBe(0);
  });

  test(`${entry.name} reports download failures per artifact`, async () => {
    scenario = "download-error";
    const result = await invoke(entry.command, flagsFor(entry.name, "sync", 2), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode).toBe(1);
    const { artifacts } = splitArtifacts(JSON.parse(result.stdout));
    expect(artifacts.map((artifact) => artifact.status)).toEqual(["failed", "failed"]);
  });

  test(`${entry.name} --force --out-prefix keeps original slots after a partial failure`, async () => {
    scenario = "partial-submit";
    mkdirSync(join(directory, "explicit"), { recursive: true });
    const decoy = join(directory, "explicit", "fixed.png");
    writeFileSync(decoy, "keep-me");
    const result = await invoke(entry.command, flagsFor(entry.name, "sync", 2), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode).toBe(1);
    const { artifacts, legacy } = splitArtifacts(JSON.parse(result.stdout));
    expect(legacy).toEqual({});
    expect(artifacts).toHaveLength(2);
    expect(artifacts.filter((artifact) => artifact.status === "failed")).toHaveLength(1);
    const saved = artifacts.find((artifact) => artifact.status === "saved");
    expect(saved?.path).toMatch(/fixed_00[12]\.png$/);
    expect(saved?.path).not.toBe(decoy);
    expect(readFileSync(decoy, "utf8")).toBe("keep-me");
    expect(readFileSync(String(saved!.path), "utf8")).toBe("payload");
  });

  test(`${entry.name} saves a finished image while a peer submit is still hanging`, async () => {
    scenario = "hung-submit";
    const waitResult = await invoke(entry.command, flagsFor(entry.name, "wait", 2), {
      format: "json",
      quiet: true,
    });
    expect(waitResult.exitCode).toBeGreaterThan(0);
    const waitSaved =
      existsSync(join(directory, "explicit", "fixed_001.png")) ||
      existsSync(join(directory, "explicit", "fixed_002.png"));
    expect(waitSaved).toBe(true);
    expect(downloads).toBeGreaterThan(0);

    submissions = 0;
    downloads = 0;
    rmSync(join(directory, "explicit"), { recursive: true, force: true });
    mkdirSync(join(directory, "explicit"), { recursive: true });
    const syncResult = await invoke(entry.command, flagsFor(entry.name, "sync", 2), {
      format: "json",
      quiet: true,
    });
    expect(syncResult.exitCode).toBeGreaterThan(0);
    const syncSaved =
      existsSync(join(directory, "explicit", "fixed_001.png")) ||
      existsSync(join(directory, "explicit", "fixed_002.png"));
    expect(syncSaved).toBe(true);
    expect(downloads).toBeGreaterThan(0);
  }, 15_000);

  test(`${entry.name} saves a finished image while a peer task is still polling`, async () => {
    scenario = "slow-peer";
    const result = await invoke(entry.command, flagsFor(entry.name, "wait", 2), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode).toBeGreaterThan(0);
    const savedEarly =
      existsSync(join(directory, "explicit", "fixed_001.png")) ||
      existsSync(join(directory, "explicit", "fixed_002.png"));
    expect(savedEarly).toBe(true);
    expect(downloads).toBeGreaterThan(0);
  });

  test(`${entry.name} path allocation errors become per-item publish failures`, async () => {
    vi.spyOn(delivery, "allocateDestPaths").mockImplementation(() => {
      throw new Error("ENOTDIR: not a directory");
    });
    const result = await invoke(
      entry.command,
      {
        prompt: "A quiet lake",
        image: [`${origin}/source.png`],
        model: "wan2.6-t2i",
        concurrent: 2,
        pollInterval: 0,
        ...(entry.name === "generate" ? { seed: 42, watermark: false } : {}),
      },
      { format: "json", quiet: true },
    );
    expect(result.exitCode).toBe(1);
    const { artifacts } = splitArtifacts(JSON.parse(result.stdout));
    expect(artifacts).toHaveLength(2);
    expect(artifacts.every((artifact) => artifact.status === "failed")).toBe(true);
    expect(artifacts.map((artifact) => artifact.stage)).toEqual(["publish", "publish"]);
    expect(artifacts.map((artifact) => artifact.url)).toEqual(fileUrls([1, 2]));
    expect(artifacts.map((artifact) => artifact.recovery)).toEqual([
      { kind: "task_get", hint: expect.any(String) },
      { kind: "task_get", hint: expect.any(String) },
    ]);
    expect(
      artifacts.every((artifact) =>
        /ENOTDIR/.test(String((artifact.error as { message?: string } | undefined)?.message ?? "")),
      ),
    ).toBe(true);
    expect(downloads).toBe(0);
  });

  test(`${entry.name} CANCELED wait fails without polling until timeout`, async () => {
    scenario = "task-canceled";
    const started = Date.now();
    const result = await invoke(entry.command, flagsFor(entry.name, "wait", 1), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode).toBe(1);
    expect(Date.now() - started).toBeLessThan(1500);
    const { artifacts } = splitArtifacts(JSON.parse(result.stdout));
    expect(artifacts[0]).toMatchObject({ status: "failed", stage: "poll" });
    expect(JSON.stringify(artifacts[0]?.error)).toMatch(/CANCELED/);
    expect(downloads).toBe(0);
  });

  test.each(["wait", "url-only", "async"] as const)(
    `${entry.name} keeps a valid task ID when a peer submit omits task_id (%s)`,
    async (mode) => {
      scenario = "missing-task-id";
      const flags = {
        ...flagsFor(entry.name, mode === "async" ? "async" : "wait", 2),
        ...(mode === "url-only"
          ? { noDownload: true, outDir: undefined, outPrefix: undefined, force: undefined }
          : {}),
      };
      const result = await invoke(entry.command, flags, { format: "json", quiet: true });
      expect(result.exitCode).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toMatch(/task-1|task_ids/);
      if (mode === "async") {
        expect(result.stdout).toContain("task-1");
        expect(submissions).toBe(2);
        return;
      }
      const body = JSON.parse(result.stdout) as {
        artifacts?: Array<{ status?: string; task_id?: string }>;
        task_id?: string;
        task_ids?: string[];
      };
      const visibleIds = [
        body.task_id,
        ...(body.task_ids ?? []),
        ...(body.artifacts ?? []).map((artifact) => artifact.task_id),
      ].filter((taskId): taskId is string => typeof taskId === "string" && taskId.length > 0);
      expect(visibleIds).toContain("task-1");
      expect(body.artifacts?.some((artifact) => artifact.status === "failed")).toBe(true);
      expect(
        body.artifacts?.filter((artifact) => artifact.status !== "failed").length,
      ).toBeGreaterThan(0);
    },
  );

  test(`${entry.name} all missing task IDs fail without reporting billed IDs`, async () => {
    scenario = "all-missing-task-id";
    const result = await invoke(entry.command, flagsFor(entry.name, "async", 2), {
      format: "json",
      quiet: true,
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).not.toMatch(/task-/);
    expect(`${result.stdout}\n${result.stderr}`).toMatch(/task_id is missing|缺少 output.task_id/);
  });
}
