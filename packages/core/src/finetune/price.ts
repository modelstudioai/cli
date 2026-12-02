/**
 * Training price estimation via the **console gateway**.
 *
 * These are console-domain APIs (`zeldaEasy.broadscope-platform.*`); commands
 * using them must declare `auth: "console"`. Two argument wrappers exist:
 * `getModelPrice` takes a top-level `query`, the token-estimation APIs take a
 * top-level `input`, and the training-unit (MTU) quote API takes a top-level
 * `cssOrderReq`.
 */
import type { ConsoleCall, ConsoleSite } from "../console/gateway.ts";
import { unwrapResponse } from "../console/models.ts";

// ---------------------------------------------------------------------------
// API names
// ---------------------------------------------------------------------------

export const TRAINING_MODEL_PRICE_API = "zeldaEasy.broadscope-platform.modelCenter.getModelPrice";
export const CALC_DATASETS_TOKENS_API =
  "zeldaEasy.broadscope-platform.modelInstance.calculateDatasetsTotalTokens";
export const ESTIMATE_FINETUNE_TOKENS_API =
  "zeldaEasy.broadscope-platform.modelInstance.estimateFinetuneTokens";
export const LIST_TRAIN_UNIT_SPECS_API =
  "zeldaHttp.dashscopeFinetune./zelda/api/v1/finetune/mtu/specs";
export const QUERY_ORDER_PRICE_API = "zeldaEasy.bailian-commerce.bill.queryOrderPrice";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface TrainingModelPrice {
  /**
   * Unit price. May be a text placeholder such as "价格未知" when the model
   * has no token price — callers must run `Number(...)` before use.
   */
  price?: string | number;
  priceUnit?: string;
  modelId?: string;
  estimateStatus?: string;
  [key: string]: unknown;
}

/** Token-estimate statuses reported by the estimation APIs. */
export const ESTIMATE_STATUS = {
  /** Coarse estimate produced without computing the datasets. */
  ROUGHLY: "Roughly",
  /** Estimate computed from the datasets. */
  CALCULATED: "Calculated",
  /** The server cannot estimate this training config; actual usage prevails. */
  UNSUPPORT: "Unsupport",
  /** The server is still computing; poll again later. */
  ESTIMATING: "Estimating",
} as const;

export type EstimateStatus = (typeof ESTIMATE_STATUS)[keyof typeof ESTIMATE_STATUS];

export interface TokenEstimate {
  estimateStatus?: string;
  estimatedDatasetConsumedTokensMinPerEpoch?: number;
  estimatedDatasetConsumedTokensMaxPerEpoch?: number;
  estimatedMixedConsumedTokensMinPerEpoch?: number;
  estimatedMixedConsumedTokensMaxPerEpoch?: number;
  [key: string]: unknown;
}

/**
 * Cost-driving hyper-parameters shared by the estimation entry points. The
 * three required fields exist for every training type; the vision fields only
 * apply to image models (e.g. wan2.7-image) and are omitted when absent.
 */
export interface TrainingEstimateHyperParams {
  nEpochs: number;
  batchSize: number;
  maxLength: number;
  /** Vision models: resolved pixels per training step. */
  maxPixels?: number;
  /** Vision models: maximum training steps. */
  maxSteps?: number;
  /** Vision models: generated clip token length. */
  maxTokenLength?: number;
}

/** Argument bundle for the SFT / DPO (and LoRA variants) token estimation. */
export interface SftDpoEstimateParams {
  datasetIds: string[];
  /** Base model id — the estimation API treats it as required for precise estimates. */
  baseModel: string;
  /** Server-side training_type (e.g. `efficient_sft`), resolved by the caller. */
  trainingType: string;
  hyperParams: TrainingEstimateHyperParams;
  /** Preset dataset code → mix ratio (e.g. `{ mix_v2: 2 }`); omitted when not mixing. */
  mixedStrategy?: Record<string, number>;
}

// ---------------------------------------------------------------------------
// Hyper-parameter serialization
// ---------------------------------------------------------------------------

/**
 * Serialize the legacy `hyperParams` JSON-string wrapper the estimation APIs
 * expect (`{ useDefault: false, userDefinedObj: {...} }`). Shared by the SFT /
 * DPO / CPT entry points so all three send the same shape.
 */
export function buildLegacyHyperParamsString(hyperParams: TrainingEstimateHyperParams): string {
  const userDefinedObj: Record<string, unknown> = {
    batch_size: hyperParams.batchSize,
    max_length: hyperParams.maxLength,
    n_epochs: hyperParams.nEpochs,
  };
  if (hyperParams.maxPixels !== undefined) userDefinedObj.max_pixels = hyperParams.maxPixels;
  if (hyperParams.maxSteps !== undefined) userDefinedObj.max_steps = hyperParams.maxSteps;
  if (hyperParams.maxTokenLength !== undefined) {
    userDefinedObj.max_token_length = hyperParams.maxTokenLength;
  }
  return JSON.stringify({ useDefault: false, userDefinedObj });
}

// ---------------------------------------------------------------------------
// API wrappers — training model unit price
// ---------------------------------------------------------------------------

/**
 * Training unit price for a model. `price` is denominated in `priceUnit`
 * (typically "元/千Token" — yuan per 1000 tokens). `estimateStatus` mirrors the
 * estimation endpoint and may report `Estimating`.
 */
export async function fetchTrainingModelPrice(
  call: ConsoleCall,
  modelId: string,
): Promise<TrainingModelPrice> {
  const raw = await call(TRAINING_MODEL_PRICE_API, {
    query: { type: 0, modelId },
  });
  return unwrapResponse(raw as Record<string, unknown>) as TrainingModelPrice;
}

// ---------------------------------------------------------------------------
// API wrappers — token estimation
// ---------------------------------------------------------------------------

/**
 * Estimate training tokens for SFT / DPO (and their LoRA variants).
 *
 * Mirrors the console creation form: sends `baseModel` + `trainingType`
 * (required for precise estimates), a legacy `hyperParams` JSON string, and
 * `qwenMixedStrategy` only when mixed datasets are configured. Returns a
 * per-epoch min/max range; the response may carry `estimateStatus: "Estimating"`
 * and need polling.
 */
export async function estimateSftDpoTokens(
  call: ConsoleCall,
  params: SftDpoEstimateParams,
): Promise<TokenEstimate> {
  const input: Record<string, unknown> = {
    trainDatasetIds: params.datasetIds,
    baseModel: params.baseModel,
    trainingType: params.trainingType,
    hyperParams: buildLegacyHyperParamsString(params.hyperParams),
  };
  if (params.mixedStrategy && Object.keys(params.mixedStrategy).length > 0) {
    input.qwenMixedStrategy = params.mixedStrategy;
  }
  const raw = await call(CALC_DATASETS_TOKENS_API, { input });
  return unwrapResponse(raw as Record<string, unknown>) as TokenEstimate;
}

/**
 * Estimate training tokens for CPT jobs.
 *
 * The console API requires `hyperParams` as a **JSON string** with a full
 * `userDefinedObj` payload (captured from the console frontend), plus several
 * top-level fields (`algorithmType`, `bizType`, `priority`, …). Only the
 * cost-driving values come from the caller so the estimate can match the
 * planned creation request; the remaining hyper-parameters are fixed defaults.
 */
export async function estimateCptTokens(
  call: ConsoleCall,
  model: string,
  datasetIdsCsv: string,
  hyperParams: TrainingEstimateHyperParams,
): Promise<TokenEstimate> {
  const userDefinedObj: Record<string, unknown> = {
    batch_size: hyperParams.batchSize,
    eval_steps: 50,
    learning_rate: "7e-6",
    lr_scheduler_type: "linear",
    max_length: hyperParams.maxLength,
    n_epochs: hyperParams.nEpochs,
    split: 0.9,
    save_total_limit: "3",
    resume_from_checkpoint: false,
    save_strategy: "epoch",
  };
  if (hyperParams.maxPixels !== undefined) userDefinedObj.max_pixels = hyperParams.maxPixels;
  if (hyperParams.maxSteps !== undefined) userDefinedObj.max_steps = hyperParams.maxSteps;
  if (hyperParams.maxTokenLength !== undefined) {
    userDefinedObj.max_token_length = hyperParams.maxTokenLength;
  }
  const serializedHyperParams = JSON.stringify({
    useDefault: false,
    userDefinedObj,
    useQwenMixedStrategy: false,
  });
  const raw = await call(ESTIMATE_FINETUNE_TOKENS_API, {
    input: {
      trainingType: "cpt",
      instanceName: `${model}_cli_estimate`,
      algorithmType: 100,
      bizType: 100,
      trainDatasetIds: datasetIdsCsv,
      hyperParams: serializedHyperParams,
      bailianTrainModel: model,
      validationDatasetIds: "",
      jobName: `${model}_cli_estimate`,
      priority: "L0",
    },
  });
  return unwrapResponse(raw as Record<string, unknown>) as TokenEstimate;
}

// ---------------------------------------------------------------------------
// Epoch factor — image models skip the epoch multiplier
// ---------------------------------------------------------------------------

/** Models whose datasets are epoch-independent: the epoch multiplier is 1. */
const SKIP_EPOCHS_MODELS = new Set(["wan2.7-image", "wan2.7-image-pro"]);

/**
 * Epoch multiplier for the total-token conversion. Matches the console
 * formula, where `wan2.7-image*` models treat per-epoch estimates as totals
 * (the dataset is single-pass image reconstruction, not multi-epoch training).
 */
export function epochsFactorForModel(modelId: string, nEpochs: number): number {
  return SKIP_EPOCHS_MODELS.has(modelId) ? 1 : nEpochs;
}

// ---------------------------------------------------------------------------
// Training-unit (MTU) postpaid pricing
// ---------------------------------------------------------------------------

export interface TrainUnitSpec {
  specCode?: string;
  model?: string;
  chargeType?: string;
  [key: string]: unknown;
}

/**
 * List available training-unit specs. The gateway may return a bare array or
 * a legacy `{ result: [...] }` envelope (the console's `listTrainUnitSpecs`
 * API predates the current envelope); both shapes are tolerated.
 */
export async function fetchTrainUnitSpecs(
  call: ConsoleCall,
  params: { model?: string; chargeType?: string } = {},
): Promise<TrainUnitSpec[]> {
  const input: Record<string, unknown> = {};
  if (params.model) input.model = params.model;
  if (params.chargeType) input.chargeType = params.chargeType;
  const raw = await call(LIST_TRAIN_UNIT_SPECS_API, { input });
  const unwrapped = unwrapResponse(raw as Record<string, unknown>);
  const list = Array.isArray(unwrapped) ? unwrapped : unwrapped.result;
  return Array.isArray(list) ? (list as TrainUnitSpec[]) : [];
}

export interface TrainUnitPriceQuery {
  /** Spec code, e.g. MTU1. */
  specCode: string;
  /** Number of training units. */
  count: number;
  /** Console region; multiplexed into the billing `service_site` component. */
  region?: string;
  /** Console site; multiplexed into the commodity code and the component code. */
  site?: ConsoleSite;
}

export interface TrainUnitPrice {
  /** Yuan per training unit per hour. */
  unitPricePerHour: number;
  specCode: string;
  count: number;
  commodityCode: string;
}

const TRAIN_UNIT_COMMODITY_BASE = "sfm_training_public";
const TRAINING_UNITS_NUM_MODULE_CODE = "training_units_num";

/** Commodity code for the postpaid training-unit product, suffixed per site. */
export function trainUnitCommodityCode(site: ConsoleSite = "domestic"): string {
  return `${TRAIN_UNIT_COMMODITY_BASE}${site === "international" ? "_intl" : "_cn"}`;
}

/** Billing `service_site` component: Singapore region bills as international. */
export function trainUnitServiceSite(region: string): string {
  return region === "ap-southeast-1" ? "international" : "asia-pacific-china";
}

/** Spec component code: only international + postpaid uses `training_units_spec`. */
export function trainUnitSpecComponentCode(site: ConsoleSite): string {
  return site === "international" ? "training_units_spec" : "training_units_type";
}

/**
 * Quote the postpaid training-unit price via `bailian-commerce.bill.queryOrderPrice`
 * (same chain as the console's estimate block): one hour, `duration: 1`, so the
 * quote is effectively the per-unit hourly price.
 */
export async function fetchTrainUnitPrice(
  call: ConsoleCall,
  params: TrainUnitPriceQuery,
): Promise<TrainUnitPrice> {
  const specCode = params.specCode;
  const count = params.count;
  const site = params.site ?? "domestic";
  const commodityCode = trainUnitCommodityCode(site);
  const raw = await call(QUERY_ORDER_PRICE_API, {
    cssOrderReq: {
      chargeType: "POSTPAY",
      orderType: "BUY",
      pricingCycle: "Hour",
      commodityCode,
      duration: 1,
      components: [
        [
          { code: trainUnitSpecComponentCode(site), name: "训练单元类型", value: specCode },
          { code: TRAINING_UNITS_NUM_MODULE_CODE, name: "训练单元数量", value: String(count) },
          {
            code: "service_site",
            name: "服务地域",
            value: trainUnitServiceSite(params.region ?? "cn-beijing"),
          },
        ],
      ],
    },
  });
  return parseTrainUnitPrice(unwrapResponse(raw as Record<string, unknown>), {
    specCode,
    count,
    commodityCode,
  });
}

/**
 * Parse `queryOrderPrice`'s response into a per-unit hourly price.
 *
 * Primary source is the `training_units_num` module instance's `originUnitFee`
 * (in cents); the whole-order `tradeAmount` (yuan) is the fallback when the
 * module breakdown is absent. Returns `unitPricePerHour: NaN` when neither
 * carries a finite number — callers decide how to surface the failure.
 */
export function parseTrainUnitPrice(
  response: Record<string, unknown>,
  context: { specCode: string; count: number; commodityCode: string },
): TrainUnitPrice {
  const orderLinesRaw = response.orderLines;
  const orderLineList = Array.isArray(orderLinesRaw)
    ? orderLinesRaw
    : Object.values((orderLinesRaw as Record<string, unknown> | undefined) ?? {});
  const firstLine = (orderLineList[0] ?? {}) as Record<string, unknown>;
  const moduleInstances = (firstLine.moduleInstance as Record<string, unknown>[]) ?? [];
  const numModule = moduleInstances.find(
    (module) => module?.moduleCode === TRAINING_UNITS_NUM_MODULE_CODE,
  );

  let unitPricePerHour = Number.NaN;
  if (numModule) {
    const rawUnitFee = numModule.originUnitFee;
    const originUnitFee =
      typeof rawUnitFee === "string" || typeof rawUnitFee === "number"
        ? Number(rawUnitFee)
        : Number.NaN;
    if (Number.isFinite(originUnitFee)) unitPricePerHour = originUnitFee / 100;
  }
  if (!Number.isFinite(unitPricePerHour)) {
    const tradeAmount = Number(response.tradeAmount);
    if (Number.isFinite(tradeAmount) && tradeAmount > 0) {
      unitPricePerHour = tradeAmount / (context.count || 1);
    }
  }

  return {
    unitPricePerHour: Number(unitPricePerHour.toFixed?.(4) ?? unitPricePerHour),
    specCode: context.specCode,
    count: context.count,
    commodityCode: context.commodityCode,
  };
}
