import {
  DIMENSION_ID_FLAG,
  GRADER_API,
  defineEvalCommand,
  emitJson,
  evalPreview,
  graderConsole,
  graderRequest,
  resolveDraft,
} from "./shared.ts";

export const VERSION_DESCRIPTION_FLAG = {
  versionDescription: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "Version record shown in the version list",
      "zh-CN": "版本列表中展示的版本记录",
    },
  },
} as const;

export default defineEvalCommand({
  description: {
    "en-US": "Publish the current draft of a dimension group",
    "zh-CN": "发布维度组的当前草稿",
  },
  usageArgs: "--dimension-id <id> [--version-description <text>]",
  flags: { ...DIMENSION_ID_FLAG, ...VERSION_DESCRIPTION_FLAG },
  exampleArgs: ['--dimension-id 123 --version-description "首版评分标准"'],
  notes: [
    {
      "en-US":
        "--dimension-id may be any version ID of the group; the draft is located automatically. The published version becomes read-only; further edits create a new draft.",
      "zh-CN":
        "--dimension-id 可为该组任一版本的 ID，CLI 自动定位草稿。发布后的版本只读，再次编辑会生成新的草稿。",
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
            GRADER_API.listVersions,
            graderRequest(settings.workspaceId, {
              reqDTO: { groupCode: "<groupCode>", statuses: ["DRAFT"], pageNum: 1, pageSize: 100 },
            }),
          ),
          evalPreview(
            settings,
            GRADER_API.publish,
            graderRequest(settings.workspaceId, {
              reqDTO: {
                dimensionId: "<draft.dimensionId>",
                ...(flags.versionDescription !== undefined
                  ? { versionDescription: flags.versionDescription }
                  : {}),
                gmtModified: "<draft.gmtModified>",
              },
            }),
          ),
        ],
      });
      return;
    }
    const { draft } = await resolveDraft(ctx.client, settings.workspaceId, flags.dimensionId);
    emitJson(
      ctx,
      await graderConsole(ctx.client, settings.workspaceId, GRADER_API.publish, {
        reqDTO: {
          dimensionId: draft.dimensionId,
          ...(flags.versionDescription !== undefined
            ? { versionDescription: flags.versionDescription }
            : {}),
          gmtModified: draft.gmtModified,
        },
      }),
    );
  },
});
