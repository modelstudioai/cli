/**
 * Type recognition from a file's first record, driven by `detectionRule`.
 *
 * Rules are grouped by priority (higher first, omitted = 0). Within a level
 * every candidate's JSON Schema is matched against the record with a standard
 * validator: exactly one match selects the type, several matches are an
 * ambiguity error, none falls through to the next level. No match at any level
 * is "unrecognized". A rule that cannot be compiled is a rule error — it is
 * never treated as "no match". Only field presence counts (`required`); the
 * record's values are checked later by the formal schema validation, so a
 * record with `chosen` of the wrong shape is still recognized as DPO.
 */
import type { ValidateFunction } from "ajv";
import { createJsonSchemaValidator, type JsonSchemaValidator } from "./ajv.ts";
import type { DatasetTypeConfig, DatasetTypeConfigEntry } from "./types.ts";

export type DatasetFileLayout = "singleFile" | "multiFile";

export type DatasetTypeDetectionOutcome =
  | { status: "matched"; entry: DatasetTypeConfigEntry; priority: number }
  | { status: "ambiguous"; priority: number; candidates: DatasetTypeConfigEntry[] }
  | { status: "unrecognized"; considered: number }
  | { status: "rule-error"; numCode: number; message: string };

/**
 * Standard JSON Schema semantics for recognition: no type coercion, no default
 * filling, no silent field removal — the backend's rule is evaluated as-is.
 */
const validatorCache = new WeakMap<object, ValidateFunction | Error>();
let sharedAjv: JsonSchemaValidator | undefined;

function validatorFor(schema: Record<string, unknown>): ValidateFunction | Error {
  const cached = validatorCache.get(schema);
  if (cached) return cached;
  sharedAjv ??= createJsonSchemaValidator();
  let compiled: ValidateFunction | Error;
  try {
    compiled = sharedAjv.compile(schema);
  } catch (error) {
    compiled = new Error(error instanceof Error ? error.message : String(error));
  }
  validatorCache.set(schema, compiled);
  return compiled;
}

function priorityOf(entry: DatasetTypeConfigEntry): number {
  const priority = entry.detectionRule?.priority;
  return typeof priority === "number" && Number.isFinite(priority) ? priority : 0;
}

export function detectDatasetType(
  config: DatasetTypeConfig,
  layout: DatasetFileLayout,
  record: unknown,
): DatasetTypeDetectionOutcome {
  const candidates = config.types.filter(
    (entry) => entry.fileLayout?.type === layout && entry.detectionRule?.jsonSchema,
  );
  if (candidates.length === 0) return { status: "unrecognized", considered: 0 };
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    return { status: "unrecognized", considered: candidates.length };
  }

  const levels = [...new Set(candidates.map(priorityOf))].sort((left, right) => right - left);
  for (const priority of levels) {
    const matches: DatasetTypeConfigEntry[] = [];
    for (const entry of candidates) {
      if (priorityOf(entry) !== priority) continue;
      const validator = validatorFor(entry.detectionRule!.jsonSchema);
      if (validator instanceof Error) {
        return {
          status: "rule-error",
          numCode: entry.numCode,
          message: `detectionRule for type ${entry.numCode} (${entry.name}) is not a valid JSON Schema: ${validator.message}`,
        };
      }
      if (validator(record)) matches.push(entry);
    }
    if (matches.length === 1) return { status: "matched", entry: matches[0], priority };
    if (matches.length > 1) return { status: "ambiguous", priority, candidates: matches };
  }
  return { status: "unrecognized", considered: candidates.length };
}
