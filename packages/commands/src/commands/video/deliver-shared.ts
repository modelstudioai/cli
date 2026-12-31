import { BailianError, ExitCode, type CommandOutput, type Settings } from "bailian-cli-core";
import { createAsyncLimiter, formatBytes } from "bailian-cli-runtime";
import {
  allocateDestPaths,
  multipleArtifactsForSingleOut,
  priorOutcomeFromError,
  reportDeliveryResult,
  reportUrlOnlyResult,
  urlArtifactSpec,
  type DeliveryBudget,
  type DestinationLedger,
  type Localize,
  type UrlOnlyItem,
} from "../shared/delivery.ts";
import { videoFormatFromUrl } from "../shared/task-artifacts.ts";
import {
  artifactErrorFromUnknown,
  defaultRecovery,
  saveArtifacts,
  type ArtifactRecovery,
  type ArtifactRecord,
  type ArtifactSpec,
} from "../shared/save-artifacts.ts";

export type VideoTaskOutcome =
  | { kind: "videos"; taskId: string; urls: string[]; indexes?: number[] }
  | { kind: "failed"; stage: "generate" | "poll"; taskId?: string; error: unknown };

function videoItemIndex(
  outcome: Extract<VideoTaskOutcome, { kind: "videos" }>,
  ordinal: number,
  fallback: number,
  useOriginal: boolean,
): number {
  if (!useOriginal) return fallback;
  return outcome.indexes?.[ordinal] ?? fallback;
}

export interface DeliverVideosOptions {
  explicitOut: string | undefined;
  outDir: string | undefined;
  force: boolean;
  settings: Settings;
  output: CommandOutput;
  budget: DeliveryBudget;
  localize: Localize;
  baseUrl?: string;
  config?: string;
  /** Bound concurrent publishFile calls across pipelined tasks (default 4). */
  downloadConcurrency?: number;
  /** Shared auto-name reservations for one pipelined run. */
  reservedPaths?: Set<string>;
  /** Preflight identities for this command run. */
  ledger?: DestinationLedger;
  /** Explicit recovery per item (MCP task IDs are not verified for task get). */
  recoveryFor?: (url: string | undefined) => ArtifactRecovery;
  /** Wait and return URLs without writing files. */
  noDownload?: boolean;
  /** Runs after every outcome is ready and before any result is written (O3a). */
  beforeReport?: () => void | Promise<void>;
}

type VideoSavedRow = { index: number; taskId: string; url: string; destPath: string };

/** Build ArtifactSpec[] for one or more task outcomes (O3 / O7 / F1b). */
export function planVideoItems(
  outcomes: VideoTaskOutcome[],
  options: DeliverVideosOptions,
): { items: ArtifactSpec[]; savedRows: VideoSavedRow[] } {
  const { explicitOut, budget, localize } = options;
  const useOriginalIndexes = outcomes.length === 1;
  const planned = outcomes.flatMap((outcome) =>
    outcome.kind === "videos"
      ? outcome.urls.map((url, ordinal) => {
          const format = videoFormatFromUrl(url);
          return {
            taskId: outcome.taskId,
            url,
            format,
            index: videoItemIndex(outcome, ordinal, ordinal, useOriginalIndexes),
            name:
              outcome.urls.length > 1
                ? `${outcome.taskId}_${ordinal + 1}.${format}`
                : `${outcome.taskId}.${format}`,
          };
        })
      : [],
  );
  const unexpectedMultiple = explicitOut !== undefined && planned.length > 1;
  const destPaths = unexpectedMultiple
    ? planned.map(() => explicitOut ?? "")
    : allocateDestPaths({
        count: planned.length,
        explicitOut,
        outDir: options.outDir,
        settings: options.settings,
        subDir: "videos",
        nameForIndex: (index) => planned[index]!.name,
        taken: options.reservedPaths,
      });
  const routeFields = {
    ...(options.baseUrl ? { base_url: options.baseUrl } : {}),
    ...(options.config ? { config: options.config } : {}),
  };

  const items: ArtifactSpec[] = [];
  const savedRows: VideoSavedRow[] = [];
  let plannedCursor = 0;
  for (const outcome of outcomes) {
    if (outcome.kind === "failed") {
      items.push({
        index: items.length,
        destPath: "",
        ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
        ...routeFields,
        ...(options.recoveryFor ? { recovery: options.recoveryFor(undefined) } : {}),
        ...priorOutcomeFromError(outcome.error, outcome.stage, budget.signal),
      });
      continue;
    }
    if (outcome.urls.length === 0) {
      items.push({
        index: items.length,
        destPath: "",
        task_id: outcome.taskId,
        ...routeFields,
        ...(options.recoveryFor ? { recovery: options.recoveryFor(undefined) } : {}),
        priorFailure: {
          stage: "poll",
          error: {
            message: localize({
              "en-US": `Video task succeeded but returned no URL: ${outcome.taskId}`,
              "zh-CN": `视频任务已成功但未返回 URL：${outcome.taskId}`,
            }),
            code: ExitCode.GENERAL,
          },
        },
      });
      continue;
    }
    for (const url of outcome.urls) {
      const plannedItem = planned[plannedCursor]!;
      const destPath = destPaths[plannedCursor]!;
      plannedCursor += 1;
      const spec = urlArtifactSpec({
        index: plannedItem.index,
        destPath,
        url,
        force: options.force && Boolean(options.explicitOut),
        format: plannedItem.format,
        taskId: outcome.taskId,
        baseUrl: options.baseUrl,
        config: options.config,
        recovery: options.recoveryFor?.(url),
      });
      items.push(
        unexpectedMultiple
          ? { ...spec, ...multipleArtifactsForSingleOut(planned.length, localize) }
          : spec,
      );
      savedRows.push({ index: spec.index, taskId: outcome.taskId, url, destPath });
    }
  }
  return { items, savedRows };
}

/**
 * As each task poll settles, save its artifacts immediately so early completions
 * are not starved by a slow peer under the shared --timeout budget.
 */
function urlOnlyVideoItems(
  outcomes: VideoTaskOutcome[],
  options: DeliverVideosOptions,
): { items: UrlOnlyItem[]; urls: Array<{ taskId: string; url: string }> } {
  const items: UrlOnlyItem[] = [];
  const urls: Array<{ taskId: string; url: string }> = [];
  const routeFields = {
    ...(options.baseUrl ? { base_url: options.baseUrl } : {}),
    ...(options.config ? { config: options.config } : {}),
  };
  const useOriginalIndexes = outcomes.length === 1;
  for (const outcome of outcomes) {
    if (outcome.kind === "failed") {
      const prior = priorOutcomeFromError(outcome.error, outcome.stage, options.budget.signal);
      items.push({
        index: items.length,
        ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
        ...routeFields,
        ...(options.recoveryFor ? { recovery: options.recoveryFor(undefined) } : {}),
        priorFailure: prior.priorFailure,
        priorInterrupted: prior.priorInterrupted,
        interruptedStage: prior.interruptedStage,
      });
      continue;
    }
    if (outcome.urls.length === 0) {
      items.push({
        index: items.length,
        task_id: outcome.taskId,
        ...routeFields,
        ...(options.recoveryFor ? { recovery: options.recoveryFor(undefined) } : {}),
        priorFailure: {
          stage: "poll",
          error: {
            message: options.localize({
              "en-US": `Video task succeeded but returned no URL: ${outcome.taskId}`,
              "zh-CN": `视频任务已成功但未返回 URL：${outcome.taskId}`,
            }),
            code: ExitCode.GENERAL,
          },
        },
      });
      continue;
    }
    for (const [ordinal, url] of outcome.urls.entries()) {
      items.push({
        index: videoItemIndex(outcome, ordinal, items.length, useOriginalIndexes),
        url,
        format: videoFormatFromUrl(url),
        task_id: outcome.taskId,
        ...routeFields,
        recovery: options.recoveryFor?.(url),
      });
      urls.push({ taskId: outcome.taskId, url });
    }
  }
  return { items, urls };
}

export async function deliverVideosPipelined(
  outcomePromises: Promise<VideoTaskOutcome>[],
  options: DeliverVideosOptions,
): Promise<void> {
  if (options.noDownload) {
    const outcomes = await Promise.all(
      outcomePromises.map((pending) =>
        pending.catch((error: unknown): VideoTaskOutcome => ({
          kind: "failed",
          stage: "generate",
          error,
        })),
      ),
    );
    await options.beforeReport?.();
    const planned = urlOnlyVideoItems(outcomes, options);
    reportUrlOnlyResult({
      items: planned.items,
      output: options.output,
      budget: options.budget,
      legacy: () => {
        const videos = planned.urls.map((row) => ({ task_id: row.taskId, video_url: row.url }));
        return videos.length === 1 ? videos[0]! : { videos, total: videos.length };
      },
    });
    return;
  }
  const quiet = options.settings.quiet || options.settings.output === "json";
  const limit = createAsyncLimiter(Math.max(1, options.downloadConcurrency ?? 4));
  const reservedPaths = options.reservedPaths ?? new Set<string>();
  const pipelineOptions = { ...options, reservedPaths };
  let planGate = Promise.resolve();
  const planLocked = async (outcome: VideoTaskOutcome) => {
    const previous = planGate;
    let releasePlan: () => void = () => {};
    planGate = new Promise<void>((resolve) => {
      releasePlan = resolve;
    });
    await previous;
    try {
      return planVideoItems([outcome], pipelineOptions);
    } finally {
      releasePlan();
    }
  };
  const parts = await Promise.all(
    outcomePromises.map(async (pending) => {
      const outcome = await pending.catch((error: unknown): VideoTaskOutcome => ({
        kind: "failed",
        stage: "generate",
        error,
      }));
      let planned: { items: ArtifactSpec[]; savedRows: VideoSavedRow[] };
      try {
        planned = await planLocked(outcome);
      } catch (error) {
        const routeFields = {
          ...(options.baseUrl ? { base_url: options.baseUrl } : {}),
          ...(options.config ? { config: options.config } : {}),
        };
        const planError = artifactErrorFromUnknown(error, ExitCode.GENERAL);
        // Keep generated URLs so a planning failure can still be recovered.
        if (outcome.kind === "videos" && outcome.urls.length > 0) {
          return {
            artifacts: outcome.urls.map((url, urlIndex) => ({
              index: videoItemIndex(outcome, urlIndex, urlIndex, true),
              status: "failed" as const,
              stage: "publish" as const,
              url,
              format: videoFormatFromUrl(url),
              task_id: outcome.taskId,
              ...routeFields,
              error: planError,
              recovery:
                options.recoveryFor?.(url) ?? defaultRecovery({ url, task_id: outcome.taskId }),
            })),
            savedRows: [] as VideoSavedRow[],
          };
        }
        return {
          artifacts: [
            {
              index: 0,
              status: "failed" as const,
              stage: "publish" as const,
              ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
              ...routeFields,
              error: planError,
              recovery: options.recoveryFor?.(undefined) ?? { kind: "none" as const },
            },
          ],
          savedRows: [] as VideoSavedRow[],
        };
      }
      if (planned.items.length === 0) {
        return { artifacts: [] as ArtifactRecord[], savedRows: planned.savedRows };
      }
      const saved = await saveArtifacts({
        items: planned.items,
        ledger: options.ledger,
        limiter: limit,
        quiet,
        signal: options.budget.signal,
      });
      return { artifacts: saved.artifacts, savedRows: planned.savedRows };
    }),
  );

  const artifacts: ArtifactRecord[] = [];
  const savedRows: VideoSavedRow[] = [];
  const remapBatchIndexes = parts.length > 1;
  let nextIndex = 0;
  for (const part of parts) {
    const indexMap = new Map<number, number>();
    for (const artifact of part.artifacts) {
      const mapped = remapBatchIndexes ? nextIndex : artifact.index;
      indexMap.set(artifact.index, mapped);
      artifacts.push({ ...artifact, index: mapped });
      nextIndex += 1;
    }
    for (const row of part.savedRows) {
      savedRows.push({ ...row, index: indexMap.get(row.index) ?? row.index });
    }
  }

  await options.beforeReport?.();
  const explicitOut = options.explicitOut;
  reportDeliveryResult({
    artifacts,
    output: options.output,
    budget: options.budget,
    legacy: (rows) => {
      if (explicitOut) {
        const row = savedRows[0];
        if (!row) {
          throw new BailianError(
            options.localize({
              "en-US": "No video was saved.",
              "zh-CN": "未保存任何视频。",
            }),
            ExitCode.GENERAL,
          );
        }
        const saved = rows.find((item) => item.index === row.index) ?? rows[0];
        return {
          task_id: row.taskId,
          video_url: row.url,
          status: "SUCCEEDED",
          saved: explicitOut,
          size: formatBytes(saved?.size ?? 0),
        };
      }
      const videos = savedRows.map((row) => ({
        task_id: row.taskId,
        video_url: row.url,
        saved: row.destPath,
      }));
      return videos.length === 1 ? videos[0]! : { videos, total: videos.length };
    },
  });
}
