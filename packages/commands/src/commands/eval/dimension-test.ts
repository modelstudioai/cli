import { BailianError, ExitCode } from "bailian-cli-core";
import {
  DIMENSION_GRADER_TYPES,
  DIMENSION_TYPE_CHOICES,
  buildExecuteInputs,
} from "./dimension-config.ts";
import {
  CONFIG_FILE_FLAG,
  GRADER_API,
  GRADER_ASYNC_DEFAULTS,
  GRADER_ASYNC_POLL_FLAGS,
  defineEvalCommand,
  emitJson,
  evalPreview,
  fetchDimension,
  graderRequest,
  readConfigRecord,
  validatePollFlags,
  waitForAsyncTask,
} from "./shared.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const TRIAL_DIMENSION_ID_FLAG = {
  dimensionId: {
    type: "number",
    valueHint: "<id>",
    description: {
      "en-US": "Trial-run the saved configuration of this dimension version ID",
      "zh-CN": "试运行该维度版本 ID 已保存的配置",
    },
  },
} as const;

const TRIAL_TYPE_FLAG = {
  type: {
    type: "string",
    valueHint: "<type>",
    choices: DIMENSION_TYPE_CHOICES,
    description: {
      "en-US": "Grader type of the configuration to trial-run; not a filter",
      "zh-CN": "试运行配置的评分器类型；不是筛选条件",
    },
  },
} as const;

const SAMPLES_FLAG = {
  samples: {
    type: "string",
    valueHint: "<path>",
    required: true,
    description: {
      "en-US":
        "JSONL file of trial inputs; each line becomes one CHATML input whose keys match the prompt variables",
      "zh-CN": "试运行样例 JSONL；每行转为一条 CHATML 输入，键与 Prompt 变量一致",
    },
  },
} as const;

export default defineEvalCommand({
  description: {
    "en-US": "Trial-run a grader on sample inputs without touching the saved draft (async)",
    "zh-CN": "用样例试运行评分器，不读写已保存的草稿（异步）",
  },
  usageArgs:
    "--dimension-id <id> --samples <path> | --type <type> --config-file <json|path|@file> --samples <path>",
  flags: {
    ...TRIAL_DIMENSION_ID_FLAG,
    ...TRIAL_TYPE_FLAG,
    ...CONFIG_FILE_FLAG,
    ...SAMPLES_FLAG,
    ...GRADER_ASYNC_POLL_FLAGS,
  },
  exampleArgs: [
    "--dimension-id 123 --samples ./grader-samples.jsonl",
    "--type llm-score --config-file ./grader-config.json --samples ./grader-samples.jsonl",
  ],
  notes: [
    {
      "en-US":
        "Exactly one source: --dimension-id (any version ID; its detail supplies graderType and graderConfig) or --type plus --config-file (a graderConfig object). The service executes the given configuration only; nothing is saved.",
      "zh-CN":
        "二选一：--dimension-id（任一版本 ID；详情提供 graderType 和 graderConfig）或 --type 加 --config-file（graderConfig 对象）。服务端只执行传入的配置，不保存任何内容。",
    },
    {
      "en-US":
        "The judge model of an LLM grader may reject inputs that miss its prompt variables; each failed line is reported in its own result entry.",
      "zh-CN": "大模型评分器可能拒绝缺少 Prompt 变量的样例；每条失败在其对应的结果条目中单独报告。",
    },
  ],
  validate(flags) {
    const hasDimension = flags.dimensionId !== undefined;
    const hasConfig = flags.type !== undefined || flags.configFile !== undefined;
    if (hasDimension === hasConfig) {
      return {
        "en-US": "Pass either --dimension-id or --type with --config-file, not both.",
        "zh-CN": "传 --dimension-id 或 --type 加 --config-file，二选一。",
      };
    }
    if (!hasDimension && (flags.type === undefined || flags.configFile === undefined)) {
      return {
        "en-US": "--type and --config-file must be provided together.",
        "zh-CN": "必须同时提供 --type 和 --config-file。",
      };
    }
    return validatePollFlags(flags);
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const inputs = buildExecuteInputs(flags.samples);
    const intervalSeconds = flags.interval ?? GRADER_ASYNC_DEFAULTS.interval;
    const pollTimeoutSeconds = flags.pollTimeout ?? GRADER_ASYNC_DEFAULTS.pollTimeout;
    const graderType = flags.type ? DIMENSION_GRADER_TYPES[flags.type] : undefined;
    const adHocConfig =
      flags.configFile !== undefined
        ? readConfigRecord(flags.configFile, "--config-file")
        : undefined;

    if (settings.dryRun) {
      emitJson(ctx, {
        steps: [
          ...(flags.dimensionId !== undefined
            ? [
                evalPreview(
                  settings,
                  GRADER_API.get,
                  graderRequest(settings.workspaceId, { id: flags.dimensionId }),
                ),
              ]
            : []),
          evalPreview(
            settings,
            GRADER_API.execute,
            graderRequest(settings.workspaceId, {
              reqDTO: {
                graderType: graderType ?? "<detail.graderType>",
                graderConfig: adHocConfig ?? "<detail.graderConfig>",
                inputs,
                enableAsync: true,
              },
            }),
          ),
          evalPreview(
            settings,
            GRADER_API.execute,
            graderRequest(settings.workspaceId, {
              reqDTO: { asyncTaskId: "<asyncTaskId of the first response>" },
            }),
          ),
        ],
        interval: intervalSeconds,
        pollTimeout: pollTimeoutSeconds,
      });
      return;
    }

    let resolvedType = graderType ?? "";
    let graderConfig = adHocConfig;
    if (flags.dimensionId !== undefined) {
      const detail = await fetchDimension(ctx.client, settings.workspaceId, flags.dimensionId);
      if (typeof detail.graderType !== "string" || !isRecord(detail.graderConfig)) {
        throw new BailianError(
          `Dimension ${flags.dimensionId} has no usable graderConfig. / 维度 ${flags.dimensionId} 没有可用的 graderConfig。`,
          ExitCode.GENERAL,
        );
      }
      resolvedType = detail.graderType;
      graderConfig = detail.graderConfig;
    }
    const first = await ctx.client.console(
      GRADER_API.execute,
      graderRequest(settings.workspaceId, {
        reqDTO: { graderType: resolvedType, graderConfig, inputs, enableAsync: true },
      }),
    );
    emitJson(
      ctx,
      await waitForAsyncTask(ctx.client, settings.workspaceId, GRADER_API.execute, first, {
        intervalSeconds,
        pollTimeoutSeconds,
        timeoutMessage:
          "Trial run did not complete within --poll-timeout. / 试运行未在 --poll-timeout 内完成。",
      }),
    );
  },
});
