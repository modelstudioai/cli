import {
  defineCommand,
  createFineTune,
  getFineTuneParams,
  detectModality,
  getProfile,
  resolveProfileForAudioModel,
  findModelCapability,
  listSupportedTrainingTypes,
  preflightBatchSizeGate,
  validateFineTuneHyperParameterOverrides,
  getFineTuneHyperParameterDefaultNumber,
  resolveFineTuneHyperParameterDefaultNumber,
  DEFAULT_TRAINING_TYPE,
  DEFAULT_LM_EPOCH,
  LM_EPOCH_MAX,
  LM_EPOCH_MIN,
  estimateTtsTrainingTokens,
  estimateTtsTrainingCostYuan,
  isQwenAudioTtsModel,
  TTS_OSS_MOUNT_REGION,
  sumZipWavAudioSeconds,
  preflightDecisionSampleGate,
  readDecisionQuestionSignature,
  compareDecisionQuestionTables,
  BailianError,
  ExitCode,
  buildOssMountDataset,
  DEFAULT_OSS_MOUNT_REGION,
  isOssMountToken,
  parseOssMountUri,
  type CommandContext,
  type CreateFineTuneRequest,
  type FineTuneDatasetDescriptor,
  type FineTuneHyperParameters,
  type FineTuneHyperParameterIssue,
  type DataModality,
  type FineTuneParamHyperParam,
  type FineTuneSchemaValueSource,
  type FlagsDef,
  type LocalizedText,
  type ParsedFlags,
} from "bailian-cli-core";
import {
  analyzeDatasetTokens,
  isLocalPath,
  splitDatasetEntries,
  uploadResolvedLocal,
  type AnalyzeDatasetOptions,
  type ResolvedDataset,
} from "./dataset-input.ts";
import {
  preflightTrainOptions,
  resolveTrainingTypeCli,
  trainOptionFlags,
  trainingTypeFlag,
  type HelpClause,
} from "./train-options-shared.ts";

/** How `finetune text create` phrases the CLI-to-server training-type mapping. */
const CREATE_TRAINING_TYPE_MAPPING: HelpClause = {
  "en-US":
    "Mapping to the server happens at the interface boundary (e.g. sft-lora -> efficient_sft, dpo -> dpo_full)",
  "zh-CN": "在接口边界转换为服务端值（例如 sft-lora -> efficient_sft、dpo -> dpo_full）",
};

/** The modality a `finetune <modality> create` subcommand is bound to. */
type CommandModality = "text" | "audio" | "image" | "video" | "decision";

/**
 * Explicit hyper-parameter overrides to check against the model's parameter
 * schema. Mixed-training parameters (data_augmentation / augmentation_types /
 * augmentation_ratio) are deliberately absent: they are documented on the
 * create API but missing from the schema, so the server stays the authority.
 */
function explicitHyperParameterOverrides(
  commandModality: CommandModality,
  flags: Record<string, unknown>,
): Record<string, unknown> {
  const mappings: Record<Exclude<CommandModality, "audio">, Record<string, string>> = {
    text: {
      nEpochs: "n_epochs",
      batchSize: "batch_size",
      learningRate: "learning_rate",
      maxLength: "max_length",
      modality: "modality",
      reasoningMode: "reasoning_mode",
      evalSteps: "eval_steps",
      loraAlpha: "lora_alpha",
      loraDropout: "lora_dropout",
      loraRank: "lora_rank",
      lrSchedulerType: "lr_scheduler_type",
      saveStrategy: "save_strategy",
      saveTotalLimit: "save_total_limit",
      saveSteps: "save_steps",
      split: "split",
      maxSplitValDatasetSample: "max_split_val_dataset_sample",
    },
    image: { learningRate: "learning_rate" },
    video: {
      nEpochs: "n_epochs",
      batchSize: "batch_size",
      learningRate: "learning_rate",
    },
    decision: {
      nEpochs: "n_epochs",
      batchSize: "batch_size",
      learningRate: "learning_rate",
    },
  };
  if (commandModality === "audio") {
    // qwen-audio-tts exposes the single documented lm_epoch knob; CosyVoice
    // has none (and --lm-epoch is rejected for it in validateAudioFlags, so a
    // present flag here always means a qwen-tts run with a valid value).
    return flags.lmEpoch !== undefined ? { lm_epoch: flags.lmEpoch } : {};
  }

  const overrides: Record<string, unknown> = {};
  for (const [flagName, parameterName] of Object.entries(mappings[commandModality])) {
    const value = flags[flagName];
    if (value !== undefined) {
      overrides[parameterName] = value;
    }
  }
  return overrides;
}

/**
 * Cross-flag rules for mixed training. Runs in `validate`, before auth and
 * dataset analysis, so an invalid pair never reaches the network.
 */
function validateMixedTrainingFlags(
  flags: ParsedFlags<typeof TEXT_FLAGS>,
): LocalizedText | undefined {
  if (flags.augmentationTypes === undefined && flags.augmentationRatio === undefined) {
    return undefined;
  }
  if (flags.augmentationTypes === undefined || flags.augmentationRatio === undefined) {
    return {
      "en-US": "--augmentation-types and --augmentation-ratio must be provided together.",
      "zh-CN": "--augmentation-types 与 --augmentation-ratio 必须同时提供。",
    };
  }
  if (flags.dataAugmentation === "false") {
    return {
      "en-US": "--augmentation-types cannot be combined with --data-augmentation false.",
      "zh-CN": "--augmentation-types 不能与 --data-augmentation false 同时使用。",
    };
  }
  const codes = splitCsv(flags.augmentationTypes);
  const ratios = splitCsv(flags.augmentationRatio);
  if (codes.includes("") || ratios.includes("")) {
    return {
      "en-US": "--augmentation-types / --augmentation-ratio must not contain empty items.",
      "zh-CN": "--augmentation-types / --augmentation-ratio 不能包含空项。",
    };
  }
  if (codes.length !== ratios.length) {
    return {
      "en-US": `--augmentation-ratio must give one ratio per --augmentation-types entry (${codes.length} types, ${ratios.length} ratios).`,
      "zh-CN": `--augmentation-ratio 须与 --augmentation-types 逐项对应（${codes.length} 项，${ratios.length} 个倍率）。`,
    };
  }
  for (const ratio of ratios) {
    const numeric = Number(ratio);
    if (!Number.isFinite(numeric) || numeric < 0 || numeric > 2) {
      return {
        "en-US": `--augmentation-ratio "${ratio}" must be within [0, 2].`,
        "zh-CN": `--augmentation-ratio "${ratio}" 必须在 0.0~2.0 之间。`,
      };
    }
  }
  return undefined;
}

function splitCsv(raw: string): string[] {
  return raw.split(",").map((item) => item.trim());
}

/**
 * `oss://` entries of --datasets / --validations, checked in `validate` before
 * auth: the data is not on disk, so this shape check is the only local check a
 * mount gets. The bucket and key themselves are judged by the server.
 */
function validateOssMountEntries(flags: ParsedFlags<typeof TEXT_FLAGS>): LocalizedText | undefined {
  for (const flagName of ["datasets", "validations"] as const) {
    const raw = flags[flagName];
    if (raw === undefined) continue;
    for (const entry of splitDatasetEntries(raw)) {
      if (!isOssMountToken(entry)) continue;
      const mount = parseOssMountUri(entry);
      if (!mount.valid) {
        return {
          "en-US": `--${flagName} entry "${entry}" ${mount.reason["en-US"]}`,
          "zh-CN": `--${flagName} 条目 "${entry}" ${mount.reason["zh-CN"]}`,
        };
      }
    }
  }
  return undefined;
}

/**
 * Dataset entries of one field: file-ids first, then mounts. The order across
 * the two kinds carries no meaning.
 */
function datasetEntries(resolved: ResolvedDataset, region: string): FineTuneDatasetDescriptor[] {
  return [
    ...resolved.fileIds.map((fileId) => ({
      data_source_type: "file_id" as const,
      file_id: fileId,
    })),
    ...resolved.ossMounts.map((location) => buildOssMountDataset(location, region)),
  ];
}

/**
 * Cross-flag rules for audio create. The qwen-audio-tts family locks the OSS
 * region to cn-wulanchabu (the documented mount region), accepts evaluation
 * sets as OSS mounts only, and validates --lm-epoch locally (invite-only
 * model with no usable server schema). CosyVoice has no OSS mount and no
 * hyper-parameter knobs, so --lm-epoch is rejected there.
 */
function validateAudioFlags(flags: ParsedFlags<typeof AUDIO_FLAGS>): LocalizedText | undefined {
  const isQwenTts = isQwenAudioTtsModel(flags.baseModel);
  if (flags.lmEpoch !== undefined) {
    if (!isQwenTts) {
      return {
        "en-US": "--lm-epoch is only supported by qwen-audio-tts-flash models.",
        "zh-CN": "--lm-epoch 仅 qwen-audio-tts-flash 模型支持。",
      };
    }
    if (
      !Number.isInteger(flags.lmEpoch) ||
      flags.lmEpoch < LM_EPOCH_MIN ||
      flags.lmEpoch > LM_EPOCH_MAX
    ) {
      return {
        "en-US": `--lm-epoch must be an integer between ${LM_EPOCH_MIN} and ${LM_EPOCH_MAX} (got ${flags.lmEpoch}).`,
        "zh-CN": `--lm-epoch 必须是 ${LM_EPOCH_MIN}–${LM_EPOCH_MAX} 之间的整数（收到 ${flags.lmEpoch}）。`,
      };
    }
  }
  if (!isQwenTts) return undefined;
  if (flags.ossRegion !== undefined && flags.ossRegion !== TTS_OSS_MOUNT_REGION) {
    return {
      "en-US": `--oss-region must be ${TTS_OSS_MOUNT_REGION} for qwen-audio-tts-flash (the documented mount region), got "${flags.ossRegion}".`,
      "zh-CN": `qwen-audio-tts-flash 的 --oss-region 仅支持 ${TTS_OSS_MOUNT_REGION}（官方文档指定的挂载地域），收到 "${flags.ossRegion}"。`,
    };
  }
  if (flags.validations !== undefined) {
    for (const entry of splitDatasetEntries(flags.validations)) {
      if (!isOssMountToken(entry)) {
        return {
          "en-US":
            'qwen-audio-tts-flash evaluation datasets support OSS mounts only (oss://<bucket>/<object key>); the evaluation set is a JSONL of {"text": ..., "language": ...} with at most 100 records.',
          "zh-CN":
            'qwen-audio-tts-flash 的评测数据集仅支持 OSS 挂载（oss://<bucket>/<object key>）；评测集为 {"text": ..., "language": ...} 格式的 JSONL，最多 100 条。',
        };
      }
      const mount = parseOssMountUri(entry);
      if (!mount.valid) {
        return {
          "en-US": `--validations entry "${entry}" ${mount.reason["en-US"]}`,
          "zh-CN": `--validations 条目 "${entry}" ${mount.reason["zh-CN"]}`,
        };
      }
    }
  }
  return undefined;
}

/**
 * Mixed training. `augmentation_types` names the preset datasets to mix in
 * and `augmentation_ratio` gives one ratio per type; the server is the
 * authority for both. Codes are sent lowercased: the preset-datasets API
 * returns e.g. `mix_V2` while the documented API values are lowercase.
 * Cross-flag rules were already enforced by `validateMixedTrainingFlags`.
 */
function applyDataAugmentation(hp: FineTuneHyperParameters, flags: Record<string, unknown>): void {
  const typesRaw =
    typeof flags.augmentationTypes === "string" ? flags.augmentationTypes : undefined;
  const ratiosRaw =
    typeof flags.augmentationRatio === "string" ? flags.augmentationRatio : undefined;
  if (typesRaw === undefined || ratiosRaw === undefined) {
    if (flags.dataAugmentation !== undefined)
      hp.data_augmentation = flags.dataAugmentation === "true";
    return;
  }
  hp.data_augmentation = true;
  hp.augmentation_types = splitCsv(typesRaw)
    .map((code) => code.toLowerCase())
    .join(",");
  hp.augmentation_ratio = splitCsv(ratiosRaw).join(",");
}

/**
 * The create API requires these (they drive the training cost) and rejects the
 * job when one is missing.
 */
const COST_REQUIRED_HYPER_PARAMETERS = ["n_epochs", "batch_size", "max_length"] as const;

/**
 * Fill a cost-driving parameter the user omitted with the model's schema
 * default. A parameter the schema lists without a usable default, or omits
 * entirely, is left alone for the server to judge; no value is invented here.
 */
function applySchemaDefaultHyperParameters(
  hp: FineTuneHyperParameters,
  parameterSchema: FineTuneParamHyperParam[],
): Record<string, FineTuneSchemaValueSource> {
  const sources: Record<string, FineTuneSchemaValueSource> = {};
  for (const parameterName of COST_REQUIRED_HYPER_PARAMETERS) {
    if (hp[parameterName] !== undefined) continue;
    const resolved = resolveFineTuneHyperParameterDefaultNumber(parameterSchema, parameterName);
    if (resolved !== undefined) {
      hp[parameterName] = resolved.value;
      sources[parameterName] = resolved.source;
    }
  }
  return sources;
}

export function formatHyperParameterIssue(
  context: Pick<CommandContext, "localize">,
  issue: FineTuneHyperParameterIssue,
): string {
  const value = JSON.stringify(issue.value);
  switch (issue.code) {
    case "unsupported":
      return context.localize({
        "en-US": `${issue.parameter} is not supported for this model and training type.`,
        "zh-CN": `当前模型和训练类型不支持参数 ${issue.parameter}。`,
      });
    case "not_editable":
      return context.localize({
        "en-US": `${issue.parameter} cannot be overridden for this model and training type.`,
        "zh-CN": `当前模型和训练类型不允许覆盖参数 ${issue.parameter}。`,
      });
    case "invalid_type":
      return context.localize({
        "en-US": `${issue.parameter}=${value} must be ${issue.expected ?? "a scalar value"}.`,
        "zh-CN": `${issue.parameter}=${value} 的类型不正确，应为 ${issue.expected ?? "标量值"}。`,
      });
    case "not_supported":
      return context.localize({
        "en-US": `${issue.parameter}=${value} must be one of: ${issue.expected}.`,
        "zh-CN": `${issue.parameter}=${value} 必须是以下值之一：${issue.expected}。`,
      });
    case "out_of_range":
      return context.localize({
        "en-US": `${issue.parameter}=${value} must be within ${issue.expected}.`,
        "zh-CN": `${issue.parameter}=${value} 必须位于区间 ${issue.expected}。`,
      });
    case "invalid_step":
      return context.localize({
        "en-US": `${issue.parameter}=${value} must follow ${issue.expected}.`,
        "zh-CN": `${issue.parameter}=${value} 必须满足 ${issue.expected}。`,
      });
    case "not_power_of_two":
      return context.localize({
        "en-US": `${issue.parameter}=${value} must be a positive power of two (for example 16 or 32).`,
        "zh-CN": `${issue.parameter}=${value} 必须是正的 2 的幂（例如 16 或 32）。`,
      });
  }
}

/**
 * Flags shared by every `finetune <modality> create` subcommand: what to train
 * (model), what data to train on (datasets / validations), and how to name the
 * output. Every modality's model consumes these.
 */
const COMMON_FLAGS = {
  baseModel: {
    type: "string",
    valueHint: "<model>",
    description: {
      "en-US": "Base model to fine-tune (e.g. qwen3-8b; not the output model name)",
      "zh-CN": "要微调的基础模型（例如 qwen3-8b；不是输出模型名称）",
    },
    required: true,
  },
  datasets: {
    type: "string",
    valueHint: "<ids|paths>",
    description: {
      "en-US":
        "Comma-separated dataset file IDs or local paths (.jsonl for text, .zip for audio/image/video). Local paths are uploaded (validated) first, then their file-ids are used.",
      "zh-CN":
        "数据集文件 ID 或本地路径，以逗号分隔（文本使用 .jsonl，音频、图片和视频使用 .zip）。本地路径会先验证并上传，再使用对应的 file-id。",
    },
    required: true,
  },
  validations: {
    type: "string",
    valueHint: "<ids|paths>",
    description: {
      "en-US":
        "Comma-separated validation dataset file IDs or local paths (auto-uploaded like --datasets).",
      "zh-CN": "验证数据集文件 ID 或本地路径，以逗号分隔（与 --datasets 一样自动上传）。",
    },
  },
  modelName: {
    type: "string",
    valueHint: "<name>",
    description: {
      "en-US": "Output model name (after training)",
      "zh-CN": "训练完成后的输出模型名称",
    },
  },
  suffix: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "Output suffix appended by the platform (finetuned_output_suffix)",
      "zh-CN": "平台追加的输出后缀（finetuned_output_suffix）",
    },
  },
} satisfies FlagsDef;

/**
 * Text flags: text models consume the full hyper-parameter surface — training
 * type selection, base parameters and explicit LoRA/evaluation/save settings (see
 * resolveTextHyperParameters). Only text exposes --training-type because only
 * text models support types other than the sft-lora default.
 */
const TEXT_FLAGS = {
  ...COMMON_FLAGS,
  // Text alone can mount a dataset from OSS, so its data flags say so.
  datasets: {
    ...COMMON_FLAGS.datasets,
    valueHint: "<ids|paths|oss://...>",
    description: {
      "en-US":
        "Comma-separated dataset file IDs, local paths (.jsonl) or OSS mounts (oss://<bucket>/<object key>). Local paths are uploaded (validated) first, then their file-ids are used. An OSS mount is read in place by the service, so it is not validated or uploaded here",
      "zh-CN":
        "数据集文件 ID、本地路径（.jsonl）或 OSS 挂载（oss://<bucket>/<object key>），以逗号分隔。本地路径会先验证并上传，再使用对应的 file-id。OSS 挂载由服务端原地读取，CLI 不做本地校验和上传",
    },
  },
  validations: {
    ...COMMON_FLAGS.validations,
    valueHint: "<ids|paths|oss://...>",
    description: {
      "en-US":
        "Comma-separated validation dataset file IDs, local paths or OSS mounts (oss://<bucket>/<object key>), handled like --datasets",
      "zh-CN":
        "验证数据集文件 ID、本地路径或 OSS 挂载（oss://<bucket>/<object key>），以逗号分隔，处理方式与 --datasets 相同",
    },
  },
  ossRegion: {
    type: "string",
    valueHint: "<region>",
    description: {
      "en-US":
        "Region ID of the OSS buckets mounted by the oss:// entries of --datasets / --validations (default: cn-beijing); sent as given, whether the service can mount from it is judged by the service",
      "zh-CN":
        "--datasets / --validations 中 oss:// 条目所在 OSS Bucket 的地域 ID（默认：cn-beijing）；原样下发，能否挂载由服务端判断",
    },
  },
  jobName: {
    type: "string",
    valueHint: "<value>",
    description: {
      "en-US": "Training job display name (job_name)",
      "zh-CN": "训练任务显示名称（job_name）",
    },
  },
  priority: {
    type: "string",
    valueHint: "<value>",
    description: {
      "en-US": "Requested scheduling priority; verify the service response",
      "zh-CN": "请求的调度优先级；请核对服务端回执",
    },
    choices: ["L0", "L1", "L2", "L3"] as const,
  },
  evalSteps: {
    type: "number",
    valueHint: "<value>",
    description: { "en-US": "Validation interval in training steps", "zh-CN": "训练验证间隔步数" },
  },
  loraAlpha: {
    type: "number",
    valueHint: "<value>",
    description: { "en-US": "LoRA scaling coefficient", "zh-CN": "LoRA 缩放系数" },
  },
  loraDropout: {
    type: "number",
    valueHint: "<value>",
    description: { "en-US": "LoRA dropout probability", "zh-CN": "LoRA 丢弃率" },
  },
  loraRank: {
    type: "number",
    valueHint: "<value>",
    description: { "en-US": "LoRA matrix rank", "zh-CN": "LoRA 矩阵秩" },
  },
  lrSchedulerType: {
    type: "string",
    valueHint: "<value>",
    description: {
      "en-US": "Learning rate scheduler supported by the selected model",
      "zh-CN": "所选模型支持的学习率调度策略",
    },
  },
  saveStrategy: {
    type: "string",
    valueHint: "<value>",
    description: { "en-US": "Checkpoint saving strategy", "zh-CN": "Checkpoint 保存策略" },
    choices: ["epoch", "steps"] as const,
  },
  saveTotalLimit: {
    type: "number",
    valueHint: "<value>",
    description: {
      "en-US": "Maximum number of saved checkpoints",
      "zh-CN": "最多保存的 Checkpoint 数量",
    },
  },
  saveSteps: {
    type: "number",
    valueHint: "<value>",
    description: {
      "en-US": "Checkpoint saving interval for strategy=steps",
      "zh-CN": "按 steps 保存时的间隔",
    },
  },
  split: {
    type: "number",
    valueHint: "<value>",
    description: {
      "en-US": "Training fraction when no validation dataset is supplied",
      "zh-CN": "未指定验证集时训练集所占比例",
    },
  },
  maxSplitValDatasetSample: {
    type: "number",
    valueHint: "<value>",
    description: {
      "en-US": "Maximum automatically split validation samples",
      "zh-CN": "自动切分验证集的样本数量上限",
    },
  },
  dataAugmentation: {
    type: "string",
    valueHint: "<true|false>",
    description: {
      "en-US":
        "Mix platform preset training data into the job (true or false). Only honored for sft and sft-lora; turned on automatically by --augmentation-types",
      "zh-CN":
        "是否混入平台预置训练数据（true 或 false）。仅 sft 与 sft-lora 生效；传 --augmentation-types 时自动开启",
    },
    choices: ["true", "false"] as const,
  },
  augmentationTypes: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US":
        "Preset datasets to mix in, comma-separated. Codes come from finetune preset-datasets and are sent lowercased (e.g. mix_V2 -> mix_v2). Requires --augmentation-ratio",
      "zh-CN":
        "要混入的预置数据集，以逗号分隔。编码来自 finetune preset-datasets，按小写下发（例如 mix_V2 -> mix_v2）。需与 --augmentation-ratio 同时使用",
    },
  },
  augmentationRatio: {
    type: "string",
    valueHint: "<r,...>",
    description: {
      "en-US":
        "Mix ratio per preset dataset, comma-separated and positionally matching --augmentation-types; each is 0.0~2.0 of the training data volume",
      "zh-CN":
        "每种预置数据集的混合倍率，以逗号分隔并与 --augmentation-types 按位置对应；每项为训练数据量的 0.0~2.0 倍",
    },
  },
  trainingType: trainingTypeFlag(DEFAULT_TRAINING_TYPE, CREATE_TRAINING_TYPE_MAPPING),
  nEpochs: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Number of epochs; valid values are checked against the selected model",
      "zh-CN": "训练轮数；有效值按所选模型的权威配置检查",
    },
  },
  batchSize: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Per-device batch size; range and step are checked against the selected model",
      "zh-CN": "单设备 Batch Size；范围和步长按所选模型的权威配置检查",
    },
  },
  learningRate: {
    type: "string",
    valueHint: "<str>",
    description: {
      "en-US": 'Learning rate as a string to preserve precision (e.g. "1.6e-5")',
      "zh-CN": '以字符串形式指定学习率以保留精度（例如 "1.6e-5"）',
    },
  },
  maxLength: {
    type: "number",
    valueHint: "<n>",
    description: { "en-US": "Max sequence length", "zh-CN": "最大序列长度" },
  },
  ...trainOptionFlags({
    modality: {
      "en-US":
        "Training-option modality sent as hyper_parameters.modality (not the dataset format fixed by this subcommand). Only for models with dynamic train options; valid values come from the model's parameter schema.",
      "zh-CN":
        "训练选项模态，作为 hyper_parameters.modality 发送（与本子命令固定的数据格式无关）。仅适用于配置了动态训练选项的模型；合法值以该模型的参数配置为准。",
    },
    reasoningMode: {
      "en-US":
        "Reasoning mode sent as hyper_parameters.reasoning_mode. Only for models with dynamic train options; valid values come from the model's parameter schema.",
      "zh-CN":
        "思考模式，作为 hyper_parameters.reasoning_mode 发送。仅适用于配置了动态训练选项的模型；合法值以该模型的参数配置为准。",
    },
  }),
} satisfies FlagsDef;

/**
 * Audio flags. CosyVoice models run sft-lora with a fully fixed hyper-parameter
 * set (AUDIO_HYPER_PARAMS); the qwen-audio-tts family runs sft full-parameter
 * with OSS mount support (region cn-wulanchabu) and the single documented knob
 * --lm-epoch (validated locally — the invite-only model has no usable server
 * parameter schema). No --training-type is exposed for either.
 */
const AUDIO_FLAGS = {
  ...COMMON_FLAGS,
  datasets: {
    ...COMMON_FLAGS.datasets,
    valueHint: "<id|path|oss://...>",
    description: {
      "en-US":
        "Training dataset: a single file-id or local .zip (CosyVoice), or a single oss:// mount for qwen-audio-tts-flash (region cn-wulanchabu). Local paths are uploaded (validated) first, then their file-ids are used",
      "zh-CN":
        "训练数据集：CosyVoice 为单个 file-id 或本地 .zip；qwen-audio-tts-flash 为单个 oss:// 挂载（地域 cn-wulanchabu）。本地路径会先验证并上传，再使用对应的 file-id",
    },
  },
  validations: {
    ...COMMON_FLAGS.validations,
    valueHint: "<ids|paths|oss://...>",
    description: {
      "en-US":
        'Validation/evaluation dataset. CosyVoice: file-id or local path (sent as validation_file_ids). qwen-audio-tts-flash: OSS mount only (oss://<bucket>/<object key>), sent as evaluation_datasets in the {"text": ..., "language": ...} format, at most 100 records',
      "zh-CN":
        '验证/评测数据集。CosyVoice：file-id 或本地路径（以 validation_file_ids 下发）。qwen-audio-tts-flash：仅支持 OSS 挂载（oss://<bucket>/<object key>），以 {"text": ..., "language": ...} 格式作为 evaluation_datasets 下发，最多 100 条',
    },
  },
  ossRegion: {
    type: "string",
    valueHint: "<region>",
    description: {
      "en-US":
        "Region ID of the OSS bucket mounted by the oss:// entry of --datasets. qwen-audio-tts-flash only supports cn-wulanchabu (the default); CosyVoice models do not support OSS mounts",
      "zh-CN":
        "--datasets 中 oss:// 条目所在 OSS Bucket 的地域 ID。qwen-audio-tts-flash 仅支持 cn-wulanchabu（默认值）；CosyVoice 模型不支持 OSS 挂载",
    },
  },
  lmEpoch: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US":
        "lm_epoch for qwen-audio-tts-flash only: integer 5-15, default 5 (fm_epoch is fixed at 50 and cannot be set). CosyVoice models reject this flag",
      "zh-CN":
        "仅 qwen-audio-tts-flash 支持的 lm_epoch：整数 5–15，默认 5（fm_epoch 固定为 50，不可设置）。CosyVoice 模型不支持该参数",
    },
  },
} satisfies FlagsDef;

/**
 * Image (Wan generation) flags: the image model runs sft-lora with fixed
 * defaults; resolveHyperParameters only honors learning_rate, so --learning-rate
 * is the sole extra numeric knob. --generation-type declares T2I vs I2I
 * explicitly (the platform expects generation_type as a request field); it is
 * required to reach I2I from a bare file-id or in --dry-run, where the data
 * cannot be inspected.
 */
const IMAGE_FLAGS = {
  ...COMMON_FLAGS,
  generationType: {
    type: "string",
    choices: ["t2i", "i2i"] as const,
    valueHint: "<t2i|i2i>",
    description: {
      "en-US":
        "Generation type: t2i (default) | i2i. Sets generation_type/max_pixels. Required to train I2I from a file-id or with --dry-run (local data auto-detects input_img).",
      "zh-CN":
        "生成类型：t2i（默认）| i2i。用于设置 generation_type/max_pixels。通过 file-id 训练 I2I 或使用 --dry-run 时必填（本地数据会自动识别 input_img）。",
    },
  },
  learningRate: {
    type: "string",
    valueHint: "<str>",
    description: {
      "en-US": 'Learning rate as a string to preserve precision (e.g. "3e-5")',
      "zh-CN": '以字符串形式指定学习率以保留精度（例如 "3e-5"）',
    },
  },
} satisfies FlagsDef;

const TEXT_USAGE =
  "--base-model <model> --datasets <id|path|oss://...,...> [--validations <id|path|oss://...,...>] [--oss-region <region>] [--job-name <name>] [--priority <L0|L1|L2|L3>] [--model-name <name>] [--suffix <text>] [--n-epochs <n>] [--batch-size <n>] [--learning-rate <str>] [--max-length <n>] [--training-type <sft|sft-lora|dpo|dpo-lora|cpt>] [--data-augmentation <true|false>] [--augmentation-types <code,...>] [--augmentation-ratio <r,...>] [--modality <text|vision>] [--reasoning-mode <instruct|thinking>]";

const AUDIO_USAGE =
  "--base-model <model> --datasets <id|path|oss://...> [--validations <id|path|oss://...>] [--oss-region <region>] [--lm-epoch <n>] [--model-name <name>] [--suffix <text>]";

const IMAGE_USAGE =
  "--base-model <model> --datasets <id|path> [--validations <id|path>] [--model-name <name>] [--suffix <text>] [--generation-type <t2i|i2i>] [--learning-rate <str>]";

/**
 * Video (Wan i2v/kf2v) flags: exposes the three hyper-parameters that the
 * video API supports and users may want to override. Defaults are model-specific
 * (resolved by the sft-lora profile: wan2.7 → batch_size 1 / max_pixels 102400,
 * wan2.5 → 4 / 36864, wan2.2 → 4 / 262144).
 */
const VIDEO_FLAGS = {
  ...COMMON_FLAGS,
  nEpochs: {
    type: "number",
    valueHint: "<n>",
    description: { "en-US": "Training epochs (default: 50)", "zh-CN": "训练轮数（默认：50）" },
  },
  batchSize: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Batch size (default: model-specific, 1 for wan2.7, 4 for wan2.5/2.2)",
      "zh-CN": "Batch Size（默认值因模型而异：wan2.7 为 1，wan2.5/2.2 为 4）",
    },
  },
  learningRate: {
    type: "string",
    valueHint: "<str>",
    description: {
      "en-US": 'Learning rate as a string to preserve precision (default: "2e-5")',
      "zh-CN": '以字符串形式指定学习率以保留精度（默认："2e-5"）',
    },
  },
} satisfies FlagsDef;

const VIDEO_USAGE =
  "--base-model <model> --datasets <id|path> [--validations <id|path>] [--model-name <name>] [--suffix <text>] [--n-epochs <n>] [--batch-size <n>] [--learning-rate <str>]";

/**
 * Decision flags: the decision model only supports efficient_sft (LoRA
 * high-efficiency training) and exactly three hyper-parameters. No
 * --training-type is exposed (the method is fixed); defaults and valid ranges
 * come from the platform parameter schema, so the flags carry no local clamps.
 */
const DECISION_FLAGS = {
  ...COMMON_FLAGS,
  jobName: {
    type: "string",
    valueHint: "<value>",
    description: {
      "en-US": "Training job display name (job_name)",
      "zh-CN": "训练任务显示名称（job_name）",
    },
  },
  nEpochs: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Number of epochs (default: 2)",
      "zh-CN": "训练轮数（默认：2）",
    },
  },
  batchSize: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Samples per training batch (default: 1)",
      "zh-CN": "每个训练批次的样本数（默认：1）",
    },
  },
  learningRate: {
    type: "string",
    valueHint: "<str>",
    description: {
      "en-US": 'Learning rate as a string to preserve precision (default: "2e-5")',
      "zh-CN": '以字符串形式指定学习率以保留精度（默认："2e-5"）',
    },
  },
} satisfies FlagsDef;

const DECISION_USAGE =
  "--base-model <model> --datasets <id|path,...> [--validations <id|path,...>] [--job-name <name>] [--model-name <name>] [--suffix <text>] [--n-epochs <n>] [--batch-size <n>] [--learning-rate <str>]";

const COMMON_NOTES = [
  {
    "en-US": "Creating a job uploads any local datasets and consumes training quota.",
    "zh-CN": "创建任务会上传所有本地数据集并消耗训练额度。",
  },
  {
    "en-US": "Use --dry-run to preview the request body without submitting.",
    "zh-CN": "使用 --dry-run 预览请求体，不实际提交。",
  },
  {
    "en-US":
      "--datasets / --validations accept either file-ids (from `dataset upload`) or local paths. Local paths are validated and uploaded first, then their file-ids are submitted — a one-step upload-and-train.",
    "zh-CN":
      "--datasets / --validations 可接受 file-id（来自 `dataset upload`）或本地路径。本地路径会先验证并上传，再提交对应的 file-id，实现一步上传并训练。",
  },
  {
    "en-US":
      "Training availability varies by region. Singapore (ap-southeast-1, ws-example.ap-southeast-1.maas.aliyuncs.com) supports SFT-LoRA (efficient training) for selected text/image/video models; full-parameter SFT, DPO, CPT, RL, OPD and OSS dataset mounting are cn-beijing-only. The pre-submit capability check follows the endpoint region; query `finetune capability` for the models and training types your endpoint supports.",
    "zh-CN":
      "训练能力因地域而异。新加坡（ap-southeast-1，ws-example.ap-southeast-1.maas.aliyuncs.com）支持部分文本/图像/视频模型的 SFT-LoRA（高效训练）；全参 SFT、DPO、CPT、RL、OPD 与 OSS 数据集挂载仅支持华北2（北京）。提交前的能力预检会跟随端点地域；可用 `finetune capability` 查询当前端点支持的模型与训练类型。",
  },
];

const TEXT_WORKSPACE_DEPRECATION = {
  "en-US":
    "--workspace-id is deprecated for text training. Select the model endpoint with --base-url. The CLI omits the workspace header during parameter checks, uploads and job creation.",
  "zh-CN":
    "文本微调的 --workspace-id 已废弃，请用 --base-url 指定模型地址。参数预检、上传和建单均不发送工作空间请求头。",
};

const TEXT_NOTES = [
  TEXT_WORKSPACE_DEPRECATION,
  ...COMMON_NOTES,
  {
    "en-US":
      "Training-type values use the `<method>` / `<method>-lora` convention: sft (full) | sft-lora (LoRA) | dpo (full) | dpo-lora (LoRA) | cpt. These map to the server's training_type at the interface boundary, so the rest of the CLI never sees the raw server strings.",
    "zh-CN":
      "训练类型遵循 `<method>` / `<method>-lora` 命名约定：sft（全量）| sft-lora（LoRA）| dpo（全量）| dpo-lora（LoRA）| cpt。这些值会在接口边界映射为服务端 training_type，因此 CLI 的其他部分不会接触服务端原始字符串。",
  },
  {
    "en-US":
      "Before submitting (non dry-run) the job, the model's training capability is checked via listFoundationModels (no console login required); an unsupported training type fails fast with the list the model actually supports.",
    "zh-CN":
      "提交任务前（非 dry-run），会通过 listFoundationModels 检查模型训练能力（无需登录控制台）；如果训练类型不受支持，会立即失败并列出该模型实际支持的训练类型。",
  },
  {
    "en-US":
      "Before upload, the command queries the selected model and training type's parameter schema. Explicit overrides must satisfy its editability, type, enum, range, and step constraints. When the schema declares batch_size as intInputNumber, text creation also requires a positive power of two. The create API requires n_epochs, batch_size and max_length: an omitted one is filled from the schema's default or explicitly marked recommendation; every other omitted value uses the platform default. Dry-run includes parameter_sources so user, schema default, schema recommendation and profile-default values remain distinguishable.",
    "zh-CN":
      "上传前会查询所选模型和训练类型的参数配置。显式覆盖值必须满足可编辑性、类型、枚举、范围和步长约束；当配置将 batch_size 声明为 intInputNumber 时，文本创建还要求它是正的 2 的幂。创建任务 API 要求 n_epochs、batch_size、max_length 必填：未指定时按参数配置中的默认值或明确标记的推荐值补齐；其余未指定项使用平台默认值。dry-run 包含 parameter_sources，用于区分用户覆盖、配置默认值、配置推荐值和 Profile 默认值。",
  },
  {
    "en-US": "Learning rate is forwarded as a string to avoid JSON-number precision loss.",
    "zh-CN": "学习率以字符串形式传递，避免 JSON 数字精度损失。",
  },
  {
    "en-US":
      "Pre-submit gate: if the training dataset's sample count is not greater than batch_size, the job is rejected before upload or quota consumption (the platform would otherwise fail ~10 min in, after data processing).",
    "zh-CN":
      "提交前检查：如果训练数据集的样本数不大于 batch_size，会在上传或消耗额度前拒绝任务（否则平台会在数据处理约 10 分钟后才失败）。",
  },
  {
    "en-US":
      "--modality / --reasoning-mode are training options forwarded as hyper_parameters entries, independent of the dataset format fixed by the subcommand. Models with dynamic train options require them to resolve the parameter schema (e.g. a vision-only CPT base needs --modality vision); models without dynamic options reject them. Invalid combinations are rejected by the server and surfaced as-is.",
    "zh-CN":
      "--modality / --reasoning-mode 是训练选项，作为 hyper_parameters 条目发送，与子命令固定的数据格式无关。配置了动态训练选项的模型需要它们才能解析参数配置（例如仅支持视觉训练的 CPT 基座需要 --modality vision）；未配置动态选项的模型会拒绝这两个 flag。非法组合由服务端拒绝并原样透传错误。",
  },
  {
    "en-US":
      "Mixed training: --data-augmentation turns it on; --augmentation-types selects preset datasets (list them with finetune preset-datasets; codes are sent lowercased, e.g. mix_V2 -> mix_v2) and --augmentation-ratio gives one ratio (0.0~2.0) per type, positionally. Passing types turns data_augmentation on. These three are documented on the create API but absent from the model's parameter schema, so they are not part of the schema check; whether the selected model and training type honors them is decided by the server (documented for sft and sft-lora), and mixed data is billed as training tokens.",
    "zh-CN":
      "混合训练：--data-augmentation 开启；--augmentation-types 选择预置数据集（用 finetune preset-datasets 查询，编码按小写下发，例如 mix_V2 -> mix_v2），--augmentation-ratio 按位置给出每种数据集的混合倍率（0.0~2.0）。传 --augmentation-types 时自动开启 data_augmentation。这三个参数在创建任务的 API 文档中有说明，但不在模型返回的参数配置里，因此不参与参数配置校验；是否对所选模型和训练类型生效以服务端为准（文档为 sft 与 sft-lora），混入的数据按训练 Token 计费。",
  },
  {
    "en-US":
      "OSS mount: an oss://<bucket>/<object key> entry of --datasets / --validations is read in place, so it skips local validation, upload and the sample-count pre-check. Upload the uncompressed dataset folder to OSS as-is (a zip cannot be mounted) and, for a multi-file dataset, point at its data.jsonl. Every oss:// entry shares --oss-region. A request with an OSS mount sends training_datasets / validation_datasets instead of training_file_ids / validation_file_ids.",
    "zh-CN":
      "OSS 挂载：--datasets / --validations 中的 oss://<bucket>/<object key> 条目由服务端原地读取，因此不做本地校验、不上传，也跳过样本数预检。请将未压缩的数据集文件夹原样上传到 OSS（zip 无法挂载）；多文件数据集指向其 data.jsonl。所有 oss:// 条目共用 --oss-region。含 OSS 挂载的请求以 training_datasets / validation_datasets 下发，不再使用 training_file_ids / validation_file_ids。",
  },
];

const AUDIO_NOTES = [
  ...COMMON_NOTES,
  {
    "en-US":
      "Audio TTS fine-tuning (CosyVoice and qwen-audio-tts) is available only in the cn-beijing region; use a cn-beijing API key and endpoint (ws-example.cn-beijing.maas.aliyuncs.com).",
    "zh-CN":
      "音频 TTS 微调（CosyVoice 与 qwen-audio-tts）仅支持华北2（北京）地域；请使用北京地域的 API Key 与端点（ws-example.cn-beijing.maas.aliyuncs.com）。",
  },
  {
    "en-US":
      "CosyVoice models run sft-lora (efficient_sft) with fixed hyper-parameter defaults; there are no training-type or hyper-parameter knobs to set.",
    "zh-CN":
      "CosyVoice 模型使用 sft-lora（efficient_sft）和固定的超参数默认值；没有可设置的训练类型或超参数选项。",
  },
  {
    "en-US":
      "qwen-audio-tts-flash (invite-only) runs sft full-parameter: the only knob is --lm-epoch (5-15, default 5; fm_epoch is fixed at 50 and is not sent). Data is a .zip packaged as `zip -r train.zip user_data/` containing user_data/data.jsonl + train/*.wav (plus optional speakers.jsonl / speaker/). The server requires one speaker whose recordings total more than 30 minutes (speaker_audio_duration_below_0_5h); speaker is all-or-none in data.jsonl and speakers.jsonl entries must match it. A 403 (Feature unavailable) means the model is not open to your account yet.",
    "zh-CN":
      "qwen-audio-tts-flash（邀测）为 sft 全参训练：唯一可调项是 --lm-epoch（5–15，默认 5；fm_epoch 固定为 50，不发送）。数据为 .zip，按 `zip -r train.zip user_data/` 打包，内含 user_data/data.jsonl + train/*.wav（可选 speakers.jsonl / speaker/）。服务端要求单说话人录音总时长超过 30 分钟（speaker_audio_duration_below_0_5h）；data.jsonl 中 speaker 字段全有或全无，speakers.jsonl 的说话人须与 data.jsonl 一致。报 403（Feature unavailable）表示模型尚未对该账号开放。",
  },
  {
    "en-US":
      'qwen-audio-tts-flash OSS mount: --datasets accepts one oss:// entry, and --oss-region must be cn-wulanchabu (the documented mount region; it is the default). --validations accepts OSS mounts only, in the evaluation-set format {"text": ..., "language": ...} with at most 100 records, and is sent as evaluation_datasets. Billing is 0.1 CNY per 1000 tokens, tokens = (lm_epoch + 50) × 25 × total audio seconds; the dry-run preview carries a cost estimate and the final bill prevails.',
    "zh-CN":
      'qwen-audio-tts-flash 的 OSS 挂载：--datasets 接受一个 oss:// 条目，--oss-region 必须为 cn-wulanchabu（官方文档指定的挂载地域，也是默认值）。--validations 仅接受 OSS 挂载，格式为评测集 {"text": ..., "language": ...} 且最多 100 条，以 evaluation_datasets 下发。计费为 0.1 元/千 Token，Token = (lm_epoch + 50) × 25 × 总时长(秒)；dry-run 预览会给出费用估算，最终以账单为准。',
  },
];

const IMAGE_NOTES = [
  ...COMMON_NOTES,
  {
    "en-US":
      "In Singapore, image fine-tuning covers qwen-image-2.0 / qwen-image-2.0-pro (sft-lora); wan2.7-image / wan2.7-image-pro and qwen-image-2.1 are cn-beijing-only. The capability pre-check follows the endpoint region.",
    "zh-CN":
      "新加坡地域的图像微调覆盖 qwen-image-2.0 / qwen-image-2.0-pro（sft-lora）；wan2.7-image / wan2.7-image-pro 与 qwen-image-2.1 仅支持华北2（北京）。能力预检会跟随端点地域。",
  },
  {
    "en-US":
      "Image generation training runs sft-lora (efficient_sft) with fixed defaults; only --learning-rate is overridable. T2I vs I2I is declared with --generation-type (default t2i), which sets generation_type/max_pixels. For local data the type is auto-detected (records with input_img train I2I); pass --generation-type explicitly to train I2I from a file-id or in --dry-run.",
    "zh-CN":
      "图片生成训练使用 sft-lora（efficient_sft）和固定默认值；仅 --learning-rate 可覆盖。通过 --generation-type（默认 t2i）声明 T2I 或 I2I，并设置 generation_type/max_pixels。本地数据会自动识别类型（包含 input_img 的记录训练 I2I）；通过 file-id 训练 I2I 或使用 --dry-run 时，请显式传入 --generation-type。",
  },
];

/**
 * Cost estimate for a qwen-audio-tts dry-run. A local ZIP lets us scan the WAV
 * headers for the total duration; a file-id / oss:// input does not, so only
 * the formula and unit price are reported. The final bill prevails.
 */
async function buildTtsEstimate(
  flags: Record<string, unknown>,
  training: ResolvedDataset,
): Promise<Record<string, unknown>> {
  const lmEpoch = typeof flags.lmEpoch === "number" ? flags.lmEpoch : DEFAULT_LM_EPOCH;
  const estimate: Record<string, unknown> = {
    lm_epoch: lmEpoch,
    formula: "tokens = (lm_epoch + 50) × 25 × audio_seconds",
    price: "0.1 CNY / 1000 tokens",
    note: "The final bill prevails. / 最终以账单为准。",
  };
  // Dry-run skips validation, so the duration must be scanned here; audio
  // accepts exactly one dataset token, so the first local path is the dataset.
  const localPath = training.localPaths[0];
  if (localPath !== undefined) {
    const summary = await sumZipWavAudioSeconds(localPath);
    const tokens = estimateTtsTrainingTokens(lmEpoch, summary.audioSeconds);
    const costYuan = estimateTtsTrainingCostYuan(tokens);
    estimate.audio_seconds = Math.round(summary.audioSeconds * 10) / 10;
    estimate.wav_count = summary.wavCount;
    estimate.parsed_wav_count = summary.parsedCount;
    estimate.estimated_tokens = Math.round(tokens);
    estimate.estimated_cost_yuan = Math.round(costYuan * 100) / 100;
  } else {
    estimate.estimate_note =
      "Duration cannot be estimated locally for file-id / oss:// inputs; project the cost by feeding audio_seconds into the formula. / file-id 与 oss:// 输入无法本地估算时长；可将音频总秒数代入公式预估费用。";
  }
  return estimate;
}

/**
 * Shared `finetune <modality> create` implementation. The parameter surface and
 * run logic are identical to the previous single `finetune create`; the ONLY
 * change is that the data modality is fixed by the subcommand instead of being
 * detected from data content. This is what lets file-id datasets (which have no
 * local file to inspect) train the correct model — the old command silently
 * defaulted a file-id to "text".
 *
 * Image is the only modality with a sub-variant (T2I vs I2I). It is upgraded to
 * `image-i2i` only when a local file's first record carries `input_img`; a bare
 * file-id defaults to plain "image" (T2I), matching the old detection fallback.
 */
async function runCreate<F extends FlagsDef>(
  commandModality: CommandModality,
  ctx: CommandContext<F>,
): Promise<void> {
  const { settings } = ctx;
  if (commandModality === "text" && settings.explicitWorkspaceId) {
    ctx.output.warning({
      code: "FINETUNE_WORKSPACE_ID_DEPRECATED",
      message: ctx.localize(TEXT_WORKSPACE_DEPRECATION),
    });
  }
  const flags = ctx.flags as Record<string, unknown>;
  const model = flags.baseModel as string;
  const datasetsRaw = flags.datasets as string;

  // CosyVoice audio fine-tuning accepts exactly one training file
  // (`training_file_ids` supports a single ID per the speech-synthesis
  // contract). Reject a multi-token --datasets up-front so the job isn't
  // rejected server-side after an upload.
  if (commandModality === "audio") {
    const audioTokens = datasetsRaw
      .split(",")
      .map((token) => token.trim())
      .filter(Boolean);
    if (audioTokens.length > 1) {
      throw new BailianError(
        `Audio (TTS) fine-tuning accepts exactly one training file, got ${audioTokens.length}.`,
        ExitCode.USAGE,
        "Merge your recordings into a single .zip (or pass one file-id / oss:// entry).",
      );
    }
  }

  // qwen-audio-tts family: sft full-parameter with OSS mount support. The
  // model is invite-only — its parameter schema and capability entries are
  // unreliable, so hyper-parameters are validated locally (flag validate hook)
  // and the server stays the final authority.
  const isQwenTts = commandModality === "audio" && isQwenAudioTtsModel(model);

  // Resolve the training type before analyzing datasets so the validator can
  // enforce the right record schema (DPO jobs require chosen/rejected on
  // every record). Whitelist is the single source of truth in core
  // (TRAINING_TYPES_CLI); any other value is rejected up-front.
  const trainingType = resolveTrainingTypeCli(
    flags.trainingType as string | undefined,
    DEFAULT_TRAINING_TYPE,
  );

  // Profile: single source of truth for how this training type behaves
  // (validation rules, hyper-parameters, gates, capability check). Audio
  // routes by model: the qwen-audio-tts family gets the sft full-parameter
  // profile, CosyVoice keeps sft-lora.
  const profile =
    commandModality === "audio" ? resolveProfileForAudioModel(model) : getProfile(trainingType);

  // Modality is fixed by the subcommand (no content-based detection) — this is
  // the sole behavioural change of the modality split. Image alone has a T2I/I2I
  // sub-variant: an explicit --generation-type is authoritative (the only way to
  // reach I2I from a bare file-id or in --dry-run, where data can't be
  // inspected); otherwise a local file is probed to upgrade T2I → I2I, and a
  // bare file-id stays "image" (T2I).
  const firstLocalPath = datasetsRaw
    .split(",")
    .map((token) => token.trim())
    .find((token) => isLocalPath(token));
  let modality: DataModality = commandModality;
  if (commandModality === "image") {
    const generationType = flags.generationType as "t2i" | "i2i" | undefined;
    if (generationType === "i2i") {
      modality = "image-i2i";
    } else if (!generationType && firstLocalPath && !settings.dryRun) {
      const detected = await detectModality(firstLocalPath);
      if (detected === "image-i2i") modality = "image-i2i";
    }
  }
  if (commandModality === "video" && firstLocalPath && !settings.dryRun) {
    const detected = await detectModality(firstLocalPath);
    if (detected === "video-kf2v") modality = "video-kf2v";
  }

  // Only text can carry a mount: its request switches to the dataset entries
  // that hold one. Other modalities keep the flat file-id fields, so analyze
  // rejects an oss:// entry there before any request is made. The qwen-audio-tts
  // family is the audio exception: its guide documents OSS mounting only.
  const datasetOptions: AnalyzeDatasetOptions = {
    ossMount: commandModality === "text" || isQwenTts,
  };
  const training = await analyzeDatasetTokens(
    ctx,
    datasetsRaw,
    "datasets",
    profile,
    modality,
    model,
    firstLocalPath ? { path: firstLocalPath, modality } : undefined,
    datasetOptions,
  );
  const trainingFileIds = training.fileIds;

  const validation = flags.validations
    ? await analyzeDatasetTokens(
        ctx,
        flags.validations as string,
        "validations",
        profile,
        modality,
        model,
        undefined,
        datasetOptions,
      )
    : undefined;
  const validationFileIds = validation?.fileIds;

  const modelName = flags.modelName as string | undefined;
  const suffix = flags.suffix as string | undefined;

  // Hyper-parameters: the profile resolves modality-specific defaults
  // (text: n_epochs/batch_size/learning_rate; audio: lm_max_epoch/fm_max_epoch/...).
  const hp = profile.resolveHyperParameters(
    modality,
    flags as Record<string, unknown>,
  ) as FineTuneHyperParameters;
  let schemaParameterSources: Record<string, FineTuneSchemaValueSource> = {};
  const trainOptionDefaultNames = new Set<string>();

  if (commandModality === "text") {
    const extraParameters: Record<string, string> = {
      modality: "modality",
      reasoningMode: "reasoning_mode",
      evalSteps: "eval_steps",
      loraAlpha: "lora_alpha",
      loraDropout: "lora_dropout",
      loraRank: "lora_rank",
      lrSchedulerType: "lr_scheduler_type",
      saveStrategy: "save_strategy",
      saveTotalLimit: "save_total_limit",
      saveSteps: "save_steps",
      split: "split",
      maxSplitValDatasetSample: "max_split_val_dataset_sample",
    };
    for (const [flagName, parameterName] of Object.entries(extraParameters)) {
      const value = flags[flagName];
      if (value !== undefined) hp[parameterName] = value;
    }
    for (const parameterName of [
      "eval_steps",
      "lora_alpha",
      "lora_rank",
      "save_total_limit",
      "save_steps",
      "max_split_val_dataset_sample",
    ]) {
      const value = hp[parameterName];
      if (
        value !== undefined &&
        (typeof value !== "number" || !Number.isInteger(value) || value <= 0)
      ) {
        throw new BailianError(
          `${parameterName} must be a positive integer. / 必须为正整数。`,
          ExitCode.USAGE,
        );
      }
    }
    if (
      hp.lora_dropout !== undefined &&
      (typeof hp.lora_dropout !== "number" ||
        !Number.isFinite(hp.lora_dropout) ||
        hp.lora_dropout < 0 ||
        hp.lora_dropout >= 1)
    ) {
      throw new BailianError(
        "lora_dropout must be in [0, 1). / LoRA 丢弃率必须在 [0, 1) 内。",
        ExitCode.USAGE,
      );
    }
    if (
      hp.split !== undefined &&
      (typeof hp.split !== "number" ||
        !Number.isFinite(hp.split) ||
        hp.split <= 0 ||
        hp.split >= 1 ||
        flags.validations)
    ) {
      throw new BailianError(
        "split must be in (0, 1) and cannot be combined with validations. / 切分比例须在 (0, 1) 内，且不能与独立验证集同时设置。",
        ExitCode.USAGE,
      );
    }
    applyDataAugmentation(hp, flags);
    if (hp.save_strategy === "steps" && hp.save_steps === undefined) {
      throw new BailianError(
        "save_strategy=steps requires --save-steps. / 按步保存时必须指定 --save-steps。",
        ExitCode.USAGE,
      );
    }
  }

  // Best-effort console precheck for dynamic train options: validate the
  // combination and complete omitted options from the model defaults, so
  // dynamic-option models work even without explicit flags. A missing console
  // session degrades to a warning and leaves the user options unchanged.
  if (commandModality === "text") {
    const userTrainOptions: Record<string, string> = {};
    if (typeof hp.modality === "string") userTrainOptions.modality = hp.modality;
    if (typeof hp.reasoning_mode === "string") userTrainOptions.reasoning_mode = hp.reasoning_mode;
    const resolved = await preflightTrainOptions(
      ctx,
      model,
      profile.serverTrainingType,
      userTrainOptions,
    );
    for (const [optionName, optionValue] of Object.entries(resolved.context)) {
      hp[optionName] = optionValue;
      if (userTrainOptions[optionName] === undefined) trainOptionDefaultNames.add(optionName);
    }
  }

  // Dynamic train options (modality / reasoning_mode) double as the schema
  // query context: models with dynamic options return an empty schema unless
  // hyper_parameters carries the selected options.
  const trainOptions: Record<string, string> = {};
  if (typeof hp.modality === "string") trainOptions.modality = hp.modality;
  if (typeof hp.reasoning_mode === "string") trainOptions.reasoning_mode = hp.reasoning_mode;

  // qwen-audio-tts-flash is invite-only: the fine-tunes-params call returns no
  // usable hyper-parameter schema for it, so --lm-epoch was validated locally
  // (flag validate hook) and the server judges the rest of the body.
  let parameterSchema: FineTuneParamHyperParam[] = [];
  if (!isQwenTts) {
    const parameterResponse = await getFineTuneParams(ctx.client, {
      inputModel: model,
      trainingType: profile.serverTrainingType,
      paramType: "hyper",
      trainOptions,
      workspaceId: commandModality === "text" ? undefined : settings.explicitWorkspaceId,
    });
    parameterSchema = parameterResponse.output?.hyper_params ?? [];
    if (parameterSchema.length === 0) {
      throw new BailianError(
        ctx.localize({
          "en-US": `No authoritative training parameter schema was returned for model "${model}" and training type "${trainingType}".`,
          "zh-CN": `模型“${model}”和训练类型“${trainingType}”未返回权威训练参数配置。`,
        }),
        ExitCode.GENERAL,
        ctx.localize({
          "en-US":
            "The dataset was not uploaded and the training job was not submitted. If this model has dynamic train options, pass --modality / --reasoning-mode (query valid values with the finetune params command first).",
          "zh-CN":
            "数据集未上传，训练任务未提交。若该模型配置了动态训练选项，请传入 --modality / --reasoning-mode（合法值可先用 finetune params 命令查询）。",
        }),
      );
    }

    const overrideIssues = validateFineTuneHyperParameterOverrides(
      parameterSchema,
      explicitHyperParameterOverrides(commandModality, flags),
      { integerBatchSizePowerOfTwo: commandModality === "text" },
    );
    if (overrideIssues.length > 0) {
      throw new BailianError(
        ctx.localize({
          "en-US": "One or more training hyper-parameter overrides are invalid.",
          "zh-CN": "一个或多个训练超参数覆盖值无效。",
        }),
        ExitCode.USAGE,
        overrideIssues.map((issue) => formatHyperParameterIssue(ctx, issue)).join("\n"),
      );
    }
  }

  // Runs after override validation so an invalid explicit value still fails
  // first, and before the dry-run snapshot so the preview shows what is sent.
  if (commandModality === "text") {
    schemaParameterSources = applySchemaDefaultHyperParameters(hp, parameterSchema);
  }

  if (
    !settings.dryRun &&
    training.recordCount !== undefined &&
    !profile.shouldSkipGate("batch_size", modality)
  ) {
    const effectiveBatchSize =
      typeof hp.batch_size === "number"
        ? hp.batch_size
        : getFineTuneHyperParameterDefaultNumber(parameterSchema, "batch_size");
    if (effectiveBatchSize !== undefined) {
      const gate = preflightBatchSizeGate({
        recordCount: training.recordCount,
        batchSize: effectiveBatchSize,
      });
      if (!gate.ok && gate.issue) {
        throw new BailianError(gate.issue.message, ExitCode.GENERAL, gate.hint);
      }
    }
  }

  // Decision-specific pre-flight: the sample-count rule (train/val each ≥
  // batch_size with a separate validation set, otherwise train ≥ batch_size ×
  // 10) replaces the generic gate above, and the training/validation question
  // definitions must match. Both only run on local data outside dry-run; bare
  // file-id counts are unknown and fall through to the platform.
  if (commandModality === "decision" && !settings.dryRun) {
    if (training.recordCount !== undefined || validation?.recordCount !== undefined) {
      const effectiveBatchSize =
        typeof hp.batch_size === "number"
          ? hp.batch_size
          : getFineTuneHyperParameterDefaultNumber(parameterSchema, "batch_size");
      if (effectiveBatchSize !== undefined) {
        const gate = preflightDecisionSampleGate({
          hasValidation: Boolean(flags.validations),
          trainingRecordCount: training.recordCount,
          validationRecordCount: validation?.recordCount,
          batchSize: effectiveBatchSize,
        });
        if (!gate.ok && gate.issue) {
          throw new BailianError(gate.issue.message, ExitCode.GENERAL, gate.hint);
        }
      }
    }
    const trainingPath = training.localPaths[0];
    const validationPath = validation?.localPaths[0];
    if (trainingPath && validationPath) {
      const trainingSignature = await readDecisionQuestionSignature(trainingPath);
      const validationSignature = await readDecisionQuestionSignature(validationPath);
      if (trainingSignature && validationSignature) {
        const driftedIds = compareDecisionQuestionTables(trainingSignature, validationSignature);
        if (driftedIds.length > 0) {
          ctx.output.warning({
            code: "DECISION_QUESTION_DEFINITION_MISMATCH",
            message: {
              "en-US": `Training and validation question definitions differ (IDs: ${driftedIds.join(", ")}). Keep question ID, type, instructions and criteria identical across training, evaluation and online requests; changing them requires regenerating data and retraining.`,
              "zh-CN": `训练集与验证集的问题定义不一致（ID：${driftedIds.join(", ")}）。训练、评估与线上请求的问题 ID、类型、instructions、criteria 必须保持一致；修改定义须重新准备数据并重训。`,
            },
            details: { questions: driftedIds },
          });
        }
      }
    }
  }

  // Pre-flight capability check: confirm the model actually supports the
  // requested training type BEFORE any upload, so a wrong --model /
  // --training-type combo doesn't burn storage on datasets that will never
  // be trained against. listFoundationModels is a public API (no console
  // login required); on lookup failure (network / 401 / etc.) we fall back
  // to letting the server decide rather than blocking the submit.
  if (!settings.dryRun && !profile.shouldSkipCapabilityCheck(modality)) {
    let capability: Awaited<ReturnType<typeof findModelCapability>> | undefined;
    try {
      capability = await findModelCapability(
        (api, data) => ctx.client.consoleAnonymous(api, data, { followModelRegion: true }),
        model,
      );
    } catch (error) {
      ctx.output.warning({
        code: "TRAINING_CAPABILITY_LOOKUP_FAILED",
        message: {
          "en-US": "Model capability lookup failed; proceeding without local pre-flight.",
          "zh-CN": "模型能力查询失败；将跳过本地预检继续提交。",
        },
        details: { reason: error instanceof Error ? error.message : undefined },
      });
    }
    if (capability && !listSupportedTrainingTypes(capability).includes(trainingType)) {
      const supported = listSupportedTrainingTypes(capability);
      throw new BailianError(
        `Model "${model}" does not support training type "${trainingType}".`,
        ExitCode.USAGE,
        supported.length
          ? `This model supports: ${supported.join(", ")}.`
          : "This model reports no supported training types.",
      );
    }
  }

  // Upload local paths now that pre-flight (validation, batch-size gate,
  // capability check) has cleared them. This swaps the placeholder path
  // entries in `training.fileIds` / `validation?.fileIds` for real file-ids.
  if (!settings.dryRun) {
    await uploadResolvedLocal(ctx, training, "fine-tune", "datasets");
    if (validation) {
      await uploadResolvedLocal(ctx, validation, "fine-tune", "validations");
    }
  }

  // Cost notice for the qwen-audio-tts family before the job is submitted: the
  // validation aggregate gives the header-based duration estimate. Advisory
  // only — the final bill prevails.
  if (!settings.dryRun && isQwenTts && training.audioSeconds !== undefined) {
    const lmEpoch = typeof flags.lmEpoch === "number" ? flags.lmEpoch : DEFAULT_LM_EPOCH;
    const tokens = estimateTtsTrainingTokens(lmEpoch, training.audioSeconds);
    const costYuan = estimateTtsTrainingCostYuan(tokens);
    ctx.output.info({
      "en-US": `Estimated qwen-audio-tts training cost: ${tokens} tokens ≈ ${costYuan.toFixed(2)} CNY (lm_epoch=${lmEpoch}, ${Math.round(training.audioSeconds)}s of audio); the final bill prevails.`,
      "zh-CN": `qwen-audio-tts 训练费用估算：${tokens} Token ≈ ${costYuan.toFixed(2)} 元（lm_epoch=${lmEpoch}，音频总时长约 ${Math.round(training.audioSeconds)} 秒）；最终以账单为准。`,
    });
  }

  // A mount cannot travel in the flat file-id fields, so a request with one
  // uses the dataset entries for both fields. Every other request keeps the
  // flat form it has always sent.
  const ossRegion =
    (flags.ossRegion as string | undefined) ??
    (isQwenTts ? TTS_OSS_MOUNT_REGION : DEFAULT_OSS_MOUNT_REGION);
  const mountsOss = training.ossMounts.length > 0 || (validation?.ossMounts.length ?? 0) > 0;
  const body: CreateFineTuneRequest = {
    model,
    ...(mountsOss
      ? { training_datasets: datasetEntries(training, ossRegion) }
      : { training_file_ids: trainingFileIds }),
    // Profile maps the CLI training type to the server value at the boundary.
    training_type: profile.serverTrainingType,
    hyper_parameters: hp,
  };
  if (mountsOss) {
    if (validation) {
      if (isQwenTts) {
        // qwen-audio-tts: the evaluation set travels in evaluation_datasets —
        // validation_datasets is not part of its documented request shape.
        body.evaluation_datasets = datasetEntries(validation, ossRegion);
      } else {
        body.validation_datasets = datasetEntries(validation, ossRegion);
      }
    }
  } else if (validationFileIds && validationFileIds.length > 0) {
    body.validation_file_ids = validationFileIds;
  }
  if (typeof flags.jobName === "string") body.job_name = flags.jobName;
  if (typeof flags.priority === "string") body.priority = flags.priority;
  if (modelName) body.model_name = modelName;
  if (suffix) body.finetuned_output_suffix = suffix;

  if (settings.dryRun) {
    const explicitNames = new Set(
      Object.keys(explicitHyperParameterOverrides(commandModality, flags)),
    );
    if (commandModality === "text") {
      if (flags.dataAugmentation !== undefined || flags.augmentationTypes !== undefined)
        explicitNames.add("data_augmentation");
      if (flags.augmentationTypes !== undefined) explicitNames.add("augmentation_types");
      if (flags.augmentationRatio !== undefined) explicitNames.add("augmentation_ratio");
    }
    const parameterSources = Object.fromEntries(
      Object.keys(hp).map((parameterName) => [
        parameterName,
        explicitNames.has(parameterName)
          ? "user"
          : (schemaParameterSources[parameterName] ??
            (trainOptionDefaultNames.has(parameterName)
              ? "train_option_default"
              : "profile_default")),
      ]),
    );
    const pending = [
      ...training.localPaths.map((path) => ({ field: "datasets", path })),
      ...(validation?.localPaths ?? []).map((path) => ({ field: "validations", path })),
    ];
    const preview: Record<string, unknown> = {
      action: "finetune.create",
      body,
      parameter_sources: parameterSources,
    };
    if (pending.length > 0) preview.pending_uploads = pending;
    if (isQwenTts) preview.estimate = await buildTtsEstimate(flags, training);
    ctx.output.result(
      preview,
      ctx.settings.output === "text" ? { text: JSON.stringify(preview, null, 2) } : undefined,
    );
    return;
  }

  const response = await createFineTune(ctx.client, body);

  ctx.output.result(
    response,
    ctx.settings.output === "text" ? { text: JSON.stringify(response, null, 2) } : undefined,
  );
}

/** `bl finetune text create` — fine-tune a text model. Datasets are `.jsonl`. */
export const finetuneTextCreate = defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Create a text model fine-tune job (sft | sft-lora | dpo | dpo-lora | cpt)",
    "zh-CN": "创建文本模型微调任务（sft | sft-lora | dpo | dpo-lora | cpt）",
  },
  auth: "apiKey",
  optionalConsole: true,
  usageArgs: TEXT_USAGE,
  flags: TEXT_FLAGS,
  exampleArgs: [
    "--base-model qwen3-8b --datasets file-xxx",
    "--base-model qwen3-8b --datasets ./train.jsonl",
    "--base-model qwen3-8b --datasets ./train.jsonl --validations ./eval.jsonl",
    "--base-model qwen3-8b --datasets file-aaa,./extra.jsonl",
    "--base-model qwen3-8b --datasets ./train.jsonl --training-type sft",
    "--base-model qwen3-8b --datasets ./jev-train.jsonl --job-name jev-train-v1 --priority L0 --lora-rank 8 --lora-alpha 16 --lora-dropout 0.1 --lr-scheduler-type linear --eval-steps 50 --save-strategy epoch --save-total-limit 3 --split 0.9 --max-split-val-dataset-sample 1000 --data-augmentation false --dry-run",
    "--base-model qwen3-8b --datasets ./train.jsonl --training-type sft-lora --augmentation-types mix_V2 --augmentation-ratio 0.5",
    '--base-model qwen3-8b --datasets file-xxx --learning-rate "1.6e-5" --n-epochs 4',
    "--base-model qwen3.6-plus-base-2026-04-02 --datasets file-xxx --training-type cpt --modality vision --reasoning-mode instruct",
    "--base-model qwen3-8b --datasets file-xxx --output json",
    "--base-model qwen3-8b --datasets oss://my-bucket/datasets/train/data.jsonl --oss-region cn-beijing",
    "--base-model qwen3-8b --datasets file-xxx --dry-run",
  ],
  notes: TEXT_NOTES,
  validate: (flags) => validateOssMountEntries(flags) ?? validateMixedTrainingFlags(flags),
  run: (ctx) => runCreate("text", ctx),
});

/** `bl finetune audio create` — fine-tune an audio TTS model (CosyVoice / qwen-audio-tts). */
export const finetuneAudioCreate = defineCommand({
  defaultOutput: "json",
  description: {
    "en-US":
      "Create an audio TTS fine-tune job (CosyVoice sft-lora; qwen-audio-tts-flash sft full-parameter)",
    "zh-CN": "创建音频 TTS 微调任务（CosyVoice sft-lora；qwen-audio-tts-flash sft 全参）",
  },
  auth: "apiKey",
  usageArgs: AUDIO_USAGE,
  flags: AUDIO_FLAGS,
  exampleArgs: [
    "--base-model cosyvoice-v3-flash --datasets ./audio.zip",
    "--base-model cosyvoice-v3-flash --datasets file-xxx",
    "--base-model cosyvoice-v3-flash --datasets ./audio.zip --model-name my-tts",
    "--base-model qwen-audio-3.0-tts-flash --datasets ./train.zip --lm-epoch 5 --dry-run",
    "--base-model qwen-audio-3.0-tts-flash --datasets oss://my-bucket/tts/train/data.jsonl --validations oss://my-bucket/tts/eval/data.jsonl",
    "--base-model cosyvoice-v3-flash --datasets file-xxx --output json",
    "--base-model cosyvoice-v3-flash --datasets ./audio.zip --dry-run",
  ],
  notes: AUDIO_NOTES,
  validate: validateAudioFlags,
  run: (ctx) => runCreate("audio", ctx),
});

/** `bl finetune image create` — fine-tune an image generation model. Datasets are `.zip`. */
export const finetuneImageCreate = defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Create an image generation model fine-tune job (sft-lora)",
    "zh-CN": "创建图片生成模型微调任务（sft-lora）",
  },
  auth: "apiKey",
  usageArgs: IMAGE_USAGE,
  flags: IMAGE_FLAGS,
  exampleArgs: [
    "--base-model wan2.7-image-pro --datasets ./images.zip",
    "--base-model wan2.7-image-pro --datasets file-xxx",
    "--base-model wan2.7-image-pro --datasets file-xxx --generation-type i2i",
    "--base-model wan2.7-image-pro --datasets ./images.zip --model-name my-wan",
    "--base-model wan2.7-image-pro --datasets file-xxx --output json",
    "--base-model wan2.7-image-pro --datasets ./images.zip --dry-run",
  ],
  notes: IMAGE_NOTES,
  run: (ctx) => runCreate("image", ctx),
});

const VIDEO_NOTES = [
  ...COMMON_NOTES,
  {
    "en-US":
      "In Singapore, video fine-tuning covers wan2.7-i2v (sft-lora); wan2.5 / wan2.2 i2v/kf2v models are cn-beijing-only. The capability pre-check follows the endpoint region.",
    "zh-CN":
      "新加坡地域的视频微调覆盖 wan2.7-i2v（sft-lora）；wan2.5 / wan2.2 的 i2v/kf2v 模型仅支持华北2（北京）。能力预检会跟随端点地域。",
  },
  {
    "en-US":
      "Video generation training (Wan i2v/kf2v) runs efficient_sft with model-specific defaults: wan2.7 (batch_size=1, max_pixels=102400), wan2.5/2.2 (batch_size=4, max_pixels per model). Override with --batch-size/--n-epochs.",
    "zh-CN":
      "视频生成训练（Wan i2v/kf2v）使用 efficient_sft 和模型专属默认值：wan2.7（batch_size=1、max_pixels=102400），wan2.5/2.2（batch_size=4，max_pixels 因模型而异）。可通过 --batch-size/--n-epochs 覆盖。",
  },
  {
    "en-US": "Datasets are .zip archives with data.jsonl + frame images + videos.",
    "zh-CN": "数据集为包含 data.jsonl、帧图片和视频的 .zip 归档。",
  },
  {
    "en-US": "Recommended: ≥10 training samples, 20-100 for stable results.",
    "zh-CN": "建议至少准备 10 个训练样本；20–100 个样本可获得更稳定的效果。",
  },
];

/** `bl finetune video create` — fine-tune a video generation model. Datasets are `.zip`. */
export const finetuneVideoCreate = defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Create a video generation model fine-tune job (Wan i2v/kf2v, efficient_sft)",
    "zh-CN": "创建视频生成模型微调任务（Wan i2v/kf2v，efficient_sft）",
  },
  auth: "apiKey",
  usageArgs: VIDEO_USAGE,
  flags: VIDEO_FLAGS,
  exampleArgs: [
    "--base-model wan2.7-i2v --datasets file-xxx",
    "--base-model wan2.7-i2v --datasets ./i2v-data.zip",
    "--base-model wan2.2-kf2v-flash --datasets file-xxx --n-epochs 100",
    "--base-model wan2.7-i2v --datasets file-xxx --dry-run",
  ],
  notes: VIDEO_NOTES,
  run: (ctx) => runCreate("video", ctx),
});

const DECISION_NOTES = [
  ...COMMON_NOTES,
  {
    "en-US":
      "Training data is JSONL: each record carries an input state and a question table. Every question needs a hard label (choice: an option name; noul: true/false; score: a 0-based level index) and may carry a target soft-label distribution covering all options, with probabilities in [0, 1] summing to 1.",
    "zh-CN":
      "训练数据为 JSONL：每条记录包含输入 state 与问题表 questions。每个问题必填硬标签 label（choice：选项名；noul：true/false；score：从 0 开始的档位下标），可选软标签 target 须覆盖全部选项、概率在 [0, 1] 之间且合计为 1。",
  },
  {
    "en-US":
      'Decision fine-tuning always runs efficient_sft (LoRA high-efficiency training); full-parameter training is not available. Only n_epochs / batch_size / learning_rate are overridable; omitted values are sent with the documented defaults (2 / 1 / "2e-5") because the API requires them in the request body.',
    "zh-CN":
      '决策模型微调固定使用 efficient_sft（LoRA 高效训练），不支持全参训练。仅 n_epochs / batch_size / learning_rate 可覆盖；未指定项按文档默认值（2 / 1 / "2e-5"）显式发送——API 要求请求体必须携带这些超参。',
  },
  {
    "en-US":
      "Sample-count rule: with a separate validation dataset, train and validation samples must each be at least batch_size; with training data only, samples must be at least batch_size × 10. Hundreds of samples are recommended.",
    "zh-CN":
      "样本数规则：单独上传验证集时，训练集与验证集样本数均不小于 batch_size；仅上传训练集时，样本数不少于 batch_size × 10。推荐准备上百条样本。",
  },
  {
    "en-US":
      "Keep question definitions (ID, type, instructions, criteria) identical across training, evaluation and online requests; changing them shifts the distribution and requires regenerating data and retraining. The CLI warns on cross-record and train/validation definition drift.",
    "zh-CN":
      "训练、评估与线上请求的问题定义（ID、类型、instructions、criteria）必须保持一致；修改定义会造成分布漂移，须重新准备数据并重训。CLI 会对跨记录及训练/验证集的定义漂移发出警告。",
  },
  {
    "en-US":
      "--suffix is limited to 8 characters. After training, deploy the output model and invoke it with the decision command (--model <finetuned_output>); training-only fields label/target are stripped automatically when reusing a training sample as a request file.",
    "zh-CN":
      "--suffix 最多 8 个字符。训练完成后部署产出模型，再用决策调用命令（--model <finetuned_output>）调用；复用训练样本作为请求文件时会自动剥离训练专用字段 label/target。",
  },
];

/** `bl finetune decision create` — fine-tune the decision model. Datasets are `.jsonl`. */
export const finetuneDecisionCreate = defineCommand({
  defaultOutput: "json",
  description: {
    "en-US":
      "Create a decision model fine-tune job (efficient_sft; choice/noul/score training data)",
    "zh-CN": "创建决策模型微调任务（efficient_sft 高效训练；choice/noul/score 训练数据）",
  },
  auth: "apiKey",
  usageArgs: DECISION_USAGE,
  flags: DECISION_FLAGS,
  exampleArgs: [
    "--base-model decision-model-preview-2026-09-24 --datasets ./tickets.train.jsonl --validations ./tickets.development.jsonl",
    "--base-model decision-model-preview-2026-09-24 --datasets file-xxx",
    '--base-model decision-model-preview-2026-09-24 --datasets ./tickets.train.jsonl --n-epochs 3 --batch-size 4 --learning-rate "2e-5" --suffix mytune',
    "--base-model decision-model-preview-2026-09-24 --datasets ./tickets.train.jsonl --dry-run",
  ],
  notes: DECISION_NOTES,
  validate: (flags) => {
    const suffix = flags.suffix as string | undefined;
    if (suffix !== undefined && suffix.length > 8) {
      return "--suffix must be at most 8 characters for the decision model. / 决策模型的 --suffix 最多 8 个字符。";
    }
    return undefined;
  },
  run: (ctx) => runCreate("decision", ctx),
});
