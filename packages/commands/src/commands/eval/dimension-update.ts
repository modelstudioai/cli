import {
  DIMENSION_TYPE_FLAGS,
  type DimensionFlags,
  applyGraderConfigPatch,
  hasConfigChanges,
  validateDimensionFlags,
} from "./dimension-config.ts";
import {
  CONFIG_FILE_FLAG,
  DIMENSION_ID_FLAG,
  GRADER_API,
  defineEvalCommand,
  emitJson,
  evalPreview,
  graderConsole,
  graderRequest,
  readConfigRecord,
  readJsonlRecords,
  resolveDraft,
  validateNameFlag,
} from "./shared.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const RENAME_FLAG = {
  name: {
    type: "string",
    valueHint: "<name>",
    description: {
      "en-US": "New group name (max 50 characters); renames the dimension group",
      "zh-CN": "维度组的新名称（最多 50 字符）；重命名维度组",
    },
  },
} as const;

export default defineEvalCommand({
  description: {
    "en-US": "Update the current draft of a dimension group; --name renames the group",
    "zh-CN": "更新维度组的当前草稿；--name 重命名维度组",
  },
  usageArgs:
    "--dimension-id <id> [--name <name>] [--description <text>] [--judge-target-id <id>] [--prompt <text>|--prompt-file <path>] [--pass-labels <a,b>] [--fail-labels <a,b>] [--min-score <n> --max-score <n>] [--pass-threshold <n>] [--code <python>|--code-file <path>] [--samples <path>] [--config-file <json|path|@file>]",
  flags: {
    ...DIMENSION_ID_FLAG,
    ...RENAME_FLAG,
    ...DIMENSION_TYPE_FLAGS,
    ...CONFIG_FILE_FLAG,
    description: {
      type: "string",
      valueHint: "<text>",
      description: { "en-US": "New description", "zh-CN": "新的描述" },
    },
  },
  exampleArgs: [
    "--dimension-id 123 --name better-name",
    '--dimension-id 123 --prompt "Score 1-5 for helpfulness."',
    "--dimension-id 123 --config-file ./grader-config.json",
  ],
  notes: [
    {
      "en-US":
        "--dimension-id may be any version ID of the group; the CLI locates the current DRAFT. Explicit options are overlaid on the draft's graderConfig; --config-file (a graderConfig object) replaces it entirely. --name alone only renames the group.",
      "zh-CN":
        "--dimension-id 可为该组任一版本的 ID，CLI 自动定位当前草稿。显式选项覆盖在草稿 graderConfig 之上；--config-file（graderConfig 对象）整体替换。仅传 --name 时只重命名维度组。",
    },
  ],
  validate(flags) {
    const nameError = validateNameFlag(flags);
    if (nameError) return nameError;
    const flagError = validateDimensionFlags(flags as DimensionFlags);
    if (flagError) return flagError;
    if (
      flags.name === undefined &&
      flags.description === undefined &&
      !hasConfigChanges(flags) &&
      flags.configFile === undefined
    ) {
      return {
        "en-US": "Provide at least one field to update.",
        "zh-CN": "至少提供一个要修改的字段。",
      };
    }
    return undefined;
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const configChanges = hasConfigChanges(flags) || flags.configFile !== undefined;
    if (settings.dryRun) {
      emitJson(ctx, {
        steps: [
          {
            api: GRADER_API.get,
            data: graderRequest(settings.workspaceId, { id: flags.dimensionId }),
            note: "groupCode and the current DRAFT are resolved at run time",
          },
          ...(flags.name !== undefined
            ? [
                evalPreview(
                  settings,
                  GRADER_API.updateGroup,
                  graderRequest(settings.workspaceId, {
                    reqDTO: {
                      groupCode: "<groupCode>",
                      name: flags.name,
                      gmtModified: "<detail.gmtModified>",
                    },
                  }),
                ),
              ]
            : []),
          ...(configChanges
            ? [
                evalPreview(
                  settings,
                  GRADER_API.updateVersion,
                  graderRequest(settings.workspaceId, {
                    reqDTO: {
                      groupCode: "<groupCode>",
                      dimensionId: "<draft.dimensionId>",
                      graderConfig:
                        flags.configFile !== undefined
                          ? "<content of --config-file>"
                          : "<draft.graderConfig + explicit options>",
                      ...(flags.samples !== undefined
                        ? { paramsSamples: "<records of --samples as {input}>" }
                        : {}),
                      gmtModified: "<draft.gmtModified>",
                    },
                  }),
                ),
              ]
            : []),
        ],
      });
      return;
    }
    const { detail, groupCode, draft } = await resolveDraft(
      ctx.client,
      settings.workspaceId,
      flags.dimensionId,
    );
    const base = isRecord(draft.graderConfig) ? draft.graderConfig : {};
    const graderConfig = configChanges
      ? flags.configFile !== undefined
        ? readConfigRecord(flags.configFile, "--config-file")
        : applyGraderConfigPatch(base, flags)
      : undefined;
    const paramsSamples = configChanges
      ? flags.samples !== undefined
        ? readJsonlRecords(flags.samples).map((input) => ({ input }))
        : draft.paramsSamples
      : undefined;
    if (flags.name !== undefined) {
      await graderConsole(ctx.client, settings.workspaceId, GRADER_API.updateGroup, {
        reqDTO: { groupCode, name: flags.name, gmtModified: detail.gmtModified },
      });
    }
    if (!configChanges) {
      emitJson(ctx, { groupCode, name: flags.name });
      return;
    }
    emitJson(
      ctx,
      await graderConsole(ctx.client, settings.workspaceId, GRADER_API.updateVersion, {
        reqDTO: {
          groupCode,
          dimensionId: draft.dimensionId,
          name: draft.name,
          description: flags.description ?? draft.description,
          graderType: draft.graderType,
          graderConfig,
          ...(paramsSamples !== undefined ? { paramsSamples } : {}),
          gmtModified: draft.gmtModified,
        },
      }),
    );
  },
});
