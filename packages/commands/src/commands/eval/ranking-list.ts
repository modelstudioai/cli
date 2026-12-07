import {
  NAME_FLAG,
  ORDER_FLAGS,
  PAGE_FLAGS,
  RANKING_API,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  parseCommaNumberIds,
  validatePageFlags,
} from "./shared.ts";

export const DIMENSION_IDS_OPTIONAL_FLAG = {
  dimensionIds: {
    type: "string",
    valueHint: "<id,id>",
    description: {
      "en-US": "Only rankings bound to these dimension IDs",
      "zh-CN": "仅返回绑定了这些维度 ID 的排行榜",
    },
  },
} as const;

export default defineEvalCommand({
  description: { "en-US": "List rankings", "zh-CN": "列出排行榜" },
  usageArgs:
    "[--name <name>] [--dimension-ids <id,id>] [--page <n>] [--page-size <n>] [--order-by <field>] [--order asc|desc]",
  flags: { ...NAME_FLAG, ...DIMENSION_IDS_OPTIONAL_FLAG, ...PAGE_FLAGS, ...ORDER_FLAGS },
  exampleArgs: [
    "--page 1 --page-size 20",
    "--dimension-ids 101,102",
    "--order-by gmt_create --order desc",
  ],
  validate: validatePageFlags,
  async run(ctx) {
    const { flags, settings } = ctx;
    const data = {
      reqDTO: {
        pageNum: flags.page ?? 1,
        pageSize: flags.pageSize ?? 10,
        ...(flags.name !== undefined ? { name: flags.name } : {}),
        ...(flags.dimensionIds !== undefined
          ? { dimensionIds: parseCommaNumberIds(flags.dimensionIds, "--dimension-ids") }
          : {}),
        ...(flags.orderBy !== undefined ? { orderBy: flags.orderBy } : {}),
        ...(flags.order !== undefined ? { order: flags.order } : {}),
      },
    };
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, RANKING_API.list, data));
      return;
    }
    emitJson(ctx, await evalConsole(ctx.client, RANKING_API.list, data));
  },
});
