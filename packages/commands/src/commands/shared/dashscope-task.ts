import {
  BailianError,
  ExitCode,
  taskPath,
  type Client,
  type CommandOutput,
  type DashScopeTaskResponse,
  type LocalizedText,
  type Settings,
} from "bailian-cli-core";
import { downloadFile, poll } from "bailian-cli-runtime";

function taskApiCode(output: DashScopeTaskResponse["output"]): string | undefined {
  if (output.Code !== undefined) return String(output.Code);
  return output.code;
}

function taskRequestId(data: DashScopeTaskResponse): string | undefined {
  return data.output.RequestId || data.request_id;
}

function taskFailureMessage(output: DashScopeTaskResponse["output"]): string {
  return String(output.Message || output.message || output.code || "Task failed.");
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
  return true;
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
        if (status === "FAILED") {
          throw new BailianError(taskFailureMessage(data.output), ExitCode.GENERAL, undefined, {
            api: {
              apiCode: taskApiCode(data.output),
              requestId: taskRequestId(data),
            },
          });
        }
        if (status === "CANCELED" || status === "UNKNOWN") {
          throw new BailianError(
            ctx.localize({
              "en-US": `Task ended with status ${status}.`,
              "zh-CN": `任务以状态 ${status} 结束。`,
            }),
            ExitCode.GENERAL,
            undefined,
            {
              api: {
                apiCode: taskApiCode(data.output),
                requestId: taskRequestId(data),
              },
            },
          );
        }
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

function taskDownloadFailure(
  ctx: { localize: (text: LocalizedText) => string },
  taskId: string,
  error: unknown,
): never {
  const originalMessage = error instanceof Error ? error.message : String(error);
  const exitCode = error instanceof BailianError ? error.exitCode : ExitCode.GENERAL;
  throw new BailianError(
    `${originalMessage} task_id=${taskId}`,
    exitCode,
    ctx.localize({
      "en-US": `Task already succeeded. Query or re-download with task_id ${taskId}; do not resubmit.`,
      "zh-CN": `任务已成功。请用 task_id ${taskId} 查询或重新下载，勿重新提交。`,
    }),
    { cause: error },
  );
}

/**
 * Legacy download: default overwrite (clobber). Kept for unmigrated callers
 * (image/omni translate) until they move to deliverArtifacts.
 */
export async function downloadDashScopeTaskResult(
  ctx: {
    localize: (text: LocalizedText) => string;
    settings: Pick<Settings, "quiet" | "output">;
  },
  taskId: string,
  url: string,
  destPath: string,
): Promise<{ size: number }> {
  try {
    return await downloadFile(url, destPath, {
      quiet: ctx.settings.quiet || ctx.settings.output === "json",
    });
  } catch (error) {
    taskDownloadFailure(ctx, taskId, error);
  }
}
