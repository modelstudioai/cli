import { basename } from "path";
import { downloadFile, formatBytes } from "bailian-cli-runtime";
import { BailianError, ExitCode, type Client, type LocalizedText } from "bailian-cli-core";
import { parseCommaList } from "../shared/params.ts";
import {
  EVAL_TARGET_CODE_FLAG,
  LEGACY_BASELINE_TYPE,
  PAGE_FLAGS,
  TASK_API,
  asyncPayloadOf,
  evalConsole,
  evalTargetCodeOf,
  isAsyncTaskTerminal,
  isLegacyBaseline,
  pollUntil,
  requireAsyncTaskSuccess,
} from "./shared.ts";

type ConsoleClient = Pick<Client, "console">;

// ── Task types ────────────────────────────────────────────────────────────────
export const TASK_TYPES = {
  custom: "GRADER",
  baseline: "GRADER_BENCHMARK",
  "legacy-baseline": LEGACY_BASELINE_TYPE,
} as const;

export type TaskTypeChoice = keyof typeof TASK_TYPES;
export const TASK_TYPE_CHOICES = Object.keys(TASK_TYPES) as readonly TaskTypeChoice[];

export const TASK_TYPE_FLAG = {
  type: {
    type: "string",
    valueHint: "<type>",
    choices: TASK_TYPE_CHOICES,
    description: {
      "en-US": "Filter by task type; omit to list every type including legacy baselines",
      "zh-CN": "按任务类型筛选；省略时列出全部类型，含旧版基线",
    },
  },
} as const;

// ── Task reads ───────────────────────────────────────────────────────────────
export async function fetchTask(
  client: ConsoleClient,
  workspaceId: string | undefined,
  taskId: number,
): Promise<Record<string, unknown>> {
  const task = await evalConsole(client, TASK_API.get, { reqDTO: { id: taskId } });
  if (!task || typeof task !== "object" || Array.isArray(task)) {
    throw new BailianError(
      `Task ${taskId} was not found. / 未找到任务 ${taskId}。`,
      ExitCode.GENERAL,
    );
  }
  return task as Record<string, unknown>;
}

export interface TaskRef {
  task: Record<string, unknown>;
  evalTargetCode: string;
}

/** Read the task and resolve its evaluation target code (explicit flag wins). */
export async function loadTaskRef(
  client: ConsoleClient,
  workspaceId: string | undefined,
  taskId: number,
  explicitCode?: string,
): Promise<TaskRef> {
  const task = await fetchTask(client, workspaceId, taskId);
  return { task, evalTargetCode: explicitCode ?? evalTargetCodeOf(task) };
}

function inferenceSampleCountOf(task: Record<string, unknown>): number | undefined {
  const config = task.evaluationTaskConfig as Record<string, unknown> | undefined;
  const grader = config?.graderTaskConfig as Record<string, unknown> | undefined;
  const count = grader?.inferenceSampleCount;
  return typeof count === "number" ? count : undefined;
}

/**
 * The console hides the aggregate view when every question was sampled once and the server
 * answers such requests with an opaque parameter error, so refuse locally with the real reason.
 */
export function requireAggregatable(
  task: Record<string, unknown>,
  scope: Pick<BucketScope, "viewType" | "metricK">,
): void {
  if (scope.viewType !== "AGGREGATE") return;
  const sampleCount = inferenceSampleCountOf(task);
  if (sampleCount === undefined) return;
  if (sampleCount <= 1) {
    throw new BailianError(
      "Aggregate view needs a task created with --samples-per-case greater than 1. / 按题聚合视图需要任务以大于 1 的 --samples-per-case 创建。",
      ExitCode.USAGE,
    );
  }
  if (scope.metricK !== undefined && scope.metricK > sampleCount) {
    throw new BailianError(
      `--k must not exceed the task's samples per case (${sampleCount}). / --k 不能超过任务的每题采样次数（${sampleCount}）。`,
      ExitCode.USAGE,
    );
  }
}

export function requireExportable(task: Record<string, unknown>): void {
  if (task.status === "WAITING") {
    throw new BailianError(
      "Export is unavailable while the task is WAITING. / 任务处于 WAITING 状态时不可导出。",
      ExitCode.USAGE,
    );
  }
  if (isLegacyBaseline(task)) {
    throw new BailianError(
      "Legacy baseline tasks do not support export. / 旧版基线任务不支持导出。",
      ExitCode.USAGE,
    );
  }
}

// ── Views and buckets ────────────────────────────────────────────────────────
export const VIEW_FLAG = {
  view: {
    type: "string",
    valueHint: "<view>",
    choices: ["sample", "aggregate"] as const,
    description: {
      "en-US":
        "sample: one row per inference; aggregate: one row per question (pass@k). Defaults to sample",
      "zh-CN": "sample 为逐次采样；aggregate 为按题聚合（pass@k）。默认 sample",
    },
  },
} as const;

export const K_FLAG = {
  k: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "pass@k; aggregate views only (default: 1)",
      "zh-CN": "pass@k 的 k；仅聚合视图可用（默认：1）",
    },
  },
} as const;

export const BUCKET_FLAGS = {
  bucketConfigCode: {
    type: "string",
    valueHint: "<code>",
    description: {
      "en-US": "Bucket config code returned by bucket apply; filters by bucket",
      "zh-CN": "bucket apply 返回的分桶配置编码；按桶筛选",
    },
  },
  bucketCodes: {
    type: "string",
    valueHint: "<code,code>",
    description: {
      "en-US": "Comma-separated bucket codes; OTHER is the system bucket",
      "zh-CN": "逗号分隔的桶编码；OTHER 为系统桶",
    },
  },
} as const;

export const EXPORT_POLL_FLAGS = {
  interval: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US": "Poll interval in seconds (default: 3)",
      "zh-CN": "轮询间隔，单位秒（默认：3）",
    },
  },
  pollTimeout: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US": "Total wait budget in seconds (default: 3600); exit 5 on expiry",
      "zh-CN": "总等待时限，单位秒（默认：3600）；超时退出 5",
    },
  },
} as const;

export const EXPORT_DEFAULTS = { interval: 3, pollTimeout: 3600 } as const;

export interface BucketScope {
  viewType: "SAMPLING" | "AGGREGATE";
  aggregateMetricType?: "PASS_AT_K";
  metricK?: number;
  exportMode: "NORMAL" | "BUCKET";
  bucketConfigCode?: string;
  bucketCodes?: string[];
}

export function validateBucketFlags(flags: {
  view?: string;
  k?: number;
  bucketConfigCode?: string;
  bucketCodes?: string;
}): LocalizedText | undefined {
  if (flags.k !== undefined && (!Number.isInteger(flags.k) || flags.k < 1)) {
    return { "en-US": "--k must be a positive integer.", "zh-CN": "--k 必须为正整数。" };
  }
  if (flags.k !== undefined && flags.view !== "aggregate") {
    return { "en-US": "--k requires --view aggregate.", "zh-CN": "--k 需配合 --view aggregate。" };
  }
  if ((flags.bucketConfigCode === undefined) !== (flags.bucketCodes === undefined)) {
    return {
      "en-US": "--bucket-config-code and --bucket-codes must be passed together.",
      "zh-CN": "--bucket-config-code 与 --bucket-codes 必须同时传入。",
    };
  }
  return undefined;
}

/** Normal mode and bucket mode are mutually exclusive on the server. */
export function buildBucketScope(flags: {
  view?: string;
  k?: number;
  bucketConfigCode?: string;
  bucketCodes?: string;
}): BucketScope {
  const aggregate = flags.view === "aggregate";
  const scope: BucketScope = {
    viewType: aggregate ? "AGGREGATE" : "SAMPLING",
    exportMode: flags.bucketConfigCode !== undefined ? "BUCKET" : "NORMAL",
  };
  if (aggregate) {
    scope.aggregateMetricType = "PASS_AT_K";
    scope.metricK = flags.k ?? 1;
  }
  if (flags.bucketConfigCode !== undefined) {
    scope.bucketConfigCode = flags.bucketConfigCode;
    scope.bucketCodes = parseCommaList(flags.bucketCodes ?? "");
  }
  return scope;
}

// ── Export / save-dataset async download ─────────────────────────────────────
/** Submit an async export and poll the same action with asyncTaskId until Complete. */
export async function waitForDownload(
  client: ConsoleClient,
  first: unknown,
  base: { taskId: number; evalTargetCode: string },
  options: { intervalSeconds: number; pollTimeoutSeconds: number; signal?: AbortSignal },
): Promise<Record<string, unknown>> {
  const started = asyncPayloadOf(first);
  if (started.asyncTaskStatus === "Failed") requireAsyncTaskSuccess(started);
  if (typeof started.asyncTaskId !== "string" || !started.asyncTaskId) {
    throw new BailianError(
      "The service did not start an export task. / 服务端未启动导出任务。",
      ExitCode.GENERAL,
    );
  }
  const query = async () =>
    asyncPayloadOf(
      await client.console(TASK_API.download, {
        reqDTO: { ...base, asyncTaskId: started.asyncTaskId },
      }),
    );
  const result = await pollUntil(query, isAsyncTaskTerminal, {
    ...options,
    initial: started,
    timeoutMessage:
      "Export did not complete within --poll-timeout. / 导出未在 --poll-timeout 内完成。",
  });
  requireAsyncTaskSuccess(result);
  return result;
}

export async function saveDownload(
  downloadUrl: string,
  out: string,
  quiet?: boolean,
): Promise<{ path: string; size: number; sizeText: string }> {
  const { size } = await downloadFile(downloadUrl, out, { quiet });
  return { path: out, size, sizeText: formatBytes(size) };
}

/** Default export file name: <task-id>.<ext>. */
export function defaultExportPath(taskId: number, extension: string): string {
  return `${taskId}.${extension}`;
}

export function exportExtensionOf(format: string): string {
  return format === "jsonl" ? "jsonl" : "xlsx";
}

export function isXlsxPath(path: string): boolean {
  return /\.(xlsx|xls)$/i.test(basename(path));
}

// ── Save-dataset types ────────────────────────────────────────────────────────
export const DATASET_TYPE_CHOICES = ["eval", "eval-chatml", "train"] as const;
export type DatasetTypeChoice = (typeof DATASET_TYPE_CHOICES)[number];

export const DATASET_TYPE_FLAG = {
  datasetType: {
    type: "string",
    valueHint: "<type>",
    choices: DATASET_TYPE_CHOICES,
    description: {
      "en-US":
        "Platform dataset type to create; eval by default. eval-chatml is text-generation only",
      "zh-CN": "回流的数据集类型，默认 eval；eval-chatml 仅文本生成可用",
    },
  },
} as const;

const DATASET_TYPES_BY_SCENARIO: Record<
  string,
  Record<Exclude<DatasetTypeChoice, "eval-chatml">, number>
> = {
  text_generation: { eval: 2, train: 0 },
  visual_understanding: { eval: 18, train: 4 },
  text_to_image: { eval: 22, train: 11 },
  image_to_image: { eval: 23, train: 12 },
  image_to_video_first_frame: { eval: 19, train: 8 },
  image_to_video_first_last_frame: { eval: 20, train: 9 },
};

export function resolveDatasetType(scenario: string, choice: DatasetTypeChoice): number {
  const table = DATASET_TYPES_BY_SCENARIO[scenario] ?? DATASET_TYPES_BY_SCENARIO.text_generation;
  if (choice === "eval-chatml") {
    if (scenario !== "text_generation") {
      throw new BailianError(
        `--dataset-type eval-chatml is only available for text-generation tasks; this task is ${scenario}. / --dataset-type eval-chatml 仅文本生成任务可用；该任务为 ${scenario}。`,
        ExitCode.USAGE,
      );
    }
    return 17;
  }
  return table[choice];
}

export const COMMON_REPORT_FLAGS = {
  ...EVAL_TARGET_CODE_FLAG,
  ...PAGE_FLAGS,
};

export function defaultOutPath(out: string | undefined, taskId: number, format: string): string {
  return out ?? defaultExportPath(taskId, exportExtensionOf(format));
}
