import { expect, test, vi } from "vite-plus/test";
import { BailianError, ExitCode } from "bailian-cli-core";
import { abortable, poll } from "../src/utils/polling.ts";

test("already-aborted abortable handles a later rejection of the original promise", async () => {
  const controller = new AbortController();
  controller.abort(new BailianError("Interrupted.", ExitCode.INTERRUPTED));
  let rejectOriginal: ((error: Error) => void) | undefined;
  const original = new Promise<never>((_resolve, reject) => {
    rejectOriginal = reject;
  });
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    await expect(abortable(original, controller.signal)).rejects.toMatchObject({
      exitCode: ExitCode.INTERRUPTED,
    });
    rejectOriginal?.(new Error("late failure"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("poll rejects promptly when aborted during sleep", async () => {
  const controller = new AbortController();
  const requestJson = vi.fn().mockResolvedValue({
    output: { task_status: "RUNNING" },
  });
  const client = { requestJson } as never;
  const output = {
    progress: vi.fn(),
    debug: vi.fn(),
  };

  const pending = poll(client, {
    output,
    url: "https://example.invalid/tasks/1",
    intervalSec: 30,
    timeoutSec: 60,
    signal: controller.signal,
    isComplete: (data) =>
      (data as { output: { task_status: string } }).output.task_status === "SUCCEEDED",
    isFailed: (data) =>
      (data as { output: { task_status: string } }).output.task_status === "FAILED",
    getStatus: (data) => (data as { output: { task_status: string } }).output.task_status,
  });

  await vi.waitFor(() => expect(requestJson).toHaveBeenCalled());
  controller.abort(new BailianError("Interrupted.", ExitCode.INTERRUPTED));

  await expect(pending).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(BailianError);
    expect((error as BailianError).exitCode).toBe(ExitCode.INTERRUPTED);
    return true;
  });
});

test("poll rejects when custom load succeeds after abort", async () => {
  const controller = new AbortController();
  let finishLoad: ((value: unknown) => void) | undefined;
  const load = vi.fn().mockImplementation(() => {
    return new Promise((resolve) => {
      finishLoad = resolve;
    });
  });
  const client = { requestJson: vi.fn() } as never;
  const output = {
    progress: vi.fn(),
    debug: vi.fn(),
  };

  const pending = poll(client, {
    output,
    url: "https://example.invalid/tasks/1",
    intervalSec: 30,
    timeoutSec: 60,
    signal: controller.signal,
    load,
    isComplete: (data) =>
      (data as { output: { task_status: string } }).output.task_status === "SUCCEEDED",
    isFailed: () => false,
  });

  await vi.waitFor(() => expect(load).toHaveBeenCalled());
  controller.abort(new BailianError("Interrupted.", ExitCode.INTERRUPTED));
  finishLoad?.({ output: { task_status: "SUCCEEDED" } });

  await expect(pending).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(BailianError);
    expect((error as BailianError).exitCode).toBe(ExitCode.INTERRUPTED);
    return true;
  });
});

test("poll rejects promptly when load ignores abort signal", async () => {
  const controller = new AbortController();
  const load = vi.fn().mockImplementation(() => new Promise(() => {}));
  const client = { requestJson: vi.fn() } as never;
  const output = {
    progress: vi.fn(),
    debug: vi.fn(),
  };

  const pending = poll(client, {
    output,
    url: "https://example.invalid/tasks/1",
    intervalSec: 30,
    timeoutSec: 60,
    signal: controller.signal,
    load,
    isComplete: () => false,
    isFailed: () => false,
  });

  await vi.waitFor(() => expect(load).toHaveBeenCalled());
  controller.abort(new BailianError("Interrupted.", ExitCode.INTERRUPTED));

  await expect(pending).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(BailianError);
    expect((error as BailianError).exitCode).toBe(ExitCode.INTERRUPTED);
    return true;
  });
});

test("poll rejects when aborted during an in-flight request", async () => {
  const controller = new AbortController();
  const requestJson = vi.fn().mockImplementation(({ signal }: { signal?: AbortSignal }) => {
    return new Promise((_resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  const client = { requestJson } as never;
  const output = {
    progress: vi.fn(),
    debug: vi.fn(),
  };

  const pending = poll(client, {
    output,
    url: "https://example.invalid/tasks/1",
    intervalSec: 30,
    timeoutSec: 60,
    signal: controller.signal,
    isComplete: () => false,
    isFailed: () => false,
  });

  await vi.waitFor(() => expect(requestJson).toHaveBeenCalled());
  controller.abort(new BailianError("Interrupted.", ExitCode.INTERRUPTED));

  await expect(pending).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(BailianError);
    expect((error as BailianError).exitCode).toBe(ExitCode.INTERRUPTED);
    return true;
  });
});
