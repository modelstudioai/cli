/**
 * Validator types — the registry contract that every format adheres to.
 *
 * Design (Plan B from the architecture review):
 *  - A `ValidatorSpec` is a plain object, not a class. Adding a new format =
 *    one new file exporting one constant + one line in the registry.
 *  - Common pre-flight checks (existence, size, extension) live in `common.ts`
 *    and are applied by `validateDataset` before the format-specific validator
 *    runs, so individual specs only handle structural concerns.
 */

export interface ValidateOpts {
  /** When true, validators should do exhaustive checks (e.g. parse every line). */
  fullValidate?: boolean;
  /** Optional max bytes override (defaults to 300MB at the registry level). */
  maxBytes?: number;
  /** Optional abort signal for long-running scans. */
  signal?: AbortSignal;
  /**
   * Record-schema selector for formats that carry more than one schema under
   * the same extension. Today only the `.jsonl` ChatML family honors it:
   *   - `"chatml"` — `{messages: [...]}` (SFT). `chosen`/`rejected` ignored.
   *   - `"dpo"`    — `{messages: [...], chosen: {role,content}, rejected: {...}}`.
   *                   Every record MUST carry `chosen` + `rejected`.
   *   - `"cpt"`    — `{text: "..."}` (continual pre-training). Raw text only,
   *                   no `messages[]`.
   *   - `"decision"` — `{state:{content}, questions:{...}}`（决策模型训练数据）。
   *   - `undefined` — auto-detect per record: a record with `state`/`questions`
   *                   is validated as decision data, one with `chosen` or
   *                   `rejected` as DPO, one with `text` (and no `messages`) as
   *                   CPT, otherwise as ChatML.
   * `finetune create` sets this from `--training-type` (dpo* → "dpo",
   * cpt → "cpt") so a malformed dataset fails at validate time, not on the
   * platform ten minutes in.
   */
  schema?: DatasetSchema;

  /**
   * Model identifier (`--model`) forwarded for schema-agnostic cross-checks —
   * e.g. the video validator uses it to verify a `kf2v` model is paired with
   * first+last-frame data, and the zip validator grades the TTS 30-minute
   * duration gate (error for the qwen-audio-tts family, warning otherwise).
   * Optional: absent for bare file-id flows.
   */
  model?: string;
}

/** The schemas a `.jsonl` record can be validated against. */
export type DatasetSchema =
  | "chatml"
  | "dpo"
  | "cpt"
  | "decision"
  | "tts"
  | "tts-eval"
  | "image"
  | "video";

export type ValidationSeverity = "error" | "warning";

export interface ValidationIssue {
  severity: ValidationSeverity;
  /** Stable machine-readable key, e.g. "EMPTY_FILE", "MALFORMED_JSON". */
  code: string;
  /** Human-readable message. */
  message: string;
  /** 1-indexed line number for line-oriented formats. */
  line?: number;
  /** Optional path inside the offending row, e.g. "messages[2].role". */
  path?: string;
  /** Logical file inside a multi-file (ZIP) dataset the issue belongs to, e.g. "data.jsonl". */
  file?: string;
}

export interface ValidationStats {
  /** Total observed records (rows / samples / messages, depending on format). */
  totalRecords?: number;
  /** Records actually deep-checked (sampled). */
  sampledRecords?: number;
  /** Total file bytes. */
  bytes?: number;
  /** Wall time spent in the scan (ms). */
  durationMs?: number;
  /** Estimated total WAV audio seconds (TTS ZIP validation, header-based). */
  audioSeconds?: number;
  /** WAV file count observed (TTS ZIP validation). */
  wavCount?: number;
}

export interface ValidationResult {
  valid: boolean;
  format: string;
  filePath: string;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  stats: ValidationStats;
}

export interface ValidatorSpec {
  /** Human-readable format identifier, e.g. "jsonl". */
  format: string;
  /** Lower-cased file extensions handled by this validator (include dot). */
  extensions: string[];
  /** Format-specific check. Pre-flight (existence/size) is applied by the registry. */
  validate(filePath: string, opts: ValidateOpts): Promise<ValidationResult>;
}
