import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BailianError, ExitCode, type LocalizedText, type Settings } from "bailian-cli-core";

interface RegisteredInterrupt {
  handler: () => void;
  options?: { exitOnRepeat?: boolean };
}

const interruptHandlers = vi.hoisted(() => new Set<RegisteredInterrupt>());

vi.mock("bailian-cli-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("bailian-cli-runtime")>();
  return {
    ...actual,
    registerInterruptHandler: (handler: () => void, options?: { exitOnRepeat?: boolean }) => {
      const entry = { handler, options };
      interruptHandlers.add(entry);
      return () => interruptHandlers.delete(entry);
    },
  };
});

const {
  allocateDestPaths,
  assertDeliveryFlags,
  deliverArtifacts,
  multipleArtifactsForSingleOut,
  preflightDestPaths,
  priorOutcomeFromError,
  remapInterruptedArtifacts,
  reportUrlOnlyResult,
  resolveExplicitFilePath,
  safeArtifactFileName,
  safePrefixedArtifactFileName,
  startPipelinedSubmits,
  submitSettled,
  throwIfInterrupted,
  throwIfNoneSubmitted,
  throwPartialSubmitFailure,
  urlArtifactSpec,
  validateDeliveryFlags,
  withDeliveryBudget,
} = await import("../src/commands/shared/delivery.ts");

const localize = (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]);
const bilingual = (text: LocalizedText | undefined) =>
  typeof text === "object" ? text : { "en-US": text ?? "", "zh-CN": "" };
let directory = "";

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "bl-delivery-"));
  interruptHandlers.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

test.each([
  { input: { out: "a.mp4", download: "b.mp4" }, match: "--download" },
  { input: { out: "a.mp4", outDir: "dir" }, match: "mutually exclusive" },
  { input: { download: "a.mp4", outDir: "dir" }, match: "mutually exclusive" },
  { input: { async: true, out: "a.mp4" }, match: "--async" },
  { input: { async: true, outDir: "dir" }, match: "--async" },
  { input: { out: "a.mp4", knownItemCount: 2 }, match: "--out-dir" },
  { input: { noDownload: true, async: true }, match: "--no-download" },
  { input: { noDownload: true, out: "a.mp4" }, match: "--no-download" },
  { input: { noDownload: true, outDir: "dir" }, match: "--no-download" },
  { input: { noDownload: true, force: true }, match: "--no-download" },
])("validateDeliveryFlags rejects $input", ({ input, match }) => {
  const message = bilingual(validateDeliveryFlags(input));
  expect(message["en-US"]).toContain(match);
  expect(message["zh-CN"]).toBeTruthy();
  expect(() => assertDeliveryFlags(input, localize)).toThrow(
    expect.objectContaining({ exitCode: ExitCode.USAGE }),
  );
});

test.each([
  {},
  { out: "a.mp4" },
  { out: "a.mp4", download: "a.mp4" },
  { outDir: "dir", knownItemCount: 3 },
  { async: true, knownItemCount: 4 },
  { noDownload: true },
])("validateDeliveryFlags accepts %o", (input) => {
  expect(validateDeliveryFlags(input)).toBeUndefined();
});

test("resolveExplicitFilePath prefers --out over the --download alias", () => {
  expect(resolveExplicitFilePath({ out: "a", download: "b" })).toBe("a");
  expect(resolveExplicitFilePath({ download: "b" })).toBe("b");
  expect(resolveExplicitFilePath({ out: "" })).toBeUndefined();
});

test("allocateDestPaths avoids existing and already allocated names", () => {
  const settings = { outputDir: directory } as Settings;
  mkdirSync(join(directory, "videos"));
  writeFileSync(join(directory, "videos", "clip.mp4"), "existing");
  const paths = allocateDestPaths({
    count: 3,
    settings,
    subDir: "videos",
    nameForIndex: (index) => (index < 2 ? "clip.mp4" : "other.mp4"),
  });
  expect(paths).toEqual([
    join(directory, "videos", "clip_1.mp4"),
    join(directory, "videos", "clip_2.mp4"),
    join(directory, "videos", "other.mp4"),
  ]);

  const custom = join(directory, "custom");
  expect(
    allocateDestPaths({
      count: 1,
      outDir: custom,
      settings,
      subDir: "videos",
      nameForIndex: () => "x.wav",
    }),
  ).toEqual([join(custom, "x.wav")]);
});

test("safeArtifactFileName blocks path escape via task_id-like names", () => {
  expect(safeArtifactFileName("../escaped.mp4")).toBe("escaped.mp4");
  expect(safeArtifactFileName("..\\escaped.mp4")).toBe("escaped.mp4");
  expect(safeArtifactFileName("a/b/c.mp4")).toBe("c.mp4");
  expect(safeArtifactFileName("..")).toBe("artifact");
  expect(safeArtifactFileName("a..b.mp4")).toBe("artifact.mp4");
  expect(safeArtifactFileName(`${"x".repeat(200)}.mp4`).endsWith(".mp4")).toBe(true);
  expect(safeArtifactFileName(`${"x".repeat(200)}.mp4`).length).toBeLessThanOrEqual(180);
  const cjkName = safeArtifactFileName(`${"图".repeat(100)}.png`);
  expect(cjkName.endsWith(".png")).toBe(true);
  expect(Buffer.byteLength(cjkName, "utf8")).toBeLessThanOrEqual(180);
  const settings = { outputDir: directory } as Settings;
  const [path] = allocateDestPaths({
    count: 1,
    settings,
    subDir: "videos",
    nameForIndex: () => "../escaped.mp4",
  });
  expect(path).toBe(join(directory, "videos", "escaped.mp4"));
});

test("safePrefixedArtifactFileName keeps index suffixes on long ASCII and CJK prefixes", () => {
  const ascii = "x".repeat(180);
  const first = safePrefixedArtifactFileName(ascii, "_001.png");
  const second = safePrefixedArtifactFileName(ascii, "_002.png");
  expect(first).not.toBe(second);
  expect(first.endsWith("_001.png")).toBe(true);
  expect(second.endsWith("_002.png")).toBe(true);
  expect(Buffer.byteLength(first, "utf8")).toBeLessThanOrEqual(180);
  expect(Buffer.byteLength(second, "utf8")).toBeLessThanOrEqual(180);
  const cjk = "图".repeat(80);
  const cjkFirst = safePrefixedArtifactFileName(cjk, "_001.png");
  const cjkSecond = safePrefixedArtifactFileName(cjk, "_002.png");
  expect(cjkFirst).not.toBe(cjkSecond);
  expect(cjkFirst.endsWith("_001.png")).toBe(true);
  expect(Buffer.byteLength(cjkFirst, "utf8")).toBeLessThanOrEqual(180);
  expect(safePrefixedArtifactFileName("task", "_1.mp4")).toBe("task_1.mp4");
});

test("preflightDestPaths rejects duplicate batch destinations", () => {
  const dest = join(directory, "same.png");
  expect(() => preflightDestPaths([dest, dest], { force: true, localize })).toThrow(
    /unique|互不相同/,
  );
});

test("remapInterruptedArtifacts rewrites only timeout rows; keeps real failures", () => {
  expect(
    remapInterruptedArtifacts([
      { index: 0, status: "saved", path: "/tmp/a.mp4" },
      {
        index: 1,
        status: "failed",
        stage: "download",
        error: { message: "Delivery timed out.", code: ExitCode.TIMEOUT },
      },
      {
        index: 2,
        status: "failed",
        stage: "generate",
        error: { message: "Original service failure", code: ExitCode.GENERAL },
      },
      {
        index: 3,
        status: "failed",
        stage: "generate",
        error: { message: "No quota", code: ExitCode.QUOTA },
      },
      {
        index: 4,
        status: "failed",
        stage: "publish",
        error: { message: "ENOSPC: no space left on device", code: ExitCode.GENERAL },
      },
    ]),
  ).toEqual([
    { index: 0, status: "saved", path: "/tmp/a.mp4" },
    {
      index: 1,
      status: "interrupted",
      stage: "download",
      error: { message: "Delivery interrupted. / 交付已中断。", code: ExitCode.INTERRUPTED },
    },
    {
      index: 2,
      status: "failed",
      stage: "generate",
      error: { message: "Original service failure", code: ExitCode.GENERAL },
    },
    {
      index: 3,
      status: "failed",
      stage: "generate",
      error: { message: "No quota", code: ExitCode.QUOTA },
    },
    {
      index: 4,
      status: "failed",
      stage: "publish",
      error: { message: "ENOSPC: no space left on device", code: ExitCode.GENERAL },
    },
  ]);
});

test("deliverArtifacts remaps timeout rows to interrupted when Ctrl-C wins", async () => {
  const budget = withDeliveryBudget({ timeoutSec: 60, localize });
  const results: unknown[] = [];
  const output = { result: (data: unknown) => results.push(data) };
  try {
    const [entry] = interruptHandlers;
    // Timeout first (reason stays TIMEOUT); Ctrl-C then flips interrupted without replacing reason.
    budget.abortWithTimeout();
    entry?.handler();
    expect(budget.interrupted).toBe(true);
    expect(budget.signal.reason).toMatchObject({ exitCode: ExitCode.TIMEOUT });
    await expect(
      deliverArtifacts({
        items: [
          {
            index: 0,
            destPath: "",
            priorFailure: {
              stage: "download",
              error: { message: "Delivery timed out.", code: ExitCode.TIMEOUT },
            },
          },
        ],
        output,
        quiet: true,
        budget,
      }),
    ).rejects.toMatchObject({ exitCode: ExitCode.INTERRUPTED });
  } finally {
    budget.release();
  }
  expect(results[0]).toEqual({
    artifacts: [
      expect.objectContaining({
        status: "interrupted",
        error: expect.objectContaining({ code: ExitCode.INTERRUPTED }),
      }),
    ],
  });
});

test("allocateDestPaths reuses a shared reservation set across calls", () => {
  const settings = { outputDir: directory } as Settings;
  const taken = new Set<string>();
  const first = allocateDestPaths({
    count: 1,
    settings,
    subDir: "videos",
    nameForIndex: () => "clip.mp4",
    taken,
  });
  const second = allocateDestPaths({
    count: 1,
    settings,
    subDir: "videos",
    nameForIndex: () => "clip.mp4",
    taken,
  });
  expect(first[0]).toMatch(/clip\.mp4$/);
  expect(second[0]).toMatch(/clip_1\.mp4$/);
  expect(first[0]).not.toBe(second[0]);
});

test("allocateDestPaths keeps an explicit path for exactly one artifact", () => {
  const settings = { outputDir: directory } as Settings;
  const base = { settings, subDir: "speech", nameForIndex: () => "unused" };
  expect(allocateDestPaths({ ...base, count: 1, explicitOut: "out.mp3" })).toEqual(["out.mp3"]);
  expect(allocateDestPaths({ ...base, count: 0, explicitOut: "out.mp3" })).toEqual([]);
  expect(() => allocateDestPaths({ ...base, count: 2, explicitOut: "out.mp3" })).toThrow(
    expect.objectContaining({ exitCode: ExitCode.USAGE }),
  );
});

test("preflightDestPaths refuses an existing file unless forced", () => {
  const existing = join(directory, "existing.mp4");
  writeFileSync(existing, "original");
  expect(() => preflightDestPaths([existing], { localize })).toThrow(
    expect.objectContaining({ exitCode: ExitCode.USAGE, hint: expect.stringContaining("--force") }),
  );
  expect(() => preflightDestPaths([existing], { force: true, localize })).not.toThrow();
  expect(() => preflightDestPaths([join(directory, "new", "a.mp4")], { localize })).not.toThrow();
  expect(readFileSync(existing, "utf8")).toBe("original");
});

test("preflightDestPaths rejects a directory destination even with --force", () => {
  const target = join(directory, "folder");
  mkdirSync(target);
  expect(() => preflightDestPaths([target], { force: true, localize })).toThrow(
    expect.objectContaining({ exitCode: ExitCode.USAGE }),
  );
});

test("priorOutcomeFromError maps abort reasons and plain failures", () => {
  const controller = new AbortController();
  const timeout = new BailianError("Delivery timed out", ExitCode.TIMEOUT);
  controller.abort(timeout);
  const abortError = Object.assign(new Error("aborted"), { name: "AbortError" });
  expect(priorOutcomeFromError(abortError, "poll", controller.signal)).toEqual({
    priorFailure: { stage: "poll", error: { message: "Delivery timed out", code: 5 } },
  });

  const interrupt = new AbortController();
  interrupt.abort(new BailianError("Interrupted", ExitCode.INTERRUPTED));
  expect(priorOutcomeFromError(abortError, "generate", interrupt.signal)).toEqual({
    priorInterrupted: true,
    interruptedStage: "generate",
  });

  expect(priorOutcomeFromError(new BailianError("No quota", ExitCode.QUOTA), "generate")).toEqual({
    priorFailure: { stage: "generate", error: { message: "No quota", code: ExitCode.QUOTA } },
  });
  expect(
    priorOutcomeFromError(
      new BailianError("No quota", ExitCode.QUOTA),
      "generate",
      interrupt.signal,
    ),
  ).toEqual({
    priorFailure: { stage: "generate", error: { message: "No quota", code: ExitCode.QUOTA } },
  });
  expect(
    priorOutcomeFromError(new BailianError("Bad key", ExitCode.AUTH), "poll", interrupt.signal),
  ).toEqual({
    priorFailure: { stage: "poll", error: { message: "Bad key", code: ExitCode.AUTH } },
  });
  expect(priorOutcomeFromError("boom", "poll")).toEqual({
    priorFailure: { stage: "poll", error: { message: "boom", code: ExitCode.GENERAL } },
  });
  const requestTimeout = Object.assign(new Error("The operation was aborted"), {
    name: "AbortError",
  });
  expect(priorOutcomeFromError(requestTimeout, "poll")).toEqual({
    priorFailure: {
      stage: "poll",
      error: { message: "The operation was aborted", code: ExitCode.TIMEOUT },
    },
  });
  const live = new AbortController();
  expect(priorOutcomeFromError(requestTimeout, "generate", live.signal)).toEqual({
    priorFailure: {
      stage: "generate",
      error: { message: "The operation was aborted", code: ExitCode.TIMEOUT },
    },
  });
});

test("priorOutcomeFromError keeps api_code, request_id, and hint", () => {
  const error = new BailianError("image too large", ExitCode.GENERAL, "Inspect with task_id t1.", {
    api: { apiCode: "InvalidParameter", requestId: "req-fail" },
  });
  expect(priorOutcomeFromError(error, "poll")).toEqual({
    priorFailure: {
      stage: "poll",
      error: {
        message: "image too large",
        code: ExitCode.GENERAL,
        api_code: "InvalidParameter",
        request_id: "req-fail",
        hint: "Inspect with task_id t1.",
      },
    },
  });
});

test("multipleArtifactsForSingleOut fails at the publish stage", () => {
  expect(multipleArtifactsForSingleOut(2, localize)).toEqual({
    priorFailure: {
      stage: "publish",
      error: { message: expect.stringContaining("2 outputs"), code: ExitCode.GENERAL },
    },
  });
});

test("startPipelinedSubmits continues a finished submit before a peer submit settles", async () => {
  const output = { info: vi.fn() };
  let releaseSlow: (() => void) | undefined;
  const slow = new Promise<string>((resolve) => {
    releaseSlow = () => resolve("slow");
  });
  const continued: string[] = [];
  const pipeline = startPipelinedSubmits(
    2,
    output,
    async (index) => (index === 0 ? "fast" : slow),
    async (value) => {
      continued.push(value);
      return value;
    },
    (error) => String(error),
  );
  await vi.waitFor(() => expect(continued).toEqual(["fast"]));
  releaseSlow?.();
  await expect(pipeline.outcomes[1]).resolves.toBe("slow");
  await expect(pipeline.submissions).resolves.toEqual([
    { ok: true, value: "fast" },
    { ok: true, value: "slow" },
  ]);
});

test("submitSettled keeps every outcome and throwIfNoneSubmitted rethrows the first error", async () => {
  const output = { info: vi.fn() };
  const original = new BailianError("Original failure", ExitCode.AUTH);
  const mixed = await submitSettled(2, output, async (index) => {
    if (index === 0) throw original;
    return `task-${index}`;
  });
  expect(mixed).toEqual([
    { ok: false, error: original },
    { ok: true, value: "task-1" },
  ]);
  expect(() => throwIfNoneSubmitted(mixed)).not.toThrow();

  const failed = await submitSettled(1, output, async () => {
    throw original;
  });
  expect(() => throwIfNoneSubmitted(failed)).toThrow(original);
});

test("throwPartialSubmitFailure uses exit-code priority instead of the first failure", () => {
  const quota = new BailianError("No quota", ExitCode.QUOTA);
  const auth = new BailianError("Bad key", ExitCode.AUTH);
  expect(() =>
    throwPartialSubmitFailure([
      { ok: true, value: "task-1" },
      { ok: false, error: quota },
      { ok: false, error: auth },
    ]),
  ).toThrow(auth);
  expect(() => throwPartialSubmitFailure([{ ok: true, value: "task-1" }])).not.toThrow();
});

test("throwIfNoneSubmitted prefers interrupt over settle failures when nothing succeeded", () => {
  const quota = new BailianError("No quota", ExitCode.QUOTA);
  const failed = [{ ok: false as const, error: quota }];
  const budget = withDeliveryBudget({ timeoutSec: 30, localize });
  try {
    for (const entry of interruptHandlers) entry.handler();
    expect(budget.interrupted).toBe(true);
    expect(() => throwIfNoneSubmitted(failed, budget)).toThrow(
      expect.objectContaining({ exitCode: ExitCode.INTERRUPTED }),
    );
    // Partial success still continues so deliverArtifacts can report + remap.
    expect(() =>
      throwIfNoneSubmitted(
        [
          { ok: true, value: "task-1" },
          { ok: false, error: quota },
        ],
        budget,
      ),
    ).not.toThrow();
    expect(() => throwIfInterrupted(budget)).toThrow(
      expect.objectContaining({ exitCode: ExitCode.INTERRUPTED }),
    );
  } finally {
    budget.release();
  }
});

test("urlArtifactSpec maps --force to clobber and omits empty metadata", () => {
  expect(urlArtifactSpec({ index: 0, destPath: "a.mp4", url: "https://x/a.mp4" })).toEqual({
    index: 0,
    destPath: "a.mp4",
    clobber: false,
    source: { kind: "url", url: "https://x/a.mp4" },
  });
  expect(
    urlArtifactSpec({
      index: 1,
      destPath: "b.mp4",
      url: "https://x/b.mp4",
      force: true,
      format: "mp4",
      taskId: "task-1",
      recovery: { kind: "url" },
    }),
  ).toMatchObject({ clobber: true, format: "mp4", task_id: "task-1", recovery: { kind: "url" } });
});

test("withDeliveryBudget aborts with TIMEOUT at the deadline", async () => {
  const budget = withDeliveryBudget({ timeoutSec: 0.05, localize });
  try {
    expect(budget.remainingSec()).toBeGreaterThan(0);
    await vi.waitFor(() => expect(budget.signal.aborted).toBe(true), { timeout: 1000 });
    expect(budget.signal.reason).toMatchObject({ exitCode: ExitCode.TIMEOUT });
    expect(budget.interrupted).toBe(false);
    expect(budget.remainingSec()).toBe(0);
  } finally {
    budget.release();
  }
});

test("withDeliveryBudget aborts on the first Ctrl-C and lets runtime exit on the second", () => {
  const budget = withDeliveryBudget({ timeoutSec: 60, localize });
  try {
    expect(interruptHandlers.size).toBe(1);
    const [entry] = interruptHandlers;
    expect(entry?.options).toEqual({ exitOnRepeat: true });
    entry?.handler();
    expect(budget.interrupted).toBe(true);
    expect(budget.signal.reason).toMatchObject({ exitCode: ExitCode.INTERRUPTED });
    expect(budget.interruptError().exitCode).toBe(ExitCode.INTERRUPTED);
  } finally {
    budget.release();
  }
  expect(interruptHandlers.size).toBe(0);
});

test("deliverArtifacts emits legacy fields only when every artifact saved", async () => {
  const budget = withDeliveryBudget({ timeoutSec: 60, localize });
  const results: unknown[] = [];
  const output = { result: (data: unknown) => results.push(data) };
  try {
    await deliverArtifacts({
      items: [
        {
          index: 0,
          destPath: join(directory, "a.bin"),
          source: { kind: "bytes", data: Buffer.from("a") },
        },
      ],
      output,
      quiet: true,
      budget,
      legacy: ([artifact]) => ({ saved: artifact?.path }),
    });
    await expect(
      deliverArtifacts({
        items: [
          {
            index: 0,
            destPath: "",
            priorFailure: { stage: "poll", error: { message: "Task failed", code: 1 } },
          },
        ],
        output,
        quiet: true,
        budget,
        legacy: () => ({ saved: "unused" }),
      }),
    ).rejects.toMatchObject({ exitCode: ExitCode.GENERAL });
  } finally {
    budget.release();
  }
  expect(results[0]).toMatchObject({ saved: expect.any(String), artifacts: [{ status: "saved" }] });
  expect(results[1]).toEqual({
    artifacts: [expect.objectContaining({ status: "failed", stage: "poll" })],
  });
});

test("reportUrlOnlyResult fills default recovery for failed and interrupted items", () => {
  const budget = withDeliveryBudget({ timeoutSec: 60, localize });
  const results: Array<{ artifacts: Array<{ recovery?: { kind?: string } }> }> = [];
  const output = {
    result: (value: { artifacts: Array<{ recovery?: { kind?: string } }> }) => {
      results.push(value);
    },
  };
  try {
    expect(() =>
      reportUrlOnlyResult({
        items: [
          {
            index: 0,
            task_id: "task-fail",
            priorFailure: { stage: "poll", error: { message: "failed", code: ExitCode.GENERAL } },
          },
        ],
        output,
        budget,
      }),
    ).toThrow(expect.objectContaining({ exitCode: ExitCode.GENERAL }));
    expect(() =>
      reportUrlOnlyResult({
        items: [
          {
            index: 0,
            url: "https://cdn.example/still.png",
            priorFailure: {
              stage: "generate",
              error: { message: "no url", code: ExitCode.GENERAL },
            },
          },
        ],
        output,
        budget,
      }),
    ).toThrow(expect.objectContaining({ exitCode: ExitCode.GENERAL }));
    expect(() =>
      reportUrlOnlyResult({
        items: [{ index: 0, task_id: "task-stop", priorInterrupted: true }],
        output,
        budget,
      }),
    ).toThrow(expect.objectContaining({ exitCode: ExitCode.INTERRUPTED }));
    expect(() =>
      reportUrlOnlyResult({
        items: [
          {
            index: 0,
            task_id: "task-explicit",
            recovery: { kind: "none" },
            priorFailure: { stage: "poll", error: { message: "failed", code: ExitCode.GENERAL } },
          },
        ],
        output,
        budget,
      }),
    ).toThrow(expect.objectContaining({ exitCode: ExitCode.GENERAL }));
  } finally {
    budget.release();
  }
  expect(results[0]?.artifacts[0]?.recovery?.kind).toBe("task_get");
  expect(results[1]?.artifacts[0]?.recovery?.kind).toBe("url");
  expect(results[2]?.artifacts[0]?.recovery?.kind).toBe("task_get");
  expect(results[3]?.artifacts[0]?.recovery?.kind).toBe("none");
});

test("reportUrlOnlyResult keeps interrupted stage and route fields", () => {
  const budget = withDeliveryBudget({ timeoutSec: 60, localize });
  const results: Array<{
    artifacts: Array<{
      status?: string;
      stage?: string;
      task_id?: string;
      base_url?: string;
      config?: string;
      recovery?: { kind?: string };
      error?: { code?: number };
    }>;
  }> = [];
  const output = {
    result: (value: (typeof results)[number]) => {
      results.push(value);
    },
  };
  try {
    expect(() =>
      reportUrlOnlyResult({
        items: [
          {
            index: 0,
            task_id: "task-stop",
            base_url: "https://dashscope.example",
            config: "cn-beijing",
            recovery: { kind: "none" },
            priorInterrupted: true,
            interruptedStage: "poll",
          },
        ],
        output,
        budget,
      }),
    ).toThrow(expect.objectContaining({ exitCode: ExitCode.INTERRUPTED }));
  } finally {
    budget.release();
  }
  expect(results[0]?.artifacts[0]).toMatchObject({
    status: "interrupted",
    stage: "poll",
    task_id: "task-stop",
    base_url: "https://dashscope.example",
    config: "cn-beijing",
    recovery: { kind: "none" },
    error: { code: ExitCode.INTERRUPTED },
  });
});

test("reportUrlOnlyResult fills default recovery for saved URL-only items", () => {
  const budget = withDeliveryBudget({ timeoutSec: 60, localize });
  const results: Array<{ artifacts: Array<{ recovery?: { kind?: string } }> }> = [];
  const output = {
    result: (value: { artifacts: Array<{ recovery?: { kind?: string } }> }) => {
      results.push(value);
    },
  };
  try {
    reportUrlOnlyResult({
      items: [{ index: 0, url: "https://cdn.example/ok.png", task_id: "task-ok" }],
      output,
      budget,
    });
    reportUrlOnlyResult({
      items: [{ index: 0, url: "https://cdn.example/direct.png" }],
      output,
      budget,
    });
    reportUrlOnlyResult({
      items: [
        {
          index: 0,
          url: "https://cdn.example/explicit.png",
          task_id: "task-explicit-ok",
          recovery: { kind: "url" },
        },
      ],
      output,
      budget,
    });
  } finally {
    budget.release();
  }
  expect(results[0]?.artifacts[0]?.recovery?.kind).toBe("task_get");
  expect(results[1]?.artifacts[0]?.recovery?.kind).toBe("url");
  expect(results[2]?.artifacts[0]?.recovery?.kind).toBe("url");
});
