/**
 * ZIP validator — audio / image / video training data archives.
 *
 * A training data ZIP must have:
 *   - `data.jsonl` as the manifest mapping media files to labels. CosyVoice
 *     requires it at the ZIP root; the Qwen-Audio-TTS guide wraps the whole
 *     dataset in `user_data/` (`zip -r train.zip user_data/`), so the tts
 *     schema also accepts `user_data/data.jsonl`.
 *   - Media files referenced by the manifest entries.
 *
 * This validator owns the **ZIP-level structural checks** (entries present,
 * references resolve, filename constraints). The **per-record JSONL content
 * validation** is delegated to the existing `jsonlValidator` — we extract
 * `data.jsonl` to a temp file, run the full pipeline (quickScan + deepCheck +
 * schema dispatch), and stitch the results together.
 *
 * The schema for `data.jsonl` records is passed via `opts.schema` (typically
 * `"tts"` for audio). The profile layer decides which schema to use based on
 * the detected modality — this validator is schema-agnostic.
 *
 * TTS extras (`schema === "tts"`): speaker all-or-none across data.jsonl,
 * optional speakers.jsonl consistency, and a WAV duration estimate parsed
 * from entry headers (see `./wav.ts`) feeding the Qwen-Audio-TTS 30-minute
 * gate. Cross-record rules live here because the JSONL deep check samples.
 */
import { createReadStream, createWriteStream, mkdirSync, rmSync } from "fs";
import { createInterface } from "readline";
import { tmpdir } from "os";
import { join } from "path";
import { pipeline } from "stream/promises";
import { randomBytes } from "crypto";
import * as yauzl from "yauzl";
import type {
  ValidatorSpec,
  ValidateOpts,
  ValidationResult,
  ValidationIssue,
  ValidationStats,
} from "./types.ts";
import { makeIssue } from "./common.ts";
import { jsonlValidator } from "./jsonl.ts";
import { IMAGE_EXTENSIONS } from "./schemas/image.ts";
import { isShortWavClip, parseWavHeader } from "./wav.ts";
import {
  isQwenAudioTtsModel,
  TTS_MIN_TRAINING_AUDIO_SECONDS,
  TTS_RECOMMENDED_CLIP_COUNT,
} from "../../finetune/audio-tts.ts";

/**
 * Open a ZIP archive and locate a specific entry by name.
 * Returns the entry and zipfile handle — **caller must close the zipfile**.
 * Normalises entry names (backslash → forward-slash) and supports entries
 * at the root or inside subdirectories (matches `name === targetName` or
 * `name.endsWith("/${targetName}")`).
 *
 * Shared by `extractZipEntry` (this file) and `readFirstLineFromZipEntry`
 * (inspect.ts) to avoid duplicating yauzl open/iterate/locate boilerplate.
 */
export function openZipAndFindEntry(
  zipPath: string,
  targetName: string,
): Promise<{ entry: yauzl.Entry; zipfile: yauzl.ZipFile }> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        reject(new Error(`Failed to open ZIP: ${err?.message ?? "unknown error"}`));
        return;
      }
      zipfile.readEntry();
      zipfile.on("entry", (entry) => {
        const name = entry.fileName.replace(/\\/g, "/");
        if (name === targetName || name.endsWith(`/${targetName}`)) {
          resolve({ entry, zipfile });
        } else {
          zipfile.readEntry();
        }
      });
      zipfile.on("end", () => {
        zipfile.close();
        reject(new Error(`Entry "${targetName}" not found in ZIP`));
      });
      zipfile.on("error", reject);
    });
  });
}

/**
 * Collect all entry paths from a ZIP archive using yauzl.
 * Returns normalised forward-slash paths.
 */
export function collectZipEntries(zipPath: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        reject(new Error(`Failed to open ZIP: ${err?.message ?? "unknown error"}`));
        return;
      }
      const entries: string[] = [];
      zipfile.readEntry();
      zipfile.on("entry", (entry) => {
        entries.push(entry.fileName.replace(/\\/g, "/"));
        zipfile.readEntry();
      });
      zipfile.on("end", () => {
        zipfile.close();
        resolve(entries);
      });
      zipfile.on("error", reject);
    });
  });
}

/**
 * Bytes to read from each WAV entry for header parsing (RIFF + fmt + data
 * chunk headers, plus room for LIST/INFO chunks some encoders prepend).
 */
const WAV_HEAD_BYTES = 1024;

/**
 * Read the leading bytes of the given ZIP entries in a single archive pass.
 * Returns a map entry-name → buffer; entries that fail to open or read are
 * simply absent from the map (callers treat them as "unparsed").
 */
function readZipEntryHeads(
  zipPath: string,
  entryNames: string[],
  headBytes: number,
): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    const wanted = new Set(entryNames);
    const results = new Map<string, Buffer>();
    yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        reject(new Error(`Failed to open ZIP: ${err?.message ?? "unknown error"}`));
        return;
      }
      let closed = false;
      const closeOnce = () => {
        if (!closed) {
          closed = true;
          zipfile.close();
        }
      };
      const readHead = (entry: yauzl.Entry, entryName: string, next: () => void) => {
        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr || !readStream) {
            next();
            return;
          }
          const chunks: Buffer[] = [];
          let received = 0;
          let finished = false;
          const finish = () => {
            // "end" and "close" both fire on a natural EOF; destroy() emits
            // only "close". Keep the single-shot guarantee either way.
            if (finished) return;
            finished = true;
            results.set(entryName, Buffer.concat(chunks));
            next();
          };
          readStream.on("data", (chunk: Buffer) => {
            chunks.push(chunk);
            received += chunk.length;
            if (received >= headBytes) {
              readStream.destroy();
            }
          });
          readStream.on("end", finish);
          readStream.on("close", finish);
          readStream.on("error", () => {
            next();
          });
        });
      };
      zipfile.readEntry();
      zipfile.on("entry", (entry) => {
        const name = entry.fileName.replace(/\\/g, "/");
        if (wanted.has(name)) {
          // Serial: finish this head read before advancing so every entry
          // sees a consistent file offset (yauzl seeks a shared descriptor).
          readHead(entry, name, () => {
            zipfile.readEntry();
          });
        } else {
          zipfile.readEntry();
        }
      });
      zipfile.on("end", () => {
        closeOnce();
        resolve(results);
      });
      zipfile.on("error", (zipError) => {
        closeOnce();
        reject(zipError);
      });
    });
  });
}

/**
 * Platform filename constraints:
 * - Allowed charset: ASCII letters (a-z, A-Z), digits (0-9), underscore (_), hyphen (-)
 * - Filename (without extension) ≤ 120 characters
 * - Filenames must be globally unique (ignoring extension)
 */
const FILENAME_CHARSET_RE = /^[a-zA-Z0-9_-]+$/;
const MAX_FILENAME_BASE_LENGTH = 120;

/** Extract the base name (no extension) from a path segment. */
function basenameNoExt(segment: string): string {
  const dot = segment.lastIndexOf(".");
  return dot > 0 ? segment.slice(0, dot) : segment;
}

/**
 * macOS Finder/zip metadata entries (`__MACOSX/` resource forks, `.DS_Store`,
 * AppleDouble `._*` files). They are packaging noise, not training data:
 * exclude them from filename constraints and media counting so Mac-created
 * archives don't fail on artifacts the user never sees.
 */
function isZipMetadataEntry(entry: string): boolean {
  if (entry === "__MACOSX" || entry.startsWith("__MACOSX/")) return true;
  const lastSegment =
    entry
      .split("/")
      .filter((segment) => segment.length > 0)
      .pop() ?? "";
  return lastSegment === ".DS_Store" || lastSegment.startsWith("._");
}

/**
 * Validate ZIP entry filenames against platform constraints.
 * Returns issues for charset violations, over-length names, and duplicates.
 * Exported for direct unit testing (not re-exported by the barrel).
 */
export function validateZipFilenames(entries: string[]): ValidationIssue[] {
  const out: ValidationIssue[] = [];
  const seenBasenames = new Map<string, string>(); // basename (no ext) → first full path
  const MAX_REPORTED = 10;

  for (const entry of entries) {
    // Skip directory entries and macOS packaging metadata
    if (entry.endsWith("/")) continue;
    if (isZipMetadataEntry(entry)) continue;

    // Check each path segment (folder names + file name)
    const segments = entry.split("/").filter((s) => s.length > 0);
    for (const segment of segments) {
      // Strip extension for the charset check on the base part
      const base = basenameNoExt(segment);
      const ext = segment.slice(base.length); // includes dot, e.g. ".jpg"

      // Charset check on base name (extension checked separately)
      if (base.length > 0 && !FILENAME_CHARSET_RE.test(base)) {
        if (out.length < MAX_REPORTED) {
          out.push(
            makeIssue(
              "error",
              "INVALID_FILENAME_CHARSET",
              `File/folder name "${segment}" contains invalid characters. ` +
                `Only a-z, A-Z, 0-9, underscore (_), and hyphen (-) are allowed.`,
              { path: entry },
            ),
          );
        }
      }

      // Extension charset (allow dot + alphanumeric)
      if (ext.length > 0 && !/^\.[a-zA-Z0-9]+$/.test(ext)) {
        if (out.length < MAX_REPORTED) {
          out.push(
            makeIssue(
              "error",
              "INVALID_FILENAME_CHARSET",
              `File extension "${ext}" in "${segment}" contains invalid characters.`,
              { path: entry },
            ),
          );
        }
      }
    }

    // Filename length check (base name without extension)
    const fileName = segments[segments.length - 1] ?? "";
    const baseName = basenameNoExt(fileName);
    if (baseName.length > MAX_FILENAME_BASE_LENGTH) {
      if (out.length < MAX_REPORTED) {
        out.push(
          makeIssue(
            "error",
            "FILENAME_TOO_LONG",
            `Filename "${fileName}" (without extension) exceeds ${MAX_FILENAME_BASE_LENGTH} characters ` +
              `(got ${baseName.length}). Shorten the name and re-upload.`,
            { path: entry },
          ),
        );
      }
    }

    // Global uniqueness check (ignoring extension, case-sensitive)
    if (baseName.length > 0) {
      const existing = seenBasenames.get(baseName);
      if (existing !== undefined) {
        if (out.length < MAX_REPORTED) {
          out.push(
            makeIssue(
              "error",
              "DUPLICATE_FILENAME",
              `Filename "${fileName}" conflicts with "${existing}" — names must be globally unique ` +
                `(ignoring extension) even across different folders.`,
              { path: entry },
            ),
          );
        }
      } else {
        seenBasenames.set(baseName, entry);
      }
    }
  }

  if (out.length >= MAX_REPORTED) {
    out.push(
      makeIssue(
        "warning",
        "FILENAME_ISSUES_TRUNCATED",
        `More filename issues exist but reporting is capped at ${MAX_REPORTED}.`,
      ),
    );
  }
  return out;
}

/**
 * Extract a single entry from a ZIP archive to a destination path.
 */
export async function extractZipEntry(
  zipPath: string,
  entryName: string,
  destPath: string,
): Promise<void> {
  const { entry, zipfile } = await openZipAndFindEntry(zipPath, entryName);
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (streamErr, readStream) => {
      if (streamErr || !readStream) {
        zipfile.close();
        reject(streamErr ?? new Error("Failed to open entry stream"));
        return;
      }
      const writeStream = createWriteStream(destPath);
      pipeline(readStream, writeStream)
        .then(() => {
          zipfile.close();
          resolve();
        })
        .catch((pipelineError) => {
          zipfile.close();
          reject(pipelineError);
        });
    });
  });
}

/**
 * Read media file references from the first N records of a JSONL file to verify
 * that referenced files exist inside the ZIP.
 *
 * Collects from all known schema fields: `wav_fn` (audio), `img_path` +
 * `input_img` (image generation), `first_frame_path` / `last_frame_path` /
 * `video_path` (video generation), `image_fn` / `video_fn` (legacy).
 */
async function collectMediaRefs(
  jsonlPath: string,
  maxLines = 100,
): Promise<{ refs: string[]; totalLines: number }> {
  const stream = createReadStream(jsonlPath, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  const refs: string[] = [];
  let totalLines = 0;
  for await (const raw of rl) {
    totalLines++;
    if (refs.length >= maxLines) continue;
    const line = raw.trim();
    if (line.length === 0) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (typeof obj.wav_fn === "string") refs.push(obj.wav_fn);
      if (typeof obj.img_path === "string") refs.push(obj.img_path);
      if (typeof obj.input_img === "string") refs.push(obj.input_img);
      if (typeof obj.first_frame_path === "string") refs.push(obj.first_frame_path);
      if (typeof obj.last_frame_path === "string") refs.push(obj.last_frame_path);
      if (typeof obj.video_path === "string") refs.push(obj.video_path);
      if (typeof obj.image_fn === "string") refs.push(obj.image_fn);
      if (typeof obj.video_fn === "string") refs.push(obj.video_fn);
    } catch {
      // Parse errors are reported by the JSONL validator, not here.
    }
  }
  return { refs, totalLines };
}

/** Human-readable duration: minutes above 10 min, rounded seconds below. */
function formatAudioDuration(seconds: number): string {
  if (seconds >= 600) return `${(seconds / 60).toFixed(1)}min`;
  return `${Math.round(seconds)}s`;
}

/** Full-pass scan of the extracted data.jsonl for TTS cross-record rules. */
interface TtsDataScan {
  /** Non-blank record lines. */
  totalLines: number;
  /** Records carrying a `speaker` value. */
  speakerCount: number;
  /** Distinct non-empty speaker names. */
  speakerNames: Set<string>;
  /** All `wav_fn` media refs (full, not sampled). */
  refs: string[];
}

/**
 * Read every data.jsonl record once and collect the cross-record facts the
 * sampled deep check cannot see: speaker all-or-none coverage, the distinct
 * speaker set, and the full `wav_fn` reference list for dangling detection.
 */
async function scanTtsDataRecords(jsonlPath: string): Promise<TtsDataScan> {
  const stream = createReadStream(jsonlPath, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  const scan: TtsDataScan = {
    totalLines: 0,
    speakerCount: 0,
    speakerNames: new Set(),
    refs: [],
  };
  for await (const raw of rl) {
    const line = raw.trim();
    if (line.length === 0) continue;
    scan.totalLines++;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (obj.speaker !== undefined) scan.speakerCount++;
      if (typeof obj.speaker === "string" && obj.speaker.trim().length > 0) {
        scan.speakerNames.add(obj.speaker);
      }
      if (typeof obj.wav_fn === "string") scan.refs.push(obj.wav_fn);
    } catch {
      // Parse errors are reported by the JSONL validator, not here.
    }
  }
  return scan;
}

/** Max per-line speakers.jsonl issues reported before truncating to a note. */
const MAX_SPEAKERS_JSONL_ISSUES = 5;

interface SpeakersJsonlContext {
  entrySet: Set<string>;
  baseDir: string;
  /** Speaker names observed on data.jsonl records. */
  dataSpeakerNames: Set<string>;
}

interface SpeakersJsonlIssues {
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  /** Speaker names declared in speakers.jsonl. */
  declaredSpeakers: Set<string>;
}

/**
 * Validate the optional `speakers.jsonl` (Qwen-Audio-TTS): one line per
 * speaker with `{speaker, ref_audios[], language?}`. References resolve like
 * data.jsonl media refs — relative to the manifest directory, `./` tolerated.
 */
async function validateSpeakersJsonl(
  jsonlPath: string,
  ctx: SpeakersJsonlContext,
): Promise<SpeakersJsonlIssues> {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const declaredSpeakers = new Set<string>();
  const unknownRefs: string[] = [];
  const speakersNotInData: string[] = [];
  const stream = createReadStream(jsonlPath, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let lineNo = 0;

  const pushFieldIssue = (message: string, line: number, path: string) => {
    if (errors.length < MAX_SPEAKERS_JSONL_ISSUES) {
      errors.push(makeIssue("error", "SPEAKERS_JSONL_FIELD", message, { line, path }));
    }
  };

  for await (const raw of rl) {
    lineNo++;
    const line = raw.trim();
    if (line.length === 0) continue;
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      if (errors.length < MAX_SPEAKERS_JSONL_ISSUES) {
        errors.push(
          makeIssue(
            "error",
            "SPEAKERS_JSONL_PARSE",
            `speakers.jsonl line ${lineNo} is not valid JSON.`,
            { line: lineNo },
          ),
        );
      }
      continue;
    }

    // speaker — required, non-empty string, one line per speaker
    const speaker = record.speaker;
    if (typeof speaker !== "string" || speaker.trim().length === 0) {
      pushFieldIssue(`"speaker" must be a non-empty string.`, lineNo, "speaker");
    } else if (declaredSpeakers.has(speaker)) {
      pushFieldIssue(
        `"speaker" "${speaker}" appears on more than one line — one line per speaker.`,
        lineNo,
        "speaker",
      );
    } else {
      declaredSpeakers.add(speaker);
      if (!ctx.dataSpeakerNames.has(speaker)) {
        speakersNotInData.push(speaker);
      }
    }

    // ref_audios — required non-empty array of paths that exist in the ZIP
    const refAudios = record.ref_audios;
    if (!Array.isArray(refAudios) || refAudios.length === 0) {
      pushFieldIssue(
        `"ref_audios" must be a non-empty array of audio paths.`,
        lineNo,
        "ref_audios",
      );
    } else {
      for (const ref of refAudios) {
        if (typeof ref !== "string" || ref.trim().length === 0) {
          pushFieldIssue(`"ref_audios" entries must be non-empty strings.`, lineNo, "ref_audios");
          continue;
        }
        const normalised = ref.replace(/^\.\//, "");
        if (!ctx.entrySet.has(normalised) && !ctx.entrySet.has(ctx.baseDir + normalised)) {
          unknownRefs.push(ref);
        }
      }
    }

    // language — optional non-empty string (server defaults to chinese)
    const language = record.language;
    if (language !== undefined && (typeof language !== "string" || language.trim().length === 0)) {
      pushFieldIssue(`"language" must be a non-empty string when present.`, lineNo, "language");
    }
  }

  if (errors.length >= MAX_SPEAKERS_JSONL_ISSUES) {
    warnings.push(
      makeIssue(
        "warning",
        "SPEAKERS_JSONL_ISSUES_TRUNCATED",
        `More speakers.jsonl issues exist but reporting is capped at ${MAX_SPEAKERS_JSONL_ISSUES}.`,
      ),
    );
  }
  if (speakersNotInData.length > 0) {
    const shown = speakersNotInData.slice(0, 5).join(", ");
    const suffix =
      speakersNotInData.length > 5 ? ` (and ${speakersNotInData.length - 5} more)` : "";
    errors.push(
      makeIssue(
        "error",
        "SPEAKERS_JSONL_SPEAKER_MISMATCH",
        `speakers.jsonl declares speaker(s) absent from data.jsonl: ${shown}${suffix}. ` +
          `The speaker set must match data.jsonl exactly.`,
      ),
    );
  }
  if (unknownRefs.length > 0) {
    const shown = unknownRefs.slice(0, 5).join(", ");
    const suffix = unknownRefs.length > 5 ? ` (and ${unknownRefs.length - 5} more)` : "";
    errors.push(
      makeIssue(
        "error",
        "SPEAKERS_JSONL_DANGLING_REF",
        `${unknownRefs.length} ref_audios path(s) not found in ZIP: ${shown}${suffix}. ` +
          `Paths are relative to the data.jsonl directory.`,
      ),
    );
  }
  return { errors, warnings, declaredSpeakers };
}

/** Aggregate WAV duration estimate for a ZIP (header-based, PCM only). */
export interface ZipWavAudioSummary {
  /** Sum of parsed WAV durations in seconds. */
  audioSeconds: number;
  /** Total WAV entries found (parsed + unparsed). */
  wavCount: number;
  /** Entries whose headers yielded a duration. */
  parsedCount: number;
}

/**
 * Estimate the total WAV audio duration of a ZIP without extracting it.
 * Used by `finetune audio create` to project qwen-audio-tts training cost
 * (tokens = (lm_epoch + 50) × 25 × seconds). Compressed / truncated WAVs are
 * skipped — the result is advisory and the server remains the authority.
 */
export async function sumZipWavAudioSeconds(zipPath: string): Promise<ZipWavAudioSummary> {
  const entries = await collectZipEntries(zipPath);
  const wavEntries = entries.filter(
    (entry) =>
      entry.toLowerCase().endsWith(".wav") && !entry.endsWith("/") && !isZipMetadataEntry(entry),
  );
  const heads = await readZipEntryHeads(zipPath, wavEntries, WAV_HEAD_BYTES);
  let audioSeconds = 0;
  let parsedCount = 0;
  for (const entry of wavEntries) {
    const head = heads.get(entry);
    if (head === undefined) continue;
    const parse = parseWavHeader(head);
    if (parse === undefined) continue;
    parsedCount++;
    audioSeconds += parse.seconds;
  }
  return { audioSeconds, wavCount: wavEntries.length, parsedCount };
}

export const zipValidator: ValidatorSpec = {
  format: "zip",
  extensions: [".zip"],

  async validate(filePath: string, opts: ValidateOpts): Promise<ValidationResult> {
    const start = Date.now();
    const errors: ValidationIssue[] = [];
    const warnings: ValidationIssue[] = [];

    // --- 1. Collect ZIP entries ---
    let entries: string[];
    try {
      entries = await collectZipEntries(filePath);
    } catch (openError) {
      return {
        valid: false,
        format: "zip",
        filePath,
        errors: [
          makeIssue(
            "error",
            "ZIP_OPEN_FAILED",
            `Could not open ZIP archive: ${(openError as Error).message}`,
          ),
        ],
        warnings: [],
        stats: { durationMs: Date.now() - start },
      };
    }

    if (entries.length === 0) {
      return {
        valid: false,
        format: "zip",
        filePath,
        errors: [makeIssue("error", "ZIP_EMPTY", `ZIP archive contains no entries.`)],
        warnings: [],
        stats: { durationMs: Date.now() - start },
      };
    }

    // --- 2. Check for data.jsonl (root, or user_data/ for Qwen-Audio-TTS) ---
    // CosyVoice requires data.jsonl at the ZIP root; the Qwen-Audio-TTS guide
    // wraps the whole dataset in user_data/ (zip -r train.zip user_data/),
    // so the tts schema also accepts user_data/data.jsonl.
    const isTtsSchema = opts.schema === "tts";
    const hasRootDataJsonl = entries.some((entry) => entry === "data.jsonl");
    const nestedDataJsonl = hasRootDataJsonl
      ? undefined
      : entries.find((entry) => entry.endsWith("/data.jsonl"));
    const ttsWrappedDataJsonl =
      isTtsSchema && nestedDataJsonl === "user_data/data.jsonl" ? nestedDataJsonl : undefined;
    if (!hasRootDataJsonl) {
      if (ttsWrappedDataJsonl !== undefined) {
        // Official Qwen-Audio-TTS packaging — acceptable, no error.
      } else if (nestedDataJsonl !== undefined) {
        errors.push(
          makeIssue(
            "error",
            "DATA_JSONL_NOT_AT_ROOT",
            `"data.jsonl" must be at the ZIP root (found "${nestedDataJsonl}"). ` +
              `Re-package so that opening the ZIP shows data.jsonl directly, without a wrapping folder.` +
              (isTtsSchema
                ? ` For Qwen-Audio-TTS, the official layout wraps everything in "user_data/" — use "user_data/data.jsonl".`
                : ""),
          ),
        );
      } else {
        errors.push(
          makeIssue(
            "error",
            "MISSING_DATA_JSONL",
            `ZIP archive must contain "data.jsonl" at the root. ` +
              `This file maps media files (e.g. .wav, .jpg) to their labels.`,
          ),
        );
      }
    }

    // --- 2b. Filename constraints (charset, length, uniqueness) ---
    const filenameIssues = validateZipFilenames(entries);
    for (const issue of filenameIssues) {
      if (issue.severity === "error") errors.push(issue);
      else warnings.push(issue);
    }

    // --- 3. Check for train/ directory (modality-aware) ---
    // Audio TTS data uses a train/ subdirectory; image and video generation
    // data do not (image is flat; video i2v is flat, kf2v uses image//video/).
    // Only warn about missing train/ for audio (schema === "tts" or auto-detect
    // when we don't know the schema yet).
    const isImageSchema = opts.schema === "image";
    const isVideoSchema = opts.schema === "video";
    // Manifest location drives reference resolution: media paths in data.jsonl
    // are relative to the manifest's directory. A root manifest resolves
    // against the ZIP root; user_data/data.jsonl resolves against user_data/.
    const dataJsonlEntry = hasRootDataJsonl ? "data.jsonl" : nestedDataJsonl;
    const manifestSlash = dataJsonlEntry !== undefined ? dataJsonlEntry.lastIndexOf("/") : -1;
    const baseDir =
      dataJsonlEntry !== undefined && manifestSlash >= 0
        ? dataJsonlEntry.slice(0, manifestSlash + 1)
        : "";
    // The train/ layout check follows the manifest: "train/" at the root for
    // CosyVoice, "user_data/train/" for the wrapped Qwen-Audio-TTS layout.
    const hasTrainDir = entries.some(
      (entry) =>
        entry === "train/" ||
        entry.startsWith("train/") ||
        (baseDir !== "" && entry.startsWith(`${baseDir}train/`)),
    );
    // The train/ layout is an audio-TTS convention (media referenced as
    // "train/xxx.wav"). It is only meaningful when the archive actually contains
    // .wav files — image/video ZIPs (flat, or kf2v's image//video/ layout)
    // legitimately have no train/ dir. Gating on .wav presence also fixes the
    // auto-detect path (opts.schema undefined), where we would otherwise
    // false-warn on every image/video archive.
    const hasWavFiles = entries.some((entry) => entry.toLowerCase().endsWith(".wav"));
    if (!hasTrainDir && !isImageSchema && !isVideoSchema && hasWavFiles) {
      warnings.push(
        makeIssue(
          "warning",
          "NO_TRAIN_DIR",
          `No "train/" directory found in the ZIP. Media files are typically ` +
            `placed under "train/" and referenced as "train/xxx.wav" in data.jsonl.`,
        ),
      );
    }

    // --- 3b. Minimum image count check (image generation only) ---
    // The platform requires at least 25 training images (50+ recommended).
    if (isImageSchema) {
      const MIN_IMAGES = 25;
      const imageFiles = entries.filter((entry) => {
        if (entry === "data.jsonl" || entry.endsWith("/data.jsonl")) return false;
        if (entry.endsWith("/")) return false; // directory entries
        if (isZipMetadataEntry(entry)) return false; // __MACOSX/._x.jpg is not an image
        const dot = entry.lastIndexOf(".");
        const ext = dot >= 0 ? entry.slice(dot).toLowerCase() : "";
        return IMAGE_EXTENSIONS.has(ext);
      });
      if (imageFiles.length < MIN_IMAGES) {
        errors.push(
          makeIssue(
            "error",
            "INSUFFICIENT_IMAGES",
            `Found ${imageFiles.length} image(s) in ZIP, but image generation fine-tuning ` +
              `requires at least ${MIN_IMAGES} images (50+ recommended).`,
          ),
        );
      }
    }

    // If data.jsonl is missing entirely, we can't do JSONL content validation.
    if (dataJsonlEntry === undefined) {
      return {
        valid: false,
        format: "zip",
        filePath,
        errors,
        warnings,
        stats: { totalRecords: entries.length, durationMs: Date.now() - start },
      };
    }

    // --- 4. Extract data.jsonl to a temp file and run jsonlValidator ---
    // Prefer root data.jsonl; fall back to nested for content validation even
    // though we already reported the root-placement error above.
    const tmpDir = join(tmpdir(), `bl-zip-${randomBytes(6).toString("hex")}`);
    mkdirSync(tmpDir, { recursive: true });
    const tmpJsonl = join(tmpDir, "data.jsonl");

    try {
      await extractZipEntry(filePath, dataJsonlEntry, tmpJsonl);
    } catch (extractError) {
      errors.push(
        makeIssue(
          "error",
          "EXTRACT_FAILED",
          `Failed to extract "data.jsonl" from ZIP: ${(extractError as Error).message}`,
        ),
      );
      rmSync(tmpDir, { recursive: true, force: true });
      return {
        valid: false,
        format: "zip",
        filePath,
        errors,
        warnings,
        stats: { durationMs: Date.now() - start },
      };
    }

    // Delegate JSONL content validation. The profile layer passes opts.schema
    // (e.g. "tts") so the right record-schema spec is used.
    const jsonlResult = await jsonlValidator.validate(tmpJsonl, opts);
    errors.push(...jsonlResult.errors);
    warnings.push(...jsonlResult.warnings);

    // --- 5. Verify media references + TTS cross-record rules ---
    let ttsScan: TtsDataScan | undefined;
    if (isTtsSchema) {
      // Full scan (the JSONL deep check samples): speaker all-or-none must see
      // every record, and the dangling-ref check benefits from full refs.
      ttsScan = await scanTtsDataRecords(tmpJsonl);
      if (ttsScan.speakerCount > 0 && ttsScan.speakerCount < ttsScan.totalLines) {
        errors.push(
          makeIssue(
            "error",
            "SPEAKER_PARTIAL",
            `"speaker" is present on ${ttsScan.speakerCount} of ${ttsScan.totalLines} data.jsonl ` +
              `record(s). The Qwen-Audio-TTS format requires speaker on all records or on none — ` +
              `fill it in everywhere or remove it everywhere.`,
          ),
        );
      }
    }

    if (jsonlResult.valid) {
      const entrySet = new Set(entries);
      const refs = ttsScan !== undefined ? ttsScan.refs : (await collectMediaRefs(tmpJsonl)).refs;
      // Media paths in data.jsonl are relative to the manifest's location. Many
      // official sample archives wrap everything in a single top-level folder
      // (e.g. "wan-i2v-valid-dataset/data.jsonl" alongside
      // "wan-i2v-valid-dataset/image_1.jpg"), so a bare "image_1.jpg" ref
      // resolves against that folder, not the ZIP root. Accept either the
      // wrapped or root-relative form.
      const danglingRefs: string[] = [];
      for (const ref of refs) {
        // Normalise: some archives use "train/foo.wav", some use "./train/foo.wav".
        const normalised = ref.replace(/^\.\//, "");
        if (entrySet.has(normalised) || entrySet.has(baseDir + normalised)) continue;
        danglingRefs.push(ref);
      }
      if (danglingRefs.length > 0) {
        const shown = danglingRefs.slice(0, 5).join(", ");
        const suffix = danglingRefs.length > 5 ? ` (and ${danglingRefs.length - 5} more)` : "";
        errors.push(
          makeIssue(
            "error",
            "DANGLING_MEDIA_REFS",
            `${danglingRefs.length} media file(s) referenced in data.jsonl not found in ZIP: ${shown}${suffix}`,
          ),
        );
      }
    }

    // --- 5b. TTS speakers.jsonl consistency (optional file) ---
    if (isTtsSchema && ttsScan !== undefined) {
      const speakersJsonlEntry =
        entries.find((entry) => entry === `${baseDir}speakers.jsonl`) ??
        entries.find((entry) => entry === "speakers.jsonl");
      if (speakersJsonlEntry !== undefined) {
        const tmpSpeakers = join(tmpDir, "speakers.jsonl");
        let extracted = false;
        try {
          await extractZipEntry(filePath, speakersJsonlEntry, tmpSpeakers);
          extracted = true;
        } catch (extractError) {
          errors.push(
            makeIssue(
              "error",
              "EXTRACT_FAILED",
              `Failed to extract "${speakersJsonlEntry}" from ZIP: ${(extractError as Error).message}`,
            ),
          );
        }
        if (extracted) {
          const speakerIssues = await validateSpeakersJsonl(tmpSpeakers, {
            entrySet: new Set(entries),
            baseDir,
            dataSpeakerNames: ttsScan.speakerNames,
          });
          errors.push(...speakerIssues.errors);
          warnings.push(...speakerIssues.warnings);
          const uncovered = [...ttsScan.speakerNames].filter(
            (name) => !speakerIssues.declaredSpeakers.has(name),
          );
          if (uncovered.length > 0) {
            const shown = uncovered.slice(0, 5).join(", ");
            const suffix = uncovered.length > 5 ? ` (and ${uncovered.length - 5} more)` : "";
            errors.push(
              makeIssue(
                "error",
                "SPEAKER_NOT_IN_SPEAKERS_JSONL",
                `data.jsonl uses speaker(s) missing from speakers.jsonl: ${shown}${suffix}. ` +
                  `Every speaker in data.jsonl must have a speakers.jsonl entry.`,
              ),
            );
          }
        }
      }
    }

    // --- 5c. TTS WAV duration estimate (header-based) ---
    let wavAudioSeconds: number | undefined;
    let wavCount: number | undefined;
    if (isTtsSchema) {
      const wavEntries = entries.filter(
        (entry) =>
          entry.toLowerCase().endsWith(".wav") &&
          !entry.endsWith("/") &&
          !isZipMetadataEntry(entry),
      );
      wavCount = wavEntries.length;
      if (wavEntries.length > 0) {
        const heads = await readZipEntryHeads(filePath, wavEntries, WAV_HEAD_BYTES);
        let parsedCount = 0;
        let shortClips = 0;
        let parsedSeconds = 0;
        for (const entry of wavEntries) {
          const head = heads.get(entry);
          if (head === undefined) continue;
          const parse = parseWavHeader(head);
          if (parse === undefined) continue;
          parsedCount++;
          parsedSeconds += parse.seconds;
          if (isShortWavClip(parse)) shortClips++;
        }
        wavAudioSeconds = parsedSeconds;
        const unparsed = wavEntries.length - parsedCount;
        if (unparsed > 0) {
          warnings.push(
            makeIssue(
              "warning",
              "WAV_DURATION_UNPARSED",
              `${unparsed} of ${wavEntries.length} WAV file(s) could not be duration-parsed ` +
                `(non-PCM or truncated header); the estimate covers the remaining ${parsedCount}.`,
            ),
          );
        }
        // Duration gate: the Qwen-Audio-TTS server rejects a job with
        // speaker_audio_duration_below_0_5h when a speaker's recordings total
        // ≤ 30 minutes. At/below the gate: error for the qwen-tts family,
        // warning otherwise (the gate is not CosyVoice's rule — informational
        // only; the server remains the authority).
        if (parsedCount > 0 && parsedSeconds <= TTS_MIN_TRAINING_AUDIO_SECONDS) {
          const message =
            `Total training audio is ${formatAudioDuration(parsedSeconds)} ` +
            `(${Math.round(parsedSeconds)}s), at or below the 30-minute minimum (1800 s). ` +
            `Qwen-Audio-TTS requires more than 30 minutes of recording per speaker ` +
            `(server error code: speaker_audio_duration_below_0_5h).`;
          if (isQwenAudioTtsModel(opts.model)) {
            errors.push(makeIssue("error", "TTS_AUDIO_DURATION_BELOW_30MIN", message));
          } else {
            warnings.push(makeIssue("warning", "TTS_AUDIO_DURATION_BELOW_30MIN", message));
          }
        }
        // Soft advice: surfaced for the qwen-tts family (or when the model is
        // unknown) so CosyVoice validation output stays unchanged.
        if (isQwenAudioTtsModel(opts.model) || opts.model === undefined) {
          if (shortClips > 0) {
            warnings.push(
              makeIssue(
                "warning",
                "TTS_SHORT_CLIPS",
                `${shortClips} clip(s) are shorter than 1 second. The Qwen-Audio-TTS guide ` +
                  `recommends 2–30 s per clip and avoiding sub-second recordings.`,
              ),
            );
          }
          if (wavEntries.length < TTS_RECOMMENDED_CLIP_COUNT) {
            warnings.push(
              makeIssue(
                "warning",
                "TTS_FEW_CLIPS",
                `${wavEntries.length} WAV clip(s) found; the Qwen-Audio-TTS guide recommends ` +
                  `${TTS_RECOMMENDED_CLIP_COUNT}+ clips for stable cloning quality.`,
              ),
            );
          }
        }
      }
    }

    // --- 6. Clean up ---
    rmSync(tmpDir, { recursive: true, force: true });

    const stats: ValidationStats = {
      totalRecords: jsonlResult.stats.totalRecords ?? entries.length,
      sampledRecords: jsonlResult.stats.sampledRecords,
      durationMs: Date.now() - start,
    };
    if (isTtsSchema) {
      stats.audioSeconds = wavAudioSeconds;
      stats.wavCount = wavCount;
    }
    return {
      valid: errors.length === 0,
      format: "zip",
      filePath,
      errors,
      warnings,
      stats,
    };
  },
};
