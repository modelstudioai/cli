import {
  TASK_API,
  TASK_ID_FLAG,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  parseCommaNumberIds,
} from "./shared.ts";

export const DIMENSION_IDS_FLAG = {
  dimensionIds: {
    type: "string",
    valueHint: "<id,id>",
    required: true,
    description: {
      "en-US": "Published dimension version IDs, comma-separated",
      "zh-CN": "已发布的维度版本 ID，逗号分隔",
    },
  },
} as const;

export default defineEvalCommand({
  description: {
    "en-US": "Add published manual dimensions to a task that is waiting for marking",
    "zh-CN": "为等待人工标注的任务追加已发布的人工维度",
  },
  usageArgs: "--task-id <id> --dimension-ids <id,id>",
  flags: { ...TASK_ID_FLAG, ...DIMENSION_IDS_FLAG },
  exampleArgs: ["--task-id 123 --dimension-ids 201,202"],
  notes: [
    {
      "en-US":
        "Only published manual dimensions are accepted; find them with dimension list --type manual --published.",
      "zh-CN": "仅接受已发布的人工维度；可用 dimension list --type manual --published 查询。",
    },
  ],
  async run(ctx) {
    const { flags, settings } = ctx;
    const data = {
      reqDTO: {
        id: flags.taskId,
        dimensionIds: parseCommaNumberIds(flags.dimensionIds, "--dimension-ids"),
      },
    };
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, TASK_API.addGrader, data));
      return;
    }
    emitJson(ctx, await evalConsole(ctx.client, TASK_API.addGrader, data));
  },
});
