import {
  NAME_FLAG,
  ORDER_FLAGS,
  PAGE_FLAGS,
  TASK_API,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  validatePageFlags,
} from "./shared.ts";
import { TASK_TYPE_FLAG, TASK_TYPES } from "./report-shared.ts";

export const TASK_STATUS_CHOICES = [
  "WAITING",
  "RUNNING",
  "SCORING",
  "MARKING",
  "FINISH",
  "ABORTED",
  "FAILED",
] as const;

export const TASK_STATUS_FLAG = {
  status: {
    type: "string",
    valueHint: "<status>",
    choices: TASK_STATUS_CHOICES,
    description: {
      "en-US": "Filter by task status",
      "zh-CN": "按任务状态筛选",
    },
  },
} as const;

export default defineEvalCommand({
  description: {
    "en-US": "List evaluation tasks",
    "zh-CN": "列出评测任务",
  },
  usageArgs:
    "[--name <name>] [--status <status>] [--type custom|baseline|legacy-baseline] [--page <n>] [--page-size <n>] [--order-by <field>] [--order asc|desc]",
  flags: {
    ...NAME_FLAG,
    ...TASK_STATUS_FLAG,
    ...TASK_TYPE_FLAG,
    ...PAGE_FLAGS,
    ...ORDER_FLAGS,
  },
  exampleArgs: [
    "--type custom --status FINISH --page 1 --page-size 20",
    "--name qa --order-by gmt_create --order desc",
  ],
  notes: [
    {
      "en-US":
        "Default page size is the server maximum. --order-by gmt_create sorts by creation time.",
      "zh-CN": "默认每页条数为服务端上限。--order-by gmt_create 表示按创建时间排序。",
    },
  ],
  validate(flags) {
    return validatePageFlags(flags);
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const data = {
      reqDTO: {
        pageNum: flags.page ?? 1,
        pageSize: flags.pageSize ?? 10,
        ...(flags.name !== undefined ? { taskName: flags.name } : {}),
        ...(flags.status !== undefined ? { statusList: [flags.status] } : {}),
        ...(flags.type !== undefined ? { typeList: [TASK_TYPES[flags.type]] } : {}),
        ...(flags.orderBy !== undefined ? { orderBy: flags.orderBy } : {}),
        ...(flags.order !== undefined ? { order: flags.order } : {}),
      },
    };
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, TASK_API.list, data));
      return;
    }
    emitJson(ctx, await evalConsole(ctx.client, TASK_API.list, data));
  },
});
