import {
  TASK_API,
  TASK_ID_FLAG,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  requireNotTerminalForAbort,
} from "./shared.ts";
import { fetchTask } from "./report-shared.ts";

export default defineEvalCommand({
  description: {
    "en-US": "Abort a running evaluation task; WAITING and terminal tasks are refused",
    "zh-CN": "终止运行中的评测任务；WAITING 与终态任务会被拒绝",
  },
  usageArgs: "--task-id <id> [--yes]",
  flags: TASK_ID_FLAG,
  exampleArgs: ["--task-id 123 --dry-run", "--task-id 123 --yes"],
  risk: {
    level: "high",
    reason: "destructive",
    message: {
      "en-US": "Aborting stops inference and grading; the task cannot be resumed.",
      "zh-CN": "终止会停止推理与评分，任务无法恢复。",
    },
  },
  notes: [
    {
      "en-US":
        "The task status is read first; WAITING, FINISH, ABORTED and FAILED tasks cannot be aborted, like the console.",
      "zh-CN": "先读取任务状态；WAITING、FINISH、ABORTED、FAILED 状态不可终止，与控制台一致。",
    },
  ],
  async run(ctx) {
    const { flags, settings } = ctx;
    const data = { reqDTO: { id: flags.taskId } };
    if (settings.dryRun) {
      emitJson(ctx, {
        steps: [
          evalPreview(settings, TASK_API.get, data),
          evalPreview(settings, TASK_API.abort, data),
        ],
      });
      return;
    }
    const task = await fetchTask(ctx.client, settings.workspaceId, flags.taskId);
    requireNotTerminalForAbort(task);
    emitJson(ctx, await evalConsole(ctx.client, TASK_API.abort, data));
  },
});
