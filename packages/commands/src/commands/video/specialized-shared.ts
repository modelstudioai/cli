import {
  BailianError,
  ExitCode,
  REGIONS,
  ASYNC_FLAG,
  assertTemporaryUploadSupported,
  imageFileToDataUri,
  isDataUri,
  redactDataUri,
  type Client,
  type CommandContext,
  type DashScopeAsyncResponse,
  type DashScopeTaskResponse,
  type FlagsDef,
  type LocalizedText,
} from "bailian-cli-core";
import { abortableSleep } from "bailian-cli-runtime";
import { dirname } from "path";
import { accessSync, constants, existsSync, lstatSync, statSync } from "fs";
import { pollDashScopeTask } from "../shared/dashscope-task.ts";
import { orderedVideoFields } from "./model-defaults.ts";
import {
  FORCE_FLAG,
  NO_DOWNLOAD_FLAG,
  OUT_DIR_FLAG,
  allocateDestPaths,
  deliverArtifacts,
  planFailureSpecs,
  multipleArtifactsForSingleOut,
  preflightDeliveryDirectory,
  createDestinationLedger,
  preflightDestPaths,
  priorOutcomeFromError,
  reportUrlOnlyResult,
  resolveExplicitFilePath,
  throwIfInterrupted,
  urlArtifactSpec,
  validateDeliveryFlags,
  withDeliveryBudget,
} from "../shared/delivery.ts";
import { isHttpUrl } from "../shared/translation.ts";
import { taskArtifactIndexForUrl } from "../shared/task-artifacts.ts";

/** Floor aligned with video edit/ref long-running tasks. */
export const SPECIALIZED_VIDEO_TIMEOUT_FLOOR_SEC = 600;

const BEIJING_ONLY_MESSAGE: LocalizedText = {
  "en-US":
    "This model is available only in China (Beijing). Use the Beijing base URL (https://dashscope.aliyuncs.com) and a Beijing-region API Key.",
  "zh-CN":
    "该模型仅支持华北 2（北京）地域。请使用北京地域 base URL（https://dashscope.aliyuncs.com）和北京地域 API Key。",
};

export const SPECIALIZED_VIDEO_SHARED_FLAGS = {
  out: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Save video to this file on completion (default: <output-dir>/videos/<task_id>.mp4)",
      "zh-CN": "完成后将视频保存到此文件（默认：<output-dir>/videos/<task_id>.mp4）",
    },
  },
  download: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Alias of --out",
      "zh-CN": "--out 的别名",
    },
  },
  ...OUT_DIR_FLAG,
  ...FORCE_FLAG,
  ...NO_DOWNLOAD_FLAG,
  ...ASYNC_FLAG,
  pollInterval: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US": "Polling interval when waiting (default: 15)",
      "zh-CN": "等待任务时的轮询间隔（默认：15 秒）",
    },
  },
} satisfies FlagsDef;

export function pendingUploadMarker(localPath: string): string {
  return `<local-file:${localPath};pending-upload>`;
}

/** Options for dry-run local media that would otherwise temporary-upload. */
export type PreviewMediaOptions = {
  /** Token Plan local images preview as Data URIs (real path skips temporary upload). */
  inlineLocalImageAsDataUri?: boolean;
  /** Offline temporary-upload gate matching a real uploadFile call. */
  temporaryUpload?: { baseUrl: string; apiKey?: string };
};

/** Build temporary-upload preview options from the active client connection. */
export function temporaryUploadPreviewOptions(
  client: Client,
): PreviewMediaOptions["temporaryUpload"] {
  return {
    baseUrl: client.baseUrl,
    // Sentinel for rejectOfficialTokenPlanKey; avoid exportApiCredential (commands lint).
    apiKey: client.usesTokenPlanConnection() ? "sk-sp-" : "",
  };
}

/** Dry-run media preview without network I/O; redact Data URIs before local-file markers. */
export function previewMediaUrl(value: string, options?: PreviewMediaOptions): string {
  if (isHttpUrl(value) || value.startsWith("oss://")) return value;
  if (isDataUri(value)) return redactDataUri(value);
  if (options?.inlineLocalImageAsDataUri) {
    return redactDataUri(imageFileToDataUri(value));
  }
  if (options?.temporaryUpload) {
    assertTemporaryUploadSupported(
      options.temporaryUpload.baseUrl,
      options.temporaryUpload.apiKey ?? "",
    );
  }
  return pendingUploadMarker(value);
}

function isOssUrl(value: string): boolean {
  return value.startsWith("oss://");
}

/** Usage error for media flags; safe for command.validate (auth-independent). */
export function mediaInputError(
  value: string | undefined,
  flagName: string,
  options?: { allowLocal?: boolean },
): LocalizedText | undefined {
  if (value === undefined || value === "") {
    return {
      "en-US": `${flagName} must not be empty.`,
      "zh-CN": `${flagName} 不能为空。`,
    };
  }
  // Pass http(s) through as-is (including non-ASCII); no encodeURI.
  if (isHttpUrl(value)) return undefined;
  if (isOssUrl(value)) {
    if (options?.allowLocal === false) {
      return {
        "en-US": `${flagName} must be a public http(s) URL (oss:// and local paths are not supported in v1).`,
        "zh-CN": `${flagName} 必须是公网 http(s) URL（v1 不支持 oss:// 与本地路径）。`,
      };
    }
    return undefined;
  }
  if (options?.allowLocal === false) {
    return {
      "en-US": `${flagName} must be a public http(s) URL (local paths are not supported in v1).`,
      "zh-CN": `${flagName} 必须是公网 http(s) URL（v1 不支持本地路径）。`,
    };
  }
  if (!existsSync(value)) {
    return {
      "en-US": `File not found: ${value}`,
      "zh-CN": `文件不存在：${value}`,
    };
  }
  if (!statSync(value).isFile()) {
    return {
      "en-US": `Not a file: ${value}`,
      "zh-CN": `不是文件：${value}`,
    };
  }
  return undefined;
}

/** Validate --download before submitting a billable task. */
export function downloadPathError(downloadPath: string | undefined): LocalizedText | undefined {
  if (downloadPath === undefined || downloadPath === "") return undefined;
  try {
    const entry = lstatSync(downloadPath);
    const targetStats = entry.isSymbolicLink() ? statSync(downloadPath) : entry;
    if (!targetStats.isFile()) {
      return {
        "en-US": `--download must be a regular file path (not a directory): ${downloadPath}`,
        "zh-CN": `--download 必须是普通文件路径（不能是目录）：${downloadPath}`,
      };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      return {
        "en-US": `Cannot access --download path: ${downloadPath}`,
        "zh-CN": `无法访问 --download 路径：${downloadPath}`,
      };
    }
  }

  const parentDir = dirname(downloadPath);
  if (!existsSync(parentDir)) return undefined;
  try {
    accessSync(parentDir, constants.W_OK);
  } catch {
    return {
      "en-US": `--download parent directory is not writable: ${parentDir}`,
      "zh-CN": `--download 父目录不可写：${parentDir}`,
    };
  }
  return undefined;
}

/** Shared validate for --async / --out/--download / --out-dir / --poll-interval. */
export function specializedLifecycleFlagError(flags: {
  async?: boolean;
  out?: string;
  download?: string;
  outDir?: string;
  force?: boolean;
  noDownload?: boolean;
  pollInterval?: number;
}): LocalizedText | undefined {
  if (
    flags.pollInterval !== undefined &&
    (!(flags.pollInterval > 0) || !Number.isFinite(flags.pollInterval))
  ) {
    return {
      "en-US": "--poll-interval must be a positive number.",
      "zh-CN": "--poll-interval 必须为正数。",
    };
  }
  if (flags.async && flags.pollInterval !== undefined) {
    return {
      "en-US": "--async cannot be combined with --poll-interval.",
      "zh-CN": "--async 不能与 --poll-interval 同时使用。",
    };
  }
  const deliveryError = validateDeliveryFlags({
    out: flags.out,
    download: flags.download,
    outDir: flags.outDir,
    async: flags.async,
    force: flags.force,
    noDownload: flags.noDownload,
  });
  if (deliveryError) return deliveryError;
  return downloadPathError(resolveExplicitFilePath(flags));
}

export async function resolveMediaUrl(
  client: Client,
  value: string,
  model: string,
  opts: { signal?: AbortSignal } = {},
): Promise<string> {
  if (isHttpUrl(value) || isOssUrl(value)) return value;
  return client.uploadFile(value, model, opts);
}

/** Reject known non-Beijing official DashScope hosts before submitting. */
export function assertBeijingDashScopeEndpoint(
  endpointUrl: string,
  localize: (text: LocalizedText) => string,
): void {
  let hostname: string;
  try {
    hostname = new URL(endpointUrl).hostname;
  } catch {
    return;
  }
  const beijingHost = new URL(REGIONS.cn).hostname;
  if (hostname === beijingHost) return;
  if (hostname.endsWith(".cn-beijing.maas.aliyuncs.com")) return;

  const intlHost = new URL(REGIONS.intl).hostname;
  const usHost = new URL(REGIONS.us).hostname;
  const isKnownNonBeijing =
    hostname === intlHost ||
    hostname === usHost ||
    hostname.includes("dashscope-intl") ||
    hostname.includes("dashscope-us") ||
    hostname.includes("ap-southeast-1") ||
    hostname.includes("us-east-1");
  if (!isKnownNonBeijing) return;

  throw new BailianError(localize(BEIJING_ONLY_MESSAGE), ExitCode.USAGE);
}

export type SpecializedVideoUrlExtractor = (task: DashScopeTaskResponse) => string[];

function pushUniqueUrl(urls: string[], url: string | undefined): void {
  if (typeof url !== "string" || url.length === 0) return;
  if (!urls.includes(url)) urls.push(url);
}

export function extractVideoUrlField(task: DashScopeTaskResponse): string[] {
  const urls: string[] = [];
  for (const url of orderedVideoFields(task.output)) pushUniqueUrl(urls, url);
  for (const result of task.output.results ?? []) pushUniqueUrl(urls, result.url);
  return urls;
}

export function extractStyleOutputVideoUrl(task: DashScopeTaskResponse): string[] {
  return extractVideoUrlField(task);
}

type SpecializedLifecycleOptions = {
  endpointPath: string;
  previewRequest: unknown;
  /** Build the live body after any uploads; skipped on dry-run. */
  resolveLiveRequest: (signal?: AbortSignal) => Promise<unknown>;
  extractVideoUrl: SpecializedVideoUrlExtractor;
  pollInterval?: number;
  out?: string;
  download?: string;
  outDir?: string;
  force?: boolean;
  async?: boolean;
  noDownload?: boolean;
};

/** Submit / poll / download lifecycle shared by retalk and style. */
export async function runSpecializedVideoLifecycle<F extends FlagsDef>(
  ctx: CommandContext<F>,
  options: SpecializedLifecycleOptions,
): Promise<void> {
  const { settings } = ctx;
  const localize = ctx.localize;
  const endpoint = ctx.client.url(options.endpointPath);
  const explicitOut = resolveExplicitFilePath(options);
  const force = options.force === true;

  if (settings.dryRun) {
    try {
      assertBeijingDashScopeEndpoint(endpoint, localize);
    } catch (error) {
      if (error instanceof BailianError) {
        ctx.output.progress({
          "en-US": `Warning: ${error.message}`,
          "zh-CN": `警告：${error.message}`,
        });
      }
    }
    ctx.output.result({ endpoint, request: options.previewRequest });
    return;
  }

  assertBeijingDashScopeEndpoint(endpoint, localize);

  if (options.async) {
    const budget = withDeliveryBudget({ timeoutSec: settings.timeout, localize });
    try {
      const liveRequest = await options.resolveLiveRequest(budget.signal);
      const submitted = await ctx.client.requestJson<DashScopeAsyncResponse>({
        path: options.endpointPath,
        method: "POST",
        body: liveRequest,
        async: true,
        signal: budget.signal,
      });
      ctx.output.result({
        task_id: submitted.output.task_id,
        request_id: submitted.request_id,
      });
      throwIfInterrupted(budget);
    } finally {
      budget.release();
    }
    return;
  }

  const ledger = createDestinationLedger();
  if (!options.noDownload) {
    if (explicitOut) {
      preflightDestPaths([explicitOut], { force, localize, ledger });
    } else {
      preflightDeliveryDirectory(settings, {
        outDir: options.outDir,
        subDir: "videos",
        localize,
        ledger,
      });
    }
  }

  const timeoutSec = Math.max(settings.timeout, SPECIALIZED_VIDEO_TIMEOUT_FLOOR_SEC);
  const budget = withDeliveryBudget({ timeoutSec, localize });
  try {
    const liveRequest = await options.resolveLiveRequest(budget.signal);
    const submitted = await ctx.client.requestJson<DashScopeAsyncResponse>({
      path: options.endpointPath,
      method: "POST",
      body: liveRequest,
      async: true,
      signal: budget.signal,
    });

    const taskId = submitted.output.task_id;
    ctx.output.progress({
      "en-US": `Submitted. task_id=${taskId}`,
      "zh-CN": `已提交。task_id=${taskId}`,
    });

    const pollIntervalSec = options.pollInterval ?? 15;
    let taskResponse: DashScopeTaskResponse;
    try {
      // Avoid racing the first task lookup right after submit (UNKNOWN can mean "not visible yet").
      await abortableSleep(
        Math.min(pollIntervalSec * 1000, budget.remainingSec() * 1000),
        budget.signal,
      );
      taskResponse = await pollDashScopeTask(
        {
          ...ctx,
          settings: { ...settings, timeout: budget.remainingSec() },
        },
        taskId,
        { pollInterval: pollIntervalSec, signal: budget.signal },
      );
    } catch (error) {
      await deliverArtifacts({
        ledger,
        items: [
          {
            index: 0,
            destPath: "",
            task_id: taskId,
            ...priorOutcomeFromError(error, "poll", budget.signal),
          },
        ],
        output: ctx.output,
        quiet: settings.quiet || settings.output === "json",
        budget,
      });
      return;
    }

    const videoUrls = options.extractVideoUrl(taskResponse);
    const mixedIndexes = videoUrls.map(
      (url, ordinal) => taskArtifactIndexForUrl(taskResponse.output, url) ?? ordinal,
    );
    const recovery = {
      kind: "task_get" as const,
      hint: localize({
        "en-US": `Query or re-download with task_id ${taskId}; do not resubmit.`,
        "zh-CN": `请用 task_id ${taskId} 查询或重新下载，勿重新提交。`,
      }),
    };
    if (options.noDownload) {
      if (videoUrls.length === 0) {
        reportUrlOnlyResult({
          items: [
            {
              index: 0,
              task_id: taskId,
              priorFailure: {
                stage: "poll",
                error: {
                  message: localize({
                    "en-US": `Task succeeded but no video URL was returned. task_id=${taskId}`,
                    "zh-CN": `任务成功但未返回视频 URL。task_id=${taskId}`,
                  }),
                  code: ExitCode.GENERAL,
                },
              },
            },
          ],
          output: ctx.output,
          budget,
        });
        return;
      }
      reportUrlOnlyResult({
        items: videoUrls.map((url, ordinal) => ({
          index: mixedIndexes[ordinal]!,
          url,
          format: "mp4",
          task_id: taskId,
          recovery,
        })),
        output: ctx.output,
        budget,
        legacy: () =>
          videoUrls.length === 1
            ? {
                ...taskResponse,
                task_id: taskId,
                video_url: videoUrls[0],
              }
            : {
                ...taskResponse,
                task_id: taskId,
                videos: videoUrls.map((url) => ({ task_id: taskId, video_url: url })),
                total: videoUrls.length,
              },
      });
      return;
    }

    if (videoUrls.length === 0) {
      let destPath = "";
      try {
        destPath = allocateDestPaths({
          count: 1,
          explicitOut,
          outDir: options.outDir,
          settings,
          subDir: "videos",
          nameForIndex: () => `${taskId}.mp4`,
        })[0]!;
      } catch {
        destPath = "";
      }
      await deliverArtifacts({
        ledger,
        items: [
          {
            index: 0,
            destPath,
            task_id: taskId,
            priorFailure: {
              stage: "poll",
              error: {
                message: localize({
                  "en-US": `Task succeeded but no video URL was returned. task_id=${taskId}`,
                  "zh-CN": `任务成功但未返回视频 URL。task_id=${taskId}`,
                }),
                code: ExitCode.GENERAL,
              },
            },
          },
        ],
        output: ctx.output,
        quiet: settings.quiet || settings.output === "json",
        budget,
      });
      return;
    }

    if (explicitOut && videoUrls.length > 1) {
      const failure = multipleArtifactsForSingleOut(videoUrls.length, localize);
      await deliverArtifacts({
        ledger,
        items: videoUrls.map((url, ordinal) => ({
          ...urlArtifactSpec({
            index: mixedIndexes[ordinal]!,
            destPath: explicitOut,
            url,
            force,
            format: "mp4",
            taskId,
            recovery,
          }),
          ...failure,
        })),
        output: ctx.output,
        quiet: settings.quiet || settings.output === "json",
        budget,
      });
      return;
    }

    let destPaths: string[];
    try {
      destPaths = allocateDestPaths({
        count: videoUrls.length,
        explicitOut,
        outDir: options.outDir,
        settings,
        subDir: "videos",
        nameForIndex: (index) =>
          videoUrls.length > 1 ? `${taskId}_${index}.mp4` : `${taskId}.mp4`,
      });
    } catch (error) {
      await deliverArtifacts({
        ledger,
        items: planFailureSpecs(
          videoUrls.map((url, ordinal) => ({
            index: mixedIndexes[ordinal]!,
            url,
            format: "mp4",
            taskId,
            recovery,
          })),
          error,
        ),
        output: ctx.output,
        quiet: settings.quiet || settings.output === "json",
        budget,
      });
      return;
    }

    await deliverArtifacts({
      ledger,
      items: videoUrls.map((url, ordinal) =>
        urlArtifactSpec({
          index: mixedIndexes[ordinal]!,
          destPath: destPaths[ordinal]!,
          url,
          force: force && Boolean(explicitOut),
          format: "mp4",
          taskId,
          recovery,
        }),
      ),
      output: ctx.output,
      quiet: settings.quiet || settings.output === "json",
      budget,
      legacy: (artifacts) =>
        videoUrls.length === 1
          ? {
              ...taskResponse,
              task_id: taskId,
              video_url: videoUrls[0],
              saved: destPaths[0],
              size: artifacts[0]?.size,
            }
          : {
              ...taskResponse,
              task_id: taskId,
              videos: videoUrls.map((url, index) => ({
                task_id: taskId,
                video_url: url,
                saved: destPaths[index],
              })),
              total: videoUrls.length,
            },
    });
  } finally {
    budget.release();
  }
}
