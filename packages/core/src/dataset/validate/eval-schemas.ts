/**
 * Evaluation set schemas: the single source of truth mapping CLI `--schema` values to the
 * console `datasetGroupType` and the evaluation scenario. Shared by dataset validate/create/groups
 * and the eval commands.
 */

export const EVAL_PROMPT_COMPLETION_MAX_BYTES = 20 * 1024 * 1024;
export const EVAL_CHATML_MAX_BYTES = 200 * 1024 * 1024;
export const EVAL_MULTIMODAL_ZIP_MAX_BYTES = 2 * 1024 * 1024 * 1024;

export type EvalDatasetSchema =
  | "eval-prompt-completion"
  | "eval-chatml"
  | "eval-vision"
  | "eval-text-to-image"
  | "eval-image-to-image"
  | "eval-video-first-frame"
  | "eval-video-first-last-frame";

export interface EvalDatasetSchemaSpec {
  /** Console dataset group type (datasetGroupType / datasetType). */
  datasetGroupType: number;
  /** Accepted file extensions (lowercase, with the leading dot). */
  extensions: string[];
  maxBytes: number;
  format: "jsonl" | "zip" | "spreadsheet";
  /** Evaluation scenario (CLI `--scenario` value) this schema belongs to. */
  scenario: string;
}

export const EVAL_DATASET_SCHEMAS: Record<EvalDatasetSchema, EvalDatasetSchemaSpec> = {
  "eval-prompt-completion": {
    datasetGroupType: 2,
    extensions: [".xls", ".xlsx"],
    maxBytes: EVAL_PROMPT_COMPLETION_MAX_BYTES,
    format: "spreadsheet",
    scenario: "text-generation",
  },
  "eval-chatml": {
    datasetGroupType: 17,
    extensions: [".jsonl", ".xls", ".xlsx"],
    maxBytes: EVAL_CHATML_MAX_BYTES,
    format: "jsonl",
    scenario: "text-generation",
  },
  "eval-vision": {
    datasetGroupType: 18,
    extensions: [".zip"],
    maxBytes: EVAL_MULTIMODAL_ZIP_MAX_BYTES,
    format: "zip",
    scenario: "vision-understanding",
  },
  "eval-text-to-image": {
    datasetGroupType: 22,
    extensions: [".zip"],
    maxBytes: EVAL_MULTIMODAL_ZIP_MAX_BYTES,
    format: "zip",
    scenario: "text-to-image",
  },
  "eval-image-to-image": {
    datasetGroupType: 23,
    extensions: [".zip"],
    maxBytes: EVAL_MULTIMODAL_ZIP_MAX_BYTES,
    format: "zip",
    scenario: "image-to-image",
  },
  "eval-video-first-frame": {
    datasetGroupType: 19,
    extensions: [".zip"],
    maxBytes: EVAL_MULTIMODAL_ZIP_MAX_BYTES,
    format: "zip",
    scenario: "image-to-video-first-frame",
  },
  "eval-video-first-last-frame": {
    datasetGroupType: 20,
    extensions: [".zip"],
    maxBytes: EVAL_MULTIMODAL_ZIP_MAX_BYTES,
    format: "zip",
    scenario: "image-to-video-first-last-frame",
  },
};

export const EVAL_DATASET_SCHEMA_NAMES = Object.keys(EVAL_DATASET_SCHEMAS) as EvalDatasetSchema[];

/** Evaluation scenarios (CLI `--scenario` values), in EVAL_DATASET_SCHEMAS order. */
export const EVAL_DATASET_SCENARIOS: readonly string[] = [
  ...new Set(EVAL_DATASET_SCHEMA_NAMES.map((schema) => EVAL_DATASET_SCHEMAS[schema].scenario)),
];

/** `--scenario` → every datasetGroupType under that scenario; an unknown scenario yields an empty array. */
export function evalGroupTypesByScenario(scenario: string): number[] {
  return EVAL_DATASET_SCHEMA_NAMES.filter(
    (schema) => EVAL_DATASET_SCHEMAS[schema].scenario === scenario,
  ).map((schema) => EVAL_DATASET_SCHEMAS[schema].datasetGroupType);
}

export function isEvalDatasetSchema(value: string | undefined): value is EvalDatasetSchema {
  return value !== undefined && Object.hasOwn(EVAL_DATASET_SCHEMAS, value);
}

/** `datasetType` → evaluation set schema; undefined when it is not an evaluation type (e.g. a training set). */
export function evalSchemaByGroupType(datasetGroupType: unknown): EvalDatasetSchema | undefined {
  return EVAL_DATASET_SCHEMA_NAMES.find(
    (schema) => EVAL_DATASET_SCHEMAS[schema].datasetGroupType === datasetGroupType,
  );
}
