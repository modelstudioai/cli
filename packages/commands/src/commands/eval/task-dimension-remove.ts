import {
  TASK_API,
  TASK_ID_FLAG,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  parseCommaNumberIds,
} from "./shared.ts";
import { DIMENSION_IDS_FLAG } from "./task-dimension-add.ts";

export default defineEvalCommand({
  description: {
    "en-US":
      "Remove dimensions from a task; their annotations are cleared and bucket configs expire",
    "zh-CN": "从任务移除维度；相关标注被清除，已有分桶失效",
  },
  usageArgs: "--task-id <id> --dimension-ids <id,id> [--yes]",
  flags: { ...TASK_ID_FLAG, ...DIMENSION_IDS_FLAG },
  exampleArgs: [
    "--task-id 123 --dimension-ids 201 --dry-run",
    "--task-id 123 --dimension-ids 201 --yes",
  ],
  risk: {
    level: "high",
    reason: "destructive",
    message: {
      "en-US":
        "Removing a dimension deletes its scores and manual annotations on this task and invalidates existing bucket configs.",
      "zh-CN": "移除维度会删除该维度的评分与人工标注，并使已有分桶配置失效。",
    },
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const data = {
      reqDTO: {
        id: flags.taskId,
        dimensionIds: parseCommaNumberIds(flags.dimensionIds, "--dimension-ids"),
      },
    };
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, TASK_API.removeGrader, data));
      return;
    }
    emitJson(ctx, await evalConsole(ctx.client, TASK_API.removeGrader, data));
  },
});
