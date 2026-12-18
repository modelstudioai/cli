import { chmod, link, lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { BailianError, ExitCode, formatCommand, type CommandContext } from "bailian-cli-core";
import { downloadFile, normalizeError } from "bailian-cli-runtime";
import { callModelStudioOpenApi, resolveModelStudioTarget } from "../shared/modelstudio-openapi.ts";
import { billingActionPath } from "./query.ts";

export const DETAIL_SCENE = "billing_detail_export";
export type Target = ReturnType<typeof resolveModelStudioTarget>;
type Context = Pick<CommandContext, "client" | "identity" | "localize" | "settings">;
const POLL_INTERVAL = 3000;
const WAIT_MS = 120000;

export interface BillingTask {
  taskId: string;
  status: "PENDING" | "RUNNING" | "SUCCESS" | "FAILED" | "CANCELLED";
  scene?: string;
  taskType?: string;
  fileName?: string;
  fileSize?: number;
  fileType?: string;
  createdTime?: string;
  finishedTime?: string;
  rowCount?: number;
  errorCode?: string;
  errorMessage?: string;
  downloadUrl?: string;
}

// A signed URL can be embedded in a failed task or in a top-level OpenAPI error.
function cleanMessage(value: string, downloadUrl?: string) {
  const text = downloadUrl ? value.replaceAll(downloadUrl, "[REDACTED]") : value;
  return text.replace(/https?:\/\/[^\s"'<>?]+\?[^\s"'<>]+/gi, "[REDACTED]");
}

export function checkTask(ctx: Context, task: BillingTask, expectedId?: string) {
  if (
    typeof task?.taskId !== "string" ||
    !task.taskId.trim() ||
    (expectedId !== undefined && task.taskId !== expectedId) ||
    (task.scene != null && task.scene !== DETAIL_SCENE) ||
    (task.taskType != null && task.taskType !== "EXPORT") ||
    !["PENDING", "RUNNING", "SUCCESS", "FAILED", "CANCELLED"].includes(task.status)
  ) {
    throw new BailianError(
      ctx.localize({
        "en-US":
          "Missing or invalid billing export task. Check the export list before submitting again.",
        "zh-CN": "账单导出任务缺失或无效，请先查看导出记录再重新提交。",
      }),
      ExitCode.GENERAL,
    );
  }
  return {
    ...task,
    errorCode: task.errorCode && cleanMessage(task.errorCode, task.downloadUrl),
    errorMessage: task.errorMessage && cleanMessage(task.errorMessage, task.downloadUrl),
  };
}

// Return only durable fields. The temporary signed URL must stay inside the download step.
export function taskInfo(task: BillingTask) {
  const {
    taskId,
    status,
    scene,
    taskType,
    fileName,
    fileType,
    fileSize,
    rowCount,
    createdTime,
    finishedTime,
    errorCode,
    errorMessage,
  } = task;
  return {
    taskId,
    status,
    scene,
    taskType,
    fileName,
    fileType,
    fileSize,
    rowCount,
    createdTime,
    finishedTime,
    errorCode,
    errorMessage,
  };
}

export async function exportRequest<Result>(
  ctx: Context,
  target: Target,
  action: "GetBillingTask" | "ListBillingTasks",
  body: Record<string, unknown>,
  signal?: AbortSignal,
) {
  try {
    return await callModelStudioOpenApi<Result>({
      client: ctx.client,
      target,
      action,
      path: billingActionPath(action),
      method: "GET",
      body,
      signal,
    });
  } catch (error) {
    if (!(error instanceof BailianError)) throw error;
    const message = cleanMessage(error.message);
    const hint = error.hint && cleanMessage(error.hint);
    if (message === error.message && hint === error.hint) throw error;
    throw new BailianError(message, error.exitCode, hint, { api: error.api });
  }
}

export async function checkDestination(ctx: Context, file: string) {
  try {
    await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw new BailianError(
    ctx.localize({ "en-US": `File already exists: ${file}`, "zh-CN": `文件已存在：${file}` }),
    ExitCode.USAGE,
  );
}

function defaultPath(task: BillingTask) {
  const suffix = task.fileName?.match(/\.(xlsx|csv|zip)$/i)?.[1] ?? task.fileType ?? "xlsx";
  const extension = ["xlsx", "csv", "zip"].includes(suffix.toLowerCase())
    ? suffix.toLowerCase()
    : "xlsx";
  return resolve("billing-" + task.taskId.replace(/[^\w-]/g, "_") + "." + extension);
}

async function save(ctx: Context, task: BillingTask, file: string, hint: string) {
  const url = task.downloadUrl;
  if (typeof url !== "string" || !URL.canParse(url) || new URL(url).protocol !== "https:") {
    throw new BailianError(
      ctx.localize({
        "en-US": "The export has no valid HTTPS download URL.",
        "zh-CN": "账单任务未返回有效的 HTTPS 下载链接。",
      }),
      ExitCode.GENERAL,
      hint,
    );
  }
  // Stage privately on the destination filesystem. Publish only a complete file, without overwriting a race winner.
  const directory = dirname(file);
  await mkdir(directory, { recursive: true });
  const folder = await mkdtemp(join(directory, ".billing-"));
  const stage = join(folder, "data");
  try {
    const { size } = await downloadFile(url, stage, {
      quiet: true,
      requireComplete: true,
      signal: AbortSignal.timeout(ctx.settings.timeout * 1000),
    });
    if (size === 0 || (task.fileSize != null && size !== Number(task.fileSize))) {
      throw new BailianError(
        ctx.localize({
          "en-US": "The downloaded bill size does not match the export.",
          "zh-CN": "账单下载文件为空或与任务返回的大小不一致。",
        }),
        ExitCode.GENERAL,
        hint,
      );
    }
    await chmod(stage, 0o600);
    await link(stage, file);
    return size;
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
}

export function resumeHint(ctx: Context, target: Target, taskId: string) {
  const profile = ctx.settings.recoveryConfigName;
  const id = /^[a-zA-Z0-9._-]+$/.test(taskId) ? taskId : "<id>";
  const command =
    formatCommand(ctx.identity, "billing export get") +
    " --task-id " +
    id +
    " --region-id " +
    target.regionId +
    (profile ? " --config " + profile : "");
  return ctx.localize({
    "en-US": `Resume with ${command} --output-file <path>.`,
    "zh-CN": `使用 ${command} --output-file <路径> 继续下载。`,
  });
}

export async function finishTask(
  ctx: Context,
  target: Target,
  initial: BillingTask,
  locale: string,
  download: boolean,
  outputFile?: string,
) {
  const { taskId } = initial;
  const hint = resumeHint(ctx, target, taskId);
  const deadline = Date.now() + WAIT_MS;
  const timeoutError = () =>
    new BailianError(
      ctx.localize({
        "en-US": "Timed out waiting for the billing export. The task may still be running.",
        "zh-CN": "等待账单导出超时，任务可能仍在执行。",
      }),
      ExitCode.TIMEOUT,
      hint,
    );
  let task = initial;
  while (download && (task.status === "PENDING" || task.status === "RUNNING")) {
    if (Date.now() + POLL_INTERVAL >= deadline) throw timeoutError();
    await new Promise((resolveWait) => setTimeout(resolveWait, POLL_INTERVAL));
    // A request without taskId creates another export. Never retry creation while waiting.
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw timeoutError();
    // The credential provider may still be waiting on a refresh lock before fetch sees the signal.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    const signal = controller.signal;
    const expired = new Promise<never>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(timeoutError()), { once: true });
    });
    try {
      const next = await Promise.race([
        exportRequest<BillingTask>(
          ctx,
          target,
          "GetBillingTask",
          { locale, regionId: target.regionId, taskId },
          signal,
        ),
        expired,
      ]);
      task = checkTask(ctx, next, taskId);
    } catch (error) {
      if (signal.aborted || Date.now() >= deadline) throw timeoutError();
      const failure = normalizeError(
        error,
        formatCommand(ctx.identity),
        ctx.localize,
        ctx.settings.recoveryConfigName,
      );
      throw new BailianError(
        failure.message,
        failure.exitCode,
        [failure.hint, hint].filter(Boolean).join("\n"),
        { api: failure.api, cause: failure.cause },
      );
    } finally {
      clearTimeout(timer);
    }
    if (Date.now() >= deadline) throw timeoutError();
  }
  if (task.status === "FAILED" || task.status === "CANCELLED") {
    throw new BailianError(
      task.errorMessage || task.errorCode || task.status,
      ExitCode.GENERAL,
      ctx.localize({ "en-US": `Task ID: ${taskId}`, "zh-CN": `任务 ID：${taskId}` }),
    );
  }
  if (!download) return taskInfo(task);
  const file = outputFile ?? defaultPath(task);
  try {
    const size = await save(ctx, task, file, hint);
    return { ...taskInfo(task), fileSize: size, outputFile: file };
  } catch (error) {
    if (error instanceof BailianError) throw new BailianError(error.message, error.exitCode, hint);
    const failure = normalizeError(
      error,
      formatCommand(ctx.identity),
      ctx.localize,
      ctx.settings.recoveryConfigName,
    );
    // Don't include URL-bearing transport details in JSON errors.
    if (failure.exitCode === ExitCode.TIMEOUT || failure.exitCode === ExitCode.NETWORK) {
      throw new BailianError(
        ctx.localize(
          failure.exitCode === ExitCode.TIMEOUT
            ? { "en-US": "Billing download timed out.", "zh-CN": "账单文件下载超时。" }
            : {
                "en-US": "Network error downloading the bill.",
                "zh-CN": "下载账单文件时发生网络错误。",
              },
        ),
        failure.exitCode,
        hint,
      );
    }
    const code = (error as NodeJS.ErrnoException).code;
    throw new BailianError(
      ctx.localize({
        "en-US": `Could not save the bill to ${file}.`,
        "zh-CN": `无法将账单保存到 ${file}。`,
      }) + (code ? " (" + code + ")" : ""),
      ExitCode.GENERAL,
      hint,
    );
  }
}
