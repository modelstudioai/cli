import { BailianError, ExitCode, type Client, type CommandOutput } from "bailian-cli-core";

export interface PollOptions {
  output: Pick<CommandOutput, "progress" | "debug">;
  /** Absolute task URL (Client passes absolute URLs through as-is). */
  url: string;
  /** Optional complete snapshot loader (for paginated task APIs). Receives the poll signal. */
  load?: (signal?: AbortSignal) => Promise<unknown>;
  intervalSec: number;
  timeoutSec: number;
  isComplete: (data: unknown) => boolean;
  isFailed: (data: unknown) => boolean;
  getStatus?: (data: unknown) => string;
  getErrorMessage?: (data: unknown) => string | undefined;
  /** When aborted, stop sleeping / requesting and reject with the abort reason. */
  signal?: AbortSignal;
}

/** Sleep that rejects with the abort reason when signal aborts. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Reject as soon as signal aborts, even if the underlying promise ignores the signal. */
export function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    // The caller typically starts the request before wrapping it; attach a sink.
    promise.catch(() => undefined);
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export async function poll<T>(client: Client, opts: PollOptions): Promise<T> {
  const deadline = Date.now() + opts.timeoutSec * 1000;
  const { output, signal } = opts;
  signal?.throwIfAborted();
  output.progress({ "en-US": "Polling...", "zh-CN": "正在查询任务状态……" });

  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const data = opts.load
      ? ((await abortable(opts.load(signal), signal)) as T)
      : await abortable(client.requestJson<T>({ path: opts.url, signal }), signal);
    signal?.throwIfAborted();

    if (opts.getStatus) {
      const status = opts.getStatus(data);
      output.progress({ "en-US": `Status: ${status}`, "zh-CN": `状态：${status}` });
    }

    if (opts.isComplete(data)) {
      output.progress({ "en-US": "Done.", "zh-CN": "已完成。" });
      return data;
    }

    if (opts.isFailed(data)) {
      output.progress({ "en-US": "Failed.", "zh-CN": "任务失败。" });
      output.debug({ message: { "en-US": "Task response", "zh-CN": "任务响应" }, details: data });
      const errMsg = opts.getErrorMessage?.(data);
      throw new BailianError(
        errMsg ? `Task failed: ${errMsg}` : "Task failed.",
        ExitCode.GENERAL,
        errMsg ? undefined : "Use --verbose to see full API response details.",
      );
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    const sleepMs = Math.min(opts.intervalSec * 1000, remainingMs);
    await abortableSleep(sleepMs, signal);
  }

  signal?.throwIfAborted();
  throw new BailianError(
    "Polling timed out.",
    ExitCode.TIMEOUT,
    "Try increasing --timeout or check task status manually.",
  );
}
