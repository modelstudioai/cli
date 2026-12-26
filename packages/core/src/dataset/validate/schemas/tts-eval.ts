/**
 * TTS evaluation record schema — `{"text": "...", "language": "..."}`.
 *
 * Qwen-Audio-TTS evaluation datasets (OSS-mount only on the server) carry one
 * text prompt per line, at most 100 records, with `language` optional
 * (defaults to chinese). Text longer than 500 characters is truncated by the
 * platform, so the validator warns instead of failing.
 *
 * No auto-detect: a bare `{"text": ...}` record is valid CPT / ChatML data,
 * so this schema is only reachable via an explicit `--schema tts-eval`. The
 * 100-record cap is enforced file-wide through `maxRecords` (see
 * `RecordSchemaSpec`) — the sampled deep check would undercount.
 */
import { makeIssue } from "../common.ts";
import type { ValidationIssue } from "../types.ts";
import type { RecordSchemaSpec } from "./types.ts";

/** Documented record cap for a TTS evaluation dataset. */
export const TTS_EVAL_MAX_RECORDS = 100;

/** Platform-side truncation length for evaluation text. */
export const TTS_EVAL_TEXT_MAX_CHARS = 500;

function inspectTtsEvalRecord(record: Record<string, unknown>, lineNo: number): ValidationIssue[] {
  const out: ValidationIssue[] = [];

  // --- text (required, non-empty, truncation advisory) ---
  if (!("text" in record)) {
    out.push(
      makeIssue("error", "MISSING_TEXT", `Required field "text" is missing.`, {
        line: lineNo,
        path: "text",
      }),
    );
  } else {
    const text = record.text;
    if (typeof text !== "string") {
      out.push(
        makeIssue("error", "INVALID_TEXT", `"text" must be a string (got ${typeof text}).`, {
          line: lineNo,
          path: "text",
        }),
      );
    } else if (text.trim().length === 0) {
      out.push(
        makeIssue("error", "EMPTY_TEXT", `"text" must not be empty / whitespace-only.`, {
          line: lineNo,
          path: "text",
        }),
      );
    } else if (text.length > TTS_EVAL_TEXT_MAX_CHARS) {
      out.push(
        makeIssue(
          "warning",
          "TTS_EVAL_TEXT_TRUNCATED",
          `"text" is ${text.length} characters; the platform truncates TTS evaluation text ` +
            `to the first ${TTS_EVAL_TEXT_MAX_CHARS}.`,
          { line: lineNo, path: "text" },
        ),
      );
    }
  }

  // --- language (optional, non-empty string; server defaults to chinese) ---
  const language = record.language;
  if (language !== undefined) {
    if (typeof language !== "string") {
      out.push(
        makeIssue(
          "error",
          "INVALID_LANGUAGE",
          `"language" must be a string when present (got ${language === null ? "null" : typeof language}).`,
          { line: lineNo, path: "language" },
        ),
      );
    } else if (language.trim().length === 0) {
      out.push(
        makeIssue("error", "EMPTY_LANGUAGE", `"language" must not be empty when present.`, {
          line: lineNo,
          path: "language",
        }),
      );
    }
  }

  return out;
}

export const ttsEvalSchema: RecordSchemaSpec = {
  name: "tts-eval",
  // Deliberately never auto-detected: a bare {"text": ...} record is valid
  // CPT / ChatML data, so tts-eval is only reachable via explicit --schema.
  detect: () => false,
  inspect: inspectTtsEvalRecord,
  maxRecords: TTS_EVAL_MAX_RECORDS,
};
