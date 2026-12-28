import {
  DIMENSION_ID_FLAG,
  GRADER_API,
  defineEvalCommand,
  emitJson,
  evalPreview,
  fetchDimension,
  graderConsole,
  graderRequest,
} from "./shared.ts";

export default defineEvalCommand({
  description: {
    "en-US": "Delete a whole dimension group, including the draft and every published version",
    "zh-CN": "删除整个维度组，包括草稿和全部已发布版本",
  },
  usageArgs: "--dimension-id <id> [--yes]",
  flags: DIMENSION_ID_FLAG,
  exampleArgs: ["--dimension-id 123 --dry-run", "--dimension-id 123 --yes"],
  risk: {
    level: "high",
    reason: "destructive",
    message: {
      "en-US":
        "This permanently deletes the dimension group with all its versions and cannot be undone.",
      "zh-CN": "该操作会永久删除该维度组及其全部版本，且无法撤销。",
    },
  },
  notes: [
    {
      "en-US":
        "The server refuses deletion while the group is referenced; the CLI passes that error through unchanged. --dimension-id may be any version ID of the group.",
      "zh-CN":
        "维度组仍被引用时服务端会拒绝删除，CLI 原样透传该错误。--dimension-id 可为该组任一版本的 ID。",
    },
  ],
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
            GRADER_API.deleteGroup,
            graderRequest(settings.workspaceId, { reqDTO: { groupCode: "<groupCode>" } }),
          ),
        ],
      });
      return;
    }
    const detail = await fetchDimension(ctx.client, settings.workspaceId, flags.dimensionId);
    emitJson(
      ctx,
      await graderConsole(ctx.client, settings.workspaceId, GRADER_API.deleteGroup, {
        reqDTO: { groupCode: detail.groupCode },
      }),
    );
  },
});
