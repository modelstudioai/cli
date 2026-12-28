import {
  TASK_API,
  TASK_ID_FLAG,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  requireTerminalStatus,
} from "./shared.ts";
import { fetchTask } from "./report-shared.ts";

export default defineEvalCommand({
  description: {
    "en-US": "Delete a finished evaluation task with its reports",
    "zh-CN": "删除已完成的评测任务及其报告",
  },
  usageArgs: "--task-id <id> [--yes]",
  flags: TASK_ID_FLAG,
  exampleArgs: ["--task-id 123 --dry-run", "--task-id 123 --yes"],
  risk: {
    level: "high",
    reason: "destructive",
    message: {
      "en-US": "This permanently deletes the task and its evaluation results and cannot be undone.",
      "zh-CN": "该操作会永久删除任务及评测结果，且无法撤销。",
    },
  },
  notes: [
    {
      "en-US":
        "Only FINISH, ABORTED and FAILED tasks can be deleted. A task bound to a ranking is refused by the server; run ranking task remove first.",
      "zh-CN":
        "仅 FINISH、ABORTED、FAILED 状态可删除。已关联排行榜的任务会被服务端拒绝，请先执行 ranking task remove。",
    },
  ],
  async run(ctx) {
    const { flags, settings } = ctx;
    const data = { reqDTO: { id: flags.taskId } };
    if (settings.dryRun) {
      emitJson(ctx, {
        steps: [
          evalPreview(settings, TASK_API.get, data),
          evalPreview(settings, TASK_API.delete, data),
        ],
      });
      return;
    }
    const task = await fetchTask(ctx.client, settings.workspaceId, flags.taskId);
    requireTerminalStatus(task);
    emitJson(ctx, await evalConsole(ctx.client, TASK_API.delete, data));
  },
});
