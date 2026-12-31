import {
  BailianError,
  ExitCode,
  taskPath,
  type Client,
  type CommandOutput,
  type DashScopeAsyncResponse,
  type DashScopeTaskResponse,
  type LocalizedText,
  type Settings,
} from "bailian-cli-core";
import { poll } from "bailian-cli-runtime";

export function taskApiCode(output: DashScopeTaskResponse["output"]): string | undefined {
  if (output.Code !== undefined) return String(output.Code);
  if (output.code !== undefined) return String(output.code);
  return undefined;
}

export function taskRequestId(data: DashScopeTaskResponse): string | undefined {
  return data.output.RequestId || data.request_id;
}

/** Mark a business-level task failure as terminal for recovery reporting. */
export function markUnrecoverableTaskFailure(error: BailianError): BailianError {
  terminalTaskFailures.add(error);
  return error;
}

/** Require a submitted async response to carry a non-empty task_id. */
export function requireSubmittedTaskId(
  response: { output?: { task_id?: unknown } } | undefined,
  localize: (text: LocalizedText) => string,
): string {
  const taskId = response?.output?.task_id;
  if (typeof taskId !== "string" || taskId.trim().length === 0) {
    throw new BailianError(
      localize({
        "en-US": "Task submission succeeded but output.task_id is missing.",
        "zh-CN": "任务提交成功但缺少 output.task_id。",
      }),
      ExitCode.GENERAL,
    );
  }
  return taskId.trim();
}

/** Validate a video submission and retain diagnostic context for an uncertain response. */
export function requireSubmittedVideoTaskId(
  response: { output?: { task_id?: unknown }; request_id?: unknown } | null | undefined,
  localize: (text: LocalizedText) => string,
): string {
  try {
    return requireSubmittedTaskId(response ?? undefined, localize);
  } catch (error) {
    if (!(error instanceof BailianError)) throw error;
    const requestId =
      typeof response?.request_id === "string" && response.request_id.length > 0
        ? response.request_id
        : undefined;
    throw new BailianError(
      error.message,
      error.exitCode,
      localize({
        "en-US": `The server may still have created the task. Check before resubmitting.${requestId ? ` request_id: ${requestId}` : ""}`,
        "zh-CN": `服务端可能已经创建任务，请确认后再重新提交。${requestId ? ` request_id: ${requestId}` : ""}`,
      }),
      { cause: error, ...(requestId ? { api: { requestId } } : {}) },
    );
  }
}

/** Submit one async image task and return only a response with a verified task_id. */
export async function submitImageTask(
  client: Client,
  options: {
    path: string;
    body: unknown;
    signal?: AbortSignal;
    localize: (text: LocalizedText) => string;
  },
): Promise<DashScopeAsyncResponse> {
  const response = await client.requestJson<DashScopeAsyncResponse>({
    path: options.path,
    method: "POST",
    body: options.body,
    async: true,
    signal: options.signal,
  });
  requireSubmittedTaskId(response, options.localize);
  return response;
}

export function taskOutputMessage(output: DashScopeTaskResponse["output"]): string | undefined {
  const text = output.Message || output.message;
  if (text === undefined || text === "") return undefined;
  return String(text);
}

const terminalTaskFailures = new WeakSet<BailianError>();

/** True when the error (or its cause chain) is a parsed FAILED/CANCELED/UNKNOWN task. */
export function isTerminalTaskFailure(error: unknown): boolean {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    if (current instanceof BailianError && terminalTaskFailures.has(current)) return true;
    current = current.cause;
  }
  return false;
}

/** Convert a parsed terminal task snapshot into an unrecoverable task failure. */
export function terminalTaskFailure(
  data: DashScopeTaskResponse,
  localize: (text: LocalizedText) => string,
): BailianError | undefined {
  const status = data.output.task_status;
  if (status !== "FAILED" && status !== "CANCELED" && status !== "UNKNOWN") return undefined;
  const message =
    taskOutputMessage(data.output) ??
    localize(
      status === "FAILED"
        ? { "en-US": "Task failed.", "zh-CN": "任务失败。" }
        : {
            "en-US": `Task ended with status ${status}.`,
            "zh-CN": `任务以状态 ${status} 结束。`,
          },
    );
  const error = new BailianError(message, ExitCode.GENERAL, undefined, {
    api: {
      apiCode: taskApiCode(data.output),
      requestId: taskRequestId(data),
    },
  });
  terminalTaskFailures.add(error);
  return error;
}

/**
 * External Ctrl-C / caller abort — not an internal HTTP total-timeout AbortError.
 * Core request timeouts abort with a bare AbortError while the caller's signal stays unset.
 */
function isExternalInterrupt(error: unknown, signal?: AbortSignal): boolean {
  if (error instanceof BailianError && error.exitCode === ExitCode.INTERRUPTED) return true;
  if (!signal?.aborted) return false;
  const reason = signal.reason;
  if (reason instanceof BailianError && reason.exitCode === ExitCode.TIMEOUT) return false;
  if (reason instanceof Error && reason.name === "TimeoutError") return false;
  if (error === reason) return true;
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return true;
  }
  if (error instanceof BailianError && error.cause !== undefined) {
    return isExternalInterrupt(error.cause, signal);
  }
  return false;
}

/**
 * Poll deadline, idle-body TimeoutError, or internal request AbortError (no caller abort).
 */
function isTimeoutLikeError(error: unknown): boolean {
  if (error instanceof BailianError) return error.exitCode === ExitCode.TIMEOUT;
  if (!(error instanceof Error)) return false;
  return error.name === "TimeoutError" || error.name === "AbortError";
}

function joinHints(...parts: Array<string | undefined>): string | undefined {
  const joined = parts
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part))
    .join(" ");
  return joined.length > 0 ? joined : undefined;
}

/**
 * Terminal FAILED/CANCELED/UNKNOWN thrown from load() set api without httpStatus.
 * HTTP failures from the poll GET go through mapApiError and set api.httpStatus.
 */
function isTerminalTaskStatusError(error: BailianError): boolean {
  return (
    error.exitCode === ExitCode.GENERAL &&
    error.api !== undefined &&
    error.api.httpStatus === undefined
  );
}

/** Poll a DashScope async task until SUCCEEDED, FAILED, CANCELED, or UNKNOWN. */
export async function pollDashScopeTask(
  ctx: {
    client: Client;
    output: CommandOutput;
    localize: (text: LocalizedText) => string;
    settings: Pick<Settings, "timeout">;
  },
  taskId: string,
  options: {
    pollInterval: number;
    /** Invoked when status is SUCCEEDED (e.g. qwen-mt-uni Success check). */
    extraCheck?: (data: DashScopeTaskResponse) => void;
    /** Cancels in-flight poll load/sleep when aborted. */
    signal?: AbortSignal;
  },
): Promise<DashScopeTaskResponse> {
  const pollInterruptHint = ctx.localize({
    "en-US": `Task may still be running. Query or re-download with task_id ${taskId}; do not resubmit.`,
    "zh-CN": `任务可能仍在执行。请用 task_id ${taskId} 查询或重新下载，勿重新提交。`,
  });
  const terminalHint = ctx.localize({
    "en-US": `Inspect with task_id ${taskId}.`,
    "zh-CN": `可用 task_id ${taskId} 查询任务。`,
  });

  try {
    return await poll<DashScopeTaskResponse>(ctx.client, {
      output: ctx.output,
      url: ctx.client.url(taskPath(taskId)),
      intervalSec: options.pollInterval,
      timeoutSec: ctx.settings.timeout,
      signal: options.signal,
      load: async (signal) => {
        const data = await ctx.client.requestJson<DashScopeTaskResponse>({
          path: taskPath(taskId),
          signal,
        });
        signal?.throwIfAborted();
        const status = data.output.task_status;
        const terminal = terminalTaskFailure(data, ctx.localize);
        if (terminal) throw terminal;
        if (status === "SUCCEEDED") {
          options.extraCheck?.(data);
        }
        return data;
      },
      isComplete: (data) => (data as DashScopeTaskResponse).output.task_status === "SUCCEEDED",
      isFailed: () => false,
      getStatus: (data) => (data as DashScopeTaskResponse).output.task_status,
    });
  } catch (error) {
    // Keep messages intact for AEM; put task_id only in hint (timeout / interrupt / terminal).
    // Interrupt before timeout: bare AbortError is TIMEOUT unless the caller signal aborted.
    if (isExternalInterrupt(error, options.signal)) {
      const message =
        error instanceof BailianError
          ? error.message
          : ctx.localize({
              "en-US": "Polling interrupted.",
              "zh-CN": "轮询已中断。",
            });
      throw new BailianError(message, ExitCode.INTERRUPTED, pollInterruptHint, { cause: error });
    }
    if (isTimeoutLikeError(error)) {
      throw new BailianError(
        ctx.localize({
          "en-US": "Polling timed out.",
          "zh-CN": "轮询超时。",
        }),
        ExitCode.TIMEOUT,
        joinHints(
          ctx.localize({
            "en-US": `Try increasing --timeout, or query the task with id ${taskId}.`,
            "zh-CN": `可增大 --timeout，或用 task_id ${taskId} 查询任务状态。`,
          }),
          pollInterruptHint,
        ),
        { cause: error },
      );
    }
    if (error instanceof BailianError) {
      if (isTerminalTaskStatusError(error)) {
        throw new BailianError(error.message, error.exitCode, joinHints(error.hint, terminalHint), {
          cause: error.cause ?? error,
          api: error.api,
          rawResponse: error.rawResponse,
        });
      }
      // Other BailianError (incl. preserved interrupt reason): append do-not-resubmit hint.
      throw new BailianError(
        error.message,
        error.exitCode,
        joinHints(error.hint, pollInterruptHint),
        { cause: error.cause ?? error, api: error.api, rawResponse: error.rawResponse },
      );
    }
    const originalMessage = error instanceof Error ? error.message : String(error);
    throw new BailianError(originalMessage, ExitCode.GENERAL, pollInterruptHint, { cause: error });
  }
}
