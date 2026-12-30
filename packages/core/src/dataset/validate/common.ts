/**
 * Common pre-flight guards shared by every dataset validator.
 *
 * Keeping these here means new format validators only worry about structural
 * concerns — they don't have to redo existence / size / extension checks,
 * and we get one place to tune limits if the platform changes them.
 */
import { existsSync, statSync } from "fs";
import { basename, extname } from "path";
import { BailianError } from "../../errors/base.ts";
import { ExitCode } from "../../errors/codes.ts";
import type { DatasetSchema, ValidationIssue, ValidationStats } from "./types.ts";

/**
 * Single-file cap for every `purpose=fine-tune` upload (SFT / DPO / CPT /
 * decision / TTS alike): 300 MB per the file upload API. The 200 MB figure in
 * the tuning-data guide is the console limit; this CLI uploads via the API.
 */
export const MAX_DATASET_BYTES = 300 * 1024 * 1024;

/**
 * Image / video generation training ZIP cap — 1 GB per the file upload API and
 * the Wan fine-tuning guides. Used by `bl dataset upload` for media schemas and
 * by the `sft-lora` training profile for image / video validation. (The 2 GB
 * figure in the tuning-data guide applies to multimodal *evaluation* sets only.)
 */
export const MAX_MEDIA_ZIP_BYTES = 1024 * 1024 * 1024;

/**
 * Cap for a given record schema. Text-like schemas (chatml / dpo / cpt /
 * decision / tts) share the fine-tune purpose cap; only image / video ZIPs get
 * the larger media cap. Shared by `dataset upload` and `dataset validate` so
 * both commands reject the same files.
 */
export function resolveDatasetMaxBytes(schema: DatasetSchema | undefined): number {
  return schema === "image" || schema === "video" ? MAX_MEDIA_ZIP_BYTES : MAX_DATASET_BYTES;
}

/** Human-readable size with enough precision to never round back to the cap. */
export function formatSizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)}GB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)}MB`;
}

export interface PreflightResult {
  bytes: number;
  ext: string;
}

/**
 * Validate that the path exists, is a file, and (optionally) within the size
 * cap. Throws a USAGE-coded BailianError on user-visible problems so callers
 * fail fast with a clean exit code.
 */
export function preflight(filePath: string, maxBytes = MAX_DATASET_BYTES): PreflightResult {
  if (!existsSync(filePath)) {
    throw new BailianError(`File not found: ${filePath}`, ExitCode.USAGE);
  }
  const stat = statSync(filePath);
  if (!stat.isFile()) {
    throw new BailianError(`Not a regular file: ${filePath}`, ExitCode.USAGE);
  }
  if (stat.size === 0) {
    throw new BailianError(`File is empty: ${filePath}`, ExitCode.USAGE);
  }
  if (stat.size > maxBytes) {
    throw new BailianError(
      `File too large: ${basename(filePath)} is ${stat.size} bytes (${formatSizeLabel(stat.size)}), exceeding the ${formatSizeLabel(maxBytes)} dataset upload cap (${maxBytes} bytes).`,
      ExitCode.USAGE,
      "Caps follow --schema or, for ZIPs without --schema, the detected content: text / CPT / decision / TTS files 300 MB, image / video ZIPs 1 GB. Split the file; if an image/video ZIP was not detected, pass --schema image|video. / 上限随 --schema 而定，未传 --schema 的 ZIP 按识别内容判定：文本 / CPT / decision / TTS 为 300 MB，图像 / 视频 ZIP 为 1 GB。请拆分文件；若图像 / 视频 ZIP 未被识别，请补传 --schema image|video。",
    );
  }
  return {
    bytes: stat.size,
    ext: extname(filePath).toLowerCase(),
  };
}

export function makeIssue(
  severity: ValidationIssue["severity"],
  code: string,
  message: string,
  extra: Partial<Pick<ValidationIssue, "line" | "path" | "file">> = {},
): ValidationIssue {
  return { severity, code, message, ...extra };
}

export function emptyStats(): ValidationStats {
  return {};
}

/**
 * Parse a `--schema` CLI value into a `DatasetSchema` (or `undefined` for
 * auto-detect). Single source of truth for the schema vocabulary so `dataset
 * validate`, `dataset upload`, and any future caller agree on accepted values
 * and error wording. Throws USAGE for anything unrecognized.
 */
export function parseDatasetSchemaFlag(value: string | undefined): DatasetSchema | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const v = value.trim();
  if (
    v === "chatml" ||
    v === "dpo" ||
    v === "cpt" ||
    v === "decision" ||
    v === "tts" ||
    v === "tts-eval" ||
    v === "image" ||
    v === "video"
  )
    return v;
  throw new BailianError(
    `Unsupported --schema "${value}". Supported: chatml, dpo, cpt, decision, tts, tts-eval, image, video. / 不支持的 --schema；可选值：chatml、dpo、cpt、decision、tts、tts-eval、image、video。`,
    ExitCode.USAGE,
    `Omit --schema to auto-detect per record (state/questions → decision, chosen/rejected → DPO, text → CPT, wav_fn → TTS, img_path → image, first_frame_path/video_path → video, else ChatML). / 省略 --schema 可逐条自动识别。`,
  );
}

/** Produce a deterministic set of sample line indices for deep checking.
 *  Indices are 1-based to match what users see in editors / error messages.
 *
 *  Strategy: front 50 + ~100 evenly spaced + last 10. Capped, deduped, sorted.
 */
export function pickSampleLines(totalLines: number, frontN = 50, midN = 100, tailN = 10): number[] {
  if (totalLines <= 0) return [];
  if (totalLines <= frontN + tailN) {
    return Array.from({ length: totalLines }, (_, i) => i + 1);
  }
  const set = new Set<number>();
  for (let i = 1; i <= Math.min(frontN, totalLines); i++) set.add(i);
  for (let i = 0; i < tailN; i++) set.add(totalLines - i);
  const step = Math.max(1, Math.ceil(totalLines / midN));
  for (let i = frontN + 1; i <= totalLines - tailN; i += step) set.add(i);
  return [...set].filter((n) => n >= 1 && n <= totalLines).sort((a, b) => a - b);
}
