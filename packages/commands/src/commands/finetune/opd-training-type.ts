/**
 * Shared `--training-type` option for `finetune opd run` / `finetune opd params`.
 *
 * One definition, parsed once per invocation; preview (`--dry-run`), both
 * parameter queries (hyper / resource) and the create POST must all reuse the
 * same resolved value so the parameter schema and the submitted body never
 * disagree. The CLI decides the request type: it is never inferred from
 * hyper-parameters, and an unknown value fails before any network call.
 */
import type { FlagsDef, LocalizedText } from "bailian-cli-core";

/** CLI option value → server `training_type`. Omitted = full-parameter OPD. */
export const OPD_TRAINING_TYPES = {
  "pg-opd": "pg_opd",
  "pg-opd-lora": "pg_opd_lora",
} as const;

export type OpdTrainingTypeOption = keyof typeof OPD_TRAINING_TYPES;
export type OpdTrainingType = (typeof OPD_TRAINING_TYPES)[OpdTrainingTypeOption];

export const DEFAULT_OPD_TRAINING_TYPE: OpdTrainingType = "pg_opd";

/** LoRA-only hyper-parameters; meaningless (and rejected server-side) for pg_opd. */
export const OPD_LORA_HYPER_KEYS: readonly string[] = [
  "lora_rank",
  "lora_alpha",
  "lora_dropout",
  "lora_target_modules",
];

export const OPD_TRAINING_TYPE_FLAG = {
  type: "string",
  valueHint: "<pg-opd|pg-opd-lora>",
  choices: Object.keys(OPD_TRAINING_TYPES) as OpdTrainingTypeOption[],
  description: {
    "en-US":
      "Training type: pg-opd (full-parameter, default) or pg-opd-lora (LoRA efficient training). Sets the request-level training_type; LoRA hyper-parameters (lora_rank, lora_alpha, lora_dropout, lora_target_modules) are passed through --hp as-is.",
    "zh-CN":
      "训练方式：pg-opd（全参，默认）或 pg-opd-lora（LoRA 高效训练）。决定请求顶层 training_type；LoRA 超参（lora_rank、lora_alpha、lora_dropout、lora_target_modules）按原样经 --hp 传入。",
  },
} satisfies FlagsDef[string];

/** Resolve the flag value; `undefined` keeps full-parameter training. */
export function resolveOpdTrainingType(value: string | undefined): OpdTrainingType {
  if (value === undefined) return DEFAULT_OPD_TRAINING_TYPE;
  const resolved = (OPD_TRAINING_TYPES as Record<string, OpdTrainingType>)[value];
  if (resolved === undefined) {
    // parseFlags already rejects values outside `choices`; this guards direct
    // callers and keeps the failure mode explicit instead of silently defaulting.
    throw new Error(`unknown OPD training type "${value}"`);
  }
  return resolved;
}

/** Bilingual warning text for hyper-parameters that do not belong to the chosen type. */
export function opdMismatchedHyperParameterWarning(
  trainingType: OpdTrainingType,
  keys: readonly string[],
  localize: (text: LocalizedText) => string,
): string {
  return localize({
    "en-US": `Hyper-parameters ${keys.join(", ")} do not belong to training_type=${trainingType}; they are sent as-is and the server may reject the request. LoRA parameters (lora_rank, lora_alpha, lora_dropout, lora_target_modules) require --training-type pg-opd-lora; training_type itself is set by --training-type, never as a hyper-parameter.`,
    "zh-CN": `超参 ${keys.join(", ")} 不属于 training_type=${trainingType}，将按原样发送，服务端可能拒绝。LoRA 参数（lora_rank、lora_alpha、lora_dropout、lora_target_modules）需要 --training-type pg-opd-lora；training_type 由 --training-type 设置，不要作为超参传入。`,
  });
}
