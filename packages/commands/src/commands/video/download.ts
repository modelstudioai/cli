import { defineCommand, taskPath, type DashScopeTaskResponse, ExitCode } from "bailian-cli-core";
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
import { taskVideoUrls, VIDEO_TASK_ENDPOINT_NOTE } from "./model-defaults.ts";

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
    {
      "en-US":
        "An existing --out file is no longer overwritten silently: the command exits with a usage error before downloading. Scripts that relied on overwriting must add --force.",
      "zh-CN":
        "--out 指向的文件已存在时不再静默覆盖：命令会在下载前以用法错误退出。依赖覆盖行为的脚本需加 --force。",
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

    preflightDestPaths([outPath], { force, localize: ctx.localize });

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
        items = [{ ...baseSpec, ...priorOutcomeFromError(error, "poll", budget.signal) }];
      }

      await deliverArtifacts({
        items,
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
    const detail = taskInfo.output.message || taskInfo.output.code;
    const message = detail
      ? localize({
          "en-US": `Task is not complete (status: ${status}): ${detail}`,
          "zh-CN": `任务尚未完成（状态：${status}）：${detail}`,
        })
      : localize({
          "en-US": `Task is not complete (status: ${status}).`,
          "zh-CN": `任务尚未完成（状态：${status}）。`,
        });
    return [
      {
        ...baseSpec,
        priorFailure: {
          stage: "poll",
          error: { message, code: ExitCode.GENERAL },
          recovery:
            status === "FAILED"
              ? { kind: "none" }
              : {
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
    return urls.map((url, index) => ({
      ...baseSpec,
      index,
      source: { kind: "url", url },
      ...failure,
    }));
  }
  return [{ ...baseSpec, source: { kind: "url", url: urls[0]! } }];
}
