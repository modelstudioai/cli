/**
 * Shared dataset-input pipeline for `finetune <modality> create` and
 * `finetune opd run`: resolve comma-separated file-id / local-path tokens,
 * validate local files through the training profile, and defer upload until
 * pre-flight checks pass. An `oss://` token names a dataset the service reads
 * in place; it is accepted only where the request can carry a mount.
 */
import { existsSync, statSync } from "fs";
import { basename } from "path";
import {
  BailianError,
  ExitCode,
  formatCommand,
  formatIssue,
  isOssMountToken,
  parseOssMountUri,
  uploadDataset,
  type CommandContext,
  type DataModality,
  type DatasetFile,
  type OssMountLocation,
  type TrainingProfile,
} from "bailian-cli-core";

/**
 * A `--datasets` / `--validations` token is treated as a local file to upload
 * when it resolves to an existing file on disk; otherwise it is forwarded
 * verbatim as a previously-uploaded file-id (the `file-xxx` shape returned by
 * `dataset upload`). This lets users skip the manual upload step:
 * `--datasets ./train.jsonl` uploads then trains in one shot.
 */
export function isLocalPath(token: string): boolean {
  return existsSync(token) && statSync(token).isFile();
}

export interface ResolvedDataset {
  /**
   * File-id and local-path tokens in input order (OSS mounts are kept apart in
   * `ossMounts`). Local paths are kept as-is here (a placeholder
   * until `uploadResolvedLocal` swaps them for real file-ids); bare file-ids
   * pass through untouched. In dry-run the paths stay (the previewed body
   * reflects exactly what the user typed).
   */
  fileIds: string[];
  /** Local paths in input order, for the deferred upload step. */
  localPaths: string[];
  /** In-hand size for the first local token, if known (local statSync). */
  firstSize?: number;
  /**
   * Total training-sample count across local tokens, when known. Sourced from
   * `validateDataset`'s `stats.totalRecords` (summed per token). Undefined when
   * any token is a bare file-id (no local file to count) or in dry-run — the
   * pre-submit batch-size gate only fires when this is known, so file-id flows
   * fall through to the platform rather than risk a false positive.
   */
  recordCount?: number;
  /**
   * Aggregated WAV duration estimate across local tokens (TTS ZIP validation
   * `stats.audioSeconds`, header-based). Undefined when no token is a local
   * TTS ZIP, in dry-run (validation skipped), or when headers could not be
   * parsed. Used for the qwen-audio-tts cost estimate / notice.
   */
  audioSeconds?: number;
  /**
   * OSS mounts in input order. The data is not on disk, so it is neither
   * validated nor uploaded, and it does not count towards `recordCount`.
   */
  ossMounts: OssMountLocation[];
}

export interface AnalyzeDatasetOptions {
  /**
   * Accept `oss://` entries. Only a command whose request carries mounts may
   * turn this on; elsewhere an `oss://` entry is rejected instead of being
   * forwarded as a file-id it is not.
   */
  ossMount?: boolean;
}

export function splitDatasetEntries(raw: string): string[] {
  return raw
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean);
}

/**
 * Analyze a comma-separated `--datasets` / `--validations` value WITHOUT
 * uploading: bare file-ids pass through; local paths are validated through the
 * same pipeline as `dataset upload` (so structural errors surface here),
 * their sample count and size are captured for the pre-submit gate, and the
 * path itself is recorded in `localPaths` for a later, deferred upload.
 *
 * Splitting analysis from upload lets the batch-size gate fire before any
 * network call — a doomed job (too few samples) is rejected without burning an
 * upload, and is offline-testable. In dry-run mode local paths are not
 * validated (the preview never touches the network or the disk beyond stat).
 */
export async function analyzeDatasetTokens(
  context: Pick<CommandContext, "settings" | "identity" | "output" | "localize">,
  raw: string,
  label: string,
  profile: TrainingProfile,
  modality: DataModality,
  model: string,
  /** Pre-detected modality for a known path (avoids re-opening the file). */
  knownModality?: { path: string; modality: DataModality },
  options: AnalyzeDatasetOptions = {},
): Promise<ResolvedDataset> {
  const { settings } = context;
  const tokens = splitDatasetEntries(raw);
  if (tokens.length === 0) {
    throw new BailianError(`--${label} must contain at least one entry.`, ExitCode.USAGE);
  }

  const fileIds: string[] = [];
  const localPaths: string[] = [];
  let firstSize: number | undefined;
  let recordCount: number | undefined;
  let audioSeconds: number | undefined;
  // A file-id token has no local file to count, so the total sample count is
  // only knowable when every token is a local path. Once any file-id is seen,
  // flip to unknown and stop accumulating to avoid an undercount that could
  // trip the batch-size gate falsely.
  let recordCountKnown = true;
  const ossMounts: OssMountLocation[] = [];

  for (const token of tokens) {
    if (isOssMountToken(token)) {
      if (!options.ossMount) {
        throw new BailianError(
          context.localize({
            "en-US": `OSS mount (${token}) is only supported by finetune text create.`,
            "zh-CN": `OSS 挂载（${token}）仅 finetune text create 支持。`,
          }),
          ExitCode.USAGE,
        );
      }
      const mount = parseOssMountUri(token);
      if (!mount.valid) {
        throw new BailianError(context.localize(mount.reason), ExitCode.USAGE);
      }
      ossMounts.push(mount.location);
      recordCountKnown = false;
      continue;
    }
    if (!isLocalPath(token)) {
      fileIds.push(token);
      recordCountKnown = false;
      continue;
    }

    fileIds.push(token);
    localPaths.push(token);

    if (settings.dryRun) continue;

    // The command's modality is authoritative; each local file is validated
    // under that modality's schema. Reuse the caller's pre-detected modality
    // when available to avoid opening the same file twice (matters for large
    // ZIPs).
    const tokenModality =
      knownModality && knownModality.path === token ? knownModality.modality : modality;

    // Local path → validate through the profile. The profile internally routes
    // to the correct validator based on modality. Upload is deferred to
    // `uploadResolvedLocal` so the gate can run first. `model` is forwarded for
    // schema-agnostic cross-checks.
    const result = await profile.validate(token, tokenModality, { model });
    if (!result.valid) {
      const lines = [
        `Dataset validation failed for ${token}`,
        ...result.errors.slice(0, 10).map(formatIssue),
      ];
      if (result.errors.length > 10) {
        lines.push(`  … and ${result.errors.length - 10} more error(s).`);
      }
      lines.push(
        "",
        `Hint: re-run \`${formatCommand(context.identity, "dataset validate --file <path>")}\` for the full report,`,
        `      or upload manually with \`${formatCommand(context.identity, "dataset upload --no-validate")}\` and`,
        "      pass the resulting file-id here.",
      );
      throw new BailianError(lines.join("\n"), ExitCode.GENERAL);
    }
    if (result.warnings.length > 0) {
      context.output.warning({
        code: "DATASET_VALIDATION_WARNINGS",
        message: {
          "en-US": `Dataset validation passed with ${result.warnings.length} warning(s) for ${token}.`,
          "zh-CN": `${token} 数据集校验通过，共 ${result.warnings.length} 条警告。`,
        },
        details: { file: token, warnings: result.warnings },
      });
    }

    // Accumulate the sample count so the caller can pre-flight the batch-size
    // gate before submitting. `totalRecords` is set by the jsonl validator as
    // (non-blank lines); undefined stats fall back to "unknown" (no gate).
    const tokenRecords = result.stats.totalRecords;
    if (typeof tokenRecords === "number") {
      recordCount = (recordCount ?? 0) + tokenRecords;
    }
    // Same aggregation for the TTS WAV duration estimate (header-based).
    const tokenAudioSeconds = result.stats.audioSeconds;
    if (typeof tokenAudioSeconds === "number") {
      audioSeconds = (audioSeconds ?? 0) + tokenAudioSeconds;
    }
    if (firstSize === undefined) firstSize = statSync(token).size;
  }

  return {
    fileIds,
    localPaths,
    firstSize,
    recordCount: recordCountKnown ? recordCount : undefined,
    audioSeconds,
    ossMounts,
  };
}

/**
 * Upload each local path recorded in `resolved.localPaths`, swapping the
 * placeholder path entries in `resolved.fileIds` for the returned file-ids.
 * Returns the uploaded file records. No-op in dry-run. Validation already
 * happened in `analyzeDatasetTokens`, so this is pure upload.
 */
export async function uploadResolvedLocal(
  context: Pick<CommandContext, "client" | "output">,
  resolved: ResolvedDataset,
  purpose: string,
  label: string,
  workspaceId?: string,
): Promise<DatasetFile[]> {
  const { client } = context;
  const uploaded: DatasetFile[] = [];
  for (const [index, token] of resolved.fileIds.entries()) {
    if (!isLocalPath(token)) continue;
    const file: DatasetFile = await uploadDataset(client, {
      filePath: token,
      purpose,
      workspaceId,
    });
    if (!file.file_id) {
      throw new BailianError(
        `Upload of ${token} succeeded but no file_id was returned.`,
        ExitCode.GENERAL,
      );
    }
    uploaded.push(file);
    resolved.fileIds[index] = file.file_id;
    context.output.info({
      "en-US": `Uploaded ${basename(token)} → ${file.file_id} (auto from --${label})`,
      "zh-CN": `已上传 ${basename(token)} → ${file.file_id}（来自 --${label}）`,
    });
  }
  return uploaded;
}
