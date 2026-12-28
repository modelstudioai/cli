import { BailianError, ExitCode } from "bailian-cli-core";
import {
  DIMENSION_ID_FLAG,
  GRADER_API,
  MAX_NAME_LENGTH,
  defineEvalCommand,
  emitJson,
  evalPreview,
  fetchDimension,
  graderConsole,
  graderRequest,
} from "./shared.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default defineEvalCommand({
  description: {
    "en-US": "Copy a dimension version into a new dimension group draft",
    "zh-CN": "把一个维度版本复制为新维度组的草稿",
  },
  usageArgs: "--dimension-id <id> --name <name> [--description <text>]",
  flags: {
    ...DIMENSION_ID_FLAG,
    name: {
      type: "string",
      valueHint: "<name>",
      required: true,
      description: {
        "en-US": `Name of the new dimension group (max ${MAX_NAME_LENGTH} characters)`,
        "zh-CN": `新维度组名称（最多 ${MAX_NAME_LENGTH} 字符）`,
      },
    },
    description: {
      type: "string",
      valueHint: "<text>",
      description: {
        "en-US": "Description of the new group; defaults to the source description",
        "zh-CN": "新维度组描述；默认沿用来源描述",
      },
    },
  },
  exampleArgs: ["--dimension-id 123 --name answer-quality-v2"],
  notes: [
    {
      "en-US":
        "The copy is a new DRAFT; run dimension publish on the returned dimensionId to release it.",
      "zh-CN": "复制得到的是新草稿；对返回的 dimensionId 执行 dimension publish 才能发布。",
    },
  ],
  validate(flags) {
    if (!flags.name.trim())
      return { "en-US": "--name must not be blank.", "zh-CN": "--name 不能为空。" };
    if (flags.name.length > MAX_NAME_LENGTH) {
      return {
        "en-US": `--name must be at most ${MAX_NAME_LENGTH} characters.`,
        "zh-CN": `--name 最多 ${MAX_NAME_LENGTH} 个字符。`,
      };
    }
    return undefined;
  },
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
            GRADER_API.createGroup,
            graderRequest(settings.workspaceId, {
              reqDTO: {
                name: flags.name,
                ...(flags.description !== undefined ? { description: flags.description } : {}),
                graderType: "<detail.graderType>",
                graderConfig: "<detail.graderConfig>",
                paramsSamples: "<detail.paramsSamples>",
              },
            }),
          ),
        ],
      });
      return;
    }
    const detail = await fetchDimension(ctx.client, settings.workspaceId, flags.dimensionId);
    if (!isRecord(detail.graderConfig) || typeof detail.graderType !== "string") {
      throw new BailianError(
        `Dimension ${flags.dimensionId} has no usable graderConfig to copy. / 维度 ${flags.dimensionId} 没有可复制的 graderConfig。`,
        ExitCode.GENERAL,
      );
    }
    const description =
      flags.description ??
      (typeof detail.description === "string" ? detail.description : undefined);
    emitJson(
      ctx,
      await graderConsole(ctx.client, settings.workspaceId, GRADER_API.createGroup, {
        reqDTO: {
          name: flags.name,
          ...(description !== undefined ? { description } : {}),
          graderType: detail.graderType,
          graderConfig: detail.graderConfig,
          ...(detail.paramsSamples !== undefined ? { paramsSamples: detail.paramsSamples } : {}),
        },
      }),
    );
  },
});
