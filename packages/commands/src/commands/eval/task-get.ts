import {
  POLL_FLAGS,
  TASK_API,
  TASK_ID_FLAG,
  defineEvalCommand,
  emitJson,
  evalPreview,
  pollUntil,
  validatePollFlags,
  withInterrupt,
} from "./shared.ts";
import { fetchTask } from "./report-shared.ts";

export const TASK_FOLLOW_DEFAULTS = { interval: 10, pollTimeout: 3600 } as const;

const TERMINAL_STATUSES = new Set(["FINISH", "ABORTED", "FAILED", "MARKING"]);

export default defineEvalCommand({
  description: {
    "en-US": "Get an evaluation task; --follow waits until it finishes or starts manual marking",
    "zh-CN": "查询评测任务；--follow 等待任务完成或进入人工标注",
  },
  usageArgs: "--task-id <id> [--follow] [--interval <seconds>] [--poll-timeout <seconds>]",
  flags: {
    ...TASK_ID_FLAG,
    follow: {
      type: "switch",
      description: {
        "en-US":
          "Poll until FINISH/ABORTED/FAILED, or MARKING (manual grading pending). Ctrl+C stops waiting and exits 130",
        "zh-CN":
          "轮询到 FINISH/ABORTED/FAILED，或 MARKING（等待人工标注）。Ctrl+C 停止等待并以 130 退出",
      },
    },
    ...POLL_FLAGS,
  },
  exampleArgs: ["--task-id 123", "--task-id 123 --follow --interval 10 --poll-timeout 86400"],
  notes: [
    {
      "en-US":
        "The response is the raw task detail; columnConfig.graderColumns[].key holds the dimension keys used by annotation and bucket commands.",
      "zh-CN":
        "返回任务详情原文；columnConfig.graderColumns[].key 即标注与分桶命令使用的维度 key。",
    },
  ],
  validate(flags) {
    return validatePollFlags(flags);
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, TASK_API.get, { reqDTO: { id: flags.taskId } }));
      return;
    }
    if (!flags.follow) {
      emitJson(ctx, await fetchTask(ctx.client, settings.workspaceId, flags.taskId));
      return;
    }
    const intervalSeconds = flags.interval ?? TASK_FOLLOW_DEFAULTS.interval;
    const pollTimeoutSeconds = flags.pollTimeout ?? TASK_FOLLOW_DEFAULTS.pollTimeout;
    const first = await fetchTask(ctx.client, settings.workspaceId, flags.taskId);
    const task = await withInterrupt((signal) =>
      pollUntil(
        () => fetchTask(ctx.client, settings.workspaceId, flags.taskId),
        (value) => TERMINAL_STATUSES.has(String(value.status)),
        {
          intervalSeconds,
          pollTimeoutSeconds,
          signal,
          initial: first,
          timeoutMessage:
            "Task did not reach a terminal status within --poll-timeout. / 任务未在 --poll-timeout 内到达终态。",
        },
      ),
    );
    if (task !== undefined) emitJson(ctx, task);
  },
});
