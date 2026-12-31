import {
  defineCommand,
  taskPath,
  BailianError,
  ExitCode,
  type DashScopeTaskResponse,
  type FlagsDef,
} from "bailian-cli-core";
import { abortable, formatBytes } from "bailian-cli-runtime";
import {
  FORCE_FLAG,
  OUT_DIR_FLAG,
  allocateDestPaths,
  safePrefixedArtifactFileName,
  deliverArtifacts,
  planFailureSpecs,
  multipleArtifactsForSingleOut,
  createDestinationLedger,
  preflightDeliveryDirectory,
  preflightDestPaths,
  priorOutcomeFromError,
  urlArtifactSpec,
  validateDeliveryFlags,
  withDeliveryBudget,
  type Localize,
} from "../shared/delivery.ts";
import {
  artifactFormatFromUrl,
  groupTaskArtifactUrls,
  isOmniTranslationFailure,
  taskArtifactSubDir,
  type TaskArtifactUrl,
} from "../shared/task-artifacts.ts";
import {
  taskApiCode,
  taskOutputMessage,
  taskRequestId,
  terminalTaskFailure,
} from "../shared/dashscope-task.ts";
import type { ArtifactSpec } from "../shared/save-artifacts.ts";
import {
  decorateModelError,
  taskActivationHint,
  videoActivationNote,
} from "../shared/model-activation.ts";
import { VIDEO_TASK_ENDPOINT_NOTE } from "../video/model-defaults.ts";

type IndexedTaskArtifact = TaskArtifactUrl & { index: number; originalCount: number };

const DOWNLOAD_FLAGS = {
  taskId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Completed async task ID to download from",
      "zh-CN": "要下载产物的已完成异步任务 ID",
    },
  },
  url: {
    type: "string",
    valueHint: "<url>",
    description: {
      "en-US": "Download this still-valid artifact URL directly",
      "zh-CN": "直接下载仍有效的产物 URL",
    },
  },
  index: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Download only this 0-based artifact index from the task",
      "zh-CN": "只下载任务中该 0 起始序号的产物",
    },
  },
  out: {
    type: "string",
    valueHint: "<path>",
    description: {
      "en-US": "Save a single artifact to this file",
      "zh-CN": "将单个产物保存到该文件",
    },
  },
  ...OUT_DIR_FLAG,
  ...FORCE_FLAG,
} satisfies FlagsDef;

function inferSubDir(artifact: Pick<TaskArtifactUrl, "format" | "source">): string {
  return taskArtifactSubDir(artifact);
}

export default defineCommand({
  description: {
    "en-US": "Download completed task artifacts by task ID or URL",
    "zh-CN": "通过任务 ID 或 URL 下载已完成的任务产物",
  },
  auth: "apiKey",
  usageArgs: "(--task-id <id> | --url <url>) [--index <n>] [--out <path> | --out-dir <dir>]",
  flags: DOWNLOAD_FLAGS,
  exampleArgs: [
    "--task-id 3b256896-xxxx --out result.mp4",
    "--task-id 3b256896-xxxx --index 1 --out-dir ./out",
    "--url https://example.com/result.png --out image.png",
  ],
  notes: [
    VIDEO_TASK_ENDPOINT_NOTE,
    videoActivationNote,
    {
      "en-US":
        "Pass exactly one of --task-id or --url. --task-id re-queries the original task and saves every returned artifact (video, image, translation, or music). Use --index to fetch one item by the mixed original task order; output_video_url is ordered before video_url. Without --out or --out-dir, HappyShrimp audio_url and raw_audio_url save under music; other mp3, wav, and pcm files save under speech; remaining items save under videos, images, or translations. Direct --url downloads have no task source, so mp3 and wav stay under speech. Filenames keep the original index. A translation URL with no extension uses Data.FileType, then bin. HappyShrimp music tasks need the same Beijing workspace --base-url used at submission. --force replaces only a file that already existed at preflight. FAILED, CANCELED, and UNKNOWN tasks are unrecoverable, keep the server message, and use recovery none.",
      "zh-CN":
        "必须且只能提供 --task-id 或 --url 之一。--task-id 会按原任务重新查询并保存全部产物（视频、图片、翻译或音乐）。可用 --index 按混合原始序号只取其中一项；output_video_url 排在 video_url 之前。未指定 --out 或 --out-dir 时，HappyShrimp 的 audio_url 和 raw_audio_url 保存到 music；其他 mp3、wav、pcm 保存到 speech；其余产物保存到 videos、images 或 translations。直接 --url 下载没有任务来源，因此 mp3 和 wav 仍保存到 speech。文件名保留原始序号。无扩展名的译文 URL 先用 Data.FileType，否则用 bin。HappyShrimp 音乐任务需使用提交时同一北京业务空间 --base-url。--force 只会替换预检时已经存在的文件。FAILED、CANCELED 和 UNKNOWN 任务不可恢复，保留服务端消息，且 recovery 为 none。",
    },
  ],
  validate: (flags) => {
    const hasTaskId = Boolean(flags.taskId);
    const hasUrl = Boolean(flags.url);
    if (hasTaskId === hasUrl) {
      return {
        "en-US": "Pass exactly one of --task-id or --url.",
        "zh-CN": "必须且只能提供 --task-id 或 --url 之一。",
      };
    }
    if (flags.url && flags.index !== undefined) {
      return {
        "en-US": "--index can only be used with --task-id.",
        "zh-CN": "--index 只能与 --task-id 一起使用。",
      };
    }
    if (flags.index !== undefined && (!Number.isInteger(flags.index) || flags.index < 0)) {
      return {
        "en-US": "--index must be a non-negative integer.",
        "zh-CN": "--index 必须是非负整数。",
      };
    }
    return validateDeliveryFlags({ out: flags.out, outDir: flags.outDir, force: flags.force });
  },
  async run(ctx) {
    const { settings, flags } = ctx;
    const force = flags.force === true;
    const localize = ctx.localize;

    if (settings.dryRun) {
      ctx.output.result({
        action: "download",
        ...(flags.taskId ? { task_id: flags.taskId } : {}),
        ...(flags.url ? { url: flags.url } : {}),
        ...(flags.index !== undefined ? { index: flags.index } : {}),
        ...(flags.out ? { out: flags.out } : {}),
        ...(flags.outDir ? { out_dir: flags.outDir } : {}),
      });
      return;
    }

    const ledger = createDestinationLedger();
    if (flags.out) {
      preflightDestPaths([flags.out], { force, localize, ledger });
    } else if (flags.outDir) {
      preflightDeliveryDirectory(settings, {
        outDir: flags.outDir,
        subDir: "translations",
        localize,
        ledger,
      });
    }

    const budget = withDeliveryBudget({ timeoutSec: settings.timeout, localize });
    try {
      let artifacts: IndexedTaskArtifact[];
      let taskId: string | undefined = flags.taskId;
      const routeFields = {
        ...(ctx.client.baseUrl ? { base_url: ctx.client.baseUrl } : {}),
        ...(ctx.client.modelConfigName ? { config: ctx.client.modelConfigName } : {}),
      };
      if (flags.url) {
        artifacts = [
          { url: flags.url, format: artifactFormatFromUrl(flags.url), index: 0, originalCount: 1 },
        ];
      } else {
        let failureItem:
          | {
              priorFailure?: ArtifactSpec["priorFailure"];
              priorInterrupted?: boolean;
              interruptedStage?: ArtifactSpec["interruptedStage"];
            }
          | undefined;
        let queried: IndexedTaskArtifact[] | undefined;
        try {
          const taskInfo = await abortable(
            ctx.client.requestJson<DashScopeTaskResponse>({
              path: taskPath(flags.taskId!),
              signal: budget.signal,
            }),
            budget.signal,
          );
          const specs = taskDownloadSpecs(taskInfo, flags.index, localize);
          if (specs.failure) {
            failureItem = { priorFailure: specs.failure };
          } else {
            queried = specs.artifacts;
          }
        } catch (error) {
          failureItem = priorOutcomeFromError(
            decorateModelError(error, localize),
            "poll",
            budget.signal,
          );
        }
        // Deliver outside the query catch so the summary throw is not reported twice.
        if (failureItem) {
          await deliverArtifacts({
            ledger,
            items: [
              {
                index: flags.index ?? 0,
                destPath: flags.out ?? "",
                task_id: flags.taskId,
                ...routeFields,
                ...failureItem,
              },
            ],
            output: ctx.output,
            quiet: settings.quiet || settings.output === "json",
            budget,
          });
          return;
        }
        artifacts = queried ?? [];
      }

      if (flags.out && artifacts.length > 1) {
        const failure = multipleArtifactsForSingleOut(artifacts.length, localize);
        await deliverArtifacts({
          ledger,
          items: artifacts.map((artifact) => ({
            ...urlArtifactSpec({
              index: artifact.index,
              destPath: flags.out!,
              url: artifact.url,
              force,
              format: artifact.format,
              taskId,
              baseUrl: ctx.client.baseUrl,
              config: ctx.client.modelConfigName,
            }),
            ...failure,
          })),
          output: ctx.output,
          quiet: settings.quiet || settings.output === "json",
          budget,
        });
        return;
      }

      const destPaths: string[] = [];
      const planFailures = new Map<number, unknown>();
      const nameForArtifact = (artifact: IndexedTaskArtifact) => {
        const format = artifact.format ?? "bin";
        const prefix = taskId ? `${taskId}` : "artifact";
        return artifact.originalCount > 1
          ? safePrefixedArtifactFileName(prefix, `_${artifact.index}.${format}`)
          : safePrefixedArtifactFileName(prefix, `.${format}`);
      };
      try {
        if (!flags.out && !flags.outDir) {
          const failedDirs = new Map<string, unknown>();
          const checkedDirs = new Set<string>();
          const taken = new Set<string>();
          for (const artifact of artifacts) {
            const subDir = inferSubDir(artifact);
            if (!checkedDirs.has(subDir)) {
              checkedDirs.add(subDir);
              try {
                preflightDeliveryDirectory(settings, { subDir, localize, ledger });
              } catch (error) {
                failedDirs.set(subDir, error);
              }
            }
            const dirError = failedDirs.get(subDir);
            if (dirError !== undefined) {
              planFailures.set(artifact.index, dirError);
              destPaths.push("");
              continue;
            }
            destPaths.push(
              allocateDestPaths({
                count: 1,
                settings,
                subDir,
                taken,
                nameForIndex: () => nameForArtifact(artifact),
              })[0]!,
            );
          }
        } else {
          destPaths.push(
            ...allocateDestPaths({
              count: artifacts.length,
              explicitOut: flags.out,
              outDir: flags.outDir,
              settings,
              subDir: inferSubDir(artifacts[0] ?? {}),
              nameForIndex: (destIndex) => nameForArtifact(artifacts[destIndex]!),
            }),
          );
        }
      } catch (error) {
        await deliverArtifacts({
          ledger,
          items: planFailureSpecs(
            artifacts.map((artifact) => ({
              index: artifact.index,
              url: artifact.url,
              format: artifact.format,
              taskId,
              baseUrl: ctx.client.baseUrl,
              config: ctx.client.modelConfigName,
              ...(!taskId
                ? {
                    recovery: {
                      kind: "url" as const,
                      hint: localize({
                        "en-US": "Re-download from url while the link is still valid.",
                        "zh-CN": "链接仍有效时可从 url 重新下载。",
                      }),
                    },
                  }
                : {}),
            })),
            error,
          ),
          output: ctx.output,
          quiet: settings.quiet || settings.output === "json",
          budget,
        });
        return;
      }

      const items: ArtifactSpec[] = artifacts.map((artifact, destIndex) => {
        const planError = planFailures.get(artifact.index);
        if (planError !== undefined) {
          return planFailureSpecs(
            [
              {
                index: artifact.index,
                url: artifact.url,
                format: artifact.format,
                taskId,
                baseUrl: ctx.client.baseUrl,
                config: ctx.client.modelConfigName,
              },
            ],
            planError,
          )[0]!;
        }
        return urlArtifactSpec({
          index: artifact.index,
          destPath: destPaths[destIndex]!,
          url: artifact.url,
          force: force && Boolean(flags.out),
          format: artifact.format,
          taskId,
          baseUrl: ctx.client.baseUrl,
          config: ctx.client.modelConfigName,
          ...(!taskId
            ? {
                recovery: {
                  kind: "url" as const,
                  hint: localize({
                    "en-US": "Re-download from url while the link is still valid.",
                    "zh-CN": "链接仍有效时可从 url 重新下载。",
                  }),
                },
              }
            : {}),
        });
      });

      await deliverArtifacts({
        ledger,
        items,
        output: ctx.output,
        quiet: settings.quiet || settings.output === "json",
        budget,
        legacy: (saved) =>
          saved.length === 1
            ? {
                ...(taskId ? { task_id: taskId } : {}),
                url: artifacts[0]!.url,
                saved: destPaths[0],
                size: formatBytes(saved[0]?.size ?? 0),
              }
            : {
                ...(taskId ? { task_id: taskId } : {}),
                saved: destPaths,
                urls: artifacts.map((artifact) => artifact.url),
                total: destPaths.length,
              },
      });
    } finally {
      budget.release();
    }
  },
});

function taskDownloadSpecs(
  taskInfo: DashScopeTaskResponse,
  index: number | undefined,
  localize: Localize,
): {
  artifacts: IndexedTaskArtifact[];
  failure?: ArtifactSpec["priorFailure"];
} {
  const status = taskInfo.output.task_status;
  if (status !== "SUCCEEDED") {
    const terminal = terminalTaskFailure(taskInfo, localize);
    if (terminal) {
      const hint = taskActivationHint(localize, taskInfo.output);
      const decorated = hint
        ? new BailianError(terminal.message, terminal.exitCode, hint, {
            api: terminal.api,
            cause: terminal,
          })
        : terminal;
      return {
        artifacts: [],
        failure: {
          stage: "poll",
          error: {
            message: decorated.message,
            code: ExitCode.GENERAL,
            ...(decorated.api?.apiCode ? { api_code: decorated.api.apiCode } : {}),
            ...(decorated.api?.requestId ? { request_id: decorated.api.requestId } : {}),
            ...(decorated.hint ? { hint: decorated.hint } : {}),
          },
          recovery: { kind: "none" },
        },
      };
    }
    const message =
      taskOutputMessage(taskInfo.output) ??
      localize({
        "en-US": `Task is not complete (status: ${status}).`,
        "zh-CN": `任务尚未完成（状态：${status}）。`,
      });
    return {
      artifacts: [],
      failure: {
        stage: "poll",
        error: { message, code: ExitCode.GENERAL },
        recovery: {
          kind: "task_get",
          hint: localize({
            "en-US": "Wait for the task to complete before downloading.",
            "zh-CN": "请等待任务完成后再下载。",
          }),
        },
      },
    };
  }

  // qwen-mt-uni can report SUCCEEDED while the business call failed.
  // Validate translation by artifact source so mixed video/image URLs stay recoverable.
  const translationFailed = isOmniTranslationFailure(taskInfo.output);
  const groups = groupTaskArtifactUrls(taskInfo.output, translationFailed);
  const artifacts: IndexedTaskArtifact[] = groups
    .filter((group) => !group.failedTranslationOnly)
    .map((group) => ({
      url: group.artifact.url,
      ...(group.artifact.format ? { format: group.artifact.format } : {}),
      ...(group.artifact.source ? { source: group.artifact.source } : {}),
      index: group.index,
      originalCount: groups.length,
    }));
  if (groups.length === 0 && translationFailed) {
    return {
      artifacts: [],
      failure: omniTranslationFailure(taskInfo, localize),
    };
  }
  if (groups.length === 0) {
    return {
      artifacts: [],
      failure: {
        stage: "poll",
        error: {
          message: localize({
            "en-US": "No download URL available for this task.",
            "zh-CN": "该任务没有可用的下载 URL。",
          }),
          code: ExitCode.GENERAL,
        },
        recovery: { kind: "none" },
      },
    };
  }
  if (index !== undefined) {
    if (index >= groups.length) {
      return {
        artifacts: [],
        failure: {
          stage: "poll",
          error: {
            message: localize({
              "en-US": `--index ${index} is out of range; this task has ${groups.length} artifact(s).`,
              "zh-CN": `--index ${index} 超出范围；该任务共有 ${groups.length} 个产物。`,
            }),
            code: ExitCode.USAGE,
          },
        },
      };
    }
    const selected = groups[index]!;
    if (selected.failedTranslationOnly) {
      return {
        artifacts: [],
        failure: omniTranslationFailure(taskInfo, localize),
      };
    }
    return {
      artifacts: [
        {
          url: selected.artifact.url,
          ...(selected.artifact.format ? { format: selected.artifact.format } : {}),
          ...(selected.artifact.source ? { source: selected.artifact.source } : {}),
          index: selected.index,
          originalCount: groups.length,
        },
      ],
    };
  }
  if (artifacts.length === 0) {
    return {
      artifacts: [],
      failure: omniTranslationFailure(taskInfo, localize),
    };
  }
  return { artifacts };
}

function omniTranslationFailure(
  taskInfo: DashScopeTaskResponse,
  localize: Localize,
): ArtifactSpec["priorFailure"] {
  const message =
    taskOutputMessage(taskInfo.output) ??
    localize({
      "en-US": "Translation business call failed.",
      "zh-CN": "翻译业务调用失败。",
    });
  const apiCode = taskApiCode(taskInfo.output);
  const requestId = taskRequestId(taskInfo);
  return {
    stage: "poll",
    error: {
      message,
      code: ExitCode.GENERAL,
      ...(apiCode ? { api_code: apiCode } : {}),
      ...(requestId ? { request_id: requestId } : {}),
    },
    recovery: { kind: "none" },
  };
}
