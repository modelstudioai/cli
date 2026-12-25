import { BailianError, ExitCode } from "bailian-cli-core";
import {
  PublishFileError,
  publishFile,
  type AsyncLimiter,
  type PublishDestIdentity,
  type PublishSource,
} from "bailian-cli-runtime";
import { ledgerDestIdentity, type DestinationLedger } from "./destination-ledger.ts";

export type ArtifactStatus = "saved" | "failed" | "interrupted";
export type ArtifactStage = "generate" | "poll" | "download" | "publish";

export interface ArtifactRecovery {
  kind: "task_get" | "url" | "none";
  hint?: string;
}

export interface ArtifactError {
  message: string;
  code?: string | number;
  api_code?: string;
  request_id?: string;
  hint?: string;
}

export interface ArtifactRecord {
  index: number;
  status: ArtifactStatus;
  path?: string;
  url?: string;
  format?: string;
  size?: number;
  task_id?: string;
  base_url?: string;
  config?: string;
  stage?: ArtifactStage;
  error?: ArtifactError;
  recovery?: ArtifactRecovery;
}

export interface ArtifactSpec {
  index: number;
  destPath: string;
  /** Default false (delivery no-clobber). */
  clobber?: boolean;
  /** Preflight identity captured for this destination. */
  expectedDest?: PublishDestIdentity;
  /** How to obtain bytes. Report URL is taken from source when kind is url. */
  source?: PublishSource;
  /**
   * Optional report URL when `source` is not `kind: "url"` (e.g. stream that later
   * exposes a full audio URL for recovery).
   */
  url?: string;
  format?: string;
  task_id?: string;
  base_url?: string;
  config?: string;
  /**
   * Explicit recovery for this item. When set, overrides task_id/url inference
   * (needed for Auto/MCP channels where task_get may be unverified).
   */
  recovery?: ArtifactRecovery;
  /** Failure that happened before save (generate/poll). */
  priorFailure?: {
    stage: ArtifactStage;
    error: ArtifactError;
    recovery?: ArtifactRecovery;
  };
  /** Marked interrupted before save (e.g. queued when Ctrl-C arrived). */
  priorInterrupted?: boolean;
  /** Stage reported for priorInterrupted items. Default "download". */
  interruptedStage?: ArtifactStage;
}

/** Per-run gate acquired before each artifact starts saving. */
export type ArtifactLimiter = AsyncLimiter;

export interface SaveArtifactsOptions {
  items: ArtifactSpec[];
  /** Per-run preflight identities used when an item has no expectedDest. */
  ledger?: DestinationLedger;
  /** Shared per-run limiter acquired before each artifact starts saving. */
  limiter?: ArtifactLimiter;
  concurrency?: number;
  quiet?: boolean;
  signal?: AbortSignal;
}

export interface SaveArtifactsResult {
  artifacts: ArtifactRecord[];
  hasFailure: boolean;
  hasInterrupted: boolean;
}

const TASK_GET_HINT =
  "Retry with the same Profile, region, and endpoint. / 请使用相同的 Profile、地域和接入点重试。";

/** Fields used to infer recovery when an item does not set one. */
export interface RecoverySource {
  recovery?: ArtifactRecovery;
  task_id?: string;
  url?: string;
  source?: ArtifactSpec["source"];
}

function reportUrl(spec: RecoverySource): string | undefined {
  if (spec.url) return spec.url;
  if (spec.source?.kind === "url") return spec.source.url;
  return undefined;
}

function baseFields(
  spec: ArtifactSpec,
): Pick<ArtifactRecord, "index" | "url" | "format" | "task_id" | "base_url" | "config"> {
  const url = reportUrl(spec);
  return {
    index: spec.index,
    ...(url ? { url } : {}),
    ...(spec.format ? { format: spec.format } : {}),
    ...(spec.task_id ? { task_id: spec.task_id } : {}),
    ...(spec.base_url ? { base_url: spec.base_url } : {}),
    ...(spec.config ? { config: spec.config } : {}),
  };
}

/** Infer recovery from an explicit value, then task_id, then a report URL. */
export function defaultRecovery(spec: RecoverySource): ArtifactRecovery {
  if (spec.recovery) return spec.recovery;
  if (spec.task_id) {
    return { kind: "task_get", hint: TASK_GET_HINT };
  }
  if (reportUrl(spec)) return { kind: "url" };
  return { kind: "none" };
}

function isTimeoutReason(reason: unknown): boolean {
  if (reason instanceof BailianError && reason.exitCode === ExitCode.TIMEOUT) return true;
  return reason instanceof Error && reason.name === "TimeoutError";
}

function isCancelCausedSaveError(error: unknown, signal: AbortSignal): boolean {
  if (error === signal.reason) return true;
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return true;
  }
  if (error instanceof PublishFileError && error.cause !== undefined) {
    return isCancelCausedSaveError(error.cause, signal);
  }
  return false;
}

function abortRecord(spec: ArtifactSpec, signal: AbortSignal): ArtifactRecord {
  const reason = signal.reason;
  if (reason instanceof BailianError && reason.exitCode === ExitCode.INTERRUPTED) {
    return {
      ...baseFields(spec),
      status: "interrupted",
      stage: "download",
      error: { message: reason.message, code: ExitCode.INTERRUPTED },
      recovery: defaultRecovery(spec),
    };
  }
  if (isTimeoutReason(reason)) {
    const message =
      reason instanceof Error && reason.message
        ? reason.message
        : "Delivery timed out. / 交付超时。";
    return {
      ...baseFields(spec),
      status: "failed",
      stage: "download",
      error: { message, code: ExitCode.TIMEOUT },
      recovery: defaultRecovery(spec),
    };
  }
  const message =
    reason instanceof Error
      ? reason.message
      : reason
        ? String(reason)
        : "Delivery aborted. / 交付已中止。";
  return {
    ...baseFields(spec),
    status: "failed",
    stage: "download",
    error: {
      message,
      code: reason instanceof BailianError ? reason.exitCode : ExitCode.GENERAL,
    },
    recovery: defaultRecovery(spec),
  };
}

/** Keep structured diagnostics from BailianError on artifact reports. */
export function artifactErrorFromUnknown(error: unknown, fallbackCode?: ExitCode): ArtifactError {
  if (error instanceof BailianError) {
    return {
      message: error.message,
      code: error.exitCode,
      ...(error.api?.apiCode ? { api_code: error.api.apiCode } : {}),
      ...(error.api?.requestId ? { request_id: error.api.requestId } : {}),
      ...(error.hint ? { hint: error.hint } : {}),
    };
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return { message: error.message, code: ExitCode.TIMEOUT };
  }
  if (error instanceof Error) {
    return { message: error.message, code: fallbackCode ?? ExitCode.GENERAL };
  }
  return { message: String(error), code: fallbackCode ?? ExitCode.GENERAL };
}

function errorMessage(error: unknown): ArtifactError {
  return artifactErrorFromUnknown(error, ExitCode.GENERAL);
}

function failureStage(error: unknown): ArtifactStage {
  if (error instanceof PublishFileError) return error.stage;
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return "download";
  }
  return "publish";
}

/**
 * Publish artifact specs with bounded concurrency and per-item settled results.
 * Ordinary item failures do not cancel peers; AbortSignal aborts in-flight work.
 */
export async function saveArtifacts(options: SaveArtifactsOptions): Promise<SaveArtifactsResult> {
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const pending = [...options.items].sort((left, right) => left.index - right.index);
  const artifacts: ArtifactRecord[] = Array.from({ length: pending.length });

  async function saveOne(spec: ArtifactSpec): Promise<ArtifactRecord> {
    if (spec.priorInterrupted) {
      return {
        ...baseFields(spec),
        status: "interrupted",
        stage: spec.interruptedStage ?? "download",
        error: {
          message: "Delivery interrupted. / 交付已中断。",
          code: ExitCode.INTERRUPTED,
        },
        recovery: defaultRecovery(spec),
      };
    }
    if (spec.priorFailure) {
      return {
        ...baseFields(spec),
        status: "failed",
        stage: spec.priorFailure.stage,
        error: spec.priorFailure.error,
        recovery: spec.priorFailure.recovery ?? defaultRecovery(spec),
      };
    }
    if (options.signal?.aborted) {
      return abortRecord(spec, options.signal);
    }
    if (!spec.source) {
      return {
        ...baseFields(spec),
        status: "failed",
        stage: "publish",
        error: {
          message: "No artifact source to publish. / 没有可发布的产物来源。",
          code: ExitCode.GENERAL,
        },
        recovery: defaultRecovery(spec),
      };
    }

    const publish = async (): Promise<ArtifactRecord> => {
      try {
        if (options.signal?.aborted) return abortRecord(spec, options.signal);
        const expectedDest = spec.expectedDest ?? ledgerDestIdentity(options.ledger, spec.destPath);
        const published = await publishFile({
          destPath: spec.destPath,
          source: spec.source!,
          clobber: spec.clobber === true,
          ...(expectedDest ? { expectedDest } : {}),
          quiet: options.quiet,
          signal: options.signal,
          requireComplete: true,
        });
        return {
          ...baseFields(spec),
          status: "saved",
          path: published.path,
          size: published.size,
        };
      } catch (error) {
        if (options.signal?.aborted && isCancelCausedSaveError(error, options.signal)) {
          return abortRecord(spec, options.signal);
        }
        return {
          ...baseFields(spec),
          status: "failed",
          stage: failureStage(error),
          error: errorMessage(error),
          recovery: defaultRecovery(spec),
        };
      }
    };
    if (!options.limiter) return publish();
    try {
      return await options.limiter(publish, options.signal);
    } catch (error) {
      if (options.signal?.aborted) return abortRecord(spec, options.signal);
      return {
        ...baseFields(spec),
        status: "failed",
        stage: failureStage(error),
        error: errorMessage(error),
        recovery: defaultRecovery(spec),
      };
    }
  }

  let nextIndex = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= pending.length) return;
      const spec = pending[current]!;
      artifacts[current] = await saveOne(spec);
    }
  }

  const workerCount = options.limiter
    ? pending.length || 1
    : Math.min(concurrency, pending.length || 1);
  const workers = Array.from({ length: workerCount }, () => worker());
  await Promise.all(workers);

  return {
    artifacts,
    hasFailure: artifacts.some((item) => item.status === "failed"),
    hasInterrupted: artifacts.some((item) => item.status === "interrupted"),
  };
}

/** O2 priority among failed items (first match wins). */
const FAILURE_EXIT_PRIORITY: ExitCode[] = [
  ExitCode.USAGE,
  ExitCode.AUTH,
  ExitCode.QUOTA,
  ExitCode.TIMEOUT,
  ExitCode.NETWORK,
  ExitCode.GENERAL,
];

/** Throw after reporting when any artifact failed or was interrupted. */
export function deliverySummaryError(result: SaveArtifactsResult): BailianError | undefined {
  if (result.hasInterrupted) {
    return new BailianError("Delivery interrupted. / 交付已中断。", ExitCode.INTERRUPTED);
  }
  if (!result.hasFailure) return undefined;

  const failed = result.artifacts.filter((item) => item.status === "failed");
  for (const code of FAILURE_EXIT_PRIORITY) {
    if (failed.some((item) => item.error?.code === code)) {
      if (code === ExitCode.USAGE) {
        const usage = failed.find((item) => item.error?.code === ExitCode.USAGE);
        return new BailianError(
          usage?.error?.message ?? "Delivery usage error. / 交付用法错误。",
          ExitCode.USAGE,
        );
      }
      if (code === ExitCode.AUTH) {
        return new BailianError("Delivery auth failed. / 交付鉴权失败。", ExitCode.AUTH);
      }
      if (code === ExitCode.QUOTA) {
        return new BailianError("Delivery quota exceeded. / 交付配额不足。", ExitCode.QUOTA);
      }
      if (code === ExitCode.TIMEOUT) {
        return new BailianError("Delivery timed out. / 交付超时。", ExitCode.TIMEOUT);
      }
      if (code === ExitCode.NETWORK) {
        return new BailianError("Delivery network error. / 交付网络错误。", ExitCode.NETWORK);
      }
      break;
    }
  }

  const failedCount = failed.length;
  return new BailianError(
    failedCount === 1
      ? "One artifact failed to save. / 有 1 个产物保存失败。"
      : `${failedCount} artifacts failed to save. / 有 ${failedCount} 个产物保存失败。`,
    ExitCode.GENERAL,
  );
}
