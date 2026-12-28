import { DIMENSION_GRADER_TYPES, DIMENSION_TYPE_FLAG } from "./dimension-config.ts";
import {
  GRADER_API,
  NAME_FLAG,
  ORDER_FLAGS,
  PAGE_FLAGS,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  graderRequest,
  recordsOf,
  validateNameFlag,
  validatePageFlags,
} from "./shared.ts";

export default defineEvalCommand({
  description: {
    "en-US":
      "List dimension groups with their latest published and current draft IDs, or published versions only",
    "zh-CN": "按维度组列出最新发布版本和当前草稿 ID，或只列已发布版本",
  },
  usageArgs:
    "[--name <name>] [--type <type>] [--published] [--page <n>] [--page-size <n>] [--order-by <field>] [--order asc|desc]",
  flags: {
    ...NAME_FLAG,
    ...DIMENSION_TYPE_FLAG,
    published: {
      type: "switch",
      description: {
        "en-US":
          "List published versions instead of groups; use it to find manual dimensions for task dimension add",
        "zh-CN": "改为列出已发布版本而非维度组；用于查询 task dimension add 可用的人工维度",
      },
    },
    ...PAGE_FLAGS,
    ...ORDER_FLAGS,
  },
  exampleArgs: [
    "--name quality",
    "--type manual --published",
    "--page 1 --page-size 20 --order desc",
  ],
  notes: [
    {
      "en-US":
        "The group list has no status filter; --published switches to the version paging API with statuses=[PUBLISHED].",
      "zh-CN": "维度组列表接口不支持状态筛选；--published 改走版本分页接口，statuses=[PUBLISHED]。",
    },
  ],
  validate(flags) {
    const pageError = validatePageFlags(flags);
    if (pageError) return pageError;
    return validateNameFlag(flags);
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const page = flags.page ?? 1;
    const pageSize = flags.pageSize ?? 10;
    const graderTypes = flags.type ? [DIMENSION_GRADER_TYPES[flags.type]] : undefined;
    const api = flags.published ? GRADER_API.paging : GRADER_API.listGroups;
    const sorting = {
      ...(flags.orderBy !== undefined ? { orderby: flags.orderBy } : {}),
      ...(flags.order !== undefined ? { order: flags.order } : {}),
    };
    const data = flags.published
      ? graderRequest(settings.workspaceId, {
          dimensionQuery: {
            pageNum: page,
            pageSize,
            ...(graderTypes ? { graderTypeList: graderTypes } : {}),
            ...(flags.name !== undefined ? { name: flags.name } : {}),
            ...sorting,
            statuses: ["PUBLISHED"],
          },
        })
      : graderRequest(settings.workspaceId, {
          reqDTO: {
            pageNum: page,
            pageSize,
            ...(graderTypes ? { graderTypes } : {}),
            ...(flags.name !== undefined ? { name: flags.name } : {}),
            ...sorting,
          },
        });
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, api, data));
      return;
    }
    const payload = await evalConsole(ctx.client, api, data);
    emitJson(ctx, flags.published ? recordsOf(payload) : payload);
  },
});
