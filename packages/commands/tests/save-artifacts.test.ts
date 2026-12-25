import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { BailianError, ExitCode } from "bailian-cli-core";
import { deliverySummaryError, saveArtifacts } from "../src/commands/shared/save-artifacts.ts";

let directory = "";

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "bl-save-artifacts-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

test("saveArtifacts publishes in input order with settled failures", async () => {
  const first = join(directory, "a.bin");
  const second = join(directory, "b.bin");
  writeFileSync(second, "occupied");

  const result = await saveArtifacts({
    concurrency: 2,
    quiet: true,
    items: [
      {
        index: 0,
        destPath: first,
        source: { kind: "bytes", data: Buffer.from("alpha") },
      },
      {
        index: 1,
        destPath: second,
        source: { kind: "bytes", data: Buffer.from("beta") },
        // no-clobber default should fail this item without undoing the first
      },
    ],
  });

  expect(result.artifacts.map((item) => item.status)).toEqual(["saved", "failed"]);
  expect(result.artifacts[0]?.path).toBe(realpathSync.native(first));
  expect(result.artifacts[1]?.stage).toBe("publish");
  expect(result.artifacts[1]?.error?.code).toBe(ExitCode.GENERAL);
  expect(readFileSync(first, "utf-8")).toBe("alpha");
  expect(readFileSync(second, "utf-8")).toBe("occupied");
  expect(result.hasFailure).toBe(true);
  expect(deliverySummaryError(result)?.exitCode).toBe(ExitCode.GENERAL);
});

test("deliverySummaryError prefers USAGE over TIMEOUT per O2", () => {
  const summary = deliverySummaryError({
    hasFailure: true,
    hasInterrupted: false,
    artifacts: [
      {
        index: 0,
        status: "failed",
        stage: "publish",
        error: { message: "exists", code: ExitCode.USAGE },
      },
      {
        index: 1,
        status: "failed",
        stage: "download",
        error: { message: "timeout", code: ExitCode.TIMEOUT },
      },
    ],
  });
  expect(summary?.exitCode).toBe(ExitCode.USAGE);
});

test("deliverySummaryError preserves NETWORK over GENERAL", () => {
  const summary = deliverySummaryError({
    hasFailure: true,
    hasInterrupted: false,
    artifacts: [
      {
        index: 0,
        status: "failed",
        stage: "download",
        error: { message: "network", code: ExitCode.NETWORK },
      },
      {
        index: 1,
        status: "failed",
        stage: "publish",
        error: { message: "other", code: ExitCode.GENERAL },
      },
    ],
  });
  expect(summary?.exitCode).toBe(ExitCode.NETWORK);
});

test("abort without INTERRUPTED reason is failed not interrupted", async () => {
  const controller = new AbortController();
  controller.abort();

  const result = await saveArtifacts({
    quiet: true,
    signal: controller.signal,
    items: [
      {
        index: 0,
        destPath: join(directory, "a.bin"),
        source: { kind: "bytes", data: Buffer.from("alpha") },
      },
    ],
  });

  expect(result.artifacts[0]?.status).toBe("failed");
  expect(result.hasInterrupted).toBe(false);
  expect(deliverySummaryError(result)?.exitCode).toBe(ExitCode.GENERAL);
});

test("prior poll failures become artifacts without publishing", async () => {
  const result = await saveArtifacts({
    quiet: true,
    items: [
      {
        index: 0,
        destPath: join(directory, "unused.bin"),
        task_id: "task-1",
        priorFailure: {
          stage: "poll",
          error: { message: "Task is not complete (status: FAILED).", code: ExitCode.GENERAL },
          recovery: { kind: "task_get" },
        },
      },
    ],
  });

  expect(result.artifacts).toEqual([
    {
      index: 0,
      status: "failed",
      task_id: "task-1",
      stage: "poll",
      error: { message: "Task is not complete (status: FAILED).", code: ExitCode.GENERAL },
      recovery: { kind: "task_get" },
    },
  ]);
});

test("priorFailure without recovery still gets defaultRecovery from task_id", async () => {
  const result = await saveArtifacts({
    quiet: true,
    items: [
      {
        index: 0,
        destPath: join(directory, "unused.bin"),
        task_id: "task-2",
        priorFailure: {
          stage: "poll",
          error: { message: "failed", code: ExitCode.GENERAL },
        },
      },
    ],
  });

  expect(result.artifacts[0]?.recovery?.kind).toBe("task_get");
});

test("interrupted artifacts include recovery", async () => {
  const controller = new AbortController();
  controller.abort(new BailianError("Interrupted.", ExitCode.INTERRUPTED));

  const result = await saveArtifacts({
    quiet: true,
    signal: controller.signal,
    items: [
      {
        index: 0,
        destPath: join(directory, "a.bin"),
        task_id: "task-3",
        source: { kind: "bytes", data: Buffer.from("alpha") },
      },
    ],
  });

  expect(result.artifacts[0]?.status).toBe("interrupted");
  expect(result.artifacts[0]?.recovery?.kind).toBe("task_get");
});

test("aborted queue items are reported as interrupted", async () => {
  const controller = new AbortController();
  controller.abort(new BailianError("Interrupted.", ExitCode.INTERRUPTED));

  const result = await saveArtifacts({
    quiet: true,
    signal: controller.signal,
    items: [
      {
        index: 0,
        destPath: join(directory, "a.bin"),
        source: { kind: "bytes", data: Buffer.from("alpha") },
      },
      {
        index: 1,
        destPath: join(directory, "b.bin"),
        source: { kind: "bytes", data: Buffer.from("beta") },
      },
    ],
  });

  expect(result.artifacts.every((item) => item.status === "interrupted")).toBe(true);
  expect(result.hasInterrupted).toBe(true);
  expect(deliverySummaryError(result)?.exitCode).toBe(ExitCode.INTERRUPTED);
});

test("native TimeoutError abort maps to TIMEOUT", async () => {
  const controller = new AbortController();
  const timeout = new Error("The operation was aborted due to timeout");
  timeout.name = "TimeoutError";
  controller.abort(timeout);

  const result = await saveArtifacts({
    quiet: true,
    signal: controller.signal,
    items: [
      {
        index: 0,
        destPath: join(directory, "a.bin"),
        source: { kind: "bytes", data: Buffer.from("alpha") },
      },
    ],
  });

  expect(result.artifacts[0]?.status).toBe("failed");
  expect(result.artifacts[0]?.error?.code).toBe(ExitCode.TIMEOUT);
  expect(deliverySummaryError(result)?.exitCode).toBe(ExitCode.TIMEOUT);
});

test("stream source publishes without buffering", async () => {
  const destPath = join(directory, "stream.bin");
  const result = await saveArtifacts({
    quiet: true,
    items: [
      {
        index: 0,
        destPath,
        source: { kind: "stream", stream: Readable.from([Buffer.from("streamed")]) },
      },
    ],
  });

  expect(result.artifacts[0]?.status).toBe("saved");
  expect(readFileSync(destPath, "utf-8")).toBe("streamed");
});

test("abort racing a disk error keeps the original publish failure", async () => {
  const controller = new AbortController();
  const diskError = Object.assign(new Error("ENOSPC: no space left on device"), {
    code: "ENOSPC",
  });
  const result = await saveArtifacts({
    quiet: true,
    signal: controller.signal,
    items: [
      {
        index: 0,
        destPath: join(directory, "a.bin"),
        source: {
          kind: "stream",
          stream: new Readable({
            read() {
              controller.abort(new BailianError("Interrupted.", ExitCode.INTERRUPTED));
              this.destroy(diskError);
            },
          }),
        },
      },
    ],
  });

  expect(result.artifacts[0]?.status).toBe("failed");
  expect(result.artifacts[0]?.stage).toBe("publish");
  expect(result.artifacts[0]?.error?.message).toMatch(/ENOSPC/);
  expect(result.hasInterrupted).toBe(false);
});

test("explicit recovery overrides task_id inference", async () => {
  writeFileSync(join(directory, "occupied.bin"), "x");
  const result = await saveArtifacts({
    quiet: true,
    items: [
      {
        index: 0,
        destPath: join(directory, "occupied.bin"),
        task_id: "task-should-not-infer",
        source: { kind: "bytes", data: Buffer.from("nope") },
        recovery: { kind: "none" },
      },
    ],
  });

  expect(result.artifacts[0]?.status).toBe("failed");
  expect(result.artifacts[0]?.recovery).toEqual({ kind: "none" });
});
