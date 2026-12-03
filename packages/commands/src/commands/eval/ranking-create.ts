import { BailianError, ExitCode } from "bailian-cli-core";
import {
  GRADER_API,
  RANKING_API,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  fetchDimension,
  graderRequest,
  parseCommaNumberIds,
  validateNameFlag,
} from "./shared.ts";
import { TASK_IDS_OPTIONAL_FLAG } from "./ranking-shared.ts";

export const RANKING_DIMENSION_IDS_FLAG = {
  dimensionIds: {
    type: "string",
    valueHint: "<id,id>",
    required: true,
    description: {
      "en-US":
        "Dimension version IDs to rank by, comma-separated; group codes are resolved by the CLI",
      "zh-CN": "用于排名的维度版本 ID，逗号分隔；维度组编码由 CLI 补齐",
    },
  },
} as const;

export default defineEvalCommand({
  description: {
    "en-US": "Create a ranking bound to dimensions; bound dimensions cannot change afterwards",
    "zh-CN": "创建绑定维度的排行榜；绑定后维度不可修改",
  },
  usageArgs: "--name <name> --dimension-ids <id,id> [--description <text>] [--task-ids <id,id>]",
  flags: {
    name: {
      type: "string",
      valueHint: "<name>",
      required: true,
      description: {
        "en-US": "Ranking name (max 50 characters)",
        "zh-CN": "排行榜名称（最多 50 字符）",
      },
    },
    description: {
      type: "string",
      valueHint: "<text>",
      description: { "en-US": "Ranking description", "zh-CN": "排行榜描述" },
    },
    ...RANKING_DIMENSION_IDS_FLAG,
    ...TASK_IDS_OPTIONAL_FLAG,
  },
  exampleArgs: [
    "--name model-quality --dimension-ids 101,102",
    "--name model-quality --dimension-ids 101 --task-ids 1001,1002",
  ],
  notes: [
    {
      "en-US":
        "The service needs both dimensionIds and dimensionGroupCodes; the CLI reads each dimension detail to fill the group codes. Task count limits are left to the server.",
      "zh-CN":
        "接口同时需要 dimensionIds 与 dimensionGroupCodes；CLI 逐个读取维度详情补齐组编码。任务数上限由服务端裁决。",
    },
  ],
  validate(flags) {
    const nameError = validateNameFlag(flags);
    if (nameError) return nameError;
    if (
      flags.dimensionIds !== undefined &&
      parseCommaNumberIds(flags.dimensionIds, "--dimension-ids").length === 0
    ) {
      return {
        "en-US": "--dimension-ids must not be blank.",
        "zh-CN": "--dimension-ids 不能为空。",
      };
    }
    return undefined;
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const dimensionIds = parseCommaNumberIds(flags.dimensionIds, "--dimension-ids");
    const taskIds =
      flags.taskIds !== undefined ? parseCommaNumberIds(flags.taskIds, "--task-ids") : undefined;

    if (settings.dryRun) {
      emitJson(ctx, {
        steps: [
          ...dimensionIds.map((id) =>
            evalPreview(settings, GRADER_API.get, graderRequest(settings.workspaceId, { id })),
          ),
          evalPreview(settings, RANKING_API.save, {
            reqDTO: {
              name: flags.name,
              ...(flags.description !== undefined ? { description: flags.description } : {}),
              dimensionIds,
              dimensionGroupCodes: dimensionIds.map((id) => `<groupCode of dimension ${id}>`),
              ...(taskIds ? { taskIds } : {}),
            },
          }),
        ],
      });
      return;
    }

    const groupCodes = new Set<string>();
    for (const dimensionId of dimensionIds) {
      const detail = await fetchDimension(ctx.client, settings.workspaceId, dimensionId);
      const groupCode = detail.groupCode;
      if (typeof groupCode !== "string" || !groupCode) {
        throw new BailianError(
          `Dimension ${dimensionId} has no groupCode. / 维度 ${dimensionId} 缺少 groupCode。`,
          ExitCode.GENERAL,
        );
      }
      groupCodes.add(groupCode);
    }
    const data = {
      reqDTO: {
        name: flags.name,
        ...(flags.description !== undefined ? { description: flags.description } : {}),
        dimensionGroupCodes: [...groupCodes],
        dimensionIds,
        ...(taskIds ? { taskIds } : {}),
      },
    };
    emitJson(ctx, await evalConsole(ctx.client, RANKING_API.save, data));
  },
});
