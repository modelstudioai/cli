import {
  DIMENSION_ID_FLAG,
  GRADER_API,
  defineEvalCommand,
  emitJson,
  evalPreview,
  fetchDimension,
  graderRequest,
  listGroupVersions,
} from "./shared.ts";

export default defineEvalCommand({
  description: {
    "en-US": "List every version (draft and published) of a dimension group",
    "zh-CN": "列出维度组的全部版本（草稿和已发布）",
  },
  usageArgs: "--dimension-id <id>",
  flags: DIMENSION_ID_FLAG,
  exampleArgs: ["--dimension-id 123"],
  async run(ctx) {
    const { flags, settings } = ctx;
    if (settings.dryRun) {
      emitJson(ctx, {
        steps: [
          evalPreview(
            settings,
            GRADER_API.get,
            graderRequest(settings.workspaceId, { id: flags.dimensionId }),
          ),
          evalPreview(
            settings,
            GRADER_API.listVersions,
            graderRequest(settings.workspaceId, {
              reqDTO: { groupCode: "<groupCode>", pageNum: 1, pageSize: 100 },
            }),
          ),
        ],
      });
      return;
    }
    const detail = await fetchDimension(ctx.client, settings.workspaceId, flags.dimensionId);
    const groupCode = String(detail.groupCode);
    emitJson(ctx, {
      groupCode,
      versions: await listGroupVersions(ctx.client, settings.workspaceId, groupCode),
    });
  },
});
