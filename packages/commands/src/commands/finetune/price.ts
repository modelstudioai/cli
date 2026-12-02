import {
  defineCommand,
  fetchTrainingModelPrice,
  estimateSftDpoTokens,
  estimateCptTokens,
  fetchTrainUnitSpecs,
  fetchTrainUnitPrice,
  epochsFactorForModel,
  ESTIMATE_STATUS,
  BailianError,
  ExitCode,
  TRAINING_TYPES_CLI,
  TRAINING_TYPE_MAP,
  type ConsoleCall,
  type FlagsDef,
  type TokenEstimate,
  type TrainingEstimateHyperParams,
} from "bailian-cli-core";

import { resolveTrainingTypeCli } from "./train-options-shared.ts";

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
      "en-US":
        "Training dataset file IDs, comma-separated. Required for token billing; not used for MTU billing (--mtu-spec-code)",
      "zh-CN":
        "训练数据集文件 ID，多个以逗号分隔。按 Token 计费时必填；按训练单元（MTU）计费（--mtu-spec-code）时不需要",
    },
  },
  trainingType: {
    type: "string",
    valueHint: "<type>",
    description: {
      "en-US": `Training type: ${TRAINING_TYPES_CLI.join(" | ")} (default: sft)`,
      "zh-CN": `训练类型：${TRAINING_TYPES_CLI.join(" | ")}（默认：sft）`,
    },
  },
  nEpochs: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US":
        "Number of training epochs (default: 3). Image models (wan2.7-image*) are epoch-independent and ignore this",
      "zh-CN": "训练轮数（默认：3）。图片模型（wan2.7-image*）与轮数无关，会忽略该值",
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
  maxPixels: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Vision models only: resolved pixels per training step (max_pixels)",
      "zh-CN": "仅视觉模型：每训练步的分辨率像素数（max_pixels）",
    },
  },
  maxSteps: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Vision models only: maximum training steps (max_steps)",
      "zh-CN": "仅视觉模型：最大训练步数（max_steps）",
    },
  },
  maxTokenLength: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Vision models only: generated clip token length (max_token_length)",
      "zh-CN": "仅视觉模型：生成视频分片的 token 长度（max_token_length）",
    },
  },
  mixedStrategy: {
    type: "string",
    valueHint: "<code:ratio,...>",
    description: {
      "en-US":
        'Mixed training strategy: preset dataset code and mix ratio pairs, e.g. "mix_v2:2,mix_v3:1". Codes come from bl finetune preset-datasets',
      "zh-CN":
        '混训策略：预置数据集编码与混入倍数对，例如 "mix_v2:2,mix_v3:1"。编码来自 bl finetune preset-datasets',
    },
  },
  mtuSpecCode: {
    type: "string",
    valueHint: "<spec>",
    description: {
      "en-US":
        "Train-unit spec code (e.g. MTU1). When set, quotes postpaid MTU billing instead of token billing; --datasets is then not used",
      "zh-CN":
        "训练单元规格编码（如 MTU1）。设置后改为按训练单元后付费（MTU）询价，不再按 Token 计费，也无需 --datasets",
    },
  },
  unitCount: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Number of training units for MTU billing (default: 1)",
      "zh-CN": "训练单元个数（MTU 计费，默认：1）",
    },
  },
  durationHours: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US":
        "Training duration in hours for MTU billing (default: 1); the price is per unit per hour",
      "zh-CN": "训练时长，小时（MTU 计费，默认：1）；单价为每单元每小时",
    },
  },
} satisfies FlagsDef;

// Defaults are used only when the corresponding flag is omitted. Callers can
// align all cost-driving values with `finetune <modality> create`.
const DEFAULT_BATCH_SIZE = 16;
const DEFAULT_MAX_LENGTH = 8192;
const DEFAULT_N_EPOCHS = 3;
const DEFAULT_UNIT_COUNT = 1;
const DEFAULT_DURATION_HOURS = 1;

// The console polls the estimation API up to 10 times with a 5s interval while
// the server reports `estimateStatus: "Estimating"`.
const POLL_INTERVAL_MS = 5000;
const MAX_POLLS = 10;

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** Parse `--mixed-strategy "code:ratio,code:ratio"` into a code→ratio map. */
function parseMixedStrategy(raw: string): Record<string, number> {
  const strategy: Record<string, number> = {};
  for (const pair of raw.split(",")) {
    const trimmedPair = pair.trim();
    if (!trimmedPair) continue;
    const [code, ratioText] = trimmedPair.split(":");
    const ratio = Number(ratioText);
    if (!code?.trim() || !Number.isFinite(ratio) || ratio < 0) {
      throw new BailianError(
        `Invalid --mixed-strategy pair "${trimmedPair}". Expected "code:ratio" with a non-negative numeric ratio.`,
        ExitCode.USAGE,
      );
    }
    strategy[code.trim()] = ratio;
  }
  return strategy;
}

export default defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Estimate the training cost for a fine-tune job (token or MTU billing)",
    "zh-CN": "估算微调任务的训练费用（按 Token 或训练单元计费）",
  },
  auth: "console",
  usageArgs:
    "(--base-model <model> --datasets <ids> [--training-type <type>] [--n-epochs <n>] [--batch-size <n>] [--max-length <n>] [--max-pixels <n>] [--max-steps <n>] [--max-token-length <n>] [--mixed-strategy <code:ratio,...>]) | (--base-model <model> --mtu-spec-code <spec> [--unit-count <n>] [--duration-hours <n>])",
  flags: PRICE_FLAGS,
  exampleArgs: [
    "--base-model qwen3-8b --datasets file-ft-xxx",
    "--base-model qwen3-8b --datasets file-ft-xxx,file-ft-yyy --n-epochs 2 --batch-size 32 --max-length 4096",
    "--base-model qwen3-8b --datasets file-ft-xxx --training-type cpt --batch-size 16 --max-length 16384",
    "--base-model qwen3-8b --datasets file-ft-xxx --training-type sft-lora --mixed-strategy mix_v2:2",
    "--base-model qwen3-14b --mtu-spec-code MTU1 --unit-count 1 --duration-hours 24",
  ],
  notes: [
    {
      "en-US":
        "Estimate only — the server computes token usage from the datasets; final cost is subject to the bill.",
      "zh-CN": "该结果仅为估算值——服务端根据数据集计算 Token 用量，最终费用以账单为准。",
    },
    {
      "en-US":
        "Token billing covers sft / sft-lora / dpo / dpo-lora / cpt. Postpaid training-unit (MTU) billing is quoted via --mtu-spec-code (price per unit per hour).",
      "zh-CN":
        "按 Token 计费支持 sft / sft-lora / dpo / dpo-lora / cpt；训练单元后付费（MTU）通过 --mtu-spec-code 询价（单价为每单元每小时）。",
    },
    {
      "en-US":
        "Pass the same --n-epochs, --batch-size, --max-length and (vision models) --max-pixels / --max-steps / --max-token-length as the planned create request. Other hyper-parameters use fixed estimation defaults. When the server reports the estimate as unsupported, cost fields are omitted and the actual bill prevails.",
      "zh-CN":
        "请传入与计划创建任务相同的 --n-epochs、--batch-size、--max-length 及视觉模型的 --max-pixels / --max-steps / --max-token-length。其他超参使用固定估价默认值。若服务端反馈该配置无法预估，费用字段会省略，以实际账单为准。",
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const model = flags.baseModel;
    const trainingType = resolveTrainingTypeCli(flags.trainingType, "sft");
    const mtuSpecCode = flags.mtuSpecCode?.trim();
    // Direct comparison keeps TS aliased-condition narrowing: inside the MTU
    // branch `mtuSpecCode` is a non-empty string.
    const isMtuBranch = mtuSpecCode !== undefined && mtuSpecCode !== "";

    const hyperParams: TrainingEstimateHyperParams = {
      nEpochs: flags.nEpochs ?? DEFAULT_N_EPOCHS,
      batchSize: flags.batchSize ?? DEFAULT_BATCH_SIZE,
      maxLength: flags.maxLength ?? DEFAULT_MAX_LENGTH,
      ...(flags.maxPixels !== undefined ? { maxPixels: flags.maxPixels } : {}),
      ...(flags.maxSteps !== undefined ? { maxSteps: flags.maxSteps } : {}),
      ...(flags.maxTokenLength !== undefined ? { maxTokenLength: flags.maxTokenLength } : {}),
    };
    const mixedStrategy = flags.mixedStrategy
      ? parseMixedStrategy(String(flags.mixedStrategy).trim())
      : undefined;

    // ---- Flag validation ---------------------------------------------------
    if (!isMtuBranch && !flags.datasets?.trim()) {
      throw new BailianError("--datasets is required for token billing.", ExitCode.USAGE);
    }
    if (isMtuBranch && flags.datasets?.trim()) {
      throw new BailianError(
        "--datasets and --mtu-spec-code are two different billing modes; pass only one.",
        ExitCode.USAGE,
      );
    }
    if (
      isMtuBranch &&
      (flags.mixedStrategy ||
        flags.maxPixels !== undefined ||
        flags.maxSteps !== undefined ||
        flags.maxTokenLength !== undefined)
    ) {
      throw new BailianError(
        "--mtu-spec-code quotes by training units; token-only options (--mixed-strategy, --max-pixels, --max-steps, --max-token-length) do not apply.",
        ExitCode.USAGE,
      );
    }
    const unitCount = flags.unitCount ?? DEFAULT_UNIT_COUNT;
    const durationHours = flags.durationHours ?? DEFAULT_DURATION_HOURS;
    if (isMtuBranch && (!Number.isFinite(unitCount) || unitCount < 1)) {
      throw new BailianError("--unit-count must be at least 1.", ExitCode.USAGE);
    }
    if (isMtuBranch && (!Number.isFinite(durationHours) || durationHours < 1)) {
      throw new BailianError("--duration-hours must be at least 1.", ExitCode.USAGE);
    }

    const datasetIds = (flags.datasets ?? "")
      .split(",")
      .map((datasetId) => datasetId.trim())
      .filter(Boolean);

    if (settings.dryRun) {
      const dryRunData = isMtuBranch
        ? {
            action: "finetune.price",
            model,
            billing_mode: "mtu_postpaid",
            spec_code: mtuSpecCode,
            unit_count: unitCount,
            duration_hours: durationHours,
          }
        : {
            action: "finetune.price",
            model,
            billing_mode: "token",
            datasets: datasetIds,
            trainingType,
            hyperParams,
            mixedStrategy,
          };
      ctx.output.result(
        dryRunData,
        ctx.settings.output === "text" ? { text: JSON.stringify(dryRunData, null, 2) } : undefined,
      );
      return;
    }

    const consoleCall: ConsoleCall = ctx.client.console.bind(ctx.client);

    // ---- MTU branch: quote the postpaid training-unit price ----------------
    if (isMtuBranch) {
      const specs = await fetchTrainUnitSpecs(consoleCall, { chargeType: "mtu_postpaid" });
      const matchedSpec = specs.find(
        (spec) => spec.specCode?.toUpperCase() === mtuSpecCode?.toUpperCase(),
      );
      if (!matchedSpec) {
        const available = specs
          .map((spec) => spec.specCode)
          .filter(Boolean)
          .join(", ");
        throw new BailianError(
          `Unknown training-unit spec code "${mtuSpecCode}" for model "${model}". Available: ${available || "none"}.`,
          ExitCode.USAGE,
        );
      }
      const quote = await fetchTrainUnitPrice(consoleCall, {
        specCode: matchedSpec.specCode ?? mtuSpecCode,
        count: unitCount,
        region: settings.consoleRegion,
        site: settings.consoleSite,
      });
      if (!Number.isFinite(quote.unitPricePerHour) || quote.unitPricePerHour <= 0) {
        throw new BailianError(
          `No postpaid training-unit price returned for spec "${quote.specCode}" of model "${model}".`,
          ExitCode.GENERAL,
          undefined,
          { rawResponse: JSON.stringify(quote) },
        );
      }
      const totalFee = quote.unitPricePerHour * unitCount * durationHours;
      const mtuResult = {
        model,
        billing_mode: "mtu_postpaid",
        spec_code: quote.specCode,
        unit_count: unitCount,
        duration_hours: durationHours,
        commodity_code: quote.commodityCode,
        unit_price_yuan_per_hour: quote.unitPricePerHour,
        estimated_fee_yuan: {
          min: Number(totalFee.toFixed(4)),
          max: Number(totalFee.toFixed(4)),
        },
        disclaimer:
          "Postpaid training-unit quote (unit × hours); the actual bill accrues by real usage.",
      };
      ctx.output.result(
        mtuResult,
        ctx.settings.output === "text" ? { text: JSON.stringify(mtuResult, null, 2) } : undefined,
      );
      return;
    }

    // ---- Token branch: unit price + per-epoch token estimate ---------------
    const priceInfo = await fetchTrainingModelPrice(consoleCall, model);
    const unitPrice = Number(priceInfo.price);
    if (!Number.isFinite(unitPrice)) {
      throw new BailianError(
        `No token training price found for model "${model}".`,
        ExitCode.GENERAL,
        undefined,
        { rawResponse: JSON.stringify(priceInfo) },
      );
    }

    const requestEstimate = (): Promise<TokenEstimate> =>
      trainingType === "cpt"
        ? estimateCptTokens(consoleCall, model, datasetIds.join(","), hyperParams)
        : estimateSftDpoTokens(consoleCall, {
            datasetIds,
            baseModel: model,
            trainingType: TRAINING_TYPE_MAP[trainingType].server,
            hyperParams,
            mixedStrategy,
          });

    // The server may answer "Estimating" first; poll like the console does.
    let estimate = await requestEstimate();
    for (
      let attempt = 0;
      attempt < MAX_POLLS && estimate.estimateStatus === ESTIMATE_STATUS.ESTIMATING;
      attempt++
    ) {
      ctx.output.progress({
        "en-US": `Token estimate still computing (${attempt + 1}/${MAX_POLLS})...`,
        "zh-CN": `Token 用量仍在预估中（${attempt + 1}/${MAX_POLLS}）…`,
      });
      await sleep(POLL_INTERVAL_MS);
      estimate = await requestEstimate();
    }

    const estimateStatus = estimate.estimateStatus ?? ESTIMATE_STATUS.CALCULATED;
    const epochsFactor = epochsFactorForModel(model, hyperParams.nEpochs);

    const hyperParametersResult: Record<string, unknown> = {
      n_epochs: hyperParams.nEpochs,
      batch_size: hyperParams.batchSize,
      max_length: hyperParams.maxLength,
    };
    if (hyperParams.maxPixels !== undefined)
      hyperParametersResult.max_pixels = hyperParams.maxPixels;
    if (hyperParams.maxSteps !== undefined) hyperParametersResult.max_steps = hyperParams.maxSteps;
    if (hyperParams.maxTokenLength !== undefined) {
      hyperParametersResult.max_token_length = hyperParams.maxTokenLength;
    }

    // "Unsupport" → the server cannot price this config; omit fee numbers.
    if (estimateStatus === ESTIMATE_STATUS.UNSUPPORT) {
      const unsupportedResult = {
        model,
        billing_mode: "token",
        training_type: trainingType,
        n_epochs: hyperParams.nEpochs,
        epochs_factor: epochsFactor,
        hyper_parameters: hyperParametersResult,
        estimate_status: estimateStatus,
        unit_price: unitPrice,
        price_unit: priceInfo.priceUnit ?? "元/千Token",
        estimated_tokens: null,
        estimated_fee_yuan: null,
        disclaimer: "The server cannot estimate this training config; the actual bill prevails.",
      };
      ctx.output.result(
        unsupportedResult,
        ctx.settings.output === "text"
          ? { text: JSON.stringify(unsupportedResult, null, 2) }
          : undefined,
      );
      return;
    }

    const minPerEpoch = estimate.estimatedDatasetConsumedTokensMinPerEpoch ?? 0;
    const maxPerEpoch = estimate.estimatedDatasetConsumedTokensMaxPerEpoch ?? 0;
    const mixedMinPerEpoch = estimate.estimatedMixedConsumedTokensMinPerEpoch ?? 0;
    const mixedMaxPerEpoch = estimate.estimatedMixedConsumedTokensMaxPerEpoch ?? 0;

    const minTokens = (minPerEpoch + mixedMinPerEpoch) * epochsFactor;
    const maxTokens = (maxPerEpoch + mixedMaxPerEpoch) * epochsFactor;
    // price is yuan per 1000 tokens.
    const minFee = (minTokens / 1000) * unitPrice;
    const maxFee = (maxTokens / 1000) * unitPrice;

    const resultData = {
      model,
      billing_mode: "token",
      training_type: trainingType,
      n_epochs: hyperParams.nEpochs,
      epochs_factor: epochsFactor,
      hyper_parameters: hyperParametersResult,
      estimate_status: estimateStatus,
      unit_price: unitPrice,
      price_unit: priceInfo.priceUnit ?? "元/千Token",
      estimated_tokens: { min: minTokens, max: maxTokens },
      estimated_fee_yuan: {
        min: Number(minFee.toFixed(4)),
        max: Number(maxFee.toFixed(4)),
      },
      disclaimer:
        estimateStatus === ESTIMATE_STATUS.ROUGHLY
          ? "Coarse server-side estimate; final cost is subject to the bill."
          : "Server-side estimate; final cost is subject to the bill.",
    };
    ctx.output.result(
      resultData,
      ctx.settings.output === "text" ? { text: JSON.stringify(resultData, null, 2) } : undefined,
    );
  },
});
