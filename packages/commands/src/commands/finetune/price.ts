import {
  defineCommand,
  fetchTrainingModelPrice,
  estimateSftDpoTokens,
  estimateCptTokens,
  BailianError,
  ExitCode,
  type FlagsDef,
} from "bailian-cli-core";

const PRICE_FLAGS = {
  baseModel: {
    type: "string",
    valueHint: "<model>",
    description: {
      "en-US": "Base model to fine-tune (e.g. qwen3-8b; not the output model name)",
      "zh-CN": "待微调的基座模型（例如 qwen3-8b；不是输出模型名称）",
    },
    required: true,
  },
  datasets: {
    type: "string",
    valueHint: "<ids>",
    description: {
      "en-US": "Training dataset file IDs, comma-separated (required)",
      "zh-CN": "训练数据集文件 ID，多个以逗号分隔（必填）",
    },
    required: true,
  },
  trainingType: {
    type: "string",
    valueHint: "<type>",
    description: {
      "en-US": "Training type: sft | dpo | cpt (default: sft)",
      "zh-CN": "训练类型：sft | dpo | cpt（默认：sft）",
    },
  },
  nEpochs: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Number of training epochs (default: 3)",
      "zh-CN": "训练轮数（默认：3）",
    },
  },
  batchSize: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Batch size used for estimation (default: 16); match the planned create request",
      "zh-CN": "估价使用的批大小（默认：16）；应与计划创建任务的参数一致",
    },
  },
  maxLength: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US":
        "Maximum sequence length used for estimation (default: 8192); match the planned create request",
      "zh-CN": "估价使用的最大序列长度（默认：8192）；应与计划创建任务的参数一致",
    },
  },
} satisfies FlagsDef;

const SUPPORTED_TRAINING_TYPES = ["sft", "dpo", "cpt"];

// Defaults are used only when the corresponding flag is omitted. Callers can
// align all three cost-driving values with `finetune <modality> create`.
const DEFAULT_BATCH_SIZE = 16;
const DEFAULT_MAX_LENGTH = 8192;
const DEFAULT_N_EPOCHS = 3;

export default defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Estimate the training cost for a fine-tune job (token billing)",
    "zh-CN": "估算微调任务的训练费用（按 Token 计费）",
  },
  auth: "console",
  usageArgs:
    "--base-model <model> --datasets <ids> [--training-type <type>] [--n-epochs <n>] [--batch-size <n>] [--max-length <n>]",
  flags: PRICE_FLAGS,
  exampleArgs: [
    "--base-model qwen3-8b --datasets file-ft-xxx",
    "--base-model qwen3-8b --datasets file-ft-xxx,file-ft-yyy --n-epochs 2 --batch-size 32 --max-length 4096",
    "--base-model qwen3-8b --datasets file-ft-xxx --training-type cpt --batch-size 16 --max-length 16384",
  ],
  notes: [
    {
      "en-US":
        "Estimate only — the server computes token usage from the datasets; final cost is subject to the bill.",
      "zh-CN": "该结果仅为估算值——服务端根据数据集计算 Token 用量，最终费用以账单为准。",
    },
    {
      "en-US":
        "Covers token billing for sft / dpo / cpt. Training-unit (MTU) billing is not supported by this command.",
      "zh-CN": "支持估算 sft / dpo / cpt 的 Token 计费；此命令不支持训练单元（MTU）计费估算。",
    },
    {
      "en-US":
        "Pass the same --n-epochs, --batch-size and --max-length as the planned create request. Other hyper-parameters use fixed estimation defaults; mixed-data coverage is determined by the server response.",
      "zh-CN":
        "请传入与计划创建任务相同的 --n-epochs、--batch-size 和 --max-length。其他超参使用固定估价默认值；混训用量是否已覆盖以服务端回执为准。",
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const model = flags.baseModel;
    const datasetIds = flags.datasets
      .split(",")
      .map((datasetId) => datasetId.trim())
      .filter(Boolean);
    const trainingType = (flags.trainingType ?? "sft").toLowerCase();
    const hyperParams = {
      nEpochs: flags.nEpochs ?? DEFAULT_N_EPOCHS,
      batchSize: flags.batchSize ?? DEFAULT_BATCH_SIZE,
      maxLength: flags.maxLength ?? DEFAULT_MAX_LENGTH,
    };
    const nEpochs = hyperParams.nEpochs;

    if (!SUPPORTED_TRAINING_TYPES.includes(trainingType)) {
      throw new BailianError(
        `Unsupported training type "${trainingType}". Supported: ${SUPPORTED_TRAINING_TYPES.join(", ")}.`,
        ExitCode.USAGE,
      );
    }
    if (datasetIds.length === 0) {
      throw new BailianError("--datasets must contain at least one file ID.", ExitCode.USAGE);
    }

    if (settings.dryRun) {
      const resultData1 = {
        action: "finetune.price",
        model,
        datasets: datasetIds,
        trainingType,
        nEpochs,
        batchSize: hyperParams.batchSize,
        maxLength: hyperParams.maxLength,
      };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }

    // Unit price (yuan per 千Token).
    const priceInfo = await fetchTrainingModelPrice(ctx.client, model);
    const unitPrice = Number(priceInfo.price);
    if (!Number.isFinite(unitPrice)) {
      throw new BailianError(
        `No training price found for model "${model}".`,
        ExitCode.GENERAL,
        undefined,
        { rawResponse: JSON.stringify(priceInfo) },
      );
    }

    // Per-epoch token estimate (min/max range).
    const estimate =
      trainingType === "cpt"
        ? await estimateCptTokens(ctx.client, model, datasetIds.join(","), hyperParams)
        : await estimateSftDpoTokens(ctx.client, datasetIds, hyperParams);

    const minPerEpoch = estimate.estimatedDatasetConsumedTokensMinPerEpoch ?? 0;
    const maxPerEpoch = estimate.estimatedDatasetConsumedTokensMaxPerEpoch ?? 0;
    const mixedMinPerEpoch = estimate.estimatedMixedConsumedTokensMinPerEpoch ?? 0;
    const mixedMaxPerEpoch = estimate.estimatedMixedConsumedTokensMaxPerEpoch ?? 0;

    const minTokens = (minPerEpoch + mixedMinPerEpoch) * nEpochs;
    const maxTokens = (maxPerEpoch + mixedMaxPerEpoch) * nEpochs;
    // price is yuan per 1000 tokens.
    const minFee = (minTokens / 1000) * unitPrice;
    const maxFee = (maxTokens / 1000) * unitPrice;

    const resultData2 = {
      model,
      training_type: trainingType,
      n_epochs: nEpochs,
      hyper_parameters: {
        n_epochs: hyperParams.nEpochs,
        batch_size: hyperParams.batchSize,
        max_length: hyperParams.maxLength,
      },
      unit_price: unitPrice,
      price_unit: priceInfo.priceUnit ?? "千Token",
      estimated_tokens: { min: minTokens, max: maxTokens },
      estimated_fee_yuan: {
        min: Number(minFee.toFixed(4)),
        max: Number(maxFee.toFixed(4)),
      },
      disclaimer: "Server-side estimate; final cost is subject to the bill.",
    };
    ctx.output.result(
      resultData2,
      ctx.settings.output === "text" ? { text: JSON.stringify(resultData2, null, 2) } : undefined,
    );
  },
});
