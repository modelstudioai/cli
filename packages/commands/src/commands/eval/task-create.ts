import { statSync } from "fs";
import { basename, extname } from "path";
import {
  CONSOLE_DATASET_BY_ID_API,
  BailianError,
  ExitCode,
  getConsoleDatasetById,
  type Client,
} from "bailian-cli-core";
import {
  CONFIG_FILE_FLAG,
  EVAL_SCENARIOS,
  MAX_SAMPLES_PER_CASE,
  nameInputFlag,
  OSS_POLICY_API,
  SCENARIO_CHOICES,
  TASK_API,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  fetchDimension,
  parseCommaNumberIds,
  parseConfigRecord,
  parseConfigValue,
  parseNumberId,
  readConfigRecord,
  uploadToOss,
  validateConcurrency,
  validateNameFlag,
  type EvalScenario,
} from "./shared.ts";
import { resolveTextOption } from "./dimension-config.ts";
import {
  buildCustomTaskRequest,
  buildDimensionList,
  buildPredictConfig,
  findTarget,
  isMultimodalScenario,
  type EvalTarget,
} from "./task-shared.ts";

const SCENARIO_FLAG = {
  scenario: {
    type: "string",
    valueHint: "<scenario>",
    choices: SCENARIO_CHOICES,
    description: {
      "en-US": "Evaluation scenario; must match the evaluation dataset type",
      "zh-CN": "评测场景；须与评测集类型一致",
    },
  },
} as const;

const TARGET_ID_FLAG = {
  targetId: {
    type: "string",
    valueHint: "<id>",
    description: { "en-US": "Model to evaluate", "zh-CN": "被评测的模型" },
  },
} as const;

export const MODEL_PARAMS_FLAG = {
  modelParams: {
    type: "string",
    valueHint: "<json|@file>",
    description: {
      "en-US": "Inference parameters as inline JSON/YAML or @file; sent to the model as-is",
      "zh-CN": "推理参数，内联 JSON/YAML 或 @file；原样发送给模型",
    },
  },
} as const;

export const SYSTEM_PROMPT_FLAGS = {
  systemPrompt: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "System prompt of the evaluated model",
      "zh-CN": "被评测模型的 System Prompt",
    },
  },
  systemPromptFile: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Read the system prompt from a file",
      "zh-CN": "从文件读取 System Prompt",
    },
  },
} as const;

export const CONCURRENCY_FLAG = {
  concurrency: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US":
        "Concurrency 1–20; defaults to 8 for text and vision, 3 for image generation, 1 for video",
      "zh-CN": "并发数 1～20；文本与视觉理解默认 8，图像生成默认 3，视频默认 1",
    },
  },
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberOption(value: unknown, flagName: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") {
    throw new BailianError(
      `${flagName} must be a number. / ${flagName} 必须为数字。`,
      ExitCode.USAGE,
    );
  }
  return value;
}

function dimensionIdsFromConfig(value: unknown[]): number[] {
  return value.map((entry) => {
    if (typeof entry === "number") return entry;
    if (typeof entry === "string") return parseNumberId(entry, "--dimension-ids");
    throw new BailianError(
      "--dimension-ids must contain only positive integers. / --dimension-ids 只能包含正整数。",
      ExitCode.USAGE,
    );
  });
}

export interface CustomTaskOptions {
  name: string;
  description?: string;
  targetId: string;
  scenario: EvalScenario;
  datasetId?: string;
  resultFile?: string;
  dimensionIds?: number[];
  dimensionConfig?: unknown;
  systemPrompt?: string;
  modelParams?: Record<string, unknown>;
  concurrency?: number;
  samplesPerCase?: number;
  rankingId?: number;
}

interface TaskCreateFlags {
  name?: string;
  description?: string;
  targetId?: string;
  scenario?: string;
  datasetId?: string;
  resultFile?: string;
  dimensionIds?: string;
  dimensionConfig?: string;
  systemPrompt?: string;
  systemPromptFile?: string;
  modelParams?: string;
  concurrency?: number;
  samplesPerCase?: number;
  rankingId?: number;
  configFile?: string;
}

/** Explicit flags override --config-file; every field uses the flag name in camelCase. */
export function resolveOptions(
  flags: TaskCreateFlags,
  config: Record<string, unknown>,
): CustomTaskOptions {
  const dimensionIdsSource =
    flags.dimensionIds ??
    (typeof config.dimensionIds === "string" ? config.dimensionIds : undefined);
  const scenario = flags.scenario ?? config.scenario;
  const targetId = flags.targetId ?? config.targetId;
  const description = flags.description ?? config.description;
  const datasetId = flags.datasetId ?? config.datasetId;
  const resultFile = flags.resultFile ?? config.resultFile;
  const concurrency = flags.concurrency ?? config.concurrency;
  const samplesPerCase = flags.samplesPerCase ?? config.samplesPerCase;
  const rankingId = flags.rankingId ?? config.rankingId;
  const modelParams = flags.modelParams ?? config.modelParams;
  const resolvedConcurrency = numberOption(concurrency, "--concurrency");
  const resolvedSamplesPerCase = numberOption(samplesPerCase, "--samples-per-case");
  const resolvedRankingId = numberOption(rankingId, "--ranking-id");
  const options: CustomTaskOptions = {
    name: flags.name ?? (typeof config.name === "string" ? config.name : ""),
    ...(typeof description === "string" ? { description } : {}),
    targetId: typeof targetId === "string" || typeof targetId === "number" ? String(targetId) : "",
    scenario: scenario as EvalScenario,
    ...(typeof datasetId === "string" || typeof datasetId === "number"
      ? { datasetId: String(datasetId) }
      : {}),
    ...(typeof resultFile === "string" ? { resultFile } : {}),
    ...(dimensionIdsSource !== undefined
      ? { dimensionIds: parseCommaNumberIds(dimensionIdsSource, "--dimension-ids") }
      : Array.isArray(config.dimensionIds)
        ? { dimensionIds: dimensionIdsFromConfig(config.dimensionIds) }
        : {}),
    ...(flags.dimensionConfig !== undefined
      ? { dimensionConfig: parseConfigValue(flags.dimensionConfig, "--dimension-config") }
      : config.dimensionConfig !== undefined
        ? { dimensionConfig: config.dimensionConfig }
        : {}),
    systemPrompt:
      resolveTextOption("--system-prompt", flags.systemPrompt, flags.systemPromptFile) ??
      (typeof config.systemPrompt === "string" ? config.systemPrompt : undefined),
    modelParams:
      typeof modelParams === "string"
        ? parseConfigRecord(modelParams, "--model-params")
        : isRecord(modelParams)
          ? modelParams
          : undefined,
    ...(resolvedConcurrency !== undefined ? { concurrency: resolvedConcurrency } : {}),
    ...(resolvedSamplesPerCase !== undefined ? { samplesPerCase: resolvedSamplesPerCase } : {}),
    ...(resolvedRankingId !== undefined ? { rankingId: resolvedRankingId } : {}),
  };
  return options;
}

function validateOptions(options: CustomTaskOptions): void {
  if (!options.name.trim()) {
    throw new BailianError("--name is required. / 必须提供 --name。", ExitCode.USAGE);
  }
  if (!options.targetId.trim()) {
    throw new BailianError("--target-id is required. / 必须提供 --target-id。", ExitCode.USAGE);
  }
  if (!options.scenario || !SCENARIO_CHOICES.includes(options.scenario)) {
    throw new BailianError(
      `--scenario must be one of: ${SCENARIO_CHOICES.join(", ")}. / --scenario 必须为：${SCENARIO_CHOICES.join(", ")}。`,
      ExitCode.USAGE,
    );
  }
  const hasDataset = options.datasetId !== undefined;
  const hasResultFile = options.resultFile !== undefined;
  if (hasDataset === hasResultFile) {
    throw new BailianError(
      "Pass exactly one of --dataset-id or --result-file. / --dataset-id 与 --result-file 必须且只能提供一个。",
      ExitCode.USAGE,
    );
  }
  if (hasResultFile && isMultimodalScenario(options.scenario)) {
    throw new BailianError(
      "--result-file is only available for text-generation. / --result-file 仅文本生成可用。",
      ExitCode.USAGE,
    );
  }
  if (hasResultFile) {
    const fileError = offlineResultFileError(options.resultFile as string);
    if (fileError) throw new BailianError(fileError, ExitCode.USAGE);
  }
  if (options.dimensionIds === undefined && options.dimensionConfig === undefined) {
    throw new BailianError(
      "Pass --dimension-ids or --dimension-config. / 必须提供 --dimension-ids 或 --dimension-config。",
      ExitCode.USAGE,
    );
  }
  const concurrencyError = validateConcurrency(options);
  if (concurrencyError) {
    throw new BailianError(Object.values(concurrencyError).join(" / "), ExitCode.USAGE);
  }
  if (
    options.samplesPerCase !== undefined &&
    (!Number.isInteger(options.samplesPerCase) ||
      options.samplesPerCase < 1 ||
      options.samplesPerCase > MAX_SAMPLES_PER_CASE)
  ) {
    throw new BailianError(
      `--samples-per-case must be an integer between 1 and ${MAX_SAMPLES_PER_CASE}. / --samples-per-case 必须为 1～${MAX_SAMPLES_PER_CASE} 的整数。`,
      ExitCode.USAGE,
    );
  }
  if (
    options.rankingId !== undefined &&
    (!Number.isSafeInteger(options.rankingId) || options.rankingId < 1)
  ) {
    throw new BailianError(
      "--ranking-id must be a positive integer. / --ranking-id 必须为正整数。",
      ExitCode.USAGE,
    );
  }
  if (options.dimensionIds?.some((id) => !Number.isSafeInteger(id) || id < 1)) {
    throw new BailianError(
      "--dimension-ids must contain only positive integers. / --dimension-ids 只能包含正整数。",
      ExitCode.USAGE,
    );
  }
}

const validatedOptionsCache = new WeakMap<TaskCreateFlags, CustomTaskOptions>();

function resolveValidatedOptions(flags: TaskCreateFlags): CustomTaskOptions {
  const cached = validatedOptionsCache.get(flags);
  if (cached) return cached;
  const options = resolveOptions(
    flags,
    flags.configFile !== undefined ? readConfigRecord(flags.configFile, "--config-file") : {},
  );
  validateOptions(options);
  validatedOptionsCache.set(flags, options);
  return options;
}

// The console upload widget only accepts .xls/.xlsx up to 2 MB; anything else is parsed as an
// empty result set and the task fails on the server without a usable error.
const OFFLINE_RESULT_EXTENSIONS = [".xls", ".xlsx"];
const OFFLINE_RESULT_MAX_BYTES = 2 * 1024 * 1024;

function offlineResultFileError(filePath: string): string | undefined {
  const extension = extname(filePath).toLowerCase();
  if (!OFFLINE_RESULT_EXTENSIONS.includes(extension)) {
    return `--result-file must be an ${OFFLINE_RESULT_EXTENSIONS.join(" / ")} file; got "${extension || "no extension"}". / --result-file 必须是 ${OFFLINE_RESULT_EXTENSIONS.join(" / ")} 文件；当前为“${extension || "无扩展名"}”。`;
  }
  let size: number;
  try {
    size = statSync(filePath).size;
  } catch {
    return `File not found: ${filePath} / 文件不存在：${filePath}`;
  }
  if (size > OFFLINE_RESULT_MAX_BYTES) {
    return `--result-file must not exceed 2 MB (got ${(size / 1024 / 1024).toFixed(1)} MB). / --result-file 不能超过 2 MB（当前 ${(size / 1024 / 1024).toFixed(1)} MB）。`;
  }
  return undefined;
}

export function buildRequest(
  options: CustomTaskOptions,
  target: EvalTarget,
  dataset?: { evalSetCode: string; fileName: string; count?: unknown; datasetType?: unknown },
  resultFile?: { fileKey: string; fileName: string },
): Record<string, unknown> {
  const dimensions = [
    ...(options.dimensionIds ?? []).map((id) => ({
      configSource: "DIMENSION",
      dimensionCode: String(id),
    })),
    ...(options.dimensionConfig !== undefined ? buildDimensionList(options.dimensionConfig) : []),
  ];
  return buildCustomTaskRequest({
    name: options.name,
    description: options.description,
    scenario: options.scenario,
    target,
    concurrency: options.concurrency ?? EVAL_SCENARIOS[options.scenario].defaultConcurrency,
    samplesPerCase: options.samplesPerCase ?? 1,
    ...(dataset ? { dataset } : {}),
    ...(resultFile ? { resultFile } : {}),
    dimensions,
    ...(options.systemPrompt || options.modelParams
      ? {
          predictConfig: buildPredictConfig({
            systemPrompt: options.systemPrompt,
            modelParams: options.modelParams,
          }),
        }
      : {}),
    ...(options.rankingId !== undefined ? { rankingId: options.rankingId } : {}),
  }) as Record<string, unknown>;
}

export default defineEvalCommand({
  description: {
    "en-US": "Create a custom evaluation task (taskType GRADER); inference starts on the server",
    "zh-CN": "创建自定义评测任务（taskType GRADER）；服务端随即开始推理",
  },
  usageArgs:
    "--name <name> --target-id <model-id> --scenario <scenario> (--dataset-id <id> | --result-file <path>) (--dimension-ids <ids> | --dimension-config <json>) [options]",
  flags: {
    ...nameInputFlag("Evaluation task name (max 50 characters)", "评测任务名称（最多 50 字符）"),
    description: {
      type: "string",
      valueHint: "<text>",
      description: { "en-US": "Task description", "zh-CN": "任务描述" },
    },
    ...TARGET_ID_FLAG,
    ...SCENARIO_FLAG,
    datasetId: {
      type: "string",
      valueHint: "<id>",
      description: {
        "en-US": "Published evaluation dataset version ID (online inference)",
        "zh-CN": "已发布的评测集版本 ID（在线推理）",
      },
    },
    resultFile: {
      type: "string",
      valueHint: "<path>",
      description: {
        "en-US":
          "Existing inference results (XLS/XLSX, max 2 MB) to grade offline; text-generation only",
        "zh-CN": "已有推理结果文件（XLS/XLSX，最大 2 MB）离线评分；仅文本生成可用",
      },
    },
    dimensionIds: {
      type: "string",
      valueHint: "<id,id>",
      description: {
        "en-US": "Published dimension version IDs, comma-separated",
        "zh-CN": "已发布的维度版本 ID，逗号分隔",
      },
    },
    dimensionConfig: {
      type: "string",
      valueHint: "<json|@file>",
      description: {
        "en-US":
          'Template dimensions with params: [{"type":"template","templateCode":"...","templateParams":{...}}]; combines with --dimension-ids',
        "zh-CN":
          '模板维度及动态参数：[{"type":"template","templateCode":"...","templateParams":{...}}]；与 --dimension-ids 叠加',
      },
    },
    ...SYSTEM_PROMPT_FLAGS,
    ...MODEL_PARAMS_FLAG,
    ...CONCURRENCY_FLAG,
    samplesPerCase: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US": `Inferences per sample; default 1, at most ${MAX_SAMPLES_PER_CASE}`,
        "zh-CN": `单样本推理次数；默认 1，最多 ${MAX_SAMPLES_PER_CASE}`,
      },
    },
    rankingId: {
      type: "number",
      valueHint: "<id>",
      description: {
        "en-US": "Join this ranking at creation time",
        "zh-CN": "创建时加入该排行榜",
      },
    },
    ...CONFIG_FILE_FLAG,
  },
  exampleArgs: [
    "--name qa-eval --target-id qwen-plus --scenario text-generation --dataset-id <dataset-id> --dimension-ids 101,102 --concurrency 8 --samples-per-case 3",
    "--name offline --target-id qwen-plus --scenario text-generation --result-file ./results.xlsx --dimension-ids 101",
  ],
  risk: {
    level: "high",
    reason: "billing",
    message: {
      "en-US":
        "Creating this task starts model inference on the server and bills tokens for the evaluated model and any LLM judge dimensions.",
      "zh-CN": "创建任务后服务端将开始模型推理，被评测模型及大模型裁判维度会产生 Token 费用。",
    },
  },
  notes: [
    {
      "en-US":
        "Multimodal scenarios accept manual dimensions only (checked against the dimension detail before submit) and do not accept --result-file. Template dimensions are validated by the server.",
      "zh-CN":
        "多模态场景只允许人工维度（提交前按维度详情校验），且不支持 --result-file。模板维度由服务端校验。",
    },
    {
      "en-US":
        "--config-file accepts the same field names as the flags (camelCase); explicit flags override it. dry-run previews the request without resolving the model, dataset or upload.",
      "zh-CN":
        "--config-file 使用与选项相同的字段名（camelCase）；显式选项优先。dry-run 只预览请求，不解析模型、评测集或上传。",
    },
  ],
  validate(flags) {
    const nameError = validateNameFlag(flags);
    if (nameError) return nameError;
    if (
      flags.configFile === undefined &&
      (flags.targetId === undefined || flags.scenario === undefined)
    ) {
      return {
        "en-US": "--target-id and --scenario are required unless --config-file provides them.",
        "zh-CN": "必须提供 --target-id 与 --scenario，或在 --config-file 中提供。",
      };
    }
    if (flags.systemPrompt !== undefined && flags.systemPromptFile !== undefined) {
      return {
        "en-US": "--system-prompt and --system-prompt-file are mutually exclusive.",
        "zh-CN": "--system-prompt 与 --system-prompt-file 互斥。",
      };
    }
    if (flags.datasetId !== undefined && flags.resultFile !== undefined) {
      return {
        "en-US": "--dataset-id and --result-file are mutually exclusive.",
        "zh-CN": "--dataset-id 与 --result-file 互斥。",
      };
    }
    const concurrencyError = validateConcurrency(flags);
    if (concurrencyError) return concurrencyError;
    if (
      flags.samplesPerCase !== undefined &&
      (!Number.isInteger(flags.samplesPerCase) ||
        flags.samplesPerCase < 1 ||
        flags.samplesPerCase > MAX_SAMPLES_PER_CASE)
    ) {
      return {
        "en-US": `--samples-per-case must be an integer between 1 and ${MAX_SAMPLES_PER_CASE}.`,
        "zh-CN": `--samples-per-case 必须为 1～${MAX_SAMPLES_PER_CASE} 的整数。`,
      };
    }
    if (
      flags.rankingId !== undefined &&
      (!Number.isSafeInteger(flags.rankingId) || flags.rankingId < 1)
    ) {
      return {
        "en-US": "--ranking-id must be a positive integer.",
        "zh-CN": "--ranking-id 必须为正整数。",
      };
    }
    resolveValidatedOptions(flags);
    return undefined;
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const options = resolveValidatedOptions(flags);

    if (settings.dryRun) {
      const placeholder: EvalTarget = {
        modelId: options.targetId,
        name: options.targetId,
        source: "official",
        raw: {},
      };
      const datasetPreview = options.datasetId
        ? { evalSetCode: options.datasetId, fileName: "<datasetName>", count: "<count>" }
        : undefined;
      const filePreview = options.resultFile
        ? { fileKey: "<fileKey after OSS upload>", fileName: basename(options.resultFile) }
        : undefined;
      const preview: Record<string, unknown> = {
        ...evalPreview(
          settings,
          TASK_API.create,
          buildRequest(options, placeholder, datasetPreview, filePreview),
        ),
      };
      if (filePreview) {
        preview.upload = evalPreview(settings, OSS_POLICY_API, {});
        preview.file = options.resultFile;
      }
      if (options.datasetId) {
        preview.dataset = evalPreview(settings, CONSOLE_DATASET_BY_ID_API, {
          input: { datasetId: options.datasetId },
        });
      }
      emitJson(ctx, preview);
      return;
    }

    const target = await findTarget(ctx.client, options.targetId);
    if (!target) {
      throw new BailianError(
        `Model ${options.targetId} is not eligible for evaluation. Run target list to see available models. / 模型 ${options.targetId} 不可评测。请用 target list 查看可用模型。`,
        ExitCode.USAGE,
      );
    }

    let dataset:
      | { evalSetCode: string; fileName: string; count?: unknown; datasetType?: unknown }
      | undefined;
    let resultFile: { fileKey: string; fileName: string } | undefined;
    if (options.datasetId !== undefined) {
      dataset = await resolveDataset(ctx.client, options.datasetId);
    } else if (options.resultFile !== undefined) {
      const upload = await uploadToOss(
        ctx.client,
        OSS_POLICY_API,
        {},
        options.resultFile,
        "model_evaluate/",
      );
      resultFile = {
        fileKey: upload.fileKey,
        fileName: upload.fileKey.split("/").pop() ?? upload.fileKey,
      };
    }

    if (isMultimodalScenario(options.scenario)) {
      for (const dimensionId of options.dimensionIds ?? []) {
        const detail = await fetchDimension(ctx.client, settings.workspaceId, dimensionId);
        if (detail.graderType !== "manual") {
          throw new BailianError(
            `Dimension ${dimensionId} (${String(detail.graderType)}) is not a manual dimension; multimodal scenarios only accept manual dimensions. / 维度 ${dimensionId}（${String(detail.graderType)}）不是人工维度；多模态场景只允许人工维度。`,
            ExitCode.USAGE,
          );
        }
      }
    }

    emitJson(
      ctx,
      await evalConsole(
        ctx.client,
        TASK_API.create,
        buildRequest(options, target, dataset, resultFile),
      ),
    );
  },
});

async function resolveDataset(
  client: Pick<Client, "console">,
  datasetId: string,
): Promise<{ evalSetCode: string; fileName: string; count?: unknown; datasetType?: unknown }> {
  const record = await getConsoleDatasetById(client, datasetId);
  const evalSetCode =
    (typeof record.bizId === "string" && record.bizId) ||
    (typeof record.datasetId === "string" && record.datasetId) ||
    datasetId;
  const fileName = (typeof record.datasetName === "string" && record.datasetName) || evalSetCode;
  return {
    evalSetCode,
    fileName,
    ...(record.count !== undefined && record.count !== null ? { count: record.count } : {}),
    ...(record.datasetType !== undefined ? { datasetType: record.datasetType } : {}),
  };
}
