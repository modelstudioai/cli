/**
 * Configuration-driven local pre-validation.
 *
 * Flow for a JSONL (singleFile) or ZIP (multiFile) input:
 *   1. file layout — required logical files of a multi-file dataset exist;
 *   2. import-source rules for local upload (`dataSourceConfig["2"]`): enabled,
 *      extension list and the backend-computed single-file cap `max_size`;
 *   3. type — the explicit `--schema` type, or recognition from the first
 *      record of the main file via `detectionRule` (see detect.ts);
 *   4. public JSON Schema of each logical file against the (sampled) records;
 *   5. registered specialized checks — when the type's `name` is one of the
 *      legacy schema names, the original checker runs as well so a type that
 *      keeps a legacy name keeps its legacy semantics.
 *
 * The CLI does not read `kind` / `separateValidationFormat`, does not decide
 * training vs validation format and never emits `isValid`: conditional schemas
 * and server-side private checks remain with the platform. A local pass is
 * therefore not a guarantee that the formal import succeeds.
 */
import { createReadStream, existsSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { createInterface } from "node:readline";
import type { ValidateFunction } from "ajv";
import { BailianError } from "../../errors/base.ts";
import { ExitCode } from "../../errors/codes.ts";
import { validateDataset } from "../validate/registry.ts";
import { makeIssue, pickSampleLines } from "../validate/common.ts";
import { collectZipEntries, openZipAndFindEntry } from "../validate/zip.ts";
import type {
  DatasetSchema,
  ValidationIssue,
  ValidationResult,
  ValidationStats,
} from "../validate/types.ts";
import {
  detectDatasetType,
  type DatasetFileLayout,
  type DatasetTypeDetectionOutcome,
} from "./detect.ts";
import { createJsonSchemaValidator, type JsonSchemaValidator } from "./ajv.ts";
import type { DatasetSchemaSelection } from "./resolve.ts";
import type { DatasetTypeConfig, DatasetTypeConfigEntry, DatasetTypeFileRule } from "./types.ts";

export type { DatasetFileLayout };

export interface TypeConfigValidateOptions {
  fullValidate?: boolean;
  signal?: AbortSignal;
  /** Model for schema-agnostic cross-checks of the registered legacy checker. */
  model?: string;
  /** Legacy size cap override (ignored when the configuration supplies max_size). */
  maxBytes?: number;
}

export interface DatasetTypeRef {
  numCode?: number;
  name: string;
  /** "detected": recognized from the first record; "schema": chosen by --schema. */
  source: "detected" | "schema" | "legacy";
  layout: DatasetFileLayout;
}

export interface TypeConfigValidateResult extends ValidationResult {
  type?: DatasetTypeRef;
  /** Snapshot metadata so the user can tell a stale configuration apart. */
  config?: { fetchedAt: string; stale: boolean };
}

const LEGACY_SCHEMA_NAMES: readonly DatasetSchema[] = [
  "chatml",
  "dpo",
  "cpt",
  "decision",
  "tts",
  "tts-eval",
  "image",
  "video",
];
const MAX_ISSUES = 30;
const LOCAL_UPLOAD_SOURCE = "2";
const MAIN_FILE_NAME = "data.jsonl";

const schemaValidatorCache = new WeakMap<object, ValidateFunction | Error>();
let schemaAjv: JsonSchemaValidator | undefined;

function publicSchemaValidator(schema: Record<string, unknown>): ValidateFunction | Error {
  const cached = schemaValidatorCache.get(schema);
  if (cached) return cached;
  schemaAjv ??= createJsonSchemaValidator();
  let compiled: ValidateFunction | Error;
  try {
    compiled = schemaAjv.compile(schema);
  } catch (error) {
    compiled = new Error(error instanceof Error ? error.message : String(error));
  }
  schemaValidatorCache.set(schema, compiled);
  return compiled;
}

/** "2GB" / "300MB" / "1048576" → bytes; `undefined` when unparseable. */
export function parseSizeWithUnit(value: string | number | undefined): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : undefined;
  if (typeof value !== "string") return undefined;
  const match = /^\s*([\d.]+)\s*(B|KB|MB|GB|TB)?\s*$/i.exec(value);
  if (!match) return undefined;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return undefined;
  const unit = (match[2] ?? "B").toUpperCase();
  const factors: Record<string, number> = {
    B: 1,
    KB: 1024,
    MB: 1024 ** 2,
    GB: 1024 ** 3,
    TB: 1024 ** 4,
  };
  const factor = factors[unit];
  return amount * factor;
}

export function datasetFileLayout(filePath: string): DatasetFileLayout | undefined {
  const extension = extname(filePath).toLowerCase();
  if (extension === ".jsonl") return "singleFile";
  if (extension === ".zip") return "multiFile";
  return undefined;
}

async function* jsonlFileLines(filePath: string): AsyncGenerator<string> {
  const stream = createReadStream(filePath, { encoding: "utf8" });
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of reader) yield line;
}

async function* zipEntryLines(zipPath: string, entryName: string): AsyncGenerator<string> {
  const { entry, zipfile } = await openZipAndFindEntry(zipPath, entryName);
  const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
    zipfile.openReadStream(entry, (error, readStream) => {
      if (error || !readStream) {
        zipfile.close();
        reject(new Error(`Failed to read ${entryName}: ${error?.message ?? "unknown error"}`));
        return;
      }
      resolve(readStream);
    });
  });
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of reader) yield line;
  } finally {
    zipfile.close();
  }
}

interface FirstRecordOutcome {
  status: "ok" | "empty" | "unparseable" | "not-object" | "read-error";
  record?: unknown;
  line?: number;
  message?: string;
}

/** Read the first non-blank record; later lines are never consulted for recognition. */
async function readFirstRecord(lines: AsyncIterable<string>): Promise<FirstRecordOutcome> {
  let lineNumber = 0;
  for await (const raw of lines) {
    lineNumber += 1;
    const line = raw.trim();
    if (line.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      return {
        status: "unparseable",
        line: lineNumber,
        message: error instanceof Error ? error.message : String(error),
      };
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { status: "not-object", line: lineNumber };
    }
    return { status: "ok", record: parsed, line: lineNumber };
  }
  return { status: "empty" };
}

async function countNonBlankLines(lines: AsyncIterable<string>): Promise<number> {
  let total = 0;
  for await (const raw of lines) {
    if (raw.trim().length > 0) total += 1;
  }
  return total;
}

function fileRules(entry: DatasetTypeConfigEntry): DatasetTypeFileRule[] {
  return Array.isArray(entry.fileLayout?.files) ? entry.fileLayout.files : [];
}

/** The logical file whose records are recognized and validated; the ZIP main file by default. */
function mainFileRule(entry: DatasetTypeConfigEntry): DatasetTypeFileRule | undefined {
  const rules = fileRules(entry);
  return (
    rules.find((rule) => typeof rule.path === "string" && rule.path.endsWith(MAIN_FILE_NAME)) ??
    rules.find((rule) => rule.path === undefined) ??
    (rules.length === 1 ? rules[0] : undefined)
  );
}

function mainFileName(entry: DatasetTypeConfigEntry): string {
  const path = mainFileRule(entry)?.path;
  return typeof path === "string" && path.length > 0 ? path : MAIN_FILE_NAME;
}

function hasEntry(entries: string[], path: string): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\//, "");
  return entries.some((entry) => entry === normalized || entry.endsWith(`/${normalized}`));
}

function formatAjvErrors(validator: ValidateFunction): string[] {
  return (validator.errors ?? []).map((failure) =>
    `${failure.instancePath || "/"} ${failure.message ?? "is invalid"}`.trim(),
  );
}

function baseResult(
  filePath: string,
  issues: ValidationIssue[],
  stats: ValidationStats,
): ValidationResult {
  return {
    valid: !issues.some((issue) => issue.severity === "error"),
    format: extname(filePath).toLowerCase() === ".zip" ? "zip" : "jsonl",
    filePath,
    errors: issues.filter((issue) => issue.severity === "error"),
    warnings: issues.filter((issue) => issue.severity === "warning"),
    stats,
  };
}

function detectionFailure(
  filePath: string,
  outcome: Exclude<DatasetTypeDetectionOutcome, { status: "matched" }>,
): ValidationIssue[] {
  switch (outcome.status) {
    case "ambiguous":
      return [
        makeIssue(
          "error",
          "DATASET_TYPE_AMBIGUOUS",
          `The first record matches several dataset types at priority ${outcome.priority}: ${outcome.candidates.map((entry) => `${entry.numCode} (${entry.name})`).join(", ")}. Pass --schema <name|numCode> to choose one.`,
        ),
      ];
    case "unrecognized":
      return [
        makeIssue(
          "error",
          "DATASET_TYPE_UNRECOGNIZED",
          outcome.considered === 0
            ? `The type configuration defines no detection rule for this file layout; pass --schema <name|numCode> to select the dataset type.`
            : `The first record matches no detection rule (${outcome.considered} candidate type(s) checked). Pass --schema <name|numCode> to select the dataset type, or fix the first record.`,
        ),
      ];
    case "rule-error":
      return [
        makeIssue(
          "error",
          "DATASET_TYPE_RULE_ERROR",
          `Type pre-validation could not run: ${outcome.message}. Refresh the type configuration (bl auth login --console) and retry.`,
        ),
      ];
  }
}

/**
 * Validate one input against the configuration. A legacy `--schema` alias keeps
 * the original checker end to end; everything else goes through the rules.
 */
export async function validateDatasetByTypeConfig(
  filePath: string,
  selection: DatasetSchemaSelection,
  config: DatasetTypeConfig | undefined,
  options: TypeConfigValidateOptions = {},
  snapshot?: { fetchedAt: string; stale: boolean },
): Promise<TypeConfigValidateResult> {
  const start = Date.now();
  const layout = datasetFileLayout(filePath);
  const finish = (result: ValidationResult, type?: DatasetTypeRef): TypeConfigValidateResult => ({
    ...result,
    stats: { ...result.stats, durationMs: Date.now() - start },
    ...(type ? { type } : {}),
    ...(snapshot ? { config: { fetchedAt: snapshot.fetchedAt, stale: snapshot.stale } } : {}),
  });

  if (selection.mode === "legacy") {
    const legacy = await validateDataset(filePath, {
      fullValidate: options.fullValidate,
      schema: selection.schema,
      model: options.model,
      signal: options.signal,
      ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
    });
    return finish(legacy, {
      name: selection.alias,
      source: "legacy",
      layout: layout ?? "singleFile",
    });
  }

  if (!config) {
    throw new BailianError(
      "Dataset type configuration is required for this validation but is not available.",
      ExitCode.GENERAL,
      "Run bl auth login --console once to cache the configuration, or pass a legacy --schema alias (chatml, dpo, cpt, decision, tts, tts-eval, image, video). / 缺少数据集类型配置：请先 bl auth login --console 缓存配置，或使用旧版 --schema 别名。",
    );
  }
  if (!layout) {
    throw new BailianError(
      `Configuration-driven validation supports .jsonl and .zip files, got "${basename(filePath)}".`,
      ExitCode.USAGE,
      "Pass a legacy --schema alias for other formats. / 其他格式请使用旧版 --schema 别名。",
    );
  }

  const issues: ValidationIssue[] = [];
  if (!existsSync(filePath)) {
    throw new BailianError(`File not found: ${filePath}`, ExitCode.USAGE);
  }
  const bytes = statSync(filePath).size;
  const mainLabel = (entry: DatasetTypeConfigEntry) =>
    layout === "multiFile" ? mainFileName(entry) : basename(filePath);

  // Lines of the main file; ZIP reading errors surface as read-error outcomes.
  const linesFor = async (entry: DatasetTypeConfigEntry): Promise<AsyncGenerator<string>> => {
    if (layout === "singleFile") return jsonlFileLines(filePath);
    return zipEntryLines(filePath, mainFileName(entry));
  };

  // The explicit type, if any; recognition fills it otherwise.
  let entry: DatasetTypeConfigEntry | undefined;
  if (selection.mode === "config") entry = selection.entry;

  // 3. Recognition from the first record when no explicit type was given.
  let firstRecord: unknown;
  let firstRecordFile = layout === "multiFile" ? MAIN_FILE_NAME : basename(filePath);
  const explicitMain = entry ? mainFileName(entry) : MAIN_FILE_NAME;
  const firstOutcome = await (async () => {
    try {
      return await readFirstRecord(
        layout === "singleFile" ? jsonlFileLines(filePath) : zipEntryLines(filePath, explicitMain),
      );
    } catch (error) {
      return {
        status: "read-error" as const,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  })();
  if (firstOutcome.status !== "ok") {
    const message =
      firstOutcome.status === "empty"
        ? `The main file (${explicitMain}) contains no non-blank record.`
        : firstOutcome.status === "unparseable"
          ? `The first record of ${explicitMain} (line ${firstOutcome.line}) is not valid JSON: ${firstOutcome.message}.`
          : firstOutcome.status === "not-object"
            ? `The first record of ${explicitMain} (line ${firstOutcome.line}) is not a JSON object.`
            : `Cannot read the main file (${explicitMain}): ${firstOutcome.message}.`;
    return finish(
      baseResult(
        filePath,
        [makeIssue("error", "DATASET_FIRST_RECORD_UNREADABLE", message, { file: firstRecordFile })],
        {
          bytes,
          totalRecords: 0,
          sampledRecords: 0,
        },
      ),
    );
  }
  firstRecord = firstOutcome.record;

  if (!entry) {
    const outcome = detectDatasetType(config, layout, firstRecord);
    if (outcome.status !== "matched") {
      return finish(
        baseResult(filePath, detectionFailure(filePath, outcome), {
          bytes,
          totalRecords: 0,
          sampledRecords: 0,
        }),
      );
    }
    entry = outcome.entry;
    firstRecordFile = mainLabel(entry);
  }

  // 4. Layout rules (multi-file) and local-upload rules for the resolved type.
  if (layout === "multiFile") {
    const entries = await collectZipEntries(filePath);
    for (const rule of fileRules(entry)) {
      if (rule.required === false || typeof rule.path !== "string") continue;
      if (!hasEntry(entries, rule.path)) {
        issues.push(
          makeIssue(
            "error",
            "DATASET_FILE_MISSING",
            `Required file "${rule.path}" is missing from the ZIP archive.`,
            { file: rule.path },
          ),
        );
      }
    }
  }
  const sourceRule = entry.dataSourceConfig?.[LOCAL_UPLOAD_SOURCE];
  if (sourceRule?.enabled === false) {
    issues.push(
      makeIssue(
        "error",
        "DATASET_UPLOAD_DISABLED",
        `Type ${entry.numCode} (${entry.name}) does not accept local uploads.`,
      ),
    );
  }
  if (Array.isArray(sourceRule?.extension) && sourceRule.extension.length > 0) {
    const extension = extname(filePath).toLowerCase().replace(/^\./, "").toLowerCase();
    const allowed = sourceRule.extension.map((candidate) =>
      candidate.toLowerCase().replace(/^\./, ""),
    );
    if (!allowed.includes(extension)) {
      issues.push(
        makeIssue(
          "error",
          "DATASET_EXTENSION_UNSUPPORTED",
          `Type ${entry.numCode} (${entry.name}) accepts ${allowed.join(", ")} files, got ".${extension}".`,
        ),
      );
    }
  }
  const cap = parseSizeWithUnit(sourceRule?.max_size);
  if (cap !== undefined && bytes > cap) {
    issues.push(
      makeIssue(
        "error",
        "DATASET_FILE_TOO_LARGE",
        `${basename(filePath)} is ${bytes} bytes, exceeding the ${sourceRule!.max_size} limit for type ${entry.numCode} (${entry.name}).`,
      ),
    );
  }
  if (entry.forbidUpload === true) {
    issues.push(
      makeIssue(
        "warning",
        "DATASET_TYPE_FORBIDDEN",
        `Type ${entry.numCode} (${entry.name}) is browse-only (forbidUpload); the platform will not accept an upload.`,
      ),
    );
  }

  // 5. Public JSON Schema over the sampled records of the main file.
  const mainRule = mainFileRule(entry);
  const publicSchema = mainRule?.jsonSchema;
  const label = mainLabel(entry);
  const totalRecords = await countNonBlankLines(await linesFor(entry));
  const sample = new Set(options.fullValidate ? [] : pickSampleLines(totalRecords));
  {
    const validator = publicSchema ? publicSchemaValidator(publicSchema) : undefined;
    if (validator instanceof Error) {
      issues.push(
        makeIssue(
          "error",
          "DATASET_TYPE_RULE_ERROR",
          `The public JSON Schema of type ${entry.numCode} (${entry.name}) is invalid: ${validator.message}.`,
          { file: label },
        ),
      );
    } else {
      const lines = await linesFor(entry);
      let lineNumber = 0;
      for await (const raw of lines) {
        if (options.signal?.aborted) break;
        lineNumber += 1;
        if (!options.fullValidate && !sample.has(lineNumber)) continue;
        const text = raw.trim();
        if (text.length === 0) continue;
        if (issues.length >= MAX_ISSUES) break;
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch (error) {
          issues.push(
            makeIssue(
              "error",
              "MALFORMED_JSON",
              `JSON.parse failed: ${error instanceof Error ? error.message : String(error)}`,
              {
                line: lineNumber,
                file: label,
              },
            ),
          );
          continue;
        }
        if (validator && !validator(parsed)) {
          for (const detail of formatAjvErrors(validator).slice(0, 3)) {
            issues.push(
              makeIssue(
                "error",
                "SCHEMA_VIOLATION",
                `${detail} (schema of type ${entry.numCode} ${entry.name})`,
                {
                  line: lineNumber,
                  file: label,
                },
              ),
            );
          }
        } else if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          issues.push(
            makeIssue(
              "error",
              "RECORD_NOT_OBJECT",
              `Each line must be a JSON object, got ${Array.isArray(parsed) ? "array" : typeof parsed}.`,
              {
                line: lineNumber,
                file: label,
              },
            ),
          );
        }
      }
    }
  }
  const sampledRecords = options.fullValidate ? totalRecords : Math.min(sample.size, totalRecords);

  // 6. Registered specialized check: a type that keeps a legacy name keeps its checker.
  if (
    LEGACY_SCHEMA_NAMES.includes(entry.name as DatasetSchema) &&
    !issues.some((issue) => issue.code === "DATASET_FILE_TOO_LARGE")
  ) {
    try {
      const legacy = await validateDataset(filePath, {
        fullValidate: options.fullValidate,
        schema: entry.name as DatasetSchema,
        model: options.model,
        signal: options.signal,
      });
      for (const issue of [...legacy.errors, ...legacy.warnings]) {
        if (
          !issues.some((existing) => existing.code === issue.code && existing.line === issue.line)
        ) {
          issues.push(issue);
        }
      }
    } catch (error) {
      if (error instanceof BailianError) {
        issues.push(makeIssue("error", "DATASET_SPECIALIZED_CHECK_FAILED", error.message));
      } else {
        throw error;
      }
    }
  }

  return finish(baseResult(filePath, issues, { bytes, totalRecords, sampledRecords }), {
    numCode: entry.numCode,
    name: entry.name,
    source: selection.mode === "config" ? "schema" : "detected",
    layout,
  });
}
