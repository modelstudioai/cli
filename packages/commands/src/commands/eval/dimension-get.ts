import {
  DIMENSION_ID_FLAG,
  GRADER_API,
  defineEvalCommand,
  emitJson,
  evalPreview,
  fetchDimension,
  findGroupVersion,
  graderRequest,
} from "./shared.ts";

export default defineEvalCommand({
  description: {
    "en-US": "Get a dimension version by ID, or another version of the same group",
    "zh-CN": "按 ID 查询维度版本，或查询同组的其他版本",
  },
  usageArgs: "--dimension-id <id> [--version-number <n>]",
  flags: {
    ...DIMENSION_ID_FLAG,
    versionNumber: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US": "Version number inside the group that owns --dimension-id",
        "zh-CN": "--dimension-id 所属维度组内的版本号",
      },
    },
  },
  exampleArgs: ["--dimension-id 123", "--dimension-id 123 --version-number 2"],
  notes: [
    {
      "en-US":
        "With --version-number the response is {requested, version}: the requested version's detail and the full configuration of the selected version of that group.",
      "zh-CN":
        "带 --version-number 时返回 {requested, version}：所传版本的详情，以及该组所选版本的完整配置。",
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
          ...(flags.versionNumber !== undefined
            ? [
                evalPreview(
                  settings,
                  GRADER_API.listVersions,
                  graderRequest(settings.workspaceId, {
                    reqDTO: {
                      groupCode: "<groupCode of the dimension>",
                      pageNum: 1,
                      pageSize: 100,
                    },
                  }),
                ),
              ]
            : []),
        ],
      });
      return;
    }
    const detail = await fetchDimension(ctx.client, settings.workspaceId, flags.dimensionId);
    if (flags.versionNumber === undefined) {
      emitJson(ctx, detail);
      return;
    }
    const version = await findGroupVersion(
      ctx.client,
      settings.workspaceId,
      flags.dimensionId,
      flags.versionNumber,
      detail,
    );
    emitJson(ctx, { requested: detail, version });
  },
});
