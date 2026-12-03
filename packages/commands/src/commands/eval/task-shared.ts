import { BailianError, ExitCode, type Client } from "bailian-cli-core";
import {
  DEPLOYED_MODELS_API,
  EVAL_SCENARIOS,
  FOUNDATION_MODELS_API,
  evalConsole,
  type EvalScenario,
} from "./shared.ts";

// ── Targets (official + deployed models eligible for evaluation) ─────────────
/** listFoundationModels rejects any larger pageSize with "参数错误:pageSize". */
export const OFFICIAL_TARGET_PAGE_SIZE = 50;
/** Model capabilities (ModelSecondType) eligible per evaluation scenario. */
export const SCENARIO_CAPABILITIES: Record<EvalScenario | "all", string[]> = {
  "text-generation": ["TG", "QwQ", "Reasoning"],
  "vision-understanding": ["IU", "VU"],
  "text-to-image": ["IG"],
  "image-to-image": ["IG"],
  "image-to-video-first-frame": ["VG"],
  "image-to-video-first-last-frame": ["VG"],
  all: ["TG", "QwQ", "Reasoning", "IU", "VU", "IG", "VG"],
};

export interface EvalTarget {
  modelId: string;
  name: string;
  ancestorModelId?: string;
  source: "official" | "deployed";
  capabilities?: string[];
  supports?: Record<string, unknown>;
  raw: Record<string, unknown>;
}

export interface ListOfficialTargetsParams {
  page: number;
  pageSize: number;
  name?: string;
  capabilities?: string[];
}

export function officialTargetsRequest(params: ListOfficialTargetsParams) {
  return {
    input: {
      ...(params.capabilities && params.capabilities.length > 0
        ? { capabilities: params.capabilities }
        : {}),
      supports: { inference: true, eval: true },
      pageNo: params.page,
      pageSize: params.pageSize,
      queryApplyStatus: true,
      queryPermissions: true,
      queryActivationStatus: true,
      group: true,
      ...(params.name !== undefined ? { name: params.name } : {}),
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Official models are server-paged and grouped; flatten `list[].items[]`. */
export function flattenOfficialTargets(payload: unknown): {
  records: EvalTarget[];
  pageNo: number | undefined;
  pageSize: number | undefined;
  total: number | undefined;
} {
  const record = isRecord(payload) ? payload : {};
  const groups = Array.isArray(record.list) ? record.list : [];
  const records: EvalTarget[] = [];
  for (const group of groups) {
    if (!isRecord(group) || !Array.isArray(group.items)) continue;
    for (const item of group.items) {
      if (!isRecord(item) || typeof item.model !== "string") continue;
      records.push({
        modelId: item.model,
        name: typeof item.name === "string" ? item.name : item.model,
        ...(typeof item.ancestorModelId === "string"
          ? { ancestorModelId: item.ancestorModelId }
          : {}),
        source: "official",
        capabilities: Array.isArray(item.capabilities)
          ? item.capabilities.filter((entry): entry is string => typeof entry === "string")
          : undefined,
        supports: isRecord(item.supports) ? item.supports : undefined,
        raw: item,
      });
    }
  }
  return {
    records,
    pageNo: typeof record.pageNo === "number" ? record.pageNo : undefined,
    pageSize: typeof record.pageSize === "number" ? record.pageSize : undefined,
    total: typeof record.total === "number" ? record.total : undefined,
  };
}

interface TargetPage {
  records: EvalTarget[];
  rowCount: number;
  total?: number;
  hasMore?: boolean;
}

const DEPLOYED_TARGET_PAGE_SIZE = 100;
const MAX_TARGET_PAGES = 100;

function targetPageFinished(
  page: TargetPage,
  collectedRowCount: number,
  pageSize: number,
): boolean {
  if (page.rowCount === 0 || page.hasMore === false) return true;
  if (page.total !== undefined && collectedRowCount >= page.total) return true;
  if (page.hasMore === true || page.total !== undefined) return false;
  return page.rowCount < pageSize;
}

function targetPageMetadata(payload: unknown): Pick<TargetPage, "total" | "hasMore"> {
  const record = isRecord(payload) ? payload : {};
  const total = record.total ?? record.totalCount;
  return {
    total:
      typeof total === "number" && Number.isSafeInteger(total) && total >= 0 ? total : undefined,
    hasMore: typeof record.hasMore === "boolean" ? record.hasMore : undefined,
  };
}

async function listOfficialTargetPage(
  client: Pick<Client, "console">,
  params: ListOfficialTargetsParams,
) {
  const payload = await evalConsole(client, FOUNDATION_MODELS_API, officialTargetsRequest(params));
  const flattened = flattenOfficialTargets(payload);
  const groups = isRecord(payload) && Array.isArray(payload.list) ? payload.list : [];
  const rowCount = groups.reduce(
    (count, group) =>
      count + (isRecord(group) && Array.isArray(group.items) ? group.items.length : 0),
    0,
  );
  return { ...flattened, ...targetPageMetadata(payload), rowCount };
}

export async function listOfficialTargets(
  client: Pick<Client, "console">,
  params: ListOfficialTargetsParams,
) {
  const payload = await evalConsole(client, FOUNDATION_MODELS_API, officialTargetsRequest(params));
  return flattenOfficialTargets(payload);
}

async function listDeployedTargetPage(
  client: Pick<Client, "console">,
  page: number,
  capabilities?: string[],
): Promise<TargetPage> {
  const payload = await evalConsole(client, DEPLOYED_MODELS_API, {
    input: {
      ...(capabilities && capabilities.length > 0 ? { capabilities } : {}),
      modelType: "TM",
      page,
      itemsPerPage: DEPLOYED_TARGET_PAGE_SIZE,
      supports: { eval: true },
    },
  });
  const record = isRecord(payload) ? payload : {};
  const rows = Array.isArray(record.records) ? record.records : [];
  const records = rows
    .filter(isRecord)
    .filter((row) => row.supportEval === true)
    .filter((row) => typeof row.modelCode === "string")
    .map((row) => ({
      modelId: row.modelCode as string,
      name: typeof row.modelName === "string" ? row.modelName : (row.modelCode as string),
      source: "deployed" as const,
      raw: row,
    }));
  return { records, rowCount: rows.length, ...targetPageMetadata(payload) };
}

/** Deployed models are fetched once (100 per page); keep only supportEval=true. */
export async function listDeployedTargets(
  client: Pick<Client, "console">,
  capabilities?: string[],
): Promise<EvalTarget[]> {
  return (await listDeployedTargetPage(client, 1, capabilities)).records;
}

async function findDeployedTarget(
  client: Pick<Client, "console">,
  modelId: string,
): Promise<EvalTarget | undefined> {
  let nameMatch: EvalTarget | undefined;
  let collectedRowCount = 0;
  for (let pageNumber = 1; pageNumber <= MAX_TARGET_PAGES; pageNumber += 1) {
    const page = await listDeployedTargetPage(client, pageNumber);
    const idMatch = page.records.find((target) => target.modelId === modelId);
    if (idMatch) return idMatch;
    nameMatch ??= page.records.find((target) => target.name === modelId);
    collectedRowCount += page.rowCount;
    if (targetPageFinished(page, collectedRowCount, DEPLOYED_TARGET_PAGE_SIZE)) return nameMatch;
  }
  throw new BailianError(
    "Deployed target pagination did not finish. / 已部署模型分页未能结束。",
    ExitCode.GENERAL,
  );
}

async function findOfficialTarget(
  client: Pick<Client, "console">,
  modelId: string,
): Promise<EvalTarget | undefined> {
  let collectedRowCount = 0;
  for (let pageNumber = 1; pageNumber <= MAX_TARGET_PAGES; pageNumber += 1) {
    const page = await listOfficialTargetPage(client, {
      page: pageNumber,
      pageSize: OFFICIAL_TARGET_PAGE_SIZE,
      name: modelId,
    });
    const match = page.records.find((target) => target.modelId === modelId);
    if (match) return match;
    collectedRowCount += page.rowCount;
    if (targetPageFinished(page, collectedRowCount, OFFICIAL_TARGET_PAGE_SIZE)) return undefined;
  }
  throw new BailianError(
    "Official target pagination did not finish. / 官方模型分页未能结束。",
    ExitCode.GENERAL,
  );
}

/** Locate one target by ID: deployed first (exact code or name), then official by ID. */
export async function findTarget(
  client: Pick<Client, "console">,
  modelId: string,
): Promise<EvalTarget | undefined> {
  return (await findDeployedTarget(client, modelId)) ?? (await findOfficialTarget(client, modelId));
}

/** 2 → PROMPT_COMPLETION, everything else (including missing) → CHATML. */
export function resolveSampleFormat(datasetType: unknown): "CHATML" | "PROMPT_COMPLETION" {
  return Number(datasetType) === 2 ? "PROMPT_COMPLETION" : "CHATML";
}

export interface PredictConfigInput {
  systemPrompt?: string;
  modelParams?: Record<string, unknown>;
}

/** Same as the console: systemMessage separate, other params as a JSON string. */
export function buildPredictConfig(input: PredictConfigInput): Record<string, unknown> | undefined {
  const modelParam = Object.fromEntries(
    Object.entries(input.modelParams ?? {}).filter(
      ([, value]) => value !== undefined && value !== null,
    ),
  );
  const predictConfig: Record<string, unknown> = {};
  if (Object.keys(modelParam).length > 0) predictConfig.modelParam = JSON.stringify(modelParam);
  if (input.systemPrompt) predictConfig.systemMessage = input.systemPrompt;
  return Object.keys(predictConfig).length > 0 ? predictConfig : undefined;
}

export interface CustomTaskInput {
  name: string;
  description?: string;
  scenario: EvalScenario;
  target: EvalTarget;
  concurrency: number;
  samplesPerCase: number;
  dataset?: { evalSetCode: string; fileName: string; count?: unknown; datasetType?: unknown };
  resultFile?: { fileKey: string; fileName: string };
  dimensions: { configSource: string; dimensionCode: string; templateParams?: unknown }[];
  predictConfig?: Record<string, unknown>;
  rankingId?: number;
}

export type CustomTaskRequest = ReturnType<typeof buildCustomTaskRequest>;

/** Custom evaluation (taskType GRADER); derived fields follow the console create page. */
export function buildCustomTaskRequest(input: CustomTaskInput) {
  const scenario = EVAL_SCENARIOS[input.scenario];
  const online = input.dataset !== undefined;
  if (!online && !input.resultFile) {
    throw new BailianError(
      "Either --dataset-id or --result-file is required. / 必须提供 --dataset-id 或 --result-file。",
      ExitCode.USAGE,
    );
  }
  const modelConfig = {
    modelId: input.target.modelId,
    modelName: input.target.name || input.target.modelId,
    modelType: "BM",
    source: "DASH_SCOPE",
    ancestorModelId: input.target.ancestorModelId || input.target.modelId,
    parameters: parseModelParams(input.predictConfig),
    ...(input.predictConfig ? { predictConfig: input.predictConfig } : {}),
  };
  const evalTargetList = [
    {
      targetCode: `target-${input.target.modelId}`,
      type: online ? "model" : "system",
      config: { modelConfig },
    },
  ];
  const evalSetList = input.dataset
    ? [
        {
          source: "bailian_console",
          evalSetCode: input.dataset.evalSetCode,
          fileName: input.dataset.fileName,
          fileId: input.dataset.evalSetCode,
          ...(input.dataset.count !== undefined ? { count: input.dataset.count } : {}),
        },
      ]
    : [
        {
          source: "user_upload",
          fileConfigMap: { CUSTOM: { fileKey: input.resultFile!.fileKey } },
          fileName: input.resultFile!.fileName,
          fileId: input.resultFile!.fileName,
        },
      ];
  const graderTaskConfig = {
    evalScenario: scenario.evalScenario,
    ...(online ? { sampleFormat: resolveSampleFormat(input.dataset!.datasetType) } : {}),
    evalSetList,
    evalTargetList,
    dimensionList: input.dimensions,
    targetConcurrency: input.concurrency,
    evalTaskType: scenario.evalTaskType,
    inferenceSampleCount: input.samplesPerCase,
  };
  return {
    reqDTO: {
      taskName: input.name,
      taskType: "GRADER",
      source: "EVALUATION",
      ...(input.description ? { description: input.description } : {}),
      evaluationTaskConfig: {
        ...(online ? { evalResultType: "ONLINE_INFERENCE" } : {}),
        taskModeConfig: { mode: online ? "ONLINE" : "OFFLINE" },
        taskConcurrency: input.concurrency,
        graderTaskConfig,
      },
      modelConfigList: [modelConfig],
      bindLeaderboard: input.rankingId !== undefined,
      leaderboardList: input.rankingId !== undefined ? [{ id: input.rankingId }] : [],
    },
  };
}

function parseModelParams(
  predictConfig: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!predictConfig || typeof predictConfig.modelParam !== "string") return {};
  try {
    const parsed = JSON.parse(predictConfig.modelParam);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export interface BaselineTaskInput {
  name: string;
  description?: string;
  scenario: "text-generation" | "vision-understanding";
  target: EvalTarget;
  benchmarks: { code: string; selectedLevelPaths: string[] }[];
  samplePercent?: number;
  concurrency: number;
  predictConfig?: Record<string, unknown>;
}

export const BASELINE_DEFAULT_CONCURRENCY = 8;
export const BASELINE_DEFAULT_SAMPLE_PERCENT = 20;

/** Baseline evaluation (taskType GRADER_BENCHMARK). */
export function buildBaselineTaskRequest(input: BaselineTaskInput) {
  const evalScenario =
    input.scenario === "text-generation" ? "text_generation" : "visual_understanding";
  return {
    reqDTO: {
      taskName: input.name,
      taskType: "GRADER_BENCHMARK",
      source: "EVALUATION",
      ...(input.description ? { description: input.description } : {}),
      evaluationTaskConfig: {
        benchmarkConfig: {
          evalScenario,
          evalTargetList: [
            {
              type: "model",
              config: {
                modelConfig: {
                  modelId: input.target.modelId,
                  modelCategory: input.target.source === "deployed" ? "DEPLOYED" : "OFFICIAL",
                  ...(input.predictConfig ? { predictConfig: input.predictConfig } : {}),
                },
              },
            },
          ],
          benchmarks: input.benchmarks,
          samplePercentEnabled: input.samplePercent !== undefined,
          ...(input.samplePercent !== undefined ? { samplePercent: input.samplePercent } : {}),
          targetConcurrency: input.concurrency,
        },
      },
    },
  };
}

/** Normalize --benchmark-config into benchmarks[].selectedLevelPaths (empty = all). */
export function buildBenchmarks(
  codes: string[],
  config: Record<string, unknown> | undefined,
): { code: string; selectedLevelPaths: string[] }[] {
  const levelsByCode = new Map<string, string[]>();
  for (const [code, value] of Object.entries(config ?? {})) {
    if (!Array.isArray(value)) {
      throw new BailianError(
        `--benchmark-config.${code} must be an array of non-empty strings. / --benchmark-config.${code} 必须为非空字符串数组。`,
        ExitCode.USAGE,
      );
    }
    if (value.some((entry) => typeof entry !== "string" || !entry.trim())) {
      throw new BailianError(
        `--benchmark-config.${code} must contain only non-empty strings. / --benchmark-config.${code} 只能包含非空字符串。`,
        ExitCode.USAGE,
      );
    }
    levelsByCode.set(code, value);
  }
  return codes.map((code) => ({ code, selectedLevelPaths: levelsByCode.get(code) ?? [] }));
}

/** Parse --dimension-config: [{type:"custom", id} | {type:"template", templateCode, templateParams?}]. */
export function buildDimensionList(value: unknown): {
  configSource: string;
  dimensionCode: string;
  templateParams?: Record<string, unknown>;
}[] {
  const items = Array.isArray(value) ? value : [];
  if (items.length === 0) {
    throw new BailianError(
      "--dimension-config must be a non-empty array. / --dimension-config 必须为非空数组。",
      ExitCode.USAGE,
    );
  }
  return items.map((item) => {
    if (!isRecord(item)) {
      throw new BailianError(
        "Each --dimension-config entry must be an object. / --dimension-config 每一项必须是对象。",
        ExitCode.USAGE,
      );
    }
    if (item.type === "custom" || item.type === undefined) {
      if (!Number.isSafeInteger(item.id) || (item.id as number) <= 0) {
        throw new BailianError(
          "Custom dimension entries need a positive integer id. / 自定义维度条目需要正整数 id。",
          ExitCode.USAGE,
        );
      }
      return { configSource: "DIMENSION", dimensionCode: String(item.id) };
    }
    if (item.type === "template") {
      const code = item.templateCode ?? item.dimensionCode;
      if (typeof code !== "string" || !code.trim()) {
        throw new BailianError(
          "Template dimension entries need templateCode. / 模板维度条目需要 templateCode。",
          ExitCode.USAGE,
        );
      }
      return {
        configSource: "TEMPLATE",
        dimensionCode: code,
        ...(isRecord(item.templateParams) ? { templateParams: item.templateParams } : {}),
      };
    }
    const itemType = typeof item.type === "string" ? item.type : JSON.stringify(item.type);
    throw new BailianError(
      `Unsupported --dimension-config type "${itemType}". / 不支持的 --dimension-config 类型 "${itemType}"。`,
      ExitCode.USAGE,
    );
  });
}

export function isMultimodalScenario(scenario: EvalScenario): boolean {
  return EVAL_SCENARIOS[scenario].multimodal;
}
