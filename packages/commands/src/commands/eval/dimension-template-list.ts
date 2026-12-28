import { unwrapConsoleResponse } from "bailian-cli-core";
import { DIMENSION_GRADER_TYPES, DIMENSION_TYPE_CHOICES } from "./dimension-config.ts";
import {
  GRADER_API,
  NAME_FLAG,
  PAGE_FLAGS,
  defineEvalCommand,
  emitJson,
  evalPreview,
  graderRequest,
  recordsOf,
} from "./shared.ts";

export default defineEvalCommand({
  description: {
    "en-US": "List preset grader templates, or the editor's default template per type",
    "zh-CN": "列出预置评分器模板，或每种类型的编辑器默认模板",
  },
  usageArgs:
    "[--type <type>] [--category <category>] [--name <name>] [--page <n>] [--page-size <n>] | --default",
  flags: {
    type: {
      type: "string",
      valueHint: "<type>",
      choices: DIMENSION_TYPE_CHOICES,
      description: { "en-US": "Filter by dimension type", "zh-CN": "按维度类型筛选" },
    },
    category: {
      type: "string",
      valueHint: "<category>",
      description: {
        "en-US": "Filter by template category, e.g. GENERAL_QUALITY",
        "zh-CN": "按模板分类筛选，如 GENERAL_QUALITY",
      },
    },
    ...NAME_FLAG,
    ...PAGE_FLAGS,
    default: {
      type: "switch",
      description: {
        "en-US":
          "Query the editor's default template instead (one per type); filters and paging are ignored",
        "zh-CN": "改为查询编辑器默认模板（每种类型一条）；忽略筛选和分页",
      },
    },
  },
  exampleArgs: ["--type llm-score", "--category GENERAL_QUALITY --name 相关性", "--default"],
  async run(ctx) {
    const { flags, settings } = ctx;
    const reqDTO = flags.default
      ? { queryDefaultTemplate: true }
      : {
          pageNum: flags.page ?? 1,
          pageSize: flags.pageSize ?? 10,
          ...(flags.type ? { graderTypes: [DIMENSION_GRADER_TYPES[flags.type]] } : {}),
          ...(flags.category !== undefined ? { category: flags.category } : {}),
          ...(flags.name !== undefined ? { name: flags.name } : {}),
        };
    const data = graderRequest(settings.workspaceId, { reqDTO });
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, GRADER_API.listTemplates, data));
      return;
    }
    const payload = await ctx.client.console(GRADER_API.listTemplates, data);
    const unwrapped = unwrapConsoleResponse(payload);
    emitJson(ctx, flags.default || Array.isArray(unwrapped) ? recordsOf(unwrapped) : unwrapped);
  },
});
