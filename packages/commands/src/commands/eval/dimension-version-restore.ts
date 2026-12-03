import { BailianError, ExitCode } from "bailian-cli-core";
import {
  DIMENSION_ID_FLAG,
  GRADER_API,
  defineEvalCommand,
  emitJson,
  evalPreview,
  findGroupVersion,
  graderConsole,
  graderRequest,
  resolveDraft,
} from "./shared.ts";
import { VERSION_FLAG } from "./dimension-version-get.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default defineEvalCommand({
  description: {
    "en-US": "Overwrite the current draft with the configuration of an older version",
    "zh-CN": "用历史版本的配置覆盖当前草稿",
  },
  usageArgs: "--dimension-id <id> --version-number <n> [--yes]",
  flags: { ...DIMENSION_ID_FLAG, ...VERSION_FLAG },
  exampleArgs: [
    "--dimension-id 123 --version-number 2 --dry-run",
    "--dimension-id 123 --version-number 2 --yes",
  ],
  risk: {
    level: "high",
    reason: "destructive",
    message: {
      "en-US": "This replaces the current draft's configuration; unsaved draft edits are lost.",
      "zh-CN": "该操作会用历史版本覆盖当前草稿的配置，草稿中未发布的修改将丢失。",
    },
  },
  notes: [
    {
      "en-US":
        "Only the draft changes; the published versions are untouched. Publish again to release the restored configuration.",
      "zh-CN":
        "仅改动草稿，已发布版本不受影响；需再次执行 dimension publish 才能发布恢复后的配置。",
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
              reqDTO: { groupCode: "<groupCode>", pageNum: 1, pageSize: 100 },
            }),
          ),
          evalPreview(
            settings,
            GRADER_API.updateVersion,
            graderRequest(settings.workspaceId, {
              reqDTO: {
                groupCode: "<groupCode>",
                dimensionId: "<draft.dimensionId>",
                name: "<version.name>",
                description: "<version.description>",
                graderType: "<version.graderType>",
                graderConfig: "<version.graderConfig>",
                paramsSamples: "<version.paramsSamples>",
                gmtModified: "<draft.gmtModified>",
              },
            }),
          ),
        ],
      });
      return;
    }
    const { groupCode, draft } = await resolveDraft(
      ctx.client,
      settings.workspaceId,
      flags.dimensionId,
    );
    const version = await findGroupVersion(
      ctx.client,
      settings.workspaceId,
      flags.dimensionId,
      flags.versionNumber,
    );
    if (
      !isRecord(version.graderConfig) ||
      typeof version.graderType !== "string" ||
      typeof version.name !== "string"
    ) {
      throw new BailianError(
        `Version ${flags.versionNumber} has no complete configuration to restore. / 版本 ${flags.versionNumber} 没有可恢复的完整配置。`,
        ExitCode.GENERAL,
      );
    }
    emitJson(
      ctx,
      await graderConsole(ctx.client, settings.workspaceId, GRADER_API.updateVersion, {
        reqDTO: {
          groupCode,
          dimensionId: draft.dimensionId,
          name: version.name,
          description: version.description,
          graderType: version.graderType,
          graderConfig: version.graderConfig,
          ...(version.paramsSamples !== undefined ? { paramsSamples: version.paramsSamples } : {}),
          gmtModified: draft.gmtModified,
        },
      }),
    );
  },
});
