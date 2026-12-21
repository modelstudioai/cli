import { BailianError, ExitCode, type CommandOutput, type Settings } from "bailian-cli-core";
import { formatBytes } from "bailian-cli-runtime";
import {
  allocateDestPaths,
  multipleArtifactsForSingleOut,
  priorOutcomeFromError,
  reportDeliveryResult,
  reportUrlOnlyResult,
  urlArtifactSpec,
  type DeliveryBudget,
  type Localize,
  type UrlOnlyItem,
} from "../shared/delivery.ts";
import {
  saveArtifacts,
  type ArtifactRecovery,
  type ArtifactRecord,
  type ArtifactSpec,
} from "../shared/save-artifacts.ts";

export type VideoTaskOutcome =
  | { kind: "videos"; taskId: string; urls: string[] }
  | { kind: "failed"; stage: "generate" | "poll"; taskId?: string; error: unknown };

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
  /** Explicit recovery per item (MCP task IDs are not verified for task get). */
  recoveryFor?: (url: string | undefined) => ArtifactRecovery;
  /** Wait and return URLs without writing files. */
  noDownload?: boolean;
}

type VideoSavedRow = { index: number; taskId: string; url: string; destPath: string };

/** Shared concurrency gate so pipelined task saves do not multiply to 4N. */
function createAsyncLimiter(maxConcurrent: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  const acquire = (): Promise<void> =>
    new Promise((resolve) => {
      if (active < maxConcurrent) {
        active += 1;
        resolve();
        return;
      }
      waiting.push(() => {
        active += 1;
        resolve();
      });
    });
  const release = (): void => {
    active -= 1;
    const next = waiting.shift();
    if (next) next();
  };
  return async <Value>(run: () => Promise<Value>): Promise<Value> => {
    await acquire();
    try {
      return await run();
    } finally {
      release();
    }
  };
}

/** Build ArtifactSpec[] for one or more task outcomes (O3 / O7 / F1b). */
export function planVideoItems(
  outcomes: VideoTaskOutcome[],
  options: DeliverVideosOptions,
): { items: ArtifactSpec[]; savedRows: VideoSavedRow[] } {
  const { explicitOut, budget, localize } = options;
  const planned = outcomes.flatMap((outcome) =>
    outcome.kind === "videos"
      ? outcome.urls.map((url, ordinal) => ({
          taskId: outcome.taskId,
          url,
          name:
            outcome.urls.length > 1
              ? `${outcome.taskId}_${ordinal + 1}.mp4`
              : `${outcome.taskId}.mp4`,
        }))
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
      const destPath = destPaths[plannedCursor]!;
      plannedCursor += 1;
      const spec = urlArtifactSpec({
        index: items.length,
        destPath,
        url,
        force: options.force,
        format: "mp4",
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
      });
      continue;
    }
    if (outcome.urls.length === 0) {
      items.push({
        index: items.length,
        task_id: outcome.taskId,
        ...routeFields,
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
    for (const url of outcome.urls) {
      items.push({
        index: items.length,
        url,
        format: "mp4",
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
    const outcomes = await Promise.all(outcomePromises);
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
  const parts = await Promise.all(
    outcomePromises.map(async (pending) => {
      const outcome = await pending;
      const planned = planVideoItems([outcome], options);
      if (planned.items.length === 0) {
        return { artifacts: [] as ArtifactRecord[], savedRows: planned.savedRows };
      }
      const saved = await limit(() =>
        saveArtifacts({
          items: planned.items,
          quiet,
          signal: options.budget.signal,
          concurrency: 1,
        }),
      );
      return { artifacts: saved.artifacts, savedRows: planned.savedRows };
    }),
  );

  const artifacts: ArtifactRecord[] = [];
  const savedRows: VideoSavedRow[] = [];
  let nextIndex = 0;
  for (const part of parts) {
    const indexMap = new Map<number, number>();
    for (const artifact of part.artifacts) {
      const mapped = nextIndex;
      indexMap.set(artifact.index, mapped);
      artifacts.push({ ...artifact, index: mapped });
      nextIndex += 1;
    }
    for (const row of part.savedRows) {
      savedRows.push({ ...row, index: indexMap.get(row.index) ?? row.index });
    }
  }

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
        return {
          task_id: row.taskId,
          video_url: row.url,
          status: "SUCCEEDED",
          saved: explicitOut,
          size: formatBytes(rows[row.index]?.size ?? 0),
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
