import { defineCommand, taskPath } from "bailian-cli-core";
import {
  createMusicBudget,
  deliverMusic,
  endpointNote,
  musicActivationNote,
  musicAuth,
  musicClient,
  outputMusicTask,
  preflightMusicDelivery,
  readTask,
  taskError,
  validateDownload,
} from "./shared.ts";
import { FORCE_FLAG, validateDeliveryFlags } from "../shared/delivery.ts";

export default defineCommand({
  description: {
    "en-US": "Query a HappyShrimp music task",
    "zh-CN": "查询 HappyShrimp 音乐任务",
  },
  ...musicAuth,
  usageArgs: "--task-id <id> [--download <path>]",
  flags: {
    taskId: {
      type: "string",
      valueHint: "<id>",
      required: true,
      description: { "en-US": "Music task ID", "zh-CN": "音乐任务 ID" },
    },
    download: {
      type: "string",
      valueHint: "<path>",
      description: {
        "en-US": "Save audio to this path (kept for compatibility; .wav selects WAV)",
        "zh-CN": "保存音频到该路径（为兼容保留；.wav 选择 WAV）",
      },
    },
    ...FORCE_FLAG,
  },
  exampleArgs: [
    "--task-id <id> --base-url <url> --output json",
    "--task-id <id> --download song.wav",
  ],
  notes: [
    musicActivationNote,
    endpointNote,
    {
      "en-US":
        "Query only unless --download is set. Prefer task get and task download on the same Beijing workspace endpoint. --download is kept for compatibility; .wav selects WAV, otherwise MP3. An existing --download file needs --force to replace a file that already existed at preflight. artifacts[] lists audio_url then raw_audio_url when the server returns them.",
      "zh-CN":
        "默认仅查询任务状态。请优先在同一北京业务空间使用 task get 和 task download。--download 为兼容保留；.wav 选择 WAV，其他默认 MP3。已存在的 --download 文件需加 --force 才能替换预检时已存在的文件。服务端返回时，artifacts[] 依次列出 audio_url 和 raw_audio_url。",
    },
  ],
  validate: (flags) => {
    if (!flags.taskId.trim()) {
      return { "en-US": "--task-id cannot be blank.", "zh-CN": "--task-id 不能为空。" };
    }
    if (flags.force && !flags.download) {
      return {
        "en-US": "--force requires --download.",
        "zh-CN": "--force 需要与 --download 一起使用。",
      };
    }
    return (
      validateDownload(flags.download) ??
      validateDeliveryFlags({ download: flags.download, force: flags.force })
    );
  },
  async run(ctx) {
    const client = musicClient(ctx);
    const path = taskPath(ctx.flags.taskId);
    if (ctx.settings.dryRun) {
      ctx.output.result({
        task_id: ctx.flags.taskId,
        endpoint: client.url(path),
        ...(ctx.flags.download ? { download: ctx.flags.download } : {}),
      });
      return;
    }
    const downloading = Boolean(ctx.flags.download);
    const ledger = downloading ? preflightMusicDelivery(ctx) : undefined;
    const budget = downloading ? createMusicBudget(ctx) : undefined;
    try {
      const response = await readTask(ctx, client, ctx.flags.taskId, budget?.signal);
      if (downloading && response.output.task_status === "SUCCEEDED" && budget) {
        await deliverMusic(ctx, response, { client, budget, ledger });
        return;
      }
      outputMusicTask(ctx, response);
    } catch (error) {
      throw taskError(ctx, ctx.flags.taskId, error);
    } finally {
      budget?.release();
    }
  },
});
