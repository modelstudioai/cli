import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { parse as parseYaml } from "yaml";
import {
  BailianError,
  buildSettings,
  ExitCode,
  httpTransport,
  type AnyCommand,
  type LocalizedText,
} from "bailian-cli-core";
import { createOutputReporter } from "bailian-cli-runtime";
import generate from "../../src/commands/video/generate.ts";
import reference from "../../src/commands/video/ref.ts";
import edit from "../../src/commands/video/edit.ts";
import download from "../../src/commands/video/download.ts";
import taskGet from "../../src/commands/task/get.ts";

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "bl-video-output-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

const generators = [
  { name: "generate", command: generate, flags: { prompt: "A quiet lake" } },
  {
    name: "reference",
    command: reference,
    flags: { prompt: "Image 1 moves", image: ["https://example.invalid/image.png"] },
  },
  {
    name: "edit",
    command: edit,
    flags: { prompt: "Change the background", video: "https://example.invalid/source.mp4" },
  },
];
const cases = [
  ...generators.flatMap((entry) =>
    (["explicit", "automatic", "async"] as const).map((mode) => ({ ...entry, mode })),
  ),
  { name: "download", command: download, flags: { taskId: "task-1", out: "" }, mode: "download" },
  { name: "task-get", command: taskGet, flags: { taskId: "task-1" }, mode: "query" },
];
const displayCases = (["text", "json"] as const).flatMap((format) =>
  [false, true].map((verbose) => ({ format, verbose })),
);

async function invoke(
  command: AnyCommand,
  flags: Record<string, unknown>,
  display: {
    format: "text" | "json";
    quiet: boolean;
    verbose: boolean;
    dryRun?: boolean;
    failedTask?: boolean;
    canceledTask?: boolean;
    collidingTaskIds?: boolean;
    multipleUrls?: boolean;
    queryError?: boolean;
    /** Fail the Nth async submit (1-based) with QUOTA. */
    asyncFailAt?: number;
    /** Hang the Nth async submit until the delivery budget aborts. */
    asyncStallAt?: number;
    /** Hang local-media upload until the delivery budget aborts. */
    stallUpload?: boolean;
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
  Object.defineProperty(process.stderr, "isTTY", { value: true, configurable: true });
  const settings = buildSettings({
    flags: {
      output: display.format,
      quiet: display.quiet,
      verbose: display.verbose,
      dryRun: display.dryRun,
    },
    env: {},
    file: { output_dir: directory, timeout: 1 },
    configPath: join(directory, "config.json"),
  });
  const localize = (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]);
  const reporter = createOutputReporter({ settings, localize });
  let submissions = 0;
  const requestJson = vi.fn(
    async (request: {
      async?: boolean;
      path: string;
      method?: string;
      body?: unknown;
      signal?: AbortSignal;
    }) => {
      if (request.async) {
        const submission = ++submissions;
        if (display.asyncFailAt === submission) {
          throw new BailianError("second failed", ExitCode.QUOTA);
        }
        if (display.asyncStallAt === submission) {
          await new Promise<never>((_resolve, reject) => {
            const signal = request.signal;
            if (!signal) return;
            if (signal.aborted) {
              reject(signal.reason);
              return;
            }
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        const taskId = display.collidingTaskIds
          ? submission === 1
            ? "../clip"
            : "clip"
          : `task-${submission}`;
        return { output: { task_id: taskId } };
      }
      if (display.queryError) throw new BailianError("Original query failure", ExitCode.AUTH);
      const taskId = new URL(request.path, "https://api.invalid").pathname.split("/").at(-1);
      return {
        request_id: "request-test",
        output: {
          task_id: taskId,
          task_status: display.failedTask
            ? "FAILED"
            : display.canceledTask
              ? "CANCELED"
              : "SUCCEEDED",
          video_url: `https://video.invalid/${taskId}.mp4`,
          ...(display.multipleUrls
            ? { results: [{ url: `https://video.invalid/${taskId}-extra.mp4` }] }
            : {}),
          ...(display.failedTask
            ? { code: "ServerFailure", message: "Original service failure" }
            : {}),
        },
      };
    },
  );
  const fetchMock = vi.spyOn(httpTransport, "fetch").mockImplementation(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("pay"));
            controller.enqueue(new TextEncoder().encode("load"));
            controller.close();
          },
        }),
        { headers: { "content-length": "7" } },
      ),
  );
  const context = {
    flags,
    settings,
    output: reporter.output,
    localize,
    identity: { binName: "bl", version: "test", clientName: "test", npmPackage: "test" },
    client: {
      requestJson,
      baseUrl: "https://api.invalid",
      modelConfigName: "default",
      usesTokenPlanEndpoint: () => false,
      usesTokenPlanConnection: () => false,
      withDefaultBaseUrl() {
        return this;
      },
      url: (path: string) => new URL(path, "https://api.invalid").href,
      uploadFile: async (url: string, _model?: string, opts?: { signal?: AbortSignal }) => {
        if (display.stallUpload) {
          await new Promise<never>((_resolve, reject) => {
            const signal = opts?.signal;
            if (!signal) return;
            if (signal.aborted) {
              reject(signal.reason);
              return;
            }
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        return url;
      },
      resolveImageInput: async (url: string, _model?: string, opts?: { signal?: AbortSignal }) => {
        if (display.stallUpload) {
          await new Promise<never>((_resolve, reject) => {
            const signal = opts?.signal;
            if (!signal) return;
            if (signal.aborted) {
              reject(signal.reason);
              return;
            }
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        return url;
      },
    },
  } as unknown as Parameters<AnyCommand["run"]>[0];
  let exitCode = 0;
  try {
    try {
      await command.run(context);
    } catch (error) {
      exitCode = reporter.error(error);
    }
    return {
      stdout,
      stderr,
      exitCode,
      data: stdout
        ? display.format === "json"
          ? JSON.parse(stdout)
          : parseYaml(stdout)
        : undefined,
      diagnostics:
        display.format === "json" && stderr
          ? stderr
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line))
          : [],
      // The per-run AbortSignal differs between invocations; compare request content only.
      requests: requestJson.mock.calls.map(([request]) => {
        const { signal: _signal, ...content } = request as typeof request & {
          signal?: AbortSignal;
        };
        return content;
      }),
      downloads: fetchMock.mock.calls.length,
    };
  } finally {
    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
    fetchMock.mockRestore();
    if (ttyDescriptor) Object.defineProperty(process.stderr, "isTTY", ttyDescriptor);
    else Reflect.deleteProperty(process.stderr, "isTTY");
  }
}

for (const entry of cases) {
  test.each(displayCases)(
    `${entry.name}/${entry.mode} preserves results and requests with $format verbose=$verbose`,
    async ({ format, verbose }) => {
      const destination = join(directory, "explicit.mp4");
      const flags: Record<string, unknown> = { ...entry.flags, pollInterval: 0 };
      if (entry.mode === "explicit") flags.download = destination;
      if (entry.mode === "download") flags.out = destination;
      if (entry.mode === "automatic" || entry.mode === "async") flags.concurrent = 2;
      if (entry.mode === "async") flags.async = true;
      const runs = [];
      const delivers =
        entry.name === "generate" ||
        entry.name === "download" ||
        entry.name === "edit" ||
        entry.name === "reference";
      for (const quiet of [false, true]) {
        // Delivery commands refuse to overwrite, so each run starts without prior outputs.
        rmSync(destination, { force: true });
        rmSync(join(directory, "videos"), { recursive: true, force: true });
        const result = await invoke(entry.command, flags, { format, quiet, verbose });
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.diagnostics).toEqual([]);
        if (quiet || format === "json") expect(result.stderr).toBe("");
        if (!quiet && format === "text" && entry.mode !== "download" && entry.mode !== "query") {
          expect(result.stderr).toContain("[Model:");
          if (flags.concurrent === 2) expect(result.stderr).toContain("[Concurrent: 2 tasks]");
          if (entry.name === "reference")
            expect(result.stderr).toContain("Reference-to-video typically takes");
          if (entry.name === "edit")
            expect(result.stderr).toContain("Video editing typically takes");
        }
        if (entry.mode === "explicit") {
          expect(result.data).toEqual({
            task_id: "task-1",
            video_url: "https://video.invalid/task-1.mp4",
            status: "SUCCEEDED",
            saved: destination,
            size: "7 B",
            ...(delivers
              ? {
                  artifacts: [
                    {
                      index: 0,
                      status: "saved",
                      path: realpathSync.native(destination),
                      url: "https://video.invalid/task-1.mp4",
                      format: "mp4",
                      size: 7,
                      task_id: "task-1",
                      base_url: "https://api.invalid",
                      config: "default",
                    },
                  ],
                }
              : {}),
          });
          expect(readFileSync(destination, "utf8")).toBe("payload");
        } else if (entry.mode === "download") {
          expect(result.data).toEqual({
            saved: destination,
            size: "7 B",
            artifacts: [
              {
                index: 0,
                status: "saved",
                path: realpathSync.native(destination),
                url: "https://video.invalid/task-1.mp4",
                format: "mp4",
                size: 7,
                task_id: "task-1",
                base_url: "https://api.invalid",
                config: "default",
              },
            ],
          });
          expect(readFileSync(destination, "utf8")).toBe("payload");
          if (format === "text" && !quiet) {
            expect(result.stderr).toContain("\r");
            expect(result.stderr.match(/\n/g)).toHaveLength(1);
          }
        } else if (entry.mode === "async") {
          expect(result.data).toEqual({
            task_ids: ["task-1", "task-2"],
            ...(entry.name === "edit"
              ? {}
              : { base_url: "https://api.invalid", config: "default" }),
          });
          expect(result.downloads).toBe(0);
          expect(result.requests).toHaveLength(2);
        } else if (entry.mode === "automatic") {
          expect(result.data).toEqual({
            total: 2,
            videos: expect.arrayContaining(
              [1, 2].map((number) => ({
                task_id: `task-${number}`,
                video_url: `https://video.invalid/task-${number}.mp4`,
                saved: join(directory, "videos", `task-${number}.mp4`),
              })),
            ),
            ...(delivers
              ? {
                  artifacts: [1, 2].map((number) =>
                    expect.objectContaining({
                      index: number - 1,
                      status: "saved",
                      path: realpathSync.native(join(directory, "videos", `task-${number}.mp4`)),
                      task_id: `task-${number}`,
                      size: 7,
                    }),
                  ),
                }
              : {}),
          });
          expect(result.data.videos).toHaveLength(2);
          expect(result.downloads).toBe(2);
        } else {
          expect(result.data).toEqual({
            task_id: "task-1",
            task_status: "SUCCEEDED",
            video_url: "https://video.invalid/task-1.mp4",
            artifacts: [{ url: "https://video.invalid/task-1.mp4", format: "mp4" }],
            request_id: "request-test",
          });
        }
        if (entry.name === "generate" || entry.name === "reference") {
          expect(result.requests.find((request) => request.async)?.body).toMatchObject({
            model: "happywan",
            parameters: { reference_task_type: entry.name === "generate" ? "auto" : "reference" },
          });
        }
        runs.push(result);
      }
      expect(runs[1]!.requests).toEqual(runs[0]!.requests);
    },
  );
}

test("querying a FAILED task preserves service fields and still succeeds with JSON quiet", async () => {
  const result = await invoke(
    taskGet,
    { taskId: "task-1" },
    { format: "json", quiet: true, verbose: true, failedTask: true },
  );
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.data).toMatchObject({
    task_status: "FAILED",
    code: "ServerFailure",
    message: "Original service failure",
    request_id: "request-test",
  });
});

test.each(generators.filter((entry) => entry.name !== "generate"))(
  "$name polling failure reports artifacts and a structured error",
  async ({ command, flags }) => {
    const result = await invoke(
      command,
      { ...flags, concurrent: 2, pollInterval: 0 },
      { format: "json", quiet: false, verbose: false, failedTask: true },
    );
    expect(result.exitCode).toBe(1);
    expect(result.data).toEqual({
      artifacts: [
        expect.objectContaining({
          index: 0,
          status: "failed",
          stage: "poll",
          task_id: "task-1",
          error: expect.objectContaining({
            message: expect.stringContaining("Original service failure"),
          }),
        }),
        expect.objectContaining({
          index: 1,
          status: "failed",
          stage: "poll",
          task_id: "task-2",
          error: expect.objectContaining({
            message: expect.stringContaining("Original service failure"),
          }),
        }),
      ],
    });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0].error.message).toMatch(/2 artifacts failed|有 2 个产物/);
  },
);

test("generate --async partial submit still reports created task_ids before the first error", async () => {
  const result = await invoke(
    generate,
    { prompt: "A quiet lake", concurrent: 2, async: true },
    { format: "json", quiet: true, verbose: false, asyncFailAt: 2 },
  );
  expect(result.exitCode).toBe(ExitCode.QUOTA);
  expect(result.data).toEqual({
    task_id: "task-1",
    base_url: "https://api.invalid",
    config: "default",
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0].error).toMatchObject({
    code: ExitCode.QUOTA,
    message: "second failed",
  });
  expect(result.requests).toHaveLength(2);
});

test.each([
  {
    name: "edit",
    command: edit,
    flags: { prompt: "Change the background", video: "https://example.invalid/source.mp4" },
    data: { task_id: "task-1" },
  },
  {
    name: "reference",
    command: reference,
    flags: { prompt: "Image 1 moves", image: ["https://example.invalid/image.png"] },
    data: { task_id: "task-1", base_url: "https://api.invalid", config: "default" },
  },
])(
  "$name --async partial submit still reports created task_ids before the first error",
  async ({ command, flags, data }) => {
    const result = await invoke(
      command,
      { ...flags, concurrent: 2, async: true },
      { format: "json", quiet: true, verbose: false, asyncFailAt: 2 },
    );
    expect(result.exitCode).toBe(ExitCode.QUOTA);
    expect(result.data).toEqual(data);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0].error).toMatchObject({
      code: ExitCode.QUOTA,
      message: "second failed",
    });
    expect(result.requests).toHaveLength(2);
  },
);

test("edit upload is cancelled by the delivery budget before submit", async () => {
  const result = await invoke(
    edit,
    {
      prompt: "Change the background",
      video: "https://example.invalid/source.mp4",
      async: true,
    },
    { format: "json", quiet: true, verbose: false, stallUpload: true },
  );
  expect(result.exitCode).toBe(ExitCode.TIMEOUT);
  expect(result.requests).toEqual([]);
  expect(result.downloads).toBe(0);
});

test("generate saves a finished video while a peer submit is still hanging", async () => {
  const result = await invoke(
    generate,
    { prompt: "A quiet lake", concurrent: 2, pollInterval: 0 },
    { format: "json", quiet: true, verbose: false, asyncStallAt: 2 },
  );
  expect(result.exitCode).toBeGreaterThan(0);
  expect(result.downloads).toBeGreaterThan(0);
  const saved = (
    result.data as { artifacts?: Array<{ status: string; path?: string }> }
  ).artifacts?.find((artifact) => artifact.status === "saved");
  expect(saved?.path).toBeTruthy();
  expect(existsSync(saved!.path!)).toBe(true);
});

test("generate polling failure reports every task before one summary error", async () => {
  const result = await invoke(
    generate,
    { prompt: "A quiet lake", concurrent: 2, pollInterval: 0 },
    { format: "json", quiet: false, verbose: false, failedTask: true },
  );
  expect(result.exitCode).toBe(1);
  expect(result.data).toEqual({
    artifacts: [1, 2].map((number) => ({
      index: number - 1,
      status: "failed",
      task_id: `task-${number}`,
      base_url: "https://api.invalid",
      config: "default",
      stage: "poll",
      error: {
        message: "Original service failure",
        code: 1,
        api_code: "ServerFailure",
        request_id: "request-test",
        hint: `Inspect with task_id task-${number}.`,
      },
      recovery: { kind: "none" },
    })),
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0].error.code).toBe(1);
  expect(result.downloads).toBe(0);
});

test("download reports a non-SUCCEEDED task as a failed poll artifact (C1b)", async () => {
  const destination = join(directory, "never.mp4");
  const result = await invoke(
    download,
    { taskId: "task-1", out: destination },
    { format: "json", quiet: true, verbose: false, failedTask: true },
  );
  expect(result.exitCode).toBe(1);
  expect(result.data).toEqual({
    artifacts: [
      {
        index: 0,
        status: "failed",
        task_id: "task-1",
        base_url: "https://api.invalid",
        config: "default",
        stage: "poll",
        error: {
          message: "Original service failure",
          code: 1,
          api_code: "ServerFailure",
          request_id: "request-test",
        },
        recovery: { kind: "none" },
      },
    ],
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.downloads).toBe(0);
  expect(existsSync(destination)).toBe(false);
});

test("download reports a task query failure as a failed poll artifact (C1b)", async () => {
  const destination = join(directory, "never.mp4");
  const result = await invoke(
    download,
    { taskId: "missing", out: destination },
    { format: "json", quiet: true, verbose: false, queryError: true },
  );
  expect(result.exitCode).toBe(3);
  expect(result.data.artifacts).toEqual([
    expect.objectContaining({
      index: 0,
      status: "failed",
      task_id: "missing",
      stage: "poll",
      error: { message: "Original query failure", code: 3 },
    }),
  ]);
  expect(result.downloads).toBe(0);
});

test.each([
  { name: "generate", command: generate, flags: { prompt: "A quiet lake", pollInterval: 0 } },
  { name: "download", command: download, flags: { taskId: "task-1" } },
])(
  "$name refuses an existing --out before any request, and --force replaces it",
  async ({ command, flags }) => {
    const destination = join(directory, "existing.mp4");
    writeFileSync(destination, "original");
    const refused = await invoke(
      command,
      { ...flags, out: destination },
      { format: "json", quiet: true, verbose: false },
    );
    expect(refused.exitCode).toBe(2);
    expect(refused.stdout).toBe("");
    expect(refused.requests).toEqual([]);
    expect(refused.downloads).toBe(0);
    expect(refused.diagnostics[0].error.message).toContain("--force");
    expect(readFileSync(destination, "utf8")).toBe("original");

    const forced = await invoke(
      command,
      { ...flags, out: destination, force: true },
      { format: "json", quiet: true, verbose: false },
    );
    expect(forced.exitCode, forced.stderr).toBe(0);
    expect(forced.data.artifacts[0]).toMatchObject({ status: "saved", size: 7 });
    expect(readFileSync(destination, "utf8")).toBe("payload");
  },
);

test.each([
  { name: "out with concurrent", flags: { out: "a.mp4", concurrent: 2 } },
  { name: "out and download differ", flags: { out: "a.mp4", download: "b.mp4" } },
  { name: "out with out-dir", flags: { out: "a.mp4", outDir: "videos" } },
  { name: "async with out-dir", flags: { async: true, outDir: "videos" } },
])("generate rejects $name before submitting", async ({ flags }) => {
  const result = await invoke(
    generate,
    { prompt: "A quiet lake", pollInterval: 0, ...flags },
    { format: "json", quiet: true, verbose: false },
  );
  expect(result.exitCode).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.requests).toEqual([]);
  expect(generate.validate?.({ prompt: "A quiet lake", ...flags } as never)).toBeDefined();
});

test("generate --out-dir saves auto-named videos and avoids existing names", async () => {
  const outDir = join(directory, "custom");
  const first = await invoke(
    generate,
    { prompt: "A quiet lake", pollInterval: 0, outDir },
    { format: "json", quiet: true, verbose: false },
  );
  expect(first.exitCode, first.stderr).toBe(0);
  expect(first.data.saved).toBe(join(outDir, "task-1.mp4"));
  const second = await invoke(
    generate,
    { prompt: "A quiet lake", pollInterval: 0, outDir },
    { format: "json", quiet: true, verbose: false },
  );
  expect(second.exitCode, second.stderr).toBe(0);
  expect(second.data.saved).toBe(join(outDir, "task-1_1.mp4"));
  expect(readFileSync(join(outDir, "task-1.mp4"), "utf8")).toBe("payload");
});

test("generate --force without --out still refuses to replace an auto-named video", async () => {
  const outDir = join(directory, "forced-auto");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "task-1.mp4"), "keep-me");
  const result = await invoke(
    generate,
    { prompt: "A quiet lake", pollInterval: 0, outDir, force: true },
    { format: "json", quiet: true, verbose: false },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.data.saved).toBe(join(outDir, "task-1_1.mp4"));
  expect(readFileSync(join(outDir, "task-1.mp4"), "utf8")).toBe("keep-me");
  expect(readFileSync(join(outDir, "task-1_1.mp4"), "utf8")).toBe("payload");
});

test("generate with --out publishes nothing when one task returns several URLs (F1b)", async () => {
  const destination = join(directory, "single.mp4");
  const result = await invoke(
    generate,
    { prompt: "A quiet lake", pollInterval: 0, out: destination },
    { format: "json", quiet: true, verbose: false, multipleUrls: true },
  );
  expect(result.exitCode).toBe(1);
  expect(result.downloads).toBe(0);
  expect(existsSync(destination)).toBe(false);
  expect(result.data.artifacts).toEqual([
    expect.objectContaining({
      index: 0,
      status: "failed",
      stage: "publish",
      url: "https://video.invalid/task-1.mp4",
    }),
    expect.objectContaining({
      index: 1,
      status: "failed",
      stage: "publish",
      url: "https://video.invalid/task-1-extra.mp4",
    }),
  ]);
});

test.each(generators)(
  "$name concurrent sanitized task IDs reserve distinct auto paths",
  async ({ command, flags }) => {
    const result = await invoke(
      command,
      { ...flags, concurrent: 2, pollInterval: 0 },
      {
        format: "json",
        quiet: true,
        verbose: false,
        collidingTaskIds: true,
      },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    const saved = (result.data.videos as Array<{ saved?: string }>).map((row) => row.saved);
    expect(saved).toHaveLength(2);
    expect(new Set(saved).size).toBe(2);
    expect(saved.every((path) => path && existsSync(path))).toBe(true);
  },
);

test.each(generators)(
  "$name CANCELED wait fails without polling until timeout",
  async ({ command, flags }) => {
    const started = Date.now();
    const result = await invoke(command, flags, {
      format: "json",
      quiet: true,
      verbose: false,
      canceledTask: true,
    });
    expect(result.exitCode).toBe(1);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(result.data.artifacts?.[0]).toMatchObject({ status: "failed", stage: "poll" });
    expect(JSON.stringify(result.data.artifacts?.[0]?.error)).toMatch(/CANCELED/);
    expect(result.downloads).toBe(0);
  },
);

test.each([
  ...generators,
  { name: "download", command: download, flags: { taskId: "task-1", out: "preview.mp4" } },
  { name: "task-get", command: taskGet, flags: { taskId: "task-1" } },
])(
  "$name dry-run remains JSON with quiet and does not submit or download",
  async ({ command, flags }) => {
    const result = await invoke(command, flags, {
      format: "json",
      quiet: true,
      verbose: true,
      dryRun: true,
    });
    expect(result.exitCode).toBe(0);
    expect(result.data).toBeTypeOf("object");
    expect(result.requests).toEqual([]);
    expect(result.downloads).toBe(0);
    expect(result.stderr).toBe("");
  },
);
