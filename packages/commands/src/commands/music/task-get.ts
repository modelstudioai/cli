import { defineCommand, taskPath } from "bailian-cli-core";
import {
  endpointNote,
  musicActivationNote,
  musicClient,
  musicFlags,
  outputMusic,
  readTask,
  taskError,
  validateDownload,
} from "./shared.ts";

export default defineCommand({
  description: {
    "en-US": "Query a HappyShrimp music task and optionally save its audio",
    "zh-CN": "查询 HappyShrimp 音乐任务，可选下载音频",
  },
  auth: "apiKey",
  requiresModelWorkspace: () => true,
  usageArgs: "--task-id <id> [--download <path>]",
  flags: {
    taskId: {
      type: "string",
      valueHint: "<id>",
      required: true,
      description: { "en-US": "Music task ID", "zh-CN": "音乐任务 ID" },
    },
    ...musicFlags,
  },
  exampleArgs: [
    "--task-id <id> --workspace-id <id> --output json",
    "--task-id <id> --workspace-id <id> --download song.wav",
  ],
  notes: [musicActivationNote, endpointNote],
  validate: (flags) =>
    flags.taskId.trim()
      ? validateDownload(flags.download)
      : { "en-US": "--task-id cannot be blank.", "zh-CN": "--task-id 不能为空。" },
  async run(ctx) {
    const client = musicClient(ctx);
    const path = taskPath(ctx.flags.taskId);
    if (ctx.settings.dryRun) {
      ctx.output.result({ task_id: ctx.flags.taskId, endpoint: client.url(path) });
      return;
    }
    try {
      const response = await readTask(ctx, client, ctx.flags.taskId);
      await outputMusic(ctx, response, false);
    } catch (error) {
      throw taskError(ctx, ctx.flags.taskId, error);
    }
  },
});
