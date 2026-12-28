import { DIMENSION_TYPE_CHOICES, DIMENSION_GRADER_TYPES } from "./dimension-config.ts";
import {
  GRADER_API,
  defineEvalCommand,
  emitJson,
  evalPreview,
  findGraderTemplate,
  graderRequest,
} from "./shared.ts";

export default defineEvalCommand({
  description: {
    "en-US": "Get one preset grader template with its full graderConfig",
    "zh-CN": "查询单个预置评分器模板及其完整 graderConfig",
  },
  usageArgs: "--template-code <code> [--type <type>]",
  flags: {
    templateCode: {
      type: "string",
      valueHint: "<code>",
      required: true,
      description: {
        "en-US": "Template code returned by dimension template list",
        "zh-CN": "dimension template list 返回的模板编码",
      },
    },
    type: {
      type: "string",
      valueHint: "<type>",
      choices: DIMENSION_TYPE_CHOICES,
      description: {
        "en-US": "Narrow the server-side search to one dimension type",
        "zh-CN": "把服务端检索范围缩小到一种维度类型",
      },
    },
  },
  exampleArgs: [
    "--template-code general_quality",
    "--template-code general_quality --type llm-score",
  ],
  notes: [
    {
      "en-US":
        "There is no lookup by code; the preset list is paged and filtered locally by templateCode. --type only narrows the search.",
      "zh-CN":
        "接口不支持按编码取模板；CLI 分页拉取预置列表后按 templateCode 本地过滤。--type 仅用于缩小检索范围。",
    },
  ],
  async run(ctx) {
    const { flags, settings } = ctx;
    const graderTypes = flags.type ? [DIMENSION_GRADER_TYPES[flags.type]] : undefined;
    if (settings.dryRun) {
      emitJson(
        ctx,
        evalPreview(
          settings,
          GRADER_API.listTemplates,
          graderRequest(settings.workspaceId, {
            reqDTO: { ...(graderTypes ? { graderTypes } : {}), pageNum: 1, pageSize: 100 },
          }),
        ),
      );
      return;
    }
    emitJson(
      ctx,
      await findGraderTemplate(ctx.client, settings.workspaceId, flags.templateCode, graderTypes),
    );
  },
});
