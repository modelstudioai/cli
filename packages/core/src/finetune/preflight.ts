/**
 * Finetune job-level pre-flight checks.
 *
 * Sibling to `capability.ts` (the model-capability pre-flight). These checks
 * are NOT dataset-format validations — they consume the per-file validation
 * output (e.g. `stats.totalRecords` from `validateDataset`) together with
 * job-level inputs (hyper-parameters) and decide whether a job is submittable.
 * Format/structure checks live in `dataset/validate/`; these live here because
 * they depend on concerns the format validators must never know about.
 *
 * Consistency with the validate architecture: a failing check returns a
 * `ValidationIssue` (same shape, stable `code`, `error` severity) so callers
 * surface it through the same `BailianError` + issue-list convention used by
 * `bl dataset upload` / `bl dataset validate`. The trigger stays inline in
 * `finetune create` (the only call site today) — that's the job-level boundary.
 */
import type { ValidationIssue } from "../dataset/validate/types.ts";
import type { FineTuneParamHyperParam } from "./types.ts";

/** Stable issue code for "too few training samples for the batch size". */
export const INSUFFICIENT_SAMPLES_CODE = "INSUFFICIENT_SAMPLES";

export interface BatchSizeGateInput {
  /**
   * Total training-sample count across all `--datasets` files. Sourced from
   * `validateDataset`'s `stats.totalRecords` (summed per file). The gate only
   * fires when this is known — i.e. every dataset token was a local file that
   * was validated; bare file-id tokens yield no count and fall through to the
   * platform.
   */
  recordCount: number;
  /** Effective batch_size from the user override or the model-specific service default. */
  batchSize: number;
}

export interface BatchSizeGateResult {
  ok: boolean;
  /** Present when `!ok`, in the same shape `validateDataset` issues use. */
  issue?: ValidationIssue;
  /** Actionable guidance; callers surface it as the `BailianError` detail. */
  hint?: string;
}

/**
 * Pre-flight the platform's "training samples must exceed batch_size" rule.
 *
 * The platform rejects a job whose number of training samples is not greater
 * than batch_size, but only surfaces that ~10 minutes into the run (after data
 * processing). This gate fails fast, before upload or quota consumption.
 *
 * Conservative by design — never false-positives: with the platform's default
 * 0.9 train split, training samples = 0.9 * recordCount <= recordCount, so
 * `recordCount <= batchSize` implies training samples <= batchSize implies
 * certain platform failure. Borderline counts (records just above batchSize)
 * may still fail on the platform; that's an acceptable false negative for a
 * pre-check, and the hint nudges users to leave margin for the split.
 */
export function preflightBatchSizeGate(input: BatchSizeGateInput): BatchSizeGateResult {
  const { recordCount, batchSize } = input;
  if (recordCount > batchSize) return { ok: true };
  return {
    ok: false,
    issue: {
      severity: "error",
      code: INSUFFICIENT_SAMPLES_CODE,
      message: `Training dataset has ${recordCount} sample(s), which is not greater than batch_size (${batchSize}).`,
    },
    hint: [
      "The platform requires the number of training samples to exceed batch_size.",
      "Options:",
      "  • add more data (recommended: comfortably more than batch_size, since the",
      "    platform also holds back a default 0.9 train split),",
      "  • lower --batch-size within the range published for this model and training type.",
    ].join("\n"),
  };
}

/** Stable issue code for the decision-model sample-count rule. */
export const INSUFFICIENT_DECISION_SAMPLES_CODE = "INSUFFICIENT_DECISION_SAMPLES";

export interface DecisionSampleGateInput {
  /** Whether a separate validation dataset was supplied (`--validations`). */
  hasValidation: boolean;
  /**
   * Training-sample count, when known (every `--datasets` token was a local
   * file). Undefined for bare file-id flows — that part of the check is then
   * left to the platform.
   */
  trainingRecordCount?: number;
  /** Validation-sample count, when known. Same fall-through as training. */
  validationRecordCount?: number;
  /** Effective batch_size from the user override or the service default. */
  batchSize: number;
}

/**
 * Pre-flight the decision model's sample-count rule (documented FAQ):
 *   - with a separate validation dataset: train ≥ batch_size AND val ≥ batch_size;
 *   - training only: train ≥ batch_size × 10.
 *
 * Unlike the generic text gate this is a "≥" rule and covers the validation
 * set too. Conservative by design: each part only fires when its record count
 * is known (local files, non dry-run); bare file-id tokens fall through to the
 * platform rather than risk a false positive.
 */
export function preflightDecisionSampleGate(input: DecisionSampleGateInput): BatchSizeGateResult {
  const { hasValidation, trainingRecordCount, validationRecordCount, batchSize } = input;
  const trainingMinimum = hasValidation ? batchSize : batchSize * 10;
  const failuresEnglish: string[] = [];
  const failuresChinese: string[] = [];

  if (trainingRecordCount !== undefined && trainingRecordCount < trainingMinimum) {
    failuresEnglish.push(
      `training dataset has ${trainingRecordCount} sample(s), requires at least ${trainingMinimum}`,
    );
    failuresChinese.push(`训练集仅 ${trainingRecordCount} 条样本，至少需要 ${trainingMinimum} 条`);
  }
  if (hasValidation && validationRecordCount !== undefined && validationRecordCount < batchSize) {
    failuresEnglish.push(
      `validation dataset has ${validationRecordCount} sample(s), requires at least ${batchSize}`,
    );
    failuresChinese.push(`验证集仅 ${validationRecordCount} 条样本，至少需要 ${batchSize} 条`);
  }

  if (failuresEnglish.length === 0) return { ok: true };
  return {
    ok: false,
    issue: {
      severity: "error",
      code: INSUFFICIENT_DECISION_SAMPLES_CODE,
      message: `Decision model sample-count check failed: ${failuresEnglish.join("; ")}. / 决策模型样本数检查未通过：${failuresChinese.join("；")}。`,
    },
    hint: [
      "The decision model requires: with a separate validation dataset, both train and validation",
      "samples ≥ batch_size; with training data only, samples ≥ batch_size × 10.",
      "Options:",
      "  • add more data (recommended: hundreds of samples),",
      "  • lower --batch-size within the range published for this model.",
      "决策模型要求：单独上传验证集时，训练集与验证集样本数均不小于 batch_size；仅上传训练集时，",
      "样本数不少于 batch_size × 10。建议补充数据（推荐上百条）或在模型允许范围内调低 --batch-size。",
    ].join("\n"),
  };
}

export type FineTuneHyperParameterIssueCode =
  | "unsupported"
  | "not_editable"
  | "invalid_type"
  | "not_supported"
  | "out_of_range"
  | "invalid_step"
  | "not_power_of_two";

export interface FineTuneHyperParameterIssue {
  parameter: string;
  value: unknown;
  code: FineTuneHyperParameterIssueCode;
  expected?: string;
}

function numericValue(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function isStepAligned(value: number, origin: number, step: number): boolean {
  const quotient = (value - origin) / step;
  return Math.abs(quotient - Math.round(quotient)) < 1e-9;
}

export interface FineTuneHyperParameterValidationOptions {
  /** Apply the platform integer-batch rule only in training scopes known to use it. */
  integerBatchSizePowerOfTwo?: boolean;
}

export function validateFineTuneHyperParameterOverrides(
  schema: FineTuneParamHyperParam[],
  overrides: Record<string, unknown>,
  options: FineTuneHyperParameterValidationOptions = {},
): FineTuneHyperParameterIssue[] {
  const definitions = new Map(
    schema.flatMap((parameter) => (parameter.name ? [[parameter.name, parameter] as const] : [])),
  );
  const issues: FineTuneHyperParameterIssue[] = [];

  for (const [parameter, value] of Object.entries(overrides)) {
    const definition = definitions.get(parameter);
    if (!definition) {
      issues.push({ parameter, value, code: "unsupported" });
      continue;
    }
    if (definition.editable === false) {
      issues.push({ parameter, value, code: "not_editable" });
      continue;
    }

    const serialized = String(value);
    const supportedValues = definition.support_values ?? [];
    if (supportedValues.length > 0 && !supportedValues.includes(serialized)) {
      issues.push({
        parameter,
        value,
        code: "not_supported",
        expected: supportedValues.join(", "),
      });
      continue;
    }

    const range = definition.data_range ?? [];
    const numericType =
      definition.type === "number" ||
      definition.type === "intInputNumber" ||
      definition.type === "floatInputNumber" ||
      range.length === 2 ||
      definition.step !== undefined;
    if (numericType) {
      const numeric = numericValue(value);
      if (
        numeric === undefined ||
        (definition.type === "intInputNumber" && !Number.isInteger(numeric))
      ) {
        issues.push({
          parameter,
          value,
          code: "invalid_type",
          expected: definition.type === "intInputNumber" ? "integer" : "number",
        });
        continue;
      }

      const minimum = numericValue(range[0]);
      const maximum = numericValue(range[1]);
      const belowMinimum =
        minimum !== undefined &&
        (definition.left_range === "exclude" ? numeric <= minimum : numeric < minimum);
      const aboveMaximum =
        maximum !== undefined &&
        (definition.right_range === "exclude" ? numeric >= maximum : numeric > maximum);
      if (belowMinimum || aboveMaximum) {
        const left = definition.left_range === "exclude" ? "(" : "[";
        const right = definition.right_range === "exclude" ? ")" : "]";
        issues.push({
          parameter,
          value,
          code: "out_of_range",
          expected: `${left}${range[0]}, ${range[1]}${right}`,
        });
        continue;
      }

      if (
        definition.step !== undefined &&
        definition.step > 0 &&
        !isStepAligned(numeric, minimum ?? 0, definition.step)
      ) {
        issues.push({
          parameter,
          value,
          code: "invalid_step",
          expected: `step ${definition.step} from ${minimum ?? 0}`,
        });
        continue;
      }

      if (
        parameter === "batch_size" &&
        options.integerBatchSizePowerOfTwo === true &&
        definition.type === "intInputNumber" &&
        (numeric <= 0 || !Number.isInteger(Math.log2(numeric)))
      ) {
        issues.push({
          parameter,
          value,
          code: "not_power_of_two",
          expected: "a positive power of two",
        });
      }
      continue;
    }

    if (
      value === null ||
      typeof value === "object" ||
      (definition.type === "input" && serialized.trim() === "")
    ) {
      issues.push({
        parameter,
        value,
        code: "invalid_type",
        expected: definition.type ?? "scalar",
      });
    }
  }

  return issues;
}

export type FineTuneSchemaValueSource = "schema_default" | "schema_recommend";

export interface FineTuneSchemaNumericValue {
  value: number;
  source: FineTuneSchemaValueSource;
}

/** Resolve a numeric schema value without confusing a recommendation with a default. */
export function resolveFineTuneHyperParameterDefaultNumber(
  schema: FineTuneParamHyperParam[],
  parameter: string,
): FineTuneSchemaNumericValue | undefined {
  const definition = schema.find((candidate) => candidate.name === parameter);
  const defaultValue = numericValue(definition?.defaultValue);
  if (defaultValue !== undefined) return { value: defaultValue, source: "schema_default" };
  const recommendedValue = numericValue(definition?.recommend_value);
  if (recommendedValue !== undefined)
    return { value: recommendedValue, source: "schema_recommend" };
  return undefined;
}

export function getFineTuneHyperParameterDefaultNumber(
  schema: FineTuneParamHyperParam[],
  parameter: string,
): number | undefined {
  return resolveFineTuneHyperParameterDefaultNumber(schema, parameter)?.value;
}
