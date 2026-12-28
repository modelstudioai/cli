import { BailianError, ExitCode, type CustomModelImportJob, type FlagsDef } from "bailian-cli-core";

export const IMPORT_JOB_ID_FLAGS = {
  jobId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Import job ID returned by `cmodel import` (required)",
      "zh-CN": "由 `cmodel import` 返回的导入任务 ID（必填）",
    },
    required: true,
  },
} satisfies FlagsDef;

/** Server-documented terminal statuses (including the `SUCCESSED` spelling). */
export const IMPORT_TERMINAL_STATUSES = new Set(["SUCCESSED", "FAILED"]);

/** The import API uses the public DashScope host, region-aware (not workspace hosts). */
export const IMPORT_ENDPOINT_NOTE = {
  "en-US":
    "The import API uses the public DashScope host with the path /api/v1/custom_models/import in both regions; only the host follows the profile endpoint's region: cn-beijing uses https://dashscope.aliyuncs.com, Singapore uses https://dashscope-intl.aliyuncs.com. It is not deployed on workspace-specific base URLs (https://<workspace>.<region>.maas.aliyuncs.com, HTTP 404), so the profile base URL is used only to pick the host; workspace API keys are accepted and no workspace ID is required.",
  "zh-CN":
    "导入 API 在两个地域都使用公共 DashScope 主机的 /api/v1/custom_models/import 路径，仅主机跟随 Profile 端点的地域：华北2（北京）用 https://dashscope.aliyuncs.com，新加坡用 https://dashscope-intl.aliyuncs.com。此 API 未部署在 Workspace 专属 base URL（https://<workspace>.<region>.maas.aliyuncs.com，返回 HTTP 404）上，Profile 的 base URL 仅用于判定主机；Workspace API Key 可正常调用，无需 workspace ID。",
};

export function buildImportJobOutput(
  job: CustomModelImportJob,
  fallbackJobId: string,
): Record<string, unknown> {
  return {
    job_id: job.job_id ?? fallbackJobId,
    model_name: job.model_name ?? "",
    display_name: job.display_name ?? "",
    source: job.source ?? "",
    storage_info: job.storage_info ?? null,
    status: job.status ?? "",
    gmt_create: job.gmt_create ?? "",
    ...(job.error_code !== undefined ? { error_code: job.error_code } : {}),
  };
}

export function formatImportFailure(
  jobId: string,
  status: string,
  errorCode?: string,
): BailianError {
  const detail = errorCode ? ` Server error_code: ${errorCode}` : "";
  return new BailianError(
    `Import job ${jobId} ended in status ${status}.${detail} / 导入任务 ${jobId} 已以 ${status} 状态结束。${
      errorCode ? ` 服务端错误：${errorCode}` : ""
    }`,
    ExitCode.GENERAL,
  );
}

/**
 * Resolve after `milliseconds`, rejecting early if `signal` aborts (Ctrl-C).
 */
export function sleepWithSignal(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
