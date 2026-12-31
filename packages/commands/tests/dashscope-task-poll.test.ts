import { expect, test, vi } from "vite-plus/test";
import { BailianError, ExitCode, type LocalizedText } from "bailian-cli-core";
import { pollDashScopeTask } from "../src/commands/shared/dashscope-task.ts";

function localize(text: LocalizedText): string {
  return typeof text === "string" ? text : text["en-US"];
}

test("pollDashScopeTask maps internal AbortError (request timeout) to TIMEOUT", async () => {
  const abortError = new Error("The operation was aborted");
  abortError.name = "AbortError";
  const requestJson = vi.fn().mockRejectedValue(abortError);
  const client = {
    url: (path: string) => `https://example.invalid${path}`,
    requestJson,
  };
  const output = {
    progress: vi.fn(),
    debug: vi.fn(),
  };

  await expect(
    pollDashScopeTask(
      {
        client: client as never,
        output: output as never,
        localize,
        settings: { timeout: 60 },
      },
      "task-timeout",
      { pollInterval: 1 },
    ),
  ).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(BailianError);
    expect((error as BailianError).exitCode).toBe(ExitCode.TIMEOUT);
    expect((error as BailianError).message).toMatch(/timed out/i);
    return true;
  });
});

test("pollDashScopeTask maps caller abort to INTERRUPTED", async () => {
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
  const client = {
    url: (path: string) => `https://example.invalid${path}`,
    requestJson,
  };
  const output = {
    progress: vi.fn(),
    debug: vi.fn(),
  };

  const pending = pollDashScopeTask(
    {
      client: client as never,
      output: output as never,
      localize,
      settings: { timeout: 60 },
    },
    "task-interrupt",
    { pollInterval: 1, signal: controller.signal },
  );

  await vi.waitFor(() => expect(requestJson).toHaveBeenCalled());
  controller.abort(new BailianError("Interrupted.", ExitCode.INTERRUPTED));

  await expect(pending).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(BailianError);
    expect((error as BailianError).exitCode).toBe(ExitCode.INTERRUPTED);
    return true;
  });
});

test("pollDashScopeTask maps bare AbortError to INTERRUPTED only when caller signal aborted", async () => {
  const controller = new AbortController();
  const abortError = new Error("The operation was aborted");
  abortError.name = "AbortError";
  const requestJson = vi.fn().mockImplementation(({ signal }: { signal?: AbortSignal }) => {
    return new Promise((_resolve, reject) => {
      signal?.addEventListener(
        "abort",
        () => {
          reject(abortError);
        },
        { once: true },
      );
    });
  });
  const client = {
    url: (path: string) => `https://example.invalid${path}`,
    requestJson,
  };
  const output = {
    progress: vi.fn(),
    debug: vi.fn(),
  };

  const pending = pollDashScopeTask(
    {
      client: client as never,
      output: output as never,
      localize,
      settings: { timeout: 60 },
    },
    "task-abort-signal",
    { pollInterval: 1, signal: controller.signal },
  );

  await vi.waitFor(() => expect(requestJson).toHaveBeenCalled());
  controller.abort();

  await expect(pending).rejects.toSatisfy((error: unknown) => {
    expect(error).toBeInstanceOf(BailianError);
    expect((error as BailianError).exitCode).toBe(ExitCode.INTERRUPTED);
    return true;
  });
});
