import {
  defineCommand,
  taskPath,
  type DashScopeTaskResponse,
  BailianError,
  ExitCode,
} from "bailian-cli-core";
import { abortable, formatBytes } from "bailian-cli-runtime";
import {
  FORCE_FLAG,
  deliverArtifacts,
  multipleArtifactsForSingleOut,
  preflightDestPaths,
  priorOutcomeFromError,
  withDeliveryBudget,
  type Localize,
} from "../shared/delivery.ts";
import type { ArtifactSpec } from "../shared/save-artifacts.ts";
import { terminalTaskFailure } from "../shared/dashscope-task.ts";
import {
  decorateModelError,
  taskActivationHint,
  videoActivationNote,
} from "../shared/model-activation.ts";
import { taskVideoUrls, VIDEO_TASK_ENDPOINT_NOTE } from "./model-defaults.ts";
import { taskArtifactIndexMap, videoFormatFromUrl } from "../shared/task-artifacts.ts";

export default defineCommand({
  description: {
    "en-US": "Download a completed video by task ID",
    "zh-CN": "通过任务 ID 下载已完成的视频",
  },
  auth: "apiKey",
  usageArgs: "--task-id <id> --out <path>",
  flags: {
    taskId: {
      type: "string",
      valueHint: "<id>",
      description: { "en-US": "Task ID to download from", "zh-CN": "要下载的任务 ID" },
      required: true,
    },
    out: {
      type: "string",
      valueHint: "<path>",
      description: { "en-US": "Output file path", "zh-CN": "输出文件路径" },
      required: true,
    },
    ...FORCE_FLAG,
  },
  exampleArgs: [
    "--task-id 3b256896-xxxx --out video.mp4",
    "--task-id 3b256896-xxxx --out video.mp4 --quiet",
    "--task-id 3b256896-xxxx --out video.mp4 --force",
  ],
  notes: [
    VIDEO_TASK_ENDPOINT_NOTE,
    videoActivationNote,
    {
      "en-US":
        "An existing --out file is no longer overwritten silently: the command exits with a usage error before downloading. --force replaces only a file that already existed at preflight. This command saves video URLs only. Each video item index is that URL's mixed original task index, which may not start at 0 when the task also has images or translations. Cross-command retry uses task get / task download --index. FAILED, CANCELED, and UNKNOWN tasks are unrecoverable, keep the server message, and use recovery none.",
      "zh-CN":
        "--out 指向的文件已存在时不再静默覆盖：命令会在下载前以用法错误退出。--force 只会替换预检时已经存在的文件。本命令只保存视频 URL。每项视频 index 是该 URL 在混合任务中的原始序号；任务同时含图片或译文时，序号可能不从 0 开始。跨命令补取以 task get / task download --index 为准。FAILED、CANCELED 和 UNKNOWN 任务不可恢复，保留服务端消息，且 recovery 为 none。",
    },
    {
      "en-US":
        "The result always includes artifacts[]: a task that is not SUCCEEDED, has no URL, or cannot be queried is reported as a failed item (stage poll) with task_id before the command exits non-zero.",
      "zh-CN":
        "结果始终包含 artifacts[]：任务未成功、无下载 URL 或查询失败时，会以失败项（stage 为 poll）连同 task_id 报告，再以非零退出。",
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const taskId = flags.taskId;
    const outPath = flags.out;
    const force = flags.force === true;

    if (settings.dryRun) {
      ctx.output.result({ task_id: taskId, action: "download", out: outPath });
      return;
    }

    const ledger = preflightDestPaths([outPath], { force, localize: ctx.localize });

    const budget = withDeliveryBudget({ timeoutSec: settings.timeout, localize: ctx.localize });
    try {
      const baseSpec: ArtifactSpec = {
        index: 0,
        destPath: outPath,
        clobber: force,
        task_id: taskId,
        ...(ctx.client.baseUrl ? { base_url: ctx.client.baseUrl } : {}),
        ...(ctx.client.modelConfigName ? { config: ctx.client.modelConfigName } : {}),
      };
      let items: ArtifactSpec[];
      try {
        const taskInfo = await abortable(
          ctx.client.requestJson<DashScopeTaskResponse>({
            path: taskPath(taskId),
            signal: budget.signal,
          }),
          budget.signal,
        );
        items = downloadSpecs(baseSpec, taskInfo, ctx.localize);
      } catch (error) {
        items = [
          {
            ...baseSpec,
            ...priorOutcomeFromError(
              decorateModelError(error, ctx.localize),
              "poll",
              budget.signal,
            ),
          },
        ];
      }

      await deliverArtifacts({
        items,
        ledger,
        output: ctx.output,
        quiet: settings.quiet || settings.output === "json",
        budget,
        legacy: (artifacts) => ({ saved: outPath, size: formatBytes(artifacts[0]?.size ?? 0) }),
      });
    } finally {
      budget.release();
    }
  },
});

/** Turn a task snapshot into publishable specs or poll-stage failures (C1b / F1b). */
function downloadSpecs(
  baseSpec: ArtifactSpec,
  taskInfo: DashScopeTaskResponse,
  localize: Localize,
): ArtifactSpec[] {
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
      return [
        {
          ...baseSpec,
          priorFailure: {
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
        },
      ];
    }
    const serverMessage = taskInfo.output.Message || taskInfo.output.message;
    const message =
      serverMessage === undefined || serverMessage === ""
        ? localize({
            "en-US": `Task is not complete (status: ${status}).`,
            "zh-CN": `任务尚未完成（状态：${status}）。`,
          })
        : String(serverMessage);
    return [
      {
        ...baseSpec,
        priorFailure: {
          stage: "poll",
          error: { message, code: ExitCode.GENERAL },
          recovery: {
            kind: "task_get" as const,
            hint: localize({
              "en-US": "Wait for the task to complete before downloading.",
              "zh-CN": "请等待任务完成后再下载。",
            }),
          },
        },
      },
    ];
  }

  const urls = taskVideoUrls(taskInfo.output);
  const indexes = taskArtifactIndexMap(taskInfo.output);
  if (urls.length === 0) {
    return [
      {
        ...baseSpec,
        priorFailure: {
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
      },
    ];
  }
  if (urls.length > 1) {
    const failure = multipleArtifactsForSingleOut(urls.length, localize);
    return urls.map((url) => ({
      ...baseSpec,
      index: indexes.get(url) ?? 0,
      source: { kind: "url", url },
      format: videoFormatFromUrl(url),
      ...failure,
    }));
  }
  return [
    {
      ...baseSpec,
      index: indexes.get(urls[0]!) ?? 0,
      source: { kind: "url", url: urls[0]! },
      format: videoFormatFromUrl(urls[0]!),
    },
  ];
}
