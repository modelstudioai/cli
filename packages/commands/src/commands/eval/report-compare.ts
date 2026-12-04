import { BailianError, ExitCode, runWithConcurrency } from "bailian-cli-core";
import {
  MAX_COMPARE_TASKS,
  TASK_API,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  parseCommaNumberIds,
  taskScenarioOf,
} from "./shared.ts";
import { fetchTask } from "./report-shared.ts";

export const TASK_IDS_FLAG = {
  taskIds: {
    type: "string",
    valueHint: "<id,id>",
    required: true,
    description: {
      "en-US": `2–${MAX_COMPARE_TASKS} task IDs of the same modality, comma-separated`,
      "zh-CN": `2–${MAX_COMPARE_TASKS} 个相同模态的任务 ID，逗号分隔`,
    },
  },
} as const;

export default defineEvalCommand({
  description: {
    "en-US": "Compare 2–5 evaluation tasks of the same modality side by side",
    "zh-CN": "并排对比 2～5 个相同模态的评测任务",
  },
  usageArgs: "--task-ids <id,id>[,id...]",
  flags: TASK_IDS_FLAG,
  exampleArgs: ["--task-ids 101,102", "--task-ids 101,102,103"],
  validate(flags) {
    const ids = parseCommaNumberIds(flags.taskIds, "--task-ids");
    if (ids.length < 2 || ids.length > MAX_COMPARE_TASKS) {
      return {
        "en-US": `--task-ids must contain 2–${MAX_COMPARE_TASKS} task IDs.`,
        "zh-CN": `--task-ids 需包含 2～${MAX_COMPARE_TASKS} 个任务 ID。`,
      };
    }
    if (new Set(ids).size !== ids.length) {
      return { "en-US": "--task-ids contains duplicates.", "zh-CN": "--task-ids 含重复 ID。" };
    }
    return undefined;
  },
  notes: [
    {
      "en-US":
        "Each task contributes {task, statistic} exactly like report get; tasks of different modalities are refused before any statistic is requested.",
      "zh-CN": "每个任务返回与 report get 相同的 {task, statistic}；模态不一致时在请求统计前拒绝。",
    },
  ],
  async run(ctx) {
    const { flags, settings } = ctx;
    const ids = parseCommaNumberIds(flags.taskIds, "--task-ids");
    if (settings.dryRun) {
      emitJson(ctx, {
        steps: ids.flatMap((taskId) => {
          const data = { reqDTO: { id: taskId } };
          return [
            evalPreview(settings, TASK_API.get, data),
            evalPreview(settings, TASK_API.statistic, data),
          ];
        }),
      });
      return;
    }
    const tasks = await runWithConcurrency(
      ids.map((taskId) => () => fetchTask(ctx.client, settings.workspaceId, taskId)),
      4,
    );
    const scenarios = new Set(tasks.map((task) => taskScenarioOf(task)));
    if (scenarios.size > 1) {
      throw new BailianError(
        `Tasks must share one modality; got ${[...scenarios].join(", ")}. / 任务模态必须一致；实际为 ${[...scenarios].join(", ")}。`,
        ExitCode.USAGE,
      );
    }
    const statistics = await runWithConcurrency(
      ids.map(
        (taskId) => () => evalConsole(ctx.client, TASK_API.statistic, { reqDTO: { id: taskId } }),
      ),
      4,
    );
    emitJson(
      ctx,
      tasks.map((task, index) => ({ task, statistic: statistics[index] })),
    );
  },
});
