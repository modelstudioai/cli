import {
  defineCommand,
  taskPath,
  type DashScopeTaskResponse,
  BailianError,
  ExitCode,
} from "bailian-cli-core";
import { downloadFile, formatBytes } from "bailian-cli-runtime";
import {
  videoActivationNote,
  onModelError,
  taskActivationHint,
} from "../shared/model-activation.ts";
import { VIDEO_TASK_ENDPOINT_NOTE } from "./model-defaults.ts";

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
  },
  exampleArgs: [
    "--task-id 3b256896-xxxx --out video.mp4",
    "--task-id 3b256896-xxxx --out video.mp4 --quiet",
  ],
  notes: [VIDEO_TASK_ENDPOINT_NOTE, videoActivationNote],
  async run(ctx) {
    const { settings, flags } = ctx;
    const taskId = flags.taskId;

    const outPath = flags.out;

    if (settings.dryRun) {
      ctx.output.result({ task_id: taskId, action: "download", out: outPath });
      return;
    }

    // Get task info to find the video URL.
    const taskInfo = await ctx.client
      .requestJson<DashScopeTaskResponse>({
        path: taskPath(taskId),
      })
      .catch(onModelError(ctx.localize));

    if (taskInfo.output.task_status !== "SUCCEEDED") {
      const status = taskInfo.output.task_status;
      const hint = taskActivationHint(ctx.localize, taskInfo.output);
      if (hint) {
        throw new BailianError(
          taskInfo.output.message || taskInfo.output.code || status,
          ExitCode.GENERAL,
          hint,
          {
            api: { apiCode: taskInfo.output.code, requestId: taskInfo.request_id },
          },
        );
      }
      const detail = taskInfo.output.message || taskInfo.output.code;
      const message = detail
        ? `Task is not complete (status: ${status}): ${detail}`
        : `Task is not complete (status: ${status}).`;
      throw new BailianError(
        message,
        ExitCode.GENERAL,
        status === "FAILED" ? undefined : "Wait for the task to complete before downloading.",
      );
    }

    const downloadUrl =
      taskInfo.output.video_url ||
      taskInfo.output.output_video_url ||
      (taskInfo.output.results && taskInfo.output.results[0]?.url);

    if (!downloadUrl) {
      throw new BailianError("No download URL available for this task.", ExitCode.GENERAL);
    }

    const { size } = await downloadFile(downloadUrl, outPath, {
      quiet: settings.quiet || settings.output === "json",
    });

    ctx.output.result({ saved: outPath, size: formatBytes(size) });
  },
});
