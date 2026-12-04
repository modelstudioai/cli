import { readFileSync } from "fs";
import { BailianError, ExitCode } from "bailian-cli-core";
import { readErrorMessage, readJsonlRecords } from "./shared.ts";

// ── Dimension types ───────────────────────────────────────────────────────────
export const DIMENSION_GRADER_TYPES = {
  "llm-score": "score_model",
  "llm-classify": "label_model",
  rule: "rule_script",
  manual: "manual",
} as const;

export type DimensionType = keyof typeof DIMENSION_GRADER_TYPES;
export const DIMENSION_TYPE_CHOICES = Object.keys(
  DIMENSION_GRADER_TYPES,
) as readonly DimensionType[];

export const DIMENSION_TYPE_FLAG = {
  type: {
    type: "string",
    valueHint: "<type>",
    choices: DIMENSION_TYPE_CHOICES,
    description: { "en-US": "Filter by dimension type", "zh-CN": "按维度类型筛选" },
  },
} as const;

export const DIMENSION_TYPE_REQUIRED_FLAG = {
  type: {
    type: "string",
    valueHint: "<type>",
    choices: DIMENSION_TYPE_CHOICES,
    required: true,
    description: {
      "en-US": "Dimension type; decides which type-specific options are required",
      "zh-CN": "维度类型；决定哪些类型专属参数必填",
    },
  },
} as const;

export interface DimensionSpec {
  name: string;
  description?: string;
  graderType: string;
  judgeTargetId?: string;
  prompt?: string;
  passLabels?: string[];
  failLabels?: string[];
  minScore?: number;
  maxScore?: number;
  passThreshold?: number;
  code?: string;
  samples?: Record<string, unknown>[];
}

const RULE_TIMEOUT_MS = 30_000;

/** Passing labels first, then fail labels; both groups must be unique and disjoint. */
export function mergeLabelGroups(passLabels: string[], failLabels: string[]): string[] {
  const passingSet = new Set(passLabels);
  const failSet = new Set(failLabels);
  if (passingSet.size !== passLabels.length || failSet.size !== failLabels.length) {
    throw new BailianError(
      "Labels must be unique within --pass-labels and --fail-labels. / --pass-labels 与 --fail-labels 内部不能有重复标签。",
      ExitCode.USAGE,
    );
  }
  const overlap = passLabels.find((label) => failSet.has(label));
  if (overlap !== undefined) {
    throw new BailianError(
      `A label cannot be both passing and failing: "${overlap}". / 标签不能同时属于通过和失败："${overlap}"。`,
      ExitCode.USAGE,
    );
  }
  return [...passLabels, ...failLabels];
}

/** Resolve an inline-or-file text option pair (e.g. --prompt / --prompt-file). */
export function resolveTextOption(
  flagName: string,
  inline: string | undefined,
  file: string | undefined,
): string | undefined {
  if (inline !== undefined && file !== undefined) {
    throw new BailianError(
      `${flagName} and ${flagName}-file are mutually exclusive. / ${flagName} 与 ${flagName}-file 互斥。`,
      ExitCode.USAGE,
    );
  }
  if (file === undefined) return inline;
  try {
    return readFileSync(file, "utf-8");
  } catch (error) {
    throw new BailianError(
      `Cannot read ${flagName}-file: ${readErrorMessage(error)}`,
      ExitCode.GENERAL,
    );
  }
}

/** Split "Pass, Fail" into trimmed non-empty labels. */
export function parseLabels(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  return value
    .split(",")
    .map((label) => label.trim())
    .filter(Boolean);
}

/** Convert --samples JSONL records to paramsSamples: [{input: {...}}]. */
export function buildParamsSamples(
  samples: Record<string, unknown>[] | undefined,
): { input: Record<string, unknown> }[] | undefined {
  if (!samples || samples.length === 0) return undefined;
  return samples.map((sample) => ({ input: sample }));
}

function requireJudge(spec: DimensionSpec): string {
  if (!spec.judgeTargetId) {
    throw new BailianError(
      "--judge-target-id is required for LLM dimensions. / 大模型维度必须提供 --judge-target-id。",
      ExitCode.USAGE,
    );
  }
  return spec.judgeTargetId;
}

function requirePrompt(spec: DimensionSpec): string {
  if (spec.prompt === undefined || !spec.prompt.trim()) {
    throw new BailianError(
      "--prompt or --prompt-file is required for LLM dimensions. / 大模型维度必须提供 --prompt 或 --prompt-file。",
      ExitCode.USAGE,
    );
  }
  return spec.prompt;
}

function requireLabels(labels: string[] | undefined, flagName: string): string[] {
  if (!labels || labels.length === 0) {
    throw new BailianError(`${flagName} is required. / 必须提供 ${flagName}。`, ExitCode.USAGE);
  }
  return labels;
}

function requireRange(
  minScore: number | undefined,
  maxScore: number | undefined,
): [number, number] {
  if (minScore === undefined || maxScore === undefined) {
    throw new BailianError(
      "--min-score and --max-score are required together. / 必须同时提供 --min-score 和 --max-score。",
      ExitCode.USAGE,
    );
  }
  if (minScore > maxScore) {
    throw new BailianError(
      "--min-score must not exceed --max-score. / --min-score 不能大于 --max-score。",
      ExitCode.USAGE,
    );
  }
  return [minScore, maxScore];
}

function requirePassThreshold(passThreshold: number | undefined): number {
  if (passThreshold === undefined) {
    throw new BailianError(
      "--pass-threshold is required. / 必须提供 --pass-threshold。",
      ExitCode.USAGE,
    );
  }
  return passThreshold;
}

/** Build graderConfig + paramsSamples the same way the console create page does. */
export function buildGraderConfig(spec: DimensionSpec): {
  graderConfig: Record<string, unknown>;
  paramsSamples?: { input: Record<string, unknown> }[];
} {
  const paramsSamples = buildParamsSamples(spec.samples);
  const graderType = spec.graderType;
  if (graderType === "manual") {
    const passLabels = requireLabels(spec.passLabels, "--pass-labels");
    return {
      graderConfig: {
        name: spec.name,
        type: "manual",
        manual_subtype: "categorical",
        passing_labels: passLabels,
        labels: mergeLabelGroups(passLabels, spec.failLabels ?? []),
      },
      paramsSamples,
    };
  }
  if (graderType === "rule_script") {
    if (!spec.code || !spec.code.trim()) {
      throw new BailianError(
        "--code or --code-file with Python source is required for --type rule. / --type rule 必须提供 --code 或 --code-file 的 Python 代码。",
        ExitCode.USAGE,
      );
    }
    const variables = [
      ...new Set((paramsSamples ?? []).flatMap((sample) => Object.keys(sample.input))),
    ];
    return {
      graderConfig: {
        name: spec.name,
        type: graderType,
        language: "Python",
        code: spec.code,
        timeout_ms: RULE_TIMEOUT_MS,
        ...(variables.length > 0 ? { variables } : {}),
        ...(spec.minScore !== undefined && spec.maxScore !== undefined
          ? { range: requireRange(spec.minScore, spec.maxScore) }
          : {}),
        ...(spec.passThreshold !== undefined ? { pass_threshold: spec.passThreshold } : {}),
      },
      paramsSamples,
    };
  }
  if (graderType === "label_model") {
    const passLabels = requireLabels(spec.passLabels, "--pass-labels");
    return {
      graderConfig: {
        name: spec.name,
        type: graderType,
        model: requireJudge(spec),
        input: [{ role: "user", content: requirePrompt(spec) }],
        passing_labels: passLabels,
        labels: mergeLabelGroups(passLabels, spec.failLabels ?? []),
        sampling_params: {},
      },
      paramsSamples,
    };
  }
  if (graderType === "score_model") {
    return {
      graderConfig: {
        name: spec.name,
        type: graderType,
        model: requireJudge(spec),
        input: [{ role: "user", content: requirePrompt(spec) }],
        range: requireRange(spec.minScore, spec.maxScore),
        pass_threshold: requirePassThreshold(spec.passThreshold),
        sampling_params: {},
      },
      paramsSamples,
    };
  }
  throw new BailianError(
    `Unsupported dimension type "${graderType}". Only score_model, label_model, rule_script and manual can be created. / 不支持的维度类型 "${graderType}"，仅可创建 score_model、label_model、rule_script 和 manual。`,
    ExitCode.USAGE,
  );
}

/** Overlay an explicitly built config on a same-type base (template or draft). */
export function overlayGraderConfig(
  base: Record<string, unknown>,
  built: Record<string, unknown>,
): Record<string, unknown> {
  if (built.type !== base.type) return built;
  const merged: Record<string, unknown> = { ...base, ...built };
  // Optional fields the explicit config omits must not leak from the base.
  for (const key of ["range", "pass_threshold", "variables"]) {
    if (!(key in built)) delete merged[key];
  }
  return merged;
}

/** Fill the spec's unset LLM fields from a template graderConfig. */
export function applyTemplateDefaults(
  spec: DimensionSpec,
  template: Record<string, unknown>,
): DimensionSpec {
  if (typeof template.model === "string" && spec.judgeTargetId === undefined) {
    spec.judgeTargetId = template.model;
  }
  const input = Array.isArray(template.input) ? template.input[0] : undefined;
  if (
    input &&
    typeof input === "object" &&
    typeof (input as Record<string, unknown>).content === "string" &&
    spec.prompt === undefined
  ) {
    spec.prompt = (input as Record<string, unknown>).content as string;
  }
  const range = Array.isArray(template.range) ? template.range : undefined;
  if (range && range.length === 2 && spec.minScore === undefined && spec.maxScore === undefined) {
    spec.minScore = Number(range[0]);
    spec.maxScore = Number(range[1]);
  }
  if (typeof template.pass_threshold === "number" && spec.passThreshold === undefined) {
    spec.passThreshold = template.pass_threshold;
  }
  if (typeof template.code === "string" && spec.code === undefined) spec.code = template.code;
  if (spec.passLabels === undefined && Array.isArray(template.passing_labels)) {
    spec.passLabels = template.passing_labels.filter(
      (label): label is string => typeof label === "string",
    );
  }
  if (spec.failLabels === undefined && Array.isArray(template.labels)) {
    const passing = new Set(spec.passLabels ?? []);
    spec.failLabels = template.labels.filter(
      (label): label is string => typeof label === "string" && !passing.has(label),
    );
  }
  return spec;
}

/** Request body for createGraderGroup. */
export function buildCreateGraderGroupRequest(
  spec: DimensionSpec,
  templateConfig?: Record<string, unknown>,
): Record<string, unknown> {
  const { graderConfig, paramsSamples } = buildGraderConfig(spec);
  return {
    reqDTO: {
      name: spec.name,
      ...(spec.description !== undefined ? { description: spec.description } : {}),
      graderType: spec.graderType,
      graderConfig: templateConfig
        ? overlayGraderConfig(templateConfig, graderConfig)
        : graderConfig,
      ...(paramsSamples ? { paramsSamples } : {}),
    },
  };
}

// ── Flags → spec ──────────────────────────────────────────────────────────────
/** The type-specific options shared by dimension create / update / test. */
export interface DimensionFlags {
  name?: string;
  description?: string;
  judgeTargetId?: string;
  prompt?: string;
  promptFile?: string;
  passLabels?: string;
  failLabels?: string;
  minScore?: number;
  maxScore?: number;
  passThreshold?: number;
  code?: string;
  codeFile?: string;
  samples?: string;
}

export const DIMENSION_TYPE_FLAGS = {
  judgeTargetId: {
    type: "string",
    valueHint: "<model-id>",
    description: {
      "en-US": "Judge model ID for llm-score / llm-classify; see target list --capability",
      "zh-CN": "llm-score / llm-classify 的裁判模型 ID；见 target list --capability",
    },
  },
  prompt: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "Judge prompt for LLM dimensions; mutually exclusive with --prompt-file",
      "zh-CN": "大模型维度的裁判 Prompt；与 --prompt-file 互斥",
    },
  },
  promptFile: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Read the judge prompt from a file; mutually exclusive with --prompt",
      "zh-CN": "从文件读取裁判 Prompt；与 --prompt 互斥",
    },
  },
  passLabels: {
    type: "string",
    valueHint: "<a,b>",
    description: {
      "en-US": "Comma-separated passing labels for llm-classify / manual",
      "zh-CN": "llm-classify / manual 的通过标签，逗号分隔",
    },
  },
  failLabels: {
    type: "string",
    valueHint: "<a,b>",
    description: {
      "en-US": "Comma-separated failing labels for llm-classify / manual",
      "zh-CN": "llm-classify / manual 的失败标签，逗号分隔",
    },
  },
  minScore: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Minimum score for llm-score / rule; required together with --max-score",
      "zh-CN": "llm-score / rule 的最小分；必须与 --max-score 同时提供",
    },
  },
  maxScore: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Maximum score for llm-score / rule; required together with --min-score",
      "zh-CN": "llm-score / rule 的最大分；必须与 --min-score 同时提供",
    },
  },
  passThreshold: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Pass threshold within [min, max] for llm-score / rule",
      "zh-CN": "llm-score / rule 的通过阈值，取值在 [min, max] 内",
    },
  },
  code: {
    type: "string",
    valueHint: "<python>",
    description: {
      "en-US": "Python source for --type rule; mutually exclusive with --code-file",
      "zh-CN": "--type rule 的 Python 源码；与 --code-file 互斥",
    },
  },
  codeFile: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Read the Python source from a file; mutually exclusive with --code",
      "zh-CN": "从文件读取 Python 源码；与 --code 互斥",
    },
  },
  samples: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "JSONL file of sample records; each line becomes one paramsSamples input (max 100)",
      "zh-CN": "样例 JSONL 文件；每行转为一条 paramsSamples 输入（最多 100 条）",
    },
  },
} as const;

export const DIMENSION_DESCRIPTION_FLAG = {
  description: {
    type: "string",
    valueHint: "<text>",
    description: { "en-US": "Dimension description", "zh-CN": "维度描述" },
  },
} as const;

export function validateDimensionFlags(flags: DimensionFlags): string | undefined {
  if (flags.prompt !== undefined && flags.promptFile !== undefined) {
    return "--prompt and --prompt-file are mutually exclusive. / --prompt 与 --prompt-file 互斥。";
  }
  if (flags.code !== undefined && flags.codeFile !== undefined) {
    return "--code and --code-file are mutually exclusive. / --code 与 --code-file 互斥。";
  }
  if ((flags.minScore === undefined) !== (flags.maxScore === undefined)) {
    return "--min-score and --max-score must be provided together. / 必须同时提供 --min-score 和 --max-score。";
  }
  return undefined;
}

const MAX_PARAMS_SAMPLES = 100;

function readSamples(path: string | undefined): Record<string, unknown>[] | undefined {
  if (path === undefined) return undefined;
  const records = readJsonlRecords(path);
  if (records.length === 0) {
    throw new BailianError(
      "--samples must contain at least one record. / --samples 至少包含一条记录。",
      ExitCode.USAGE,
    );
  }
  if (records.length > MAX_PARAMS_SAMPLES) {
    throw new BailianError(
      `--samples accepts at most ${MAX_PARAMS_SAMPLES} records. / --samples 最多 ${MAX_PARAMS_SAMPLES} 条记录。`,
      ExitCode.USAGE,
    );
  }
  return records;
}

/** Build a DimensionSpec from command flags; type-specific requirements are checked by buildGraderConfig. */
export function specFromFlags(flags: DimensionFlags, graderType: string): DimensionSpec {
  const passLabels = parseLabels(flags.passLabels);
  if (passLabels !== undefined && passLabels.length === 0) {
    throw new BailianError(
      "--pass-labels must contain at least one label. / --pass-labels 至少包含一个标签。",
      ExitCode.USAGE,
    );
  }
  const failLabels = parseLabels(flags.failLabels);
  return {
    name: flags.name ?? "",
    description: flags.description,
    graderType,
    judgeTargetId: flags.judgeTargetId,
    prompt: resolveTextOption("--prompt", flags.prompt, flags.promptFile),
    passLabels,
    failLabels,
    minScore: flags.minScore,
    maxScore: flags.maxScore,
    passThreshold: flags.passThreshold,
    code: resolveTextOption("--code", flags.code, flags.codeFile),
    samples: readSamples(flags.samples),
  };
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

/** Overlay the explicitly given options on an existing graderConfig (dimension update). */
export function applyGraderConfigPatch(
  base: Record<string, unknown>,
  flags: DimensionFlags,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...base };
  if (flags.name !== undefined) next.name = flags.name;
  if (flags.judgeTargetId !== undefined) next.model = flags.judgeTargetId;
  if (flags.prompt !== undefined || flags.promptFile !== undefined) {
    next.input = [
      { role: "user", content: resolveTextOption("--prompt", flags.prompt, flags.promptFile) },
    ];
  }
  if (flags.passLabels !== undefined || flags.failLabels !== undefined) {
    const passLabels = parseLabels(flags.passLabels) ?? stringsOf(base.passing_labels);
    const passSet = new Set(passLabels);
    const failLabels =
      parseLabels(flags.failLabels) ??
      stringsOf(base.labels).filter((label) => !passSet.has(label));
    next.passing_labels = passLabels;
    next.labels = mergeLabelGroups(passLabels, failLabels);
  }
  if (flags.minScore !== undefined || flags.maxScore !== undefined) {
    const range = Array.isArray(base.range) ? base.range : [];
    next.range = requireRange(
      flags.minScore ?? Number(range[0]),
      flags.maxScore ?? Number(range[1]),
    );
  }
  if (flags.passThreshold !== undefined) next.pass_threshold = flags.passThreshold;
  if (flags.code !== undefined || flags.codeFile !== undefined) {
    next.code = resolveTextOption("--code", flags.code, flags.codeFile);
  }
  return next;
}

/** Which flags of a dimension update touch the grader configuration (not only the group name). */
export function hasConfigChanges(flags: DimensionFlags): boolean {
  return (
    flags.description !== undefined ||
    flags.judgeTargetId !== undefined ||
    flags.prompt !== undefined ||
    flags.promptFile !== undefined ||
    flags.passLabels !== undefined ||
    flags.failLabels !== undefined ||
    flags.minScore !== undefined ||
    flags.maxScore !== undefined ||
    flags.passThreshold !== undefined ||
    flags.code !== undefined ||
    flags.codeFile !== undefined ||
    flags.samples !== undefined
  );
}

/** executeGrader inputs: one CHATML entry per JSONL sample line. */
export function buildExecuteInputs(path: string): Record<string, unknown>[] {
  return readJsonlRecords(path).map((record) => ({ sampleFormat: "CHATML", ...record }));
}
