import { extname } from "path";
import yaml from "yaml";
import {
  BailianError,
  ExitCode,
  defineCommand,
  readTextFromPathOrStdin,
  unwrapConsoleResponse,
  type Client,
  type Command,
  type CommandContext,
  type FlagsDef,
  type LocalizedText,
  type Settings,
} from "bailian-cli-core";
import { consoleReadTargetPreview } from "../shared/console-read.ts";
import { parseCommaList } from "../shared/params.ts";
import { resolveConsoleWorkspaceAgent } from "../shared/workspace.ts";

// ── Console APIs ─────────────────────────────────────────────────────────────
const EVAL_PREFIX = "zeldaEasy.broadscope-eval.";
const PLATFORM_PREFIX = "zeldaEasy.broadscope-platform.";

/** Dimension APIs; every request carries a top-level WorkspaceId. */
export const GRADER_API = {
  listGroups: `${EVAL_PREFIX}modelGraderService.listGraderGroups`,
  paging: `${EVAL_PREFIX}modelGraderService.paging`,
  createGroup: `${EVAL_PREFIX}modelGraderService.createGraderGroup`,
  updateGroup: `${EVAL_PREFIX}modelGraderService.updateGraderGroup`,
  deleteGroup: `${EVAL_PREFIX}modelGraderService.deleteGraderGroup`,
  listVersions: `${EVAL_PREFIX}modelGraderService.listGraders`,
  updateVersion: `${EVAL_PREFIX}modelGraderService.updateGrader`,
  publish: `${EVAL_PREFIX}modelGraderService.publishGrader`,
  get: `${EVAL_PREFIX}modelGraderService.get`,
  listModels: `${EVAL_PREFIX}modelGraderService.listGraderModels`,
  listTemplates: `${EVAL_PREFIX}modelGraderService.listGraderTemplates`,
  optimizePrompt: `${EVAL_PREFIX}modelGraderService.optimizeGraderPrompt`,
  execute: `${EVAL_PREFIX}modelGraderService.executeGrader`,
} as const;

export const TASK_API = {
  list: `${EVAL_PREFIX}modelEvalService.list`,
  get: `${EVAL_PREFIX}modelEvalService.get`,
  create: `${EVAL_PREFIX}modelEvalService.create`,
  updateName: `${EVAL_PREFIX}modelEvalService.updateName`,
  abort: `${EVAL_PREFIX}modelEvalService.abort`,
  delete: `${EVAL_PREFIX}modelEvalService.delete`,
  addGrader: `${EVAL_PREFIX}modelEvalService.addGrader`,
  removeGrader: `${EVAL_PREFIX}modelEvalService.removeGrader`,
  statistic: `${EVAL_PREFIX}modelEvalService.getEvalStatistic`,
  report: `${EVAL_PREFIX}modelEvalService.getEvalReport`,
  aggregateReport: `${EVAL_PREFIX}modelEvalService.getAggregateEvalReport`,
  reportItem: `${EVAL_PREFIX}modelEvalService.getEvalReportItem`,
  aggregateReportItem: `${EVAL_PREFIX}modelEvalService.getAggregateEvalReportItem`,
  submitManualResult: `${EVAL_PREFIX}modelEvalService.submitManualGraderResult`,
  applyBucket: `${EVAL_PREFIX}modelEvalService.applyEvalBucket`,
  bucketConfig: `${EVAL_PREFIX}modelEvalService.getEvalBucketConfig`,
  clearBucket: `${EVAL_PREFIX}modelEvalService.clearEvalBucket`,
  download: `${EVAL_PREFIX}modelEvalService.download`,
} as const;

export const RANKING_API = {
  list: `${EVAL_PREFIX}leaderboardService.list`,
  detail: `${EVAL_PREFIX}leaderboardService.detail`,
  save: `${EVAL_PREFIX}leaderboardService.saveOrUpdate`,
  delete: `${EVAL_PREFIX}leaderboardService.delete`,
  bind: `${EVAL_PREFIX}leaderboardService.bind`,
  unbind: `${EVAL_PREFIX}leaderboardService.unbind`,
} as const;

export const BENCHMARK_LIST_API = `${EVAL_PREFIX}benchmarkService.listBenchmarks`;
export const PREDICT_CONFIG_API = `${EVAL_PREFIX}modelPredictRpcService.getMultiModelPredictConfig`;
export const FOUNDATION_MODELS_API = `${PLATFORM_PREFIX}modelCenter.listFoundationModels`;
export const DEPLOYED_MODELS_API = `${PLATFORM_PREFIX}modelInstance.listDeployedModel.m_efm`;
export const OSS_POLICY_API = "zeldaEasy.bmp.ossRpcService.getOssPostPolicy";

// ── Scenario mapping (CLI --scenario ↔ evalScenario ↔ datasetGroupType) ──────
export const EVAL_SCENARIOS = {
  "text-generation": {
    evalScenario: "text_generation",
    datasetGroupTypes: [2, 17],
    evalTaskType: "TG",
    defaultConcurrency: 8,
    multimodal: false,
  },
  "vision-understanding": {
    evalScenario: "visual_understanding",
    datasetGroupTypes: [18],
    evalTaskType: "IU",
    defaultConcurrency: 8,
    multimodal: true,
  },
  "text-to-image": {
    evalScenario: "text_to_image",
    datasetGroupTypes: [22],
    evalTaskType: "IG",
    defaultConcurrency: 3,
    multimodal: true,
  },
  "image-to-image": {
    evalScenario: "image_to_image",
    datasetGroupTypes: [23],
    evalTaskType: "IG",
    defaultConcurrency: 3,
    multimodal: true,
  },
  "image-to-video-first-frame": {
    evalScenario: "image_to_video_first_frame",
    datasetGroupTypes: [19],
    evalTaskType: "VG",
    defaultConcurrency: 1,
    multimodal: true,
  },
  "image-to-video-first-last-frame": {
    evalScenario: "image_to_video_first_last_frame",
    datasetGroupTypes: [20],
    evalTaskType: "VG",
    defaultConcurrency: 1,
    multimodal: true,
  },
} as const;

export type EvalScenario = keyof typeof EVAL_SCENARIOS;
export const SCENARIO_CHOICES = Object.keys(EVAL_SCENARIOS) as readonly EvalScenario[];
export const BASELINE_SCENARIO_CHOICES = ["text-generation", "vision-understanding"] as const;

export function scenarioOf(value: string): (typeof EVAL_SCENARIOS)[EvalScenario] {
  const scenario = EVAL_SCENARIOS[value as EvalScenario];
  if (!scenario) {
    throw new BailianError(
      `--scenario must be one of: ${SCENARIO_CHOICES.join(", ")}. / --scenario 必须为：${SCENARIO_CHOICES.join(", ")}。`,
      ExitCode.USAGE,
    );
  }
  return scenario;
}

export const MIN_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 20;
export const MAX_NAME_LENGTH = 50;
export const MAX_SAMPLES_PER_CASE = 20;
export const MAX_COMPARE_TASKS = 5;
export const LEGACY_BASELINE_TYPE = "BENCHMARK_LEADERBOARD_V2";

// ── Shared flag definitions ──────────────────────────────────────────────────
export const PAGE_FLAGS = {
  page: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Page number, starting at 1 (default: 1)",
      "zh-CN": "页码，从 1 开始（默认：1）",
    },
  },
  pageSize: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Items per page (default: 10)",
      "zh-CN": "每页条数（默认：10）",
    },
  },
} satisfies FlagsDef;

export const NAME_FLAG = {
  name: {
    type: "string",
    valueHint: "<name>",
    description: {
      "en-US": "Filter by name (server-side)",
      "zh-CN": "按名称筛选（服务端过滤）",
    },
  },
} satisfies FlagsDef;

export function nameInputFlag(enUS: string, zhCN: string) {
  return {
    name: { type: "string", valueHint: "<name>", description: { "en-US": enUS, "zh-CN": zhCN } },
  } satisfies FlagsDef;
}

export const ORDER_FLAGS = {
  orderBy: {
    type: "string",
    valueHint: "<field>",
    description: {
      "en-US": "Sort field; default is the server default",
      "zh-CN": "排序字段，默认由服务端决定",
    },
  },
  order: {
    type: "string",
    valueHint: "<asc|desc>",
    choices: ["asc", "desc"] as const,
    description: {
      "en-US": "Sort direction",
      "zh-CN": "排序方向",
    },
  },
} satisfies FlagsDef;

export const TASK_ID_FLAG = {
  taskId: {
    type: "number",
    valueHint: "<id>",
    required: true,
    description: { "en-US": "Evaluation task ID", "zh-CN": "评测任务 ID" },
  },
} satisfies FlagsDef;

export const DIMENSION_ID_FLAG = {
  dimensionId: {
    type: "number",
    valueHint: "<id>",
    required: true,
    description: {
      "en-US": "Dimension version ID; any version ID of the group works for group-level operations",
      "zh-CN": "维度版本 ID；组级操作可传该组内任一版本的 ID",
    },
  },
} satisfies FlagsDef;

export const EVAL_TARGET_CODE_FLAG = {
  evalTargetCode: {
    type: "string",
    valueHint: "<code>",
    description: {
      "en-US": "Evaluation target code; read from the task detail (target-<modelId>) when omitted",
      "zh-CN": "评测对象编码；省略时从任务详情读取（target-<modelId>）",
    },
  },
} satisfies FlagsDef;

export const POLL_FLAGS = {
  interval: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US": "Poll interval in seconds (default: 10)",
      "zh-CN": "轮询间隔，单位秒（默认：10）",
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
} satisfies FlagsDef;

export const CONFIG_FILE_FLAG = {
  configFile: {
    type: "string",
    valueHint: "<json|path|@file>",
    description: {
      "en-US":
        "JSON/YAML configuration (inline, file path or @file); explicit options override fields with the same name",
      "zh-CN": "JSON/YAML 配置（内联、文件路径或 @file）；显式选项覆盖同名字段",
    },
  },
} satisfies FlagsDef;

/** Polling options of the short grader async tasks (optimize / test), same cadence as the console. */
export const GRADER_ASYNC_POLL_FLAGS = {
  interval: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US": "Poll interval in seconds (default: 2)",
      "zh-CN": "轮询间隔，单位秒（默认：2）",
    },
  },
  pollTimeout: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US": "Total wait budget in seconds (default: 120); exit 5 on expiry",
      "zh-CN": "总等待时限，单位秒（默认：120）；超时退出 5",
    },
  },
} satisfies FlagsDef;

export const GRADER_ASYNC_DEFAULTS = { interval: 2, pollTimeout: 120 } as const;

// ── Validation helpers ──────────────────────────────────────────────────────
export function validatePageFlags(
  flags: {
    page?: number;
    pageSize?: number;
  },
  maxPageSize?: number,
): LocalizedText | undefined {
  if (flags.page !== undefined && (!Number.isSafeInteger(flags.page) || flags.page < 1)) {
    return { "en-US": "--page must be a positive integer.", "zh-CN": "--page 必须为正整数。" };
  }
  if (
    flags.pageSize !== undefined &&
    (!Number.isSafeInteger(flags.pageSize) || flags.pageSize < 1)
  ) {
    return {
      "en-US": "--page-size must be a positive integer.",
      "zh-CN": "--page-size 必须为正整数。",
    };
  }
  if (maxPageSize !== undefined && flags.pageSize !== undefined && flags.pageSize > maxPageSize) {
    return {
      "en-US": `--page-size must not exceed ${maxPageSize}.`,
      "zh-CN": `--page-size 不能超过 ${maxPageSize}。`,
    };
  }
  return undefined;
}

export function validatePollFlags(flags: {
  interval?: number;
  pollTimeout?: number;
}): LocalizedText | undefined {
  if (
    flags.interval !== undefined &&
    (!Number.isFinite(flags.interval) || flags.interval < 1 || flags.interval > 3600)
  ) {
    return {
      "en-US": "--interval must be 1–3600 seconds.",
      "zh-CN": "--interval 必须为 1–3600 秒。",
    };
  }
  if (
    flags.pollTimeout !== undefined &&
    (!Number.isFinite(flags.pollTimeout) || flags.pollTimeout <= 0)
  ) {
    return {
      "en-US": "--poll-timeout must be greater than 0.",
      "zh-CN": "--poll-timeout 必须大于 0。",
    };
  }
  return undefined;
}

export function validateNameFlag(
  flags: { name?: string },
  maxLength = MAX_NAME_LENGTH,
): LocalizedText | undefined {
  if (flags.name === undefined) return undefined;
  if (!flags.name.trim()) {
    return { "en-US": "--name must not be blank.", "zh-CN": "--name 不能为空。" };
  }
  if (flags.name.length > maxLength) {
    return {
      "en-US": `--name must be at most ${maxLength} characters.`,
      "zh-CN": `--name 最多 ${maxLength} 个字符。`,
    };
  }
  return undefined;
}

export function validateConcurrency(flags: { concurrency?: number }): LocalizedText | undefined {
  if (
    flags.concurrency !== undefined &&
    (!Number.isInteger(flags.concurrency) ||
      flags.concurrency < MIN_CONCURRENCY ||
      flags.concurrency > MAX_CONCURRENCY)
  ) {
    return {
      "en-US": `--concurrency must be an integer between ${MIN_CONCURRENCY} and ${MAX_CONCURRENCY}.`,
      "zh-CN": `--concurrency 必须为 ${MIN_CONCURRENCY}～${MAX_CONCURRENCY} 的整数。`,
    };
  }
  return undefined;
}

export function readErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Parse a numeric ID flag ("123" → 123). */
export function parseNumberId(value: string, flagName: string): number {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(Number(trimmed))) {
    throw new BailianError(
      `${flagName} must be a positive integer ID. / ${flagName} 必须为正整数 ID。`,
      ExitCode.USAGE,
    );
  }
  return Number(trimmed);
}

/** Parse a comma-separated numeric ID list into deduped numbers. */
export function parseCommaNumberIds(value: string, flagName: string): number[] {
  const entries = parseCommaList(value);
  if (entries.length === 0) {
    throw new BailianError(
      `${flagName} must not be blank. / ${flagName} 不能为空。`,
      ExitCode.USAGE,
    );
  }
  return entries.map((entry) => parseNumberId(entry, flagName));
}

/** Parse an inline JSON/YAML value or `@file`. */
export function parseConfigValue(value: string, flagName: string): unknown {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new BailianError(
      `${flagName} must not be blank. / ${flagName} 不能为空。`,
      ExitCode.USAGE,
    );
  }
  let source: string;
  try {
    source = trimmed.startsWith("@") ? readTextFromPathOrStdin(trimmed.slice(1)) : trimmed;
  } catch (error) {
    throw new BailianError(`Cannot read ${flagName}: ${readErrorMessage(error)}`, ExitCode.GENERAL);
  }
  try {
    return yaml.parse(source);
  } catch (error) {
    throw new BailianError(
      `${flagName} is not valid JSON/YAML: ${readErrorMessage(error)}`,
      ExitCode.USAGE,
    );
  }
}

export function parseConfigRecord(value: string, flagName: string): Record<string, unknown> {
  const parsed = parseConfigValue(value, flagName);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BailianError(
      `${flagName} must be a JSON/YAML object. / ${flagName} 必须为 JSON/YAML 对象。`,
      ExitCode.USAGE,
    );
  }
  return parsed as Record<string, unknown>;
}

/** For *-file flags: an inline JSON/YAML object, `@file`, or a plain file path. */
export function readConfigRecord(source: string, flagName: string): Record<string, unknown> {
  const inline = parseConfigValue(source, flagName);
  const parsed =
    typeof inline === "string"
      ? parseConfigValue(`@${source.trim().replace(/^@/, "")}`, flagName)
      : inline;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BailianError(
      `${flagName} must be a JSON/YAML object. / ${flagName} 必须为 JSON/YAML 对象。`,
      ExitCode.USAGE,
    );
  }
  return parsed as Record<string, unknown>;
}

export function readJsonlRecords(path: string): Record<string, unknown>[] {
  const label = path === "-" ? "stdin" : path;
  let text: string;
  try {
    text = readTextFromPathOrStdin(path);
  } catch (error) {
    throw new BailianError(`Cannot read ${label}: ${readErrorMessage(error)}`, ExitCode.GENERAL);
  }
  const records: Record<string, unknown>[] = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new BailianError(
        `${label}:${index + 1}: invalid JSON (${readErrorMessage(error)}). / 第 ${
          index + 1
        } 行不是合法 JSON。`,
        ExitCode.USAGE,
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new BailianError(
        `${label}:${index + 1}: each line must be a JSON object. / 每行必须是 JSON 对象。`,
        ExitCode.USAGE,
      );
    }
    records.push(parsed as Record<string, unknown>);
  }
  return records;
}

// ── Console helpers ───────────────────────────────────────────────────────────
type ConsoleClient = Pick<Client, "console">;

/** Call a Console API and unwrap the protocol envelope to the business payload. */
export async function evalConsole(
  client: ConsoleClient,
  api: string,
  data: Record<string, unknown>,
): Promise<unknown> {
  return unwrapConsoleResponse(await client.console(api, data));
}

/** modelGraderService.* requests carry the workspace at the top level. */
export function graderRequest(
  workspaceId: string | undefined,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  return workspaceId ? { ...payload, WorkspaceId: workspaceId } : payload;
}

export async function graderConsole(
  client: ConsoleClient,
  workspaceId: string | undefined,
  api: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  return evalConsole(client, api, graderRequest(workspaceId, payload));
}

/** dry-run preview: the final request plus the resolved console target. */
export function evalPreview(
  settings: Settings,
  api: string,
  data: Record<string, unknown>,
): Record<string, unknown> {
  return { api, data, ...consoleReadTargetPreview(settings) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Normalize list payloads that arrive bare, as {data:[...]} or as {result:[...]}. */
export function recordsOf(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload.filter(isRecord);
  if (!isRecord(payload)) return [];
  for (const key of ["data", "result", "records", "list"]) {
    const value = payload[key];
    if (Array.isArray(value)) return value.filter(isRecord);
  }
  return [];
}

/** Business object when the payload wraps a single object in data/result. */
export function objectOf(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload)) return {};
  for (const key of ["data", "result"]) {
    const value = payload[key];
    if (isRecord(value) && Object.keys(payload).length === 1) return value;
  }
  return payload;
}

export async function fetchDimension(
  client: ConsoleClient,
  workspaceId: string | undefined,
  dimensionId: number,
): Promise<Record<string, unknown>> {
  const detail = await graderConsole(client, workspaceId, GRADER_API.get, { id: dimensionId });
  if (!isRecord(detail)) {
    throw new BailianError(
      `Dimension ${dimensionId} was not found. / 未找到维度 ${dimensionId}。`,
      ExitCode.GENERAL,
    );
  }
  return detail;
}

const MAX_VERSION_PAGES = 50;
const VERSION_PAGE_SIZE = 100;

/** Page through listGraders until the group's versions are exhausted. */
export async function listGroupVersions(
  client: ConsoleClient,
  workspaceId: string | undefined,
  groupCode: string,
  statuses?: string[],
): Promise<Record<string, unknown>[]> {
  const collected: Record<string, unknown>[] = [];
  for (let pageNum = 1; pageNum <= MAX_VERSION_PAGES; pageNum += 1) {
    const payload = await graderConsole(client, workspaceId, GRADER_API.listVersions, {
      reqDTO: {
        groupCode,
        ...(statuses && statuses.length > 0 ? { statuses } : {}),
        pageNum,
        pageSize: VERSION_PAGE_SIZE,
      },
    });
    const batch = recordsOf(payload);
    collected.push(...batch);
    const total = isRecord(payload) ? payload.totalCount : undefined;
    if (batch.length < VERSION_PAGE_SIZE) return collected;
    if (typeof total === "number" && collected.length >= total) return collected;
  }
  return collected;
}

const MAX_TEMPLATE_PAGES = 20;
const TEMPLATE_PAGE_SIZE = 100;

/** Page through listGraderTemplates (preset templates only, not the editor defaults). */
export async function listGraderTemplates(
  client: ConsoleClient,
  workspaceId: string | undefined,
  query: { graderTypes?: string[]; category?: string; name?: string },
): Promise<Record<string, unknown>[]> {
  const collected: Record<string, unknown>[] = [];
  for (let pageNum = 1; pageNum <= MAX_TEMPLATE_PAGES; pageNum += 1) {
    const payload = await graderConsole(client, workspaceId, GRADER_API.listTemplates, {
      reqDTO: { ...query, pageNum, pageSize: TEMPLATE_PAGE_SIZE },
    });
    const batch = recordsOf(payload);
    collected.push(...batch);
    if (batch.length < TEMPLATE_PAGE_SIZE) return collected;
  }
  return collected;
}

/** There is no lookup by code; the preset list is paged and filtered locally. */
export async function findGraderTemplate(
  client: ConsoleClient,
  workspaceId: string | undefined,
  templateCode: string,
  graderTypes?: string[],
): Promise<Record<string, unknown>> {
  const template = (await listGraderTemplates(client, workspaceId, { graderTypes })).find(
    (entry) => entry.templateCode === templateCode,
  );
  if (!template) {
    throw new BailianError(
      `Template ${templateCode} was not found. / 未找到模板 ${templateCode}。`,
      ExitCode.USAGE,
    );
  }
  return template;
}

export interface DimensionDraft {
  detail: Record<string, unknown>;
  groupCode: string;
  draft: Record<string, unknown>;
}

/** Locate the current DRAFT of the group that owns the given version ID. */
export async function resolveDraft(
  client: ConsoleClient,
  workspaceId: string | undefined,
  dimensionId: number,
): Promise<DimensionDraft> {
  const detail = await fetchDimension(client, workspaceId, dimensionId);
  const groupCode = detail.groupCode;
  if (typeof groupCode !== "string" || !groupCode.trim()) {
    throw new BailianError(
      `Dimension ${dimensionId} has no groupCode; cannot locate its draft. / 维度 ${dimensionId} 缺少 groupCode，无法定位草稿。`,
      ExitCode.GENERAL,
    );
  }
  const versions = await listGroupVersions(client, workspaceId, groupCode, ["DRAFT"]);
  const draft = versions.find((version) => version.status === "DRAFT");
  if (!draft) {
    throw new BailianError(
      `Dimension group ${groupCode} has no draft version. / 维度组 ${groupCode} 没有草稿版本。`,
      ExitCode.GENERAL,
    );
  }
  return { detail, groupCode, draft };
}

/** Locate a specific version of the group that owns the given version ID; pass the detail when already fetched. */
export async function findGroupVersion(
  client: ConsoleClient,
  workspaceId: string | undefined,
  dimensionId: number,
  version: string | number,
  detail?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  detail ??= await fetchDimension(client, workspaceId, dimensionId);
  const groupCode = detail.groupCode;
  if (typeof groupCode !== "string" || !groupCode.trim()) {
    throw new BailianError(
      `Dimension ${dimensionId} has no groupCode; cannot list its versions. / 维度 ${dimensionId} 缺少 groupCode，无法列出版本。`,
      ExitCode.GENERAL,
    );
  }
  const versions = await listGroupVersions(client, workspaceId, groupCode);
  const target = String(version);
  const matches = versions.filter((item) => String(item.version) === target);
  if (matches.length === 0) {
    throw new BailianError(
      `Version ${target} of dimension group ${groupCode} was not found. / 未找到维度组 ${groupCode} 的版本 ${target}。`,
      ExitCode.GENERAL,
    );
  }
  return matches[0];
}

/** Read the evaluation target code (target-<modelId>) of a task. */
export function evalTargetCodeOf(task: Record<string, unknown>): string {
  const config = task.evaluationTaskConfig;
  if (isRecord(config)) {
    const graderConfig = config.graderTaskConfig;
    const benchmarkConfig = config.benchmarkConfig;
    const list =
      (isRecord(graderConfig) ? graderConfig.evalTargetList : undefined) ??
      (isRecord(benchmarkConfig) ? benchmarkConfig.evalTargetList : undefined);
    if (Array.isArray(list) && isRecord(list[0]) && typeof list[0].targetCode === "string") {
      return list[0].targetCode;
    }
  }
  throw new BailianError(
    "The task has no evaluation target code. / 该任务没有评测对象编码。",
    ExitCode.GENERAL,
    "Pass --eval-target-code explicitly. / 请显式传入 --eval-target-code。",
  );
}

export function isLegacyBaseline(task: Record<string, unknown>): boolean {
  return task.taskType === LEGACY_BASELINE_TYPE;
}

/** Legacy baseline tasks only expose read commands; writes are refused locally. */
export function requireNotLegacyBaseline(task: Record<string, unknown>, action: string): void {
  if (!isLegacyBaseline(task)) return;
  throw new BailianError(
    `Legacy baseline tasks (BENCHMARK_LEADERBOARD_V2) do not support ${action}. / 旧版基线任务（BENCHMARK_LEADERBOARD_V2）不支持 ${action}。`,
    ExitCode.USAGE,
  );
}

export function requireTerminalStatus(task: Record<string, unknown>): void {
  const status = task.status;
  if (status === "FINISH" || status === "ABORTED" || status === "FAILED") return;
  throw new BailianError(
    `Only FINISH/ABORTED/FAILED tasks can be deleted; current status is ${String(status)}. / 仅终态任务可删除，当前状态为 ${String(status)}。`,
    ExitCode.USAGE,
  );
}

export function requireNotTerminalForAbort(task: Record<string, unknown>): void {
  const status = task.status;
  if (["WAITING", "FINISH", "ABORTED", "FAILED"].includes(String(status))) {
    throw new BailianError(
      `Tasks in ${String(status)} status cannot be aborted. / ${String(status)} 状态的任务不可终止。`,
      ExitCode.USAGE,
    );
  }
}

/** Task modality used for multi-task comparison. */
export function taskScenarioOf(task: Record<string, unknown>): string {
  const config = task.evaluationTaskConfig;
  if (!isRecord(config)) return "text_generation";
  const graderConfig = config.graderTaskConfig;
  if (isRecord(graderConfig) && typeof graderConfig.evalScenario === "string") {
    return graderConfig.evalScenario;
  }
  const benchmarkConfig = config.benchmarkConfig;
  if (isRecord(benchmarkConfig) && typeof benchmarkConfig.evalScenario === "string") {
    return benchmarkConfig.evalScenario;
  }
  return "text_generation";
}

import { pollUntil } from "../../shared/poll.ts";
export { pollUntil, withInterrupt, type PollOptions } from "../../shared/poll.ts";

/**
 * Locate the async task body inside the raw envelope. It carries a `success`
 * marker itself, so unwrapConsoleResponse would treat it as a protocol layer and
 * descend into its `data`; walk the known wrapper keys instead.
 */
export function asyncPayloadOf(payload: unknown): Record<string, unknown> {
  let cursor: unknown = payload;
  for (let depth = 0; depth < 6 && isRecord(cursor); depth += 1) {
    if (cursor.asyncTaskStatus !== undefined || cursor.asyncTaskId !== undefined) return cursor;
    const nested = isRecord(cursor.DataV2) ? cursor.DataV2.data : cursor.data;
    if (nested === undefined) break;
    cursor = nested;
  }
  // Surface service failures the same way as every other read.
  const unwrapped = unwrapConsoleResponse(payload);
  return isRecord(unwrapped) ? unwrapped : {};
}

export interface AsyncTaskOptions {
  intervalSeconds: number;
  pollTimeoutSeconds: number;
  signal?: AbortSignal;
  timeoutMessage: string;
}

export function isAsyncTaskTerminal(value: Record<string, unknown>): boolean {
  return value.asyncTaskStatus === "Complete" || value.asyncTaskStatus === "Failed";
}

export function requireAsyncTaskSuccess(value: Record<string, unknown>): void {
  if (value.asyncTaskStatus !== "Failed" && value.success !== false) return;
  const serverMessage =
    typeof value.message === "string" && value.message
      ? value.message
      : (value.errorMsg ?? value.message);
  const message =
    typeof serverMessage === "string" && serverMessage
      ? serverMessage
      : JSON.stringify(serverMessage ?? "no message from the service");
  throw new BailianError(`Async task failed: ${message}`, ExitCode.GENERAL);
}

/**
 * Drive an async Console task (optimize / execute / download) to `Complete`.
 * The first payload is consumed as-is; the service must have started an async task.
 */
export async function waitForAsyncTask(
  client: ConsoleClient,
  workspaceId: string | undefined,
  api: string,
  payload: unknown,
  options: AsyncTaskOptions,
): Promise<Record<string, unknown>> {
  const first = asyncPayloadOf(payload);
  if (first.asyncTaskStatus === "Failed") requireAsyncTaskSuccess(first);
  if (first.asyncTaskStatus !== "Complete" && first.asyncTaskId === undefined) {
    throw new BailianError(
      `The service did not start an async task: ${JSON.stringify(first)}`,
      ExitCode.GENERAL,
    );
  }
  const query = async () =>
    asyncPayloadOf(
      await client.console(
        api,
        graderRequest(workspaceId, { reqDTO: { asyncTaskId: first.asyncTaskId } }),
      ),
    );
  const result = await pollUntil(query, isAsyncTaskTerminal, {
    ...options,
    initial: first,
  });
  requireAsyncTaskSuccess(result);
  return result;
}

// ── Output ───────────────────────────────────────────────────────────────────
export function emitJson(ctx: Pick<CommandContext, "settings" | "output">, data: unknown): void {
  ctx.output.result(
    data,
    ctx.settings.output === "text" ? { text: JSON.stringify(data, null, 2) } : undefined,
  );
}

export function emitText(
  ctx: Pick<CommandContext, "settings" | "output" | "localize">,
  data: unknown,
  text: LocalizedText,
): void {
  ctx.output.result(
    data,
    ctx.settings.output === "text" ? { text: ctx.localize(text) } : undefined,
  );
}

// ── Command wrapper ──────────────────────────────────────────────────────────
const JSON_NOTE: LocalizedText = {
  "en-US":
    "Defaults to JSON, including when the Profile default is text. Use --output text or DASHSCOPE_OUTPUT=text to select text explicitly.",
  "zh-CN":
    "默认输出 JSON，即使 Profile 默认格式为 text。可用 --output text 或 DASHSCOPE_OUTPUT=text 显式选择文本。",
};
const WORKSPACE_NOTE: LocalizedText = {
  "en-US":
    "When --workspace-id is selected, its tenantId is resolved as switchAgent before any business request, overriding --console-switch-agent for this invocation only. Dimension requests additionally carry WorkspaceId at the top level. dry-run only previews the plan and sends nothing.",
  "zh-CN":
    "指定 --workspace-id 时，在业务请求前将该空间的 tenantId 解析为 switchAgent，仅对本次执行覆盖 --console-switch-agent；维度相关请求还会在顶层携带 WorkspaceId。dry-run 只预览计划，不发送任何请求。",
};

type EvalCommandSpec<F extends FlagsDef> = Omit<
  Command<F>,
  "auth" | "defaultOutput" | "defaultOutputOverridesProfile"
>;

export function defineEvalCommand<F extends FlagsDef>(spec: EvalCommandSpec<F>): Command<F> {
  return defineCommand({
    ...spec,
    auth: "console",
    defaultOutput: "json",
    defaultOutputOverridesProfile: true,
    notes: [...(spec.notes ?? []), JSON_NOTE, WORKSPACE_NOTE],
    async run(ctx) {
      let client = ctx.client;
      if (!ctx.settings.dryRun) {
        const switchAgent = await resolveConsoleWorkspaceAgent(ctx);
        if (switchAgent !== undefined) client = client.withConsoleSwitchAgent(switchAgent);
      }
      await spec.run({ ...ctx, client });
    },
  });
}

export { uploadToOss, limitFileName, type OssUploadResult } from "../../shared/oss-upload.ts";

export function fileExtensionOf(filePath: string): string {
  return extname(filePath).toLowerCase();
}
