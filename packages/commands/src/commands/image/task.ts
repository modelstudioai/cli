import {
  defineCommand,
  BailianError,
  ExitCode,
  taskPath,
  stripUndefined,
  type DashScopeTaskResponse,
  generateFilename,
} from "bailian-cli-core";
import { collectTaskImageUrls } from "../shared/task-images.ts";
import { downloadImages } from "./results.ts";

export default defineCommand({
  description: {
    "en-US": "Check an asynchronous image task and optionally save completed images",
    "zh-CN": "查询异步图片任务，可选下载已完成的图片",
  },
  auth: "apiKey",
  usageArgs: "--task-id <id> [--out-dir <dir>]",
  flags: {
    taskId: {
      type: "string",
      required: true,
      valueHint: "<id>",
      description: {
        "en-US": "Task ID returned by image generate or image edit --async",
        "zh-CN": "image generate 或 image edit 使用 --async 返回的任务 ID",
      },
    },
    outDir: {
      type: "string",
      valueHint: "<dir>",
      description: {
        "en-US": "Save images here when the task succeeds",
        "zh-CN": "任务成功时将图片保存到此目录",
      },
    },
  },
  exampleArgs: ["--task-id <id> --output json", "--task-id <id> --out-dir ./images"],
  notes: [
    {
      "en-US":
        "Use the same Profile and endpoint as submission. This checks once. Query the same ID again while pending or running.",
      "zh-CN":
        "请使用提交时的 Profile 和端点。本命令仅查询一次，排队或执行中请用原任务 ID 再次查询。",
    },
  ],
  async run(ctx) {
    const { taskId, outDir } = ctx.flags;
    if (ctx.settings.dryRun) {
      ctx.output.result({ task_id: taskId, path: taskPath(taskId), out_dir: outDir });
      return;
    }
    const { output, request_id } = await ctx.client.requestJson<DashScopeTaskResponse>({
      path: taskPath(taskId),
    });
    if (
      output.task_status === "FAILED" ||
      output.task_status === "CANCELED" ||
      output.task_status === "UNKNOWN"
    ) {
      throw new BailianError(
        output.message || output.code || output.task_status,
        ExitCode.GENERAL,
        undefined,
        {
          api: { apiCode: output.code, requestId: request_id },
        },
      );
    }
    const urls = collectTaskImageUrls(output);
    if (output.task_status === "SUCCEEDED" && !urls.length) {
      throw new BailianError(
        ctx.localize({
          "en-US": "Task completed without image URLs.",
          "zh-CN": "任务已完成，但未返回图片链接。",
        }),
        ExitCode.GENERAL,
      );
    }
    const saved =
      outDir && output.task_status === "SUCCEEDED"
        ? await downloadImages(urls, { outDir }, ctx.settings, generateFilename("image", taskId))
        : undefined;
    ctx.output.result(
      stripUndefined({
        task_id: output.task_id,
        task_status: output.task_status,
        request_id,
        urls,
        saved,
      }),
    );
  },
});
