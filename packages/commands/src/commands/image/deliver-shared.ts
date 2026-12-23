import { join } from "node:path";
import {
  ExitCode,
  generateFilename,
  resolveOutputDir,
  type Client,
  type CommandOutput,
  type DashScopeImageSyncResponse,
  type LocalizedText,
  type Settings,
} from "bailian-cli-core";
import { collectTaskImageUrls } from "../shared/task-images.ts";
import { pollDashScopeTask } from "../shared/dashscope-task.ts";
import {
  allocateDestPaths,
  assertDeliveryFlags,
  deliverArtifacts,
  preflightDeliveryDirectory,
  preflightDestPaths,
  priorOutcomeFromError,
  reportDeliveryResult,
  reportUrlOnlyResult,
  safeOutPrefix,
  urlArtifactSpec,
  type DeliveryBudget,
  type Localize,
  type UrlOnlyItem,
} from "../shared/delivery.ts";
import {
  artifactErrorFromUnknown,
  defaultRecovery,
  saveArtifacts,
  type ArtifactRecord,
  type ArtifactSpec,
} from "../shared/save-artifacts.ts";

const IMAGE_SUB_DIR = "images";

/** Timeout hint for sync / MCP image flows, which have no task_id to fetch later. */
export const IMAGE_NO_TASK_TIMEOUT_HINT: LocalizedText = {
  "en-US":
    "Increase --timeout. The request may still complete on the server and be billed; the result cannot be fetched later.",
  "zh-CN": "请加大 --timeout。服务端可能仍会完成请求并计费，且结果无法稍后获取。",
};

/** Outcome of one image request (sync / MCP call) or one async task. */
export type ImageOutcome =
  | { kind: "images"; urls: string[]; taskId?: string }
  | { kind: "failed"; stage: "generate" | "poll"; taskId?: string; error: unknown };

export interface ImageDeliveryPlan {
  /** File name prefix without extension. */
  prefix: string;
  /** True when the user passed a non-blank --out-prefix. */
  explicitPrefix: boolean;
  outDir?: string;
  force: boolean;
  noDownload?: boolean;
  /** Requested output slots reserved at preflight for --force --out-prefix. */
  slotCount?: number;
  /** Images expected from one request; failed requests keep these slots unused. */
  imagesPerRequest?: number;
}

/**
 * Validate delivery flags and the destination directory before any request.
 * Callers skip this for --async, which ignores delivery flags.
 */
export function prepareImageDelivery(options: {
  flags: { outDir?: string; outPrefix?: string; force?: boolean; noDownload?: boolean };
  settings: Settings;
  localize: Localize;
  defaultPrefix: () => string;
  /** Requested image count, used to preflight deterministic --force --out-prefix paths. */
  knownItemCount?: number;
  /** Images expected from one request; defaults to 1. */
  imagesPerRequest?: number;
}): ImageDeliveryPlan {
  const { flags, settings, localize } = options;
  assertDeliveryFlags(
    { outDir: flags.outDir, force: flags.force, noDownload: flags.noDownload },
    localize,
  );
  const prefix = safeOutPrefix(flags.outPrefix, {
    fallback: options.defaultPrefix,
    localize,
  });
  if (!flags.noDownload) {
    preflightDeliveryDirectory(settings, {
      outDir: flags.outDir,
      subDir: IMAGE_SUB_DIR,
      localize,
    });
  }
  const plan: ImageDeliveryPlan = {
    prefix,
    explicitPrefix: (flags.outPrefix?.trim().length ?? 0) > 0,
    outDir: flags.outDir,
    force: flags.force === true,
    noDownload: flags.noDownload === true,
    slotCount: options.knownItemCount,
    imagesPerRequest: options.imagesPerRequest ?? 1,
  };
  if (!plan.noDownload && plan.force && plan.explicitPrefix && (options.knownItemCount ?? 0) > 0) {
    preflightDestPaths(imageDestPaths(options.knownItemCount!, plan, settings), {
      force: true,
      localize,
    });
  }
  return plan;
}

/** Default file name prefix derived from the command name and prompt. */
export function defaultImagePrefix(label: string, prompt: string): () => string {
  return () => generateFilename(label, prompt);
}

function imageDestPaths(count: number, plan: ImageDeliveryPlan, settings: Settings): string[] {
  const nameForIndex = (index: number) =>
    count > 1 ? `${plan.prefix}_${String(index + 1).padStart(3, "0")}.png` : `${plan.prefix}.png`;
  // --force with an explicit prefix keeps deterministic names so existing files are replaced.
  if (plan.force && plan.explicitPrefix) {
    const directory = resolveOutputDir(
      settings,
      plan.outDir ? { flagDir: plan.outDir } : { subDir: IMAGE_SUB_DIR },
    );
    return Array.from({ length: count }, (_entry, index) => join(directory, nameForIndex(index)));
  }
  return allocateDestPaths({
    count,
    outDir: plan.outDir,
    settings,
    subDir: IMAGE_SUB_DIR,
    nameForIndex,
  });
}

/** Extra URLs must not reuse another request's reserved slot. */
function extraImageDestPath(
  destPaths: string[],
  plan: ImageDeliveryPlan,
  settings: Settings,
): string {
  if (plan.force && plan.explicitPrefix) {
    const directory = resolveOutputDir(
      settings,
      plan.outDir ? { flagDir: plan.outDir } : { subDir: IMAGE_SUB_DIR },
    );
    const nextIndex = destPaths.length;
    const name =
      nextIndex === 0
        ? `${plan.prefix}.png`
        : `${plan.prefix}_${String(nextIndex + 1).padStart(3, "0")}.png`;
    return join(directory, name);
  }
  return allocateDestPaths({
    count: 1,
    outDir: plan.outDir,
    settings,
    subDir: IMAGE_SUB_DIR,
    nameForIndex: () => `${plan.prefix}.png`,
    taken: new Set(destPaths),
  })[0]!;
}

/** Image URLs from a synchronous multimodal-generation response. */
export function syncImageUrls(response: DashScopeImageSyncResponse): string[] {
  return (response.output.choices || [])
    .flatMap((choice) => choice.message?.content || [])
    .map((item) => item.image)
    .filter(Boolean);
}

/** Poll one submitted task under the shared budget. */
export async function pollImageTask(options: {
  client: Client;
  output: CommandOutput;
  localize: Localize;
  taskId: string;
  pollInterval: number;
  budget: DeliveryBudget;
}): Promise<ImageOutcome> {
  const { client, budget, taskId } = options;
  try {
    const result = await pollDashScopeTask(
      {
        client,
        output: options.output,
        localize: options.localize,
        settings: { timeout: budget.remainingSec() },
      },
      taskId,
      { pollInterval: options.pollInterval, signal: budget.signal },
    );
    return { kind: "images", taskId, urls: collectTaskImageUrls(result.output) };
  } catch (error) {
    return { kind: "failed", stage: "poll", taskId, error };
  }
}

/** Poll every submitted task under the shared budget; one failure does not drop the others. */
export async function pollImageTasks(options: {
  client: Client;
  output: CommandOutput;
  localize: Localize;
  taskIds: string[];
  pollInterval: number;
  budget: DeliveryBudget;
}): Promise<ImageOutcome[]> {
  return Promise.all(options.taskIds.map((taskId) => pollImageTask({ ...options, taskId })));
}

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

export interface DeliverImagesOptions {
  outcomes: ImageOutcome[];
  plan: ImageDeliveryPlan;
  settings: Settings;
  output: CommandOutput;
  budget: DeliveryBudget;
  localize: Localize;
  /** Submitted task IDs echoed in the legacy result (generate wait mode). */
  taskIds?: string[];
  /** Runs after every outcome is ready and before any result is written (O3a). */
  beforeReport?: () => void | Promise<void>;
}

/** Save every returned image through deliverArtifacts and emit legacy fields + artifacts[]. */
export async function deliverImages(options: DeliverImagesOptions): Promise<void> {
  const { outcomes, plan, settings, budget, localize } = options;
  const planned = outcomes.flatMap((outcome) =>
    outcome.kind === "images" ? outcome.urls.map((url) => ({ url, taskId: outcome.taskId })) : [],
  );
  const taskIds = options.taskIds;

  if (plan.noDownload) {
    const items: UrlOnlyItem[] = [];
    const urls: string[] = [];
    for (const outcome of outcomes) {
      if (outcome.kind === "failed") {
        const prior = priorOutcomeFromError(outcome.error, outcome.stage, budget.signal);
        items.push({
          index: items.length,
          ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
          priorFailure: prior.priorFailure,
          priorInterrupted: prior.priorInterrupted,
          interruptedStage: prior.interruptedStage,
        });
        continue;
      }
      if (outcome.urls.length === 0) {
        items.push({
          index: items.length,
          ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
          priorFailure: {
            stage: outcome.taskId ? "poll" : "generate",
            error: {
              message: localize(
                outcome.taskId
                  ? {
                      "en-US": `Image task succeeded but returned no URL: ${outcome.taskId}`,
                      "zh-CN": `图片任务已成功但未返回 URL：${outcome.taskId}`,
                    }
                  : {
                      "en-US": "Image request completed but returned no URL.",
                      "zh-CN": "图片请求已完成但未返回 URL。",
                    },
              ),
              code: ExitCode.GENERAL,
            },
            recovery: outcome.taskId ? undefined : { kind: "none" },
          },
        });
        continue;
      }
      for (const url of outcome.urls) {
        items.push({
          index: items.length,
          url,
          format: "png",
          ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
        });
        urls.push(url);
      }
    }
    reportUrlOnlyResult({
      items,
      output: options.output,
      budget,
      legacy: () => ({
        urls,
        total: urls.length,
        ...(taskIds && taskIds.length === 1 ? { task_id: taskIds[0] } : {}),
        ...(taskIds && taskIds.length > 1 ? { task_ids: taskIds } : {}),
      }),
    });
    return;
  }

  const deterministicSlots = plan.force && plan.explicitPrefix && (plan.slotCount ?? 0) > 0;
  const destCount = deterministicSlots ? Math.max(plan.slotCount!, planned.length) : planned.length;
  let destPaths: string[];
  try {
    destPaths = imageDestPaths(destCount, plan, settings);
  } catch (error) {
    const planError = artifactErrorFromUnknown(error, ExitCode.GENERAL);
    const items: ArtifactSpec[] = [];
    for (const outcome of outcomes) {
      if (outcome.kind === "failed") {
        items.push({
          index: items.length,
          destPath: "",
          ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
          ...priorOutcomeFromError(outcome.error, outcome.stage, budget.signal),
        });
        continue;
      }
      if (outcome.urls.length === 0) {
        items.push({
          index: items.length,
          destPath: "",
          ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
          priorFailure: {
            stage: outcome.taskId ? "poll" : "generate",
            error: {
              message: localize(
                outcome.taskId
                  ? {
                      "en-US": `Image task succeeded but returned no URL: ${outcome.taskId}`,
                      "zh-CN": `图片任务已成功但未返回 URL：${outcome.taskId}`,
                    }
                  : {
                      "en-US": "Image request completed but returned no URL.",
                      "zh-CN": "图片请求已完成但未返回 URL。",
                    },
              ),
              code: ExitCode.GENERAL,
            },
            recovery: outcome.taskId ? undefined : { kind: "none" },
          },
        });
        continue;
      }
      for (const url of outcome.urls) {
        items.push({
          index: items.length,
          destPath: "",
          url,
          format: "png",
          ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
          priorFailure: {
            stage: "publish",
            error: planError,
            recovery: defaultRecovery({ url, task_id: outcome.taskId }),
          },
        });
      }
    }
    await deliverArtifacts({
      items,
      output: options.output,
      quiet: settings.quiet || settings.output === "json",
      budget,
    });
    return;
  }
  const items: ArtifactSpec[] = [];
  const rows: Array<{ url: string; destPath: string }> = [];
  let plannedCursor = 0;
  const failedSlotSpan = plan.imagesPerRequest ?? 1;
  for (const outcome of outcomes) {
    if (outcome.kind === "failed") {
      items.push({
        index: items.length,
        destPath: "",
        ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
        ...priorOutcomeFromError(outcome.error, outcome.stage, budget.signal),
      });
      if (deterministicSlots) plannedCursor += failedSlotSpan;
      continue;
    }
    if (outcome.urls.length === 0) {
      items.push({
        index: items.length,
        destPath: "",
        ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
        priorFailure: {
          stage: outcome.taskId ? "poll" : "generate",
          error: {
            message: localize(
              outcome.taskId
                ? {
                    "en-US": `Image task succeeded but returned no URL: ${outcome.taskId}`,
                    "zh-CN": `图片任务已成功但未返回 URL：${outcome.taskId}`,
                  }
                : {
                    "en-US": "Image request completed but returned no URL.",
                    "zh-CN": "图片请求已完成但未返回 URL。",
                  },
            ),
            code: ExitCode.GENERAL,
          },
          recovery: outcome.taskId ? undefined : { kind: "none" },
        },
      });
      if (deterministicSlots) plannedCursor += failedSlotSpan;
      continue;
    }
    for (const url of outcome.urls) {
      const destPath = destPaths[plannedCursor]!;
      plannedCursor += 1;
      items.push(
        urlArtifactSpec({
          index: items.length,
          destPath,
          url,
          force: plan.force && plan.explicitPrefix,
          format: "png",
          taskId: outcome.taskId,
        }),
      );
      rows.push({ url, destPath });
    }
  }

  await deliverArtifacts({
    items,
    output: options.output,
    quiet: settings.quiet || settings.output === "json",
    budget,
    legacy: () => ({
      urls: rows.map((row) => row.url),
      saved: rows.map((row) => row.destPath),
      total: rows.length,
      ...(taskIds && taskIds.length === 1 ? { task_id: taskIds[0] } : {}),
      ...(taskIds && taskIds.length > 1 ? { task_ids: taskIds } : {}),
    }),
  });
}

function imageSlotCount(plan: ImageDeliveryPlan, outcomeCount: number): number {
  return plan.slotCount && plan.slotCount > 0
    ? plan.slotCount
    : outcomeCount * (plan.imagesPerRequest ?? 1);
}

function planOneImageOutcome(
  outcome: ImageOutcome,
  destPaths: string[],
  slotStart: number,
  options: DeliverImagesOptions,
): { items: ArtifactSpec[]; rows: Array<{ url: string; destPath: string }> } {
  const { plan, budget, localize } = options;
  const items: ArtifactSpec[] = [];
  const rows: Array<{ url: string; destPath: string }> = [];
  if (outcome.kind === "failed") {
    items.push({
      index: 0,
      destPath: "",
      ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
      ...priorOutcomeFromError(outcome.error, outcome.stage, budget.signal),
    });
    return { items, rows };
  }
  if (outcome.urls.length === 0) {
    items.push({
      index: 0,
      destPath: "",
      ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
      priorFailure: {
        stage: outcome.taskId ? "poll" : "generate",
        error: {
          message: localize(
            outcome.taskId
              ? {
                  "en-US": `Image task succeeded but returned no URL: ${outcome.taskId}`,
                  "zh-CN": `图片任务已成功但未返回 URL：${outcome.taskId}`,
                }
              : {
                  "en-US": "Image request completed but returned no URL.",
                  "zh-CN": "图片请求已完成但未返回 URL。",
                },
          ),
          code: ExitCode.GENERAL,
        },
        recovery: outcome.taskId ? undefined : { kind: "none" },
      },
    });
    return { items, rows };
  }
  const span = plan.imagesPerRequest ?? 1;
  for (const [offset, url] of outcome.urls.entries()) {
    const reservedPath = offset < span ? destPaths[slotStart + offset] : undefined;
    const destPath = reservedPath ?? extraImageDestPath(destPaths, plan, options.settings);
    if (!reservedPath) destPaths.push(destPath);
    items.push(
      urlArtifactSpec({
        index: offset,
        destPath,
        url,
        force: plan.force && plan.explicitPrefix,
        format: "png",
        taskId: outcome.taskId,
      }),
    );
    rows.push({ url, destPath });
  }
  return { items, rows };
}

/** Poll and save each image task as it finishes so a slow peer cannot exhaust the budget. */
export async function deliverImagesPipelined(
  outcomePromises: Promise<ImageOutcome>[],
  options: Omit<DeliverImagesOptions, "outcomes">,
): Promise<void> {
  if (options.plan.noDownload) {
    const outcomes = await Promise.all(outcomePromises);
    await options.beforeReport?.();
    await deliverImages({ ...options, outcomes });
    return;
  }
  const slotCount = imageSlotCount(options.plan, outcomePromises.length);
  let destPaths: string[] = [];
  let destPlanError: unknown;
  try {
    destPaths = imageDestPaths(slotCount, options.plan, options.settings);
  } catch (error) {
    destPlanError = error;
  }
  const quiet = options.settings.quiet || options.settings.output === "json";
  const limit = createAsyncLimiter(4);
  const span = options.plan.imagesPerRequest ?? 1;
  let planGate = Promise.resolve();
  const planLocked = async (outcome: ImageOutcome, outcomeIndex: number) => {
    const previous = planGate;
    let releasePlan: () => void = () => {};
    planGate = new Promise<void>((resolve) => {
      releasePlan = resolve;
    });
    await previous;
    try {
      return planOneImageOutcome(outcome, destPaths, outcomeIndex * span, {
        ...options,
        outcomes: [],
      });
    } finally {
      releasePlan();
    }
  };
  const failedPlanPart = (outcome: ImageOutcome, error: unknown) => {
    const planError = artifactErrorFromUnknown(error, ExitCode.GENERAL);
    return {
      artifacts:
        outcome.kind === "images"
          ? outcome.urls.map((url, index) => ({
              index,
              status: "failed" as const,
              stage: "publish" as const,
              url,
              format: "png",
              ...(outcome.taskId ? { task_id: outcome.taskId } : {}),
              error: planError,
              recovery: defaultRecovery({ url, task_id: outcome.taskId }),
            }))
          : [],
      rows: [] as Array<{ url: string; destPath: string }>,
    };
  };
  const parts = await Promise.all(
    outcomePromises.map(async (pending, outcomeIndex) => {
      const outcome = await pending;
      if (destPlanError && outcome.kind === "images" && outcome.urls.length > 0) {
        return failedPlanPart(outcome, destPlanError);
      }
      let planned: { items: ArtifactSpec[]; rows: Array<{ url: string; destPath: string }> };
      try {
        planned = destPlanError
          ? planOneImageOutcome(outcome, [], 0, { ...options, outcomes: [] })
          : await planLocked(outcome, outcomeIndex);
      } catch (error) {
        if (outcome.kind === "images" && outcome.urls.length > 0) {
          return failedPlanPart(outcome, error);
        }
        throw error;
      }
      const saved = await limit(() =>
        saveArtifacts({
          items: planned.items,
          quiet,
          signal: options.budget.signal,
          concurrency: 1,
        }),
      );
      return { artifacts: saved.artifacts, rows: planned.rows };
    }),
  );

  const artifacts: ArtifactRecord[] = [];
  const rows: Array<{ url: string; destPath: string }> = [];
  let nextIndex = 0;
  for (const part of parts) {
    for (const artifact of part.artifacts) {
      artifacts.push({ ...artifact, index: nextIndex });
      nextIndex += 1;
    }
    rows.push(...part.rows);
  }
  await options.beforeReport?.();
  const taskIds = options.taskIds;
  reportDeliveryResult({
    artifacts,
    output: options.output,
    budget: options.budget,
    legacy: () => ({
      urls: rows.map((row) => row.url),
      saved: rows.map((row) => row.destPath),
      total: rows.length,
      ...(taskIds && taskIds.length === 1 ? { task_id: taskIds[0] } : {}),
      ...(taskIds && taskIds.length > 1 ? { task_ids: taskIds } : {}),
    }),
  });
}
