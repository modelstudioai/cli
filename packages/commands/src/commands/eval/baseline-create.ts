import { parseCommaList } from "../shared/params.ts";
import { BailianError, ExitCode } from "bailian-cli-core";
import {
  BENCHMARK_LIST_API,
  BASELINE_SCENARIO_CHOICES,
  CONFIG_FILE_FLAG,
  EVAL_SCENARIOS,
  TASK_API,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  parseConfigRecord,
  readConfigRecord,
  validateConcurrency,
  validateNameFlag,
} from "./shared.ts";
import { resolveTextOption } from "./dimension-config.ts";
import {
  buildBaselineTaskRequest,
  buildBenchmarks,
  buildPredictConfig,
  findTarget,
  type EvalTarget,
} from "./task-shared.ts";
import { CONCURRENCY_FLAG, MODEL_PARAMS_FLAG, SYSTEM_PROMPT_FLAGS } from "./task-create.ts";

type BaselineScenario = "text-generation" | "vision-understanding";

interface BaselineCreateFlags {
  name?: string;
  targetId?: string;
  scenario?: string;
  benchmarkCodes?: string;
  benchmarkConfig?: string;
  samplePercent?: number;
  systemPrompt?: string;
  systemPromptFile?: string;
  modelParams?: string;
  concurrency?: number;
  configFile?: string;
}

interface BaselineTaskOptions {
  name: string;
  targetId: string;
  scenario: BaselineScenario;
  benchmarkCodes: string[];
  benchmarkConfig?: Record<string, unknown>;
  samplePercent?: number;
  systemPrompt?: string;
  modelParams?: Record<string, unknown>;
  concurrency?: number;
}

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

function stringOption(value: unknown, flagName: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new BailianError(
      `${flagName} must be a string. / ${flagName} 必须为字符串。`,
      ExitCode.USAGE,
    );
  }
  return value;
}

function recordOption(value: unknown, flagName: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return parseConfigRecord(value, flagName);
  if (isRecord(value)) return value;
  throw new BailianError(
    `${flagName} must be a JSON/YAML object. / ${flagName} 必须为 JSON/YAML 对象。`,
    ExitCode.USAGE,
  );
}

function benchmarkCodesOf(value: unknown): string[] {
  if (value === undefined) return [];
  if (typeof value === "string") return parseCommaList(value);
  if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) {
    return [...new Set(value.map((entry) => entry.trim()).filter(Boolean))];
  }
  throw new BailianError(
    "--benchmark-codes must be a comma-separated string or an array of strings. / --benchmark-codes 必须为逗号分隔字符串或字符串数组。",
    ExitCode.USAGE,
  );
}

function resolveOptions(
  flags: BaselineCreateFlags,
  config: Record<string, unknown>,
): BaselineTaskOptions {
  const name = flags.name ?? config.name;
  const targetId = flags.targetId ?? config.targetId;
  const scenario = flags.scenario ?? config.scenario;
  const hasSystemPromptFlag =
    flags.systemPrompt !== undefined || flags.systemPromptFile !== undefined;
  const systemPrompt = hasSystemPromptFlag
    ? resolveTextOption("--system-prompt", flags.systemPrompt, flags.systemPromptFile)
    : resolveTextOption(
        "--system-prompt",
        stringOption(config.systemPrompt, "--system-prompt"),
        stringOption(config.systemPromptFile, "--system-prompt-file"),
      );
  return {
    name: typeof name === "string" ? name : "",
    targetId: typeof targetId === "string" || typeof targetId === "number" ? String(targetId) : "",
    scenario: scenario as BaselineScenario,
    benchmarkCodes: benchmarkCodesOf(flags.benchmarkCodes ?? config.benchmarkCodes),
    benchmarkConfig: recordOption(
      flags.benchmarkConfig ?? config.benchmarkConfig,
      "--benchmark-config",
    ),
    samplePercent: numberOption(flags.samplePercent ?? config.samplePercent, "--sample-percent"),
    systemPrompt,
    modelParams: recordOption(flags.modelParams ?? config.modelParams, "--model-params"),
    concurrency: numberOption(flags.concurrency ?? config.concurrency, "--concurrency"),
  };
}

function validateOptions(options: BaselineTaskOptions): void {
  const nameError = validateNameFlag({ name: options.name });
  if (nameError) {
    throw new BailianError(Object.values(nameError).join(" / "), ExitCode.USAGE);
  }
  if (!options.targetId.trim()) {
    throw new BailianError("--target-id is required. / 必须提供 --target-id。", ExitCode.USAGE);
  }
  if (!BASELINE_SCENARIO_CHOICES.includes(options.scenario)) {
    throw new BailianError(
      `--scenario must be one of: ${BASELINE_SCENARIO_CHOICES.join(", ")}. / --scenario 必须为：${BASELINE_SCENARIO_CHOICES.join(", ")}。`,
      ExitCode.USAGE,
    );
  }
  if (options.benchmarkCodes.length === 0) {
    throw new BailianError(
      "--benchmark-codes must not be blank. / --benchmark-codes 不能为空。",
      ExitCode.USAGE,
    );
  }
  const concurrencyError = validateConcurrency(options);
  if (concurrencyError) {
    throw new BailianError(Object.values(concurrencyError).join(" / "), ExitCode.USAGE);
  }
  if (
    options.samplePercent !== undefined &&
    (!Number.isInteger(options.samplePercent) ||
      options.samplePercent < 1 ||
      options.samplePercent > 100)
  ) {
    throw new BailianError(
      "--sample-percent must be 1–100. / --sample-percent 必须为 1～100。",
      ExitCode.USAGE,
    );
  }
  const selectedCodes = new Set(options.benchmarkCodes);
  const unknownConfigCodes = Object.keys(options.benchmarkConfig ?? {}).filter(
    (code) => !selectedCodes.has(code),
  );
  if (unknownConfigCodes.length > 0) {
    throw new BailianError(
      `--benchmark-config contains codes not selected by --benchmark-codes: ${unknownConfigCodes.join(", ")}. / --benchmark-config 包含未在 --benchmark-codes 中选择的代码：${unknownConfigCodes.join(", ")}。`,
      ExitCode.USAGE,
    );
  }
  buildBenchmarks(options.benchmarkCodes, options.benchmarkConfig);
}

const validatedOptionsCache = new WeakMap<BaselineCreateFlags, BaselineTaskOptions>();

function resolveValidatedOptions(flags: BaselineCreateFlags): BaselineTaskOptions {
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

export default defineEvalCommand({
  description: {
    "en-US": "Create a baseline evaluation task (taskType GRADER_BENCHMARK) on a benchmark catalog",
    "zh-CN": "基于基线目录创建基线评测任务（taskType GRADER_BENCHMARK）",
  },
  usageArgs:
    "--name <name> --target-id <model-id> --scenario <scenario> --benchmark-codes <code,code> [--sample-percent <n>] [options]",
  flags: {
    name: {
      type: "string",
      valueHint: "<name>",
      description: { "en-US": "Task name", "zh-CN": "任务名称" },
    },
    targetId: {
      type: "string",
      valueHint: "<id>",
      description: { "en-US": "Model to evaluate", "zh-CN": "被评测的模型" },
    },
    scenario: {
      type: "string",
      valueHint: "<scenario>",
      choices: BASELINE_SCENARIO_CHOICES,
      description: {
        "en-US": "Baseline scenarios are text-generation and vision-understanding only",
        "zh-CN": "基线评测仅支持 text-generation 与 vision-understanding",
      },
    },
    benchmarkCodes: {
      type: "string",
      valueHint: "<code,code>",
      description: {
        "en-US": "Benchmark codes from benchmark list, comma-separated (e.g. mmmlu_v1)",
        "zh-CN": "benchmark list 返回的基线代码，逗号分隔（如 mmmlu_v1）",
      },
    },
    benchmarkConfig: {
      type: "string",
      valueHint: "<json|@file>",
      description: {
        "en-US":
          'Drill-down levels per benchmark: {"<code>":["level/path"]}; omitted codes run the full set',
        "zh-CN": '各基线的下钻维度：{"<code>":["level/path"]}；未列出的基线跑全量',
      },
    },
    samplePercent: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US": "Sample 1–100 percent of each benchmark; omit for the full set",
        "zh-CN": "按百分比采样 1～100；省略表示全量",
      },
    },
    ...SYSTEM_PROMPT_FLAGS,
    ...MODEL_PARAMS_FLAG,
    ...CONCURRENCY_FLAG,
    ...CONFIG_FILE_FLAG,
  },
  exampleArgs: [
    "--name text-baseline --target-id qwen-plus --scenario text-generation --benchmark-codes mmmlu_v1,humaneval_v1 --sample-percent 20",
  ],
  risk: {
    level: "high",
    reason: "billing",
    message: {
      "en-US":
        "Creating this task runs the selected benchmarks against the model and bills inference tokens.",
      "zh-CN": "创建任务后会对模型跑所选基线并产生推理 Token 费用。",
    },
  },
  notes: [
    {
      "en-US":
        "The benchmark catalog of the current region is read first; unknown codes or a missing catalog are refused before creation. dry-run skips the catalog and model lookups.",
      "zh-CN":
        "创建前先读取当前地域的基线目录；未知代码或目录缺失会在创建前拒绝。dry-run 不请求目录与模型。",
    },
  ],
  validate(flags) {
    const nameError = validateNameFlag(flags);
    if (nameError) return nameError;
    if (flags.systemPrompt !== undefined && flags.systemPromptFile !== undefined) {
      return {
        "en-US": "--system-prompt and --system-prompt-file are mutually exclusive.",
        "zh-CN": "--system-prompt 与 --system-prompt-file 互斥。",
      };
    }
    const concurrencyError = validateConcurrency(flags);
    if (concurrencyError) return concurrencyError;
    if (
      flags.samplePercent !== undefined &&
      (!Number.isInteger(flags.samplePercent) ||
        flags.samplePercent < 1 ||
        flags.samplePercent > 100)
    ) {
      return {
        "en-US": "--sample-percent must be 1–100.",
        "zh-CN": "--sample-percent 必须为 1～100。",
      };
    }
    if (flags.configFile === undefined) {
      const missing = [
        flags.name === undefined ? "--name" : undefined,
        flags.targetId === undefined ? "--target-id" : undefined,
        flags.scenario === undefined ? "--scenario" : undefined,
        flags.benchmarkCodes === undefined ? "--benchmark-codes" : undefined,
      ].filter((flag): flag is string => flag !== undefined);
      if (missing.length > 0) {
        return {
          "en-US": `Missing required flag(s): ${missing.join(", ")}; provide them directly or with --config-file.`,
          "zh-CN": `缺少必需选项：${missing.join(", ")}；请直接提供或通过 --config-file 提供。`,
        };
      }
    }
    resolveValidatedOptions(flags);
    return undefined;
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const options = resolveValidatedOptions(flags);
    const evalScenario =
      options.scenario === "text-generation" ? "text_generation" : "visual_understanding";

    const build = (target: EvalTarget) =>
      buildBaselineTaskRequest({
        name: options.name,
        scenario: options.scenario,
        target,
        benchmarks: buildBenchmarks(options.benchmarkCodes, options.benchmarkConfig),
        ...(options.samplePercent !== undefined ? { samplePercent: options.samplePercent } : {}),
        concurrency: options.concurrency ?? EVAL_SCENARIOS[options.scenario].defaultConcurrency,
        ...(options.systemPrompt || options.modelParams
          ? {
              predictConfig: buildPredictConfig({
                systemPrompt: options.systemPrompt,
                modelParams: options.modelParams,
              }),
            }
          : {}),
      }) as Record<string, unknown>;

    if (settings.dryRun) {
      const placeholder: EvalTarget = {
        modelId: options.targetId,
        name: options.targetId,
        source: "official",
        raw: {},
      };
      emitJson(ctx, {
        ...evalPreview(settings, TASK_API.create, build(placeholder)),
        catalog: evalPreview(settings, BENCHMARK_LIST_API, { reqDTO: { evalScenario } }),
      });
      return;
    }

    const catalog = await evalConsole(ctx.client, BENCHMARK_LIST_API, { reqDTO: { evalScenario } });
    const known = new Set(
      (isRecord(catalog) ? Object.values(catalog) : [])
        .flatMap((group) => (Array.isArray(group) ? group : []))
        .filter(isRecord)
        .map((entry) => entry.code)
        .filter((code): code is string => typeof code === "string"),
    );
    if (known.size === 0) {
      throw new BailianError(
        `The current region has no ${evalScenario} benchmark catalog. / 当前地域没有 ${evalScenario} 基线目录。`,
        ExitCode.USAGE,
      );
    }
    const unknown = options.benchmarkCodes.filter((code) => !known.has(code));
    if (unknown.length > 0) {
      throw new BailianError(
        `Unknown benchmark codes: ${unknown.join(", ")}. Run benchmark list --scenario ${options.scenario}. / 未知基线代码：${unknown.join(", ")}。请用 benchmark list --scenario ${options.scenario} 查询。`,
        ExitCode.USAGE,
      );
    }

    const target = await findTarget(ctx.client, options.targetId);
    if (!target) {
      throw new BailianError(
        `Model ${options.targetId} is not eligible for evaluation. Run target list to see available models. / 模型 ${options.targetId} 不可评测。请用 target list 查看可用模型。`,
        ExitCode.USAGE,
      );
    }
    emitJson(ctx, await evalConsole(ctx.client, TASK_API.create, build(target)));
  },
});
