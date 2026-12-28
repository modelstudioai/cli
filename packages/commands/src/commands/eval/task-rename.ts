import {
  nameInputFlag,
  TASK_API,
  TASK_ID_FLAG,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  validateNameFlag,
} from "./shared.ts";

export default defineEvalCommand({
  description: { "en-US": "Rename an evaluation task", "zh-CN": "重命名评测任务" },
  usageArgs: "--task-id <id> --name <name>",
  flags: {
    ...TASK_ID_FLAG,
    ...nameInputFlag("New task name (max 50 characters)", "任务的新名称（最多 50 字符）"),
  },
  exampleArgs: ["--task-id 123 --name qa-v2"],
  validate(flags) {
    if (flags.name === undefined) {
      return { "en-US": "--name is required.", "zh-CN": "必须提供 --name。" };
    }
    return validateNameFlag(flags);
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const data = { reqDTO: { id: flags.taskId, taskName: flags.name } };
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, TASK_API.updateName, data));
      return;
    }
    emitJson(ctx, await evalConsole(ctx.client, TASK_API.updateName, data));
  },
});
