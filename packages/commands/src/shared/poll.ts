import { BailianError, ExitCode } from "bailian-cli-core";

function sleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function raceWithAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    operation.catch(() => undefined);
    throw signal.reason;
  }
  let onAbort: () => void = () => undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([operation, interrupted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export interface PollOptions<T> {
  intervalSeconds: number;
  pollTimeoutSeconds: number;
  signal?: AbortSignal;
  timeoutMessage: string;
  /** A value already in hand; it is checked before the first query and no request is made if terminal. */
  initial?: T;
}

/** Re-query until the value is terminal or the total budget runs out (exit 5). */
export async function pollUntil<T>(
  query: () => Promise<T>,
  isTerminal: (value: T) => boolean,
  options: PollOptions<T>,
): Promise<T> {
  const controller = new AbortController();
  const onAbort = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (options.signal?.aborted) onAbort();
  const deadline = Date.now() + options.pollTimeoutSeconds * 1000;
  const timeout = () => new BailianError(options.timeoutMessage, ExitCode.TIMEOUT);
  const timer = setTimeout(() => controller.abort(timeout()), options.pollTimeoutSeconds * 1000);
  const checkActive = () => {
    controller.signal.throwIfAborted();
    if (Date.now() >= deadline) throw timeout();
  };
  try {
    let value = options.initial;
    for (;;) {
      checkActive();
      if (value === undefined) {
        value = await raceWithAbort(query(), controller.signal);
        checkActive();
      }
      if (isTerminal(value)) {
        checkActive();
        return value;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw timeout();
      await sleep(Math.min(options.intervalSeconds * 1000, remaining), controller.signal);
      checkActive();
      value = undefined;
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/** Run with SIGINT wired to an AbortSignal; resolves undefined when interrupted. */
export async function withInterrupt<T>(
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  const controller = new AbortController();
  const onInterrupt = () => controller.abort(new Error("Interrupted. / 已中断。"));
  process.once("SIGINT", onInterrupt);
  try {
    return await run(controller.signal);
  } catch (error) {
    // The CLI runtime owns SIGINT's exit status (130); do not emit success on interruption.
    if (!controller.signal.aborted) throw error;
    return undefined;
  } finally {
    process.removeListener("SIGINT", onInterrupt);
  }
}
