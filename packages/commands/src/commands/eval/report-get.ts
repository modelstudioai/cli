import {
  TASK_API,
  TASK_ID_FLAG,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
} from "./shared.ts";
import { fetchTask } from "./report-shared.ts";

export default defineEvalCommand({
  description: {
    "en-US":
      "Get the evaluation report: task detail plus scores, pass rate, per-dimension statistics, bad cases and usage",
    "zh-CN": "查询评测报告：任务详情及总分、通过率、维度统计、Bad Case 与用量",
  },
  usageArgs: "--task-id <id>",
  flags: TASK_ID_FLAG,
  exampleArgs: ["--task-id 123"],
  notes: [
    {
      "en-US":
        "The response is {task, statistic}: modelEvalService.get and getEvalStatistic. Legacy baseline tasks are supported.",
      "zh-CN":
        "返回 {task, statistic}：分别来自 modelEvalService.get 与 getEvalStatistic。支持旧版基线任务。",
    },
  ],
  async run(ctx) {
    const { flags, settings } = ctx;
    const data = { reqDTO: { id: flags.taskId } };
    if (settings.dryRun) {
      emitJson(ctx, {
        steps: [
          evalPreview(settings, TASK_API.get, data),
          evalPreview(settings, TASK_API.statistic, data),
        ],
      });
      return;
    }
    const [task, statistic] = await Promise.all([
      fetchTask(ctx.client, settings.workspaceId, flags.taskId),
      evalConsole(ctx.client, TASK_API.statistic, data),
    ]);
    emitJson(ctx, { task, statistic });
  },
});
