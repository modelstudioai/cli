import { join } from "node:path";
import {
  ExitCode,
  generateFilename,
  resolveOutputDir,
  taskPath,
  type Client,
  type CommandOutput,
  type DashScopeImageSyncResponse,
  type DashScopeTaskResponse,
  type LocalizedText,
  type Settings,
} from "bailian-cli-core";
import { poll } from "bailian-cli-runtime";
import { collectTaskImageUrls } from "../shared/task-images.ts";
import {
  allocateDestPaths,
  assertDeliveryFlags,
  deliverArtifacts,
  preflightDeliveryDirectory,
  preflightDestPaths,
  priorOutcomeFromError,
  reportUrlOnlyResult,
  safeOutPrefix,
  urlArtifactSpec,
  type DeliveryBudget,
  type Localize,
  type UrlOnlyItem,
} from "../shared/delivery.ts";
import type { ArtifactSpec } from "../shared/save-artifacts.ts";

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

/** Image URLs from a synchronous multimodal-generation response. */
export function syncImageUrls(response: DashScopeImageSyncResponse): string[] {
  return (response.output.choices || [])
    .flatMap((choice) => choice.message?.content || [])
    .map((item) => item.image)
    .filter(Boolean);
}

/** Poll every submitted task under the shared budget; one failure does not drop the others. */
export async function pollImageTasks(options: {
  client: Client;
  output: CommandOutput;
  taskIds: string[];
  pollInterval: number;
  budget: DeliveryBudget;
}): Promise<ImageOutcome[]> {
  const { client, budget } = options;
  return Promise.all(
    options.taskIds.map(async (taskId): Promise<ImageOutcome> => {
      try {
        const result = await poll<DashScopeTaskResponse>(client, {
          output: options.output,
          url: client.url(taskPath(taskId)),
          intervalSec: options.pollInterval,
          timeoutSec: budget.remainingSec(),
          signal: budget.signal,
          isComplete: (data) => (data as DashScopeTaskResponse).output.task_status === "SUCCEEDED",
          isFailed: (data) => (data as DashScopeTaskResponse).output.task_status === "FAILED",
          getStatus: (data) => (data as DashScopeTaskResponse).output.task_status,
          getErrorMessage: (data) => {
            const output = (data as DashScopeTaskResponse).output;
            return output.message || output.code || undefined;
          },
        });
        return { kind: "images", taskId, urls: collectTaskImageUrls(result.output) };
      } catch (error) {
        return { kind: "failed", stage: "poll", taskId, error };
      }
    }),
  );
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

  const destPaths = imageDestPaths(planned.length, plan, settings);
  const items: ArtifactSpec[] = [];
  const rows: Array<{ url: string; destPath: string }> = [];
  let plannedCursor = 0;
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
      const destPath = destPaths[plannedCursor]!;
      plannedCursor += 1;
      items.push(
        urlArtifactSpec({
          index: items.length,
          destPath,
          url,
          force: plan.force,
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
