/**
 * TTS record schema — `{"wav_fn": "train/xxx.wav", "text": "..."}`.
 *
 * Used for audio fine-tuning (e.g. CosyVoice v3 Flash). Each JSONL record
 * inside the training data ZIP's `data.jsonl` maps a `.wav` file path to its
 * transcript. The ZIP validator (`../zip.ts`) calls into this schema via the
 * standard `jsonlValidator` pipeline — the schema only owns per-record checks,
 * the ZIP-level structural validation is separate.
 *
 * Auto-detect: a record matches when it carries `wav_fn` — this is unique to
 * audio training data and will never collide with ChatML/DPO/CPT.
 */
import { makeIssue } from "../common.ts";
import type { ValidationIssue } from "../types.ts";
import type { RecordSchemaSpec } from "./types.ts";

function inspectOptionalString(
  record: Record<string, unknown>,
  field: string,
  lineNo: number,
): ValidationIssue[] {
  if (!(field in record)) return [];
  const value = record[field];
  if (value === undefined) return [];
  if (typeof value !== "string") {
    return [
      makeIssue(
        "error",
        `INVALID_${field.toUpperCase()}`,
        `"${field}" must be a string when present (got ${value === null ? "null" : typeof value}).`,
        { line: lineNo, path: field },
      ),
    ];
  }
  if (value.trim().length === 0) {
    return [
      makeIssue(
        "error",
        `EMPTY_${field.toUpperCase()}`,
        `"${field}" must not be empty / whitespace-only when present.`,
        { line: lineNo, path: field },
      ),
    ];
  }
  return [];
}

function inspectTTSRecord(record: Record<string, unknown>, lineNo: number): ValidationIssue[] {
  const out: ValidationIssue[] = [];

  // --- wav_fn ---
  if (!("wav_fn" in record)) {
    out.push(
      makeIssue("error", "MISSING_WAV_FN", `Required field "wav_fn" is missing.`, {
        line: lineNo,
        path: "wav_fn",
      }),
    );
  } else {
    const wavFn = record.wav_fn;
    if (typeof wavFn !== "string") {
      out.push(
        makeIssue("error", "INVALID_WAV_FN", `"wav_fn" must be a string (got ${typeof wavFn}).`, {
          line: lineNo,
          path: "wav_fn",
        }),
      );
    } else if (wavFn.trim().length === 0) {
      out.push(
        makeIssue("error", "EMPTY_WAV_FN", `"wav_fn" must not be empty.`, {
          line: lineNo,
          path: "wav_fn",
        }),
      );
    } else {
      // CosyVoice requires each wav_fn to reference a `.wav` file placed under
      // the `train/` directory (matching the expected ZIP layout). Both are
      // hard server-side requirements, so they are surfaced as errors — a
      // dataset that violates them passes no useful preflight and would be
      // rejected on submit.
      if (!wavFn.startsWith("train/")) {
        out.push(
          makeIssue(
            "error",
            "WAV_FN_PREFIX",
            `"wav_fn" must start with "train/" (got "${wavFn}").`,
            {
              line: lineNo,
              path: "wav_fn",
            },
          ),
        );
      }
      const dotIndex = wavFn.lastIndexOf(".");
      const ext = dotIndex >= 0 ? wavFn.slice(dotIndex).toLowerCase() : "";
      if (ext !== ".wav") {
        out.push(
          makeIssue(
            "error",
            "INVALID_AUDIO_EXT",
            `"wav_fn" must reference a .wav file (got "${ext || "(none)"}"). ` +
              `CosyVoice training audio must be WAV.`,
            { line: lineNo, path: "wav_fn" },
          ),
        );
      }
    }
  }

  // --- text ---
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
    }
  }

  // --- optional Qwen-Audio-TTS fields (speaker / tts_instruction / language).
  // Record-level checks only; cross-record rules (speaker all-or-none,
  // speakers.jsonl consistency) live in the ZIP validator, which sees every
  // record while the JSONL deep check samples.
  out.push(...inspectOptionalString(record, "speaker", lineNo));
  out.push(...inspectOptionalString(record, "tts_instruction", lineNo));
  out.push(...inspectOptionalString(record, "language", lineNo));

  return out;
}

/**
 * TTS schema. Auto-detect: a record is treated as TTS when it carries `wav_fn`.
 * Placed first in the registry so audio data is never misclassified as ChatML.
 */
export const ttsSchema: RecordSchemaSpec = {
  name: "tts",
  detect: (record) => "wav_fn" in record,
  inspect: inspectTTSRecord,
};
