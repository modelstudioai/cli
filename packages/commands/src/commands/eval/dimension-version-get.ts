import {
  DIMENSION_ID_FLAG,
  GRADER_API,
  defineEvalCommand,
  emitJson,
  evalPreview,
  findGroupVersion,
  graderRequest,
} from "./shared.ts";

export const VERSION_FLAG = {
  versionNumber: {
    type: "number",
    valueHint: "<n>",
    required: true,
    description: {
      "en-US": "Version number inside the group that owns --dimension-id",
      "zh-CN": "--dimension-id 所属维度组内的版本号",
    },
  },
} as const;

export default defineEvalCommand({
  description: {
    "en-US": "Get the full configuration of one version of a dimension group",
    "zh-CN": "查询维度组某个版本的完整配置",
  },
  usageArgs: "--dimension-id <id> --version-number <n>",
  flags: { ...DIMENSION_ID_FLAG, ...VERSION_FLAG },
  exampleArgs: ["--dimension-id 123 --version-number 1"],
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
    emitJson(
      ctx,
      await findGroupVersion(
        ctx.client,
        settings.workspaceId,
        flags.dimensionId,
        flags.versionNumber,
      ),
    );
  },
});
