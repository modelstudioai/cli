/**
 * Local validator for evaluation sets.
 *
 * Reuses the ZIP/file-name infrastructure of the training-set validator, but implements the
 * record rules of the official evaluation-set format independently: text evaluation sets are
 * single-line ChatML (`messages`) JSONL; multimodal evaluation sets are ZIP archives with a
 * root `data.jsonl` that references media files by in-archive path. XLS/XLSX only check the
 * extension and size for now.
 */
import { createReadStream, mkdirSync } from "fs";
import { createInterface } from "readline";
import { tmpdir } from "os";
import { basename, join } from "path";
import { randomBytes } from "crypto";
import { rm } from "fs/promises";
import * as yauzl from "yauzl";
import type { ValidationResult, ValidationIssue, ValidationStats, ValidateOpts } from "./types.ts";
import { formatSizeLabel, makeIssue, pickSampleLines, preflight } from "./common.ts";
import { BailianError } from "../../errors/base.ts";
import { ExitCode } from "../../errors/codes.ts";
import { extractZipEntry, validateZipFilenames } from "./zip.ts";
import { EVAL_DATASET_SCHEMAS, type EvalDatasetSchema } from "./eval-schemas.ts";

const DATA_JSONL = "data.jsonl";
const MAX_ISSUES = 30;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function keepIssues(issues: Array<ValidationIssue | undefined>): ValidationIssue[] {
  return issues.filter((issue): issue is ValidationIssue => issue !== undefined);
}

/** 记录中的媒体引用字段：字符串路径与字符串数组均支持。 */
const MEDIA_FIELDS = ["image", "video", "img_path", "first_frame_path", "last_frame_path"] as const;
const MEDIA_LIST_FIELDS = ["input_imgs"] as const;

function collectMediaRefs(record: Record<string, unknown>): string[] {
  const refs: string[] = [];
  const pushValue = (value: unknown) => {
    if (typeof value === "string" && value.trim()) refs.push(value);
  };
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!isRecord(value)) return;
    for (const field of MEDIA_FIELDS) pushValue(value[field]);
    for (const field of MEDIA_LIST_FIELDS) {
      const list = value[field];
      if (Array.isArray(list)) list.forEach(pushValue);
    }
    for (const nested of Object.values(value)) {
      if (Array.isArray(nested)) nested.forEach(visit);
    }
  };
  visit(record);
  return refs;
}

function requireString(
  record: Record<string, unknown>,
  field: string,
  lineNo: number,
): ValidationIssue | undefined {
  const value = record[field];
  if (typeof value !== "string" || !value.trim()) {
    return makeIssue(
      "error",
      "INVALID_FIELD",
      `"${field}" must be a non-empty string (got ${value === undefined ? "missing" : typeof value}).`,
      { line: lineNo, path: field },
    );
  }
  return undefined;
}

function inspectMessages(record: Record<string, unknown>, lineNo: number): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const messages = record.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    return [
      makeIssue("error", "INVALID_MESSAGES", `"messages" must be a non-empty array.`, {
        line: lineNo,
        path: "messages",
      }),
    ];
  }
  messages.forEach((message, index) => {
    if (!isRecord(message)) {
      issues.push(
        makeIssue("error", "INVALID_MESSAGE", `messages[${index}] must be an object.`, {
          line: lineNo,
          path: `messages[${index}]`,
        }),
      );
      return;
    }
    if (message.role !== "system" && message.role !== "user" && message.role !== "assistant") {
      issues.push(
        makeIssue(
          "error",
          "INVALID_ROLE",
          `messages[${index}].role must be system, user or assistant (got "${String(message.role)}").`,
          { line: lineNo, path: `messages[${index}].role` },
        ),
      );
    }
    const content = message.content;
    if (typeof content !== "string" && !Array.isArray(content)) {
      issues.push(
        makeIssue(
          "error",
          "INVALID_CONTENT",
          `messages[${index}].content must be a string or an array (got ${typeof content}).`,
          { line: lineNo, path: `messages[${index}].content` },
        ),
      );
    }
  });
  const lastMessage = messages[messages.length - 1];
  if (isRecord(lastMessage) && lastMessage.role !== "assistant") {
    issues.push(
      makeIssue(
        "error",
        "LAST_MESSAGE_NOT_ASSISTANT",
        `The last message must be the assistant reference answer (got role "${String(lastMessage.role)}").`,
        { line: lineNo, path: `messages[${messages.length - 1}].role` },
      ),
    );
  }
  return issues;
}

/** Validate one data.jsonl record against the schema. */
export function inspectEvalRecord(
  schema: EvalDatasetSchema,
  record: Record<string, unknown>,
  lineNo: number,
): ValidationIssue[] {
  switch (schema) {
    case "eval-chatml":
    case "eval-vision":
      return inspectMessages(record, lineNo);
    case "eval-text-to-image":
      return keepIssues([requireString(record, "prompt", lineNo)]);
    case "eval-image-to-image":
      return keepIssues([
        requireString(record, "prompt", lineNo),
        Array.isArray(record.input_imgs) && record.input_imgs.length > 0
          ? undefined
          : makeIssue("error", "INVALID_FIELD", `"input_imgs" must be a non-empty array.`, {
              line: lineNo,
              path: "input_imgs",
            }),
        requireString(record, "img_path", lineNo),
      ]);
    case "eval-video-first-frame":
      return keepIssues([
        requireString(record, "first_frame_path", lineNo),
        requireString(record, "prompt", lineNo),
      ]);
    case "eval-video-first-last-frame":
      return keepIssues([
        requireString(record, "first_frame_path", lineNo),
        requireString(record, "last_frame_path", lineNo),
        requireString(record, "prompt", lineNo),
      ]);
    default:
      return [];
  }
}

interface JsonlScanResult {
  totalLines: number;
  blankLines: number;
  sampled: number;
  issues: ValidationIssue[];
  mediaRefs: string[];
}

/** Line-by-line structural check plus sampled deep checks; collects every media reference for the ZIP check. */
async function scanDataJsonl(
  filePath: string,
  schema: EvalDatasetSchema,
  fullValidate: boolean,
): Promise<JsonlScanResult> {
  const issues: ValidationIssue[] = [];
  const mediaRefs: string[] = [];
  const lineCount = await countNonBlankLines(filePath);
  const targetSet = fullValidate ? null : new Set(pickSampleLines(lineCount));
  const stream = createReadStream(filePath, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let lineNo = 0;
  let recordNo = 0;
  let blankLines = 0;
  let sampled = 0;
  for await (const raw of rl) {
    lineNo++;
    const line = raw.trim();
    if (line.length === 0) {
      blankLines++;
      continue;
    }
    recordNo++;
    if (line[0] !== "{" || line[line.length - 1] !== "}") {
      if (issues.length < MAX_ISSUES) {
        issues.push(
          makeIssue(
            "error",
            "MALFORMED_LINE",
            `Line does not start with '{' and end with '}'. JSONL requires one minified JSON object per line.`,
            { line: lineNo },
          ),
        );
      }
      continue;
    }
    const isSampled = targetSet === null || targetSet.has(recordNo);
    if (isSampled) sampled++;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      if (isSampled && issues.length < MAX_ISSUES) {
        issues.push(
          makeIssue("error", "MALFORMED_JSON", `JSON.parse failed: ${(error as Error).message}`, {
            line: lineNo,
          }),
        );
      }
      continue;
    }
    if (!isRecord(parsed)) {
      if (isSampled && issues.length < MAX_ISSUES) {
        issues.push(
          makeIssue("error", "RECORD_NOT_OBJECT", "Each line must be a JSON object.", {
            line: lineNo,
          }),
        );
      }
      continue;
    }
    mediaRefs.push(...collectMediaRefs(parsed));
    if (isSampled && issues.length < MAX_ISSUES) {
      issues.push(...inspectEvalRecord(schema, parsed, lineNo));
    }
  }
  return { totalLines: lineNo - blankLines, blankLines, sampled, issues, mediaRefs };
}

function countNonBlankLines(filePath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const stream = createReadStream(filePath, { encoding: "utf8" });
    const rl = createInterface({ input: stream, crlfDelay: Infinity });
    let total = 0;
    rl.on("line", (line) => {
      if (line.trim()) total++;
    });
    rl.on("close", () => resolve(total));
    rl.on("error", reject);
  });
}

function normalizeRef(ref: string): string {
  return ref.replace(/^\.\//, "").replace(/\\/g, "/").replace(/^\/+/, "");
}

/** Resolve a media reference to an archive entry by full path or file name. */
function resolveRef(ref: string, entries: Set<string>): string | undefined {
  const normalized = normalizeRef(ref);
  if (entries.has(normalized)) return normalized;
  if (normalized.includes("/")) return undefined;
  const base = normalized.split("/").pop() ?? normalized;
  for (const entry of entries) {
    if (entry === base || entry.endsWith(`/${base}`)) return entry;
  }
  return undefined;
}

function collectZipEntries(zipPath: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (error, zipfile) => {
      if (error || !zipfile) {
        reject(new Error(`Failed to open ZIP: ${error?.message ?? "unknown error"}`));
        return;
      }
      const names: string[] = [];
      zipfile.readEntry();
      zipfile.on("entry", (entry) => {
        names.push(entry.fileName.replace(/\\/g, "/"));
        zipfile.readEntry();
      });
      zipfile.on("end", () => {
        zipfile.close();
        resolve(names);
      });
      zipfile.on("error", reject);
    });
  });
}

function result(
  filePath: string,
  format: string,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
  stats: ValidationStats,
): ValidationResult {
  return { valid: errors.length === 0, format, filePath, errors, warnings, stats };
}

async function validateJsonl(
  filePath: string,
  schema: EvalDatasetSchema,
  opts: Omit<ValidateOpts, "schema">,
  start: number,
): Promise<ValidationResult> {
  const scan = await scanDataJsonl(filePath, schema, Boolean(opts.fullValidate));
  const stats: ValidationStats = {
    totalRecords: scan.totalLines,
    sampledRecords: scan.sampled,
    durationMs: Date.now() - start,
  };
  if (scan.totalLines === 0) {
    return result(
      filePath,
      "jsonl",
      [makeIssue("error", "EMPTY_FILE", "File contains no non-blank lines.")],
      [],
      stats,
    );
  }
  return result(filePath, "jsonl", scan.issues, [], stats);
}

async function validateZip(
  filePath: string,
  schema: EvalDatasetSchema,
  opts: Omit<ValidateOpts, "schema">,
  start: number,
): Promise<ValidationResult> {
  const errors: ValidationIssue[] = [];
  let entries: string[];
  try {
    entries = await collectZipEntries(filePath);
  } catch (error) {
    return result(
      filePath,
      "zip",
      [
        makeIssue(
          "error",
          "ZIP_OPEN_FAILED",
          `Could not open ZIP archive: ${(error as Error).message}`,
        ),
      ],
      [],
      { durationMs: Date.now() - start },
    );
  }
  const files = new Set(entries.filter((entry) => !entry.endsWith("/")));
  if (!files.has(DATA_JSONL)) {
    errors.push(makeIssue("error", "MISSING_DATA_JSONL", `ZIP root must contain "${DATA_JSONL}".`));
  }
  errors.push(...validateZipFilenames([...files]));
  const stats: ValidationStats = { durationMs: Date.now() - start };
  if (errors.length > 0 || !files.has(DATA_JSONL)) {
    return result(filePath, "zip", errors, [], stats);
  }

  const tempDir = join(tmpdir(), `bailian-eval-validate-${randomBytes(6).toString("hex")}`);
  mkdirSync(tempDir, { recursive: true });
  const dataPath = join(tempDir, DATA_JSONL);
  try {
    await extractZipEntry(filePath, DATA_JSONL, dataPath);
    const scan = await scanDataJsonl(dataPath, schema, Boolean(opts.fullValidate));
    errors.push(...scan.issues);
    const missing = new Set<string>();
    for (const ref of scan.mediaRefs) {
      if (resolveRef(ref, files) === undefined) missing.add(ref);
    }
    for (const ref of missing) {
      if (errors.length >= MAX_ISSUES) break;
      errors.push(
        makeIssue("error", "MISSING_MEDIA", `Referenced media "${ref}" is not in the ZIP.`),
      );
    }
    stats.totalRecords = scan.totalLines;
    stats.sampledRecords = scan.sampled;
    stats.durationMs = Date.now() - start;
    if (scan.totalLines === 0) {
      errors.push(makeIssue("error", "EMPTY_FILE", `"${DATA_JSONL}" contains no records.`));
    }
    return result(filePath, "zip", errors, [], stats);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function validateSpreadsheet(filePath: string, start: number): ValidationResult {
  // Column names and contents are checked once spreadsheet parsing lands in the second phase.
  return {
    valid: true,
    format: "spreadsheet",
    filePath,
    errors: [],
    warnings: [
      makeIssue(
        "warning",
        "CONTENT_NOT_CHECKED",
        "XLS/XLSX content is not parsed yet; only extension and size were checked.",
      ),
    ],
    stats: { durationMs: Date.now() - start },
  };
}

async function preflightEval(
  filePath: string,
  schema: EvalDatasetSchema,
): Promise<{ ext: string }> {
  const spec = EVAL_DATASET_SCHEMAS[schema];
  const { bytes, ext } = preflight(filePath, Number.MAX_SAFE_INTEGER);
  if (bytes > spec.maxBytes) {
    throw new BailianError(
      `File too large: ${basename(filePath)} is ${formatSizeLabel(bytes)}, exceeding the ${formatSizeLabel(spec.maxBytes)} limit of --schema ${schema}.`,
      ExitCode.USAGE,
      `Evaluation set size limits follow --schema: eval-prompt-completion 20 MB, eval-chatml 200 MB, multimodal ZIP 2 GB. Split the file. / 评测集大小上限随 --schema 而定：eval-prompt-completion 20 MB，eval-chatml 200 MB，多模态 ZIP 2 GB。请拆分文件。`,
    );
  }
  return { ext };
}

/** Validate an evaluation-set file; callers obtain the schema with parseEvalSchemaFlag first. */
export async function validateEvalDataset(
  filePath: string,
  opts: Omit<ValidateOpts, "schema"> & { schema: EvalDatasetSchema },
): Promise<ValidationResult> {
  const start = Date.now();
  const schema = opts.schema;
  const spec = EVAL_DATASET_SCHEMAS[schema];
  const { ext } = await preflightEval(filePath, schema);
  if (!spec.extensions.includes(ext)) {
    return result(
      filePath,
      ext,
      [
        makeIssue(
          "error",
          "UNSUPPORTED_EXTENSION",
          `--schema ${opts.schema} accepts ${spec.extensions.join(", ")} files, got "${ext}".`,
        ),
      ],
      [],
      { durationMs: Date.now() - start },
    );
  }
  if (ext === ".jsonl") return validateJsonl(filePath, opts.schema, opts, start);
  if (spec.format === "zip") return validateZip(filePath, opts.schema, opts, start);
  return validateSpreadsheet(filePath, start);
}
