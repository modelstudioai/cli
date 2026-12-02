/**
 * Deployment price estimation via the **console gateway**.
 *
 * The console's dedicated-deployment creation form quotes prices through a
 * dispatch matrix of plan × billing-method × data source. This module mirrors
 * that matrix:
 *
 * - `listSupportDeployedModel` (D1) is the mother data source: deployable
 *   models with `deployPlans[]` details (charge types, skuCode,
 *   moduleCodeForPrice, service sites, quota constraints).
 * - Order quotes (total price): tpm_mu via `bailian-commerce.bill.queryOrderPrice`,
 *   mu via `queryModelUnitsPrepaidOrder/PostpaidOrder`, ptu_v2 via
 *   `modelInstance.queryPtuV2Price`.
 * - Unit quotes (catalog unit price): lora (type 4 output / 6 input), cu
 *   postpaid (type 2), ptu v1 (type 13) via `modelCenter.getModelPrice`.
 *
 * Money-unit red line: `tradeAmount`/`originalAmount`/`discountAmount` are in
 * the main currency unit (yuan) and stay as-is; only the `orderLines`
 * `payFee` (and voucher `canPromFee`) are cents, divided by 100. Normalized
 * outputs always carry yuan.
 *
 * TPM-unit inversion: tpm_mu quote components take kTPM **as-is** (String());
 * the ptu_v2 quote and the tpm_mu pre-quote validation take TPM (**× 1000**).
 * Never reuse one chain's conversion on the other.
 */
import { unwrapConsoleResponse } from "../console/response.ts";
import type { ConsoleCall, ConsoleSite } from "../console/gateway.ts";

// ---------------------------------------------------------------------------
// API names
// ---------------------------------------------------------------------------

export const LIST_SUPPORT_DEPLOYED_MODEL_API =
  "zeldaEasy.broadscope-platform.modelInstance.listSupportDeployedModel.m_efm";
/**
 * Directory unit-price API — the same zelda target the training unit-price
 * lookups use (`finetune/price.ts` TRAINING_MODEL_PRICE_API). `query.type`
 * multiplexes 0 train / 1 CU deploy with spec / 2 CU deploy with poweredBy /
 * 4 inference output / 6 inference input / 13 PTU.
 */
export const GET_MODEL_PRICE_API = "zeldaEasy.broadscope-platform.modelCenter.getModelPrice";
/**
 * Billing quote API for tpm_mu — same `bailian-commerce.bill.queryOrderPrice`
 * chain as the training MTU quote.
 */
export const QUERY_DEPLOY_ORDER_PRICE_API = "zeldaEasy.bailian-commerce.bill.queryOrderPrice";
export const QUERY_MODEL_UNITS_PREPAID_ORDER_API =
  "zeldaEasy.bailian-commerce.bill.queryModelUnitsPrepaidOrder";
export const QUERY_MODEL_UNITS_POSTPAID_ORDER_API =
  "zeldaEasy.bailian-commerce.bill.queryModelUnitsPostpaidOrder";
export const QUERY_PTU_V2_PRICE_API = "zeldaEasy.broadscope-platform.modelInstance.queryPtuV2Price";
export const VALIDATE_TPM_MU_DEPLOY_PARAMS_API =
  "zeldaEasy.broadscope-platform.tpmMu.validateDeployParams.m_efm";
export const PTU_CALCULATOR_API = "zeldaEasy.broadscope-platform.ptucalculator.calculate.m_efm";
/**
 * Foundation-model detail API — the lora fallback source of
 * `inferenceOutputPriceDocUrl` when D2 returns no numeric unit price
 * (`modelCenter.getFoundationModel`, `queryPrice: true`).
 */
export const GET_FOUNDATION_MODEL_API =
  "zeldaEasy.broadscope-platform.modelCenter.getFoundationModel";

// ---------------------------------------------------------------------------
// Plan & billing vocabulary
// ---------------------------------------------------------------------------

/**
 * `bl deploy price` plan names. `ptu` is the console's reserved-throughput v1
 * (unit price by capacity); `ptu-v2` is the console's `ptu_v2` order quote.
 * Note `deploy create --plan ptu` targets the **ptu_v2** reservation chain —
 * callers must surface that mapping instead of conflating the two namespaces.
 */
export const DEPLOY_PRICE_PLANS = ["lora", "cu", "ptu", "ptu-v2", "mu", "tpm-mu"] as const;
export type DeployPricePlan = (typeof DEPLOY_PRICE_PLANS)[number];

/** CLI billing methods; the console plan details spell them PRE_PAY / POST_PAY / CR_PAY. */
export type DeployBillingMethod = "pre" | "post";

/** Billing method → console BillingMethodStr detail `chargeType` spellings. */
export const CONSOLE_CHARGE_TYPES: Record<DeployBillingMethod, string> = {
  pre: "PRE_PAY",
  post: "POST_PAY",
};

/** Billing method → quote-layer chargeType spellings (PREPAY / POSTPAY). */
export const QUOTE_CHARGE_TYPES: Record<DeployBillingMethod, string> = {
  pre: "PREPAY",
  post: "POSTPAY",
};

// ---------------------------------------------------------------------------
// D1 — listSupportDeployedModel data types
// ---------------------------------------------------------------------------

export interface DeployServiceSite {
  code: string;
  name?: string;
}

export interface DeployQuotaRange {
  init: number;
  max: number;
  step: number;
}

/** One deploy plan detail (tier) under a deployable model. */
export interface DeployPlanDetail {
  /** BillingMethodStr spelling: PRE_PAY / POST_PAY / CR_PAY. */
  chargeType?: string;
  capacityStep?: number;
  capacityInit?: number;
  /** Commodity code the unit-price lookup uses (lora type 4/6 modelId). */
  moduleCodeForPrice?: string;
  /** MU spec identifier. */
  modelUnitSpec?: string;
  templateId?: string;
  skuId?: number;
  /** tpm_mu `model_deployment_shape` component value. */
  skuCode?: string;
  templateCode?: string;
  /** VIDEO_GENERATION templates sell by concurrency; the rest by TPM. */
  templateType?: string | null;
  supportedServiceSites?: DeployServiceSite[];
  defaultServiceSite?: DeployServiceSite;
  /**
   * tpm_mu quota ranges in **TPM** (camelCase per the D1 contract). The
   * console divides by 1000 (`toKTPM`) for the kTPM purchase form and fixes
   * the lower bound at 1 kTPM with step 1 — `init` is only used by video
   * concurrency, never by TPM quotas.
   */
  inputTpmQuota?: DeployQuotaRange;
  outputTpmQuota?: DeployQuotaRange;
  concurrencyQuota?: DeployQuotaRange;
  /** MU deployment template; `roles` (ONE/PREFILL/DECODE) live in here. */
  deployTemplate?: Record<string, unknown>;
  /** ptu_v2 per-service-tier capacity configuration (fields/filed constraints). */
  ptuApproachInfo?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface DeployPlanEntry {
  plan?: string;
  details?: DeployPlanDetail[];
  supportedServiceTiers?: string[];
  [key: string]: unknown;
}

/** One record of listSupportDeployedModel (subset of ISupportDeployModel). */
export interface DeployPriceModel {
  model?: string;
  modelName?: string;
  /** Base model the fine-tune derives from — the console quotes by it. */
  basicModel?: string;
  providerType?: number;
  /** Model-level capacity step (cu postpaid total = instances × step). */
  capacityStep?: number;
  deployPlans?: DeployPlanEntry[];
  [key: string]: unknown;
}

/**
 * Resolve the D1 record for a model. Model ids are disjoint between the
 * preset and custom tanks and the gateway filters by `providerType`, so both
 * are queried and merged instead of guessing which tab the console would
 * resolve the id from.
 */
export async function fetchDeployableModel(
  call: ConsoleCall,
  modelId: string,
): Promise<DeployPriceModel | undefined> {
  const collectRecords = async (providerType: number): Promise<DeployPriceModel[]> => {
    const raw = await call(LIST_SUPPORT_DEPLOYED_MODEL_API, {
      input: { providerType, modelNameList: [modelId] },
    });
    const response = unwrapConsoleResponse(raw) as Record<string, unknown>;
    const records = Array.isArray(response?.records)
      ? (response.records as DeployPriceModel[])
      : [];
    return records;
  };
  const [presetRecords, customRecords] = await Promise.all([collectRecords(0), collectRecords(1)]);
  return [...presetRecords, ...customRecords].find((entry) => entry.model === modelId);
}

export function findDeployPlan(
  model: DeployPriceModel | undefined,
  plan: string,
): DeployPlanEntry | undefined {
  return (model?.deployPlans ?? []).find((entry) => entry.plan === plan);
}

export function findDeployPlanDetail(
  planEntry: DeployPlanEntry | undefined,
  billing: DeployBillingMethod,
): DeployPlanDetail | undefined {
  const chargeType = CONSOLE_CHARGE_TYPES[billing];
  return (planEntry?.details ?? []).find((detail) => detail.chargeType === chargeType);
}

export function supportsBillingMethod(
  planEntry: DeployPlanEntry | undefined,
  billing: DeployBillingMethod,
): boolean {
  return findDeployPlanDetail(planEntry, billing) !== undefined;
}

/**
 * `service_site` is a deployment-region dimension **orthogonal to the console
 * site**. It comes from the D1 detail (defaultServiceSite → first supported
 * site) and only falls back to the region mapping (Singapore →
 * international, else asia-pacific-china). Commodity codes, not
 * `service_site`, vary by console site.
 */
export function resolveServiceSite(detail: DeployPlanDetail | undefined, region?: string): string {
  const defaultCode = detail?.defaultServiceSite?.code;
  if (defaultCode) return defaultCode;
  const firstSupported = detail?.supportedServiceSites?.find((site) => Boolean(site.code))?.code;
  if (firstSupported) return firstSupported;
  return region === "ap-southeast-1" ? "international" : "asia-pacific-china";
}

/** Resolve a mu spec code from the matched detail (explicit → ONE → P/D roles). */
export function resolveMuModelUnitsSpec(detail: DeployPlanDetail | undefined): string | undefined {
  if (!detail) return undefined;
  const template = detail.deployTemplate;
  const roles = (template?.roles ?? {}) as Record<string, Record<string, unknown> | undefined>;
  // The console quotes with `watchDeploySpec || roles.<MODE>.modelUnitSpec` — the
  // role spec code (e.g. "MU1"). `detail.modelUnitSpec` is the template id
  // ("dps-...") in real D1 records and queryModelUnitsPrepaidOrder rejects it
  // (COMMODITY.INVALID_COMPONENT), so it is deliberately not a candidate.
  const specCandidates = [
    roles.ONE?.modelUnitSpec,
    roles.PREFILL?.modelUnitSpec,
    roles.DECODE?.modelUnitSpec,
  ];
  return specCandidates.find((spec): spec is string => typeof spec === "string" && spec.length > 0);
}

/**
 * ptu_v2 capacity field constraints for a service tier (`fields` per the D1
 * `ptuApproachInfo` entry), in TPM (snake_case keys). Missing tier/fields →
 * undefined; callers skip the range validation then.
 */
export function resolvePtuFieldConstraints(
  detail: DeployPlanDetail | undefined,
  serviceTier: string,
): Record<string, DeployQuotaRange> | undefined {
  const approach = detail?.ptuApproachInfo as Record<string, Record<string, unknown>> | undefined;
  const entry = approach?.[serviceTier] as Record<string, unknown> | undefined;
  const fields = entry?.fields as Record<string, DeployQuotaRange> | undefined;
  if (!fields || typeof fields !== "object") return undefined;
  if (!fields.input_tpm_quota || !fields.output_tpm_quota) return undefined;
  return fields;
}

/** ptu_v2 thinking-mode gate parsed from `fields_constraints`. */
export interface PtuThinkingConstraint {
  /**
   * Whether the tier exposes the thinking-mode third quota. The console
   * derives it from `Boolean(fields_constraints?.length)` and only sends
   * `thinking_output_tpm` for thinking models.
   */
  thinking: boolean;
  /** Joint minimum (TPM) of output + thinking output; undefined when absent. */
  minSumTpm?: number;
}

/**
 * Parse `ptuApproachInfo[serviceTier].fields_constraints`: the presence of
 * entries marks a thinking model; the entry listing both `output_tpm_quota`
 * and `thinking_output_tpm_quota` carries `min_sum` (TPM) for the joint
 * validation output + thinkingOutput >= min_sum.
 */
export function resolvePtuThinkingConstraint(
  detail: DeployPlanDetail | undefined,
  serviceTier: string,
): PtuThinkingConstraint {
  const approach = detail?.ptuApproachInfo as Record<string, Record<string, unknown>> | undefined;
  const entry = approach?.[serviceTier] as Record<string, unknown> | undefined;
  const constraints = Array.isArray(entry?.fields_constraints)
    ? (entry.fields_constraints as Array<Record<string, unknown>>)
    : [];
  const joint = constraints.find((constraint) => {
    const fields = Array.isArray(constraint.field_list) ? constraint.field_list : [];
    return fields.includes("output_tpm_quota") && fields.includes("thinking_output_tpm_quota");
  });
  return {
    thinking: constraints.length > 0,
    ...(joint?.min_sum !== undefined ? { minSumTpm: Number(joint.min_sum) } : {}),
  };
}

// ---------------------------------------------------------------------------
// D2 — catalog unit price (lora type 4/6, cu type 2, ptu-v1 type 13)
// ---------------------------------------------------------------------------

export type DeployUnitPriceType = 2 | 4 | 6 | 13;

export interface DeployUnitPriceQuery {
  /** 2 = cu deploy with poweredBy, 4 = inference output, 6 = inference input, 13 = PTU v1. */
  type: DeployUnitPriceType;
  /** type 4/6: the detail's `moduleCodeForPrice` (not the basic model). */
  modelId?: string;
  /** type 2 (cu postpaid): fixed `dashscope`. */
  poweredBy?: string;
}

export interface DeployUnitPrice {
  /**
   * Unit price. May be a text placeholder such as the localized "unknown
   * price" — callers must run `Number(...)` before use.
   */
  price?: string | number;
  priceUnit?: string;
  /** Price-explanation doc link (lora fallback when there is no numeric price). */
  docUrl?: string;
  itemCode?: string;
  estimateStatus?: string;
  [key: string]: unknown;
}

export async function fetchDeployUnitPrice(
  call: ConsoleCall,
  query: DeployUnitPriceQuery,
): Promise<DeployUnitPrice> {
  // type 13 takes only `{ type: 13 }` — never a modelId.
  const payload: Record<string, unknown> = { type: query.type };
  if (query.modelId) payload.modelId = query.modelId;
  if (query.poweredBy) payload.poweredBy = query.poweredBy;
  const raw = await call(GET_MODEL_PRICE_API, { query: payload });
  return unwrapConsoleResponse(raw) as DeployUnitPrice;
}

/**
 * lora price-explanation fallback: the console queries the foundation-model
 * detail (`basicModel || value`, `queryPrice: true`) and renders
 * `inferenceOutputPriceDocUrl` when no numeric unit price exists.
 */
export async function fetchFoundationPriceDocUrl(
  call: ConsoleCall,
  modelId: string,
): Promise<string | undefined> {
  const raw = await call(GET_FOUNDATION_MODEL_API, {
    input: { model: modelId, queryPrice: true },
  });
  const response = unwrapConsoleResponse(raw) as Record<string, unknown>;
  const docUrl = response?.inferenceOutputPriceDocUrl;
  return typeof docUrl === "string" && docUrl.length > 0 ? docUrl : undefined;
}

// ---------------------------------------------------------------------------
// Normalized order-quote schema (yuan everywhere)
// ---------------------------------------------------------------------------

export interface DeployQuotaPrice {
  moduleCode: string;
  moduleName: string;
  capacity: string;
  capacityUnit: string;
  /** Module total fee in yuan (wire payFee is cents, already divided). */
  totalFee: number;
  /** Yuan per capacity unit; 0 when the module carries no capacity value. */
  unitFee: number;
  priceUnit: string;
}

/** Order quote normalized across tpm_mu / mu / ptu_v2. All amounts in yuan. */
export interface DeployOrderQuote {
  tradeAmount: number;
  originalAmount: number;
  discountAmount: number;
  currency: string;
  /** Per-capacity-module breakdown; mu quotes carry no per-module lines. */
  quotaPrices: DeployQuotaPrice[];
}

function finiteOrZero(value: unknown): number {
  if (typeof value !== "string" && typeof value !== "number") return 0;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function roundTo(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

/** Convert a raw capacity value to a display string without [object Object]. */
function stringifyCapacity(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value == null) return "";
  return JSON.stringify(value) ?? "";
}

function quoteCurrency(response: Record<string, unknown> | undefined): string {
  const currency = response?.currency;
  return typeof currency === "string" && currency.length > 0 ? currency : "CNY";
}

function emptyQuote(): DeployOrderQuote {
  return { tradeAmount: 0, originalAmount: 0, discountAmount: 0, currency: "CNY", quotaPrices: [] };
}

// ---------------------------------------------------------------------------
// D3 — tpm_mu order quote (queryOrderPrice)
// ---------------------------------------------------------------------------

export interface TpmMuPriceQuery {
  /** Model code (the D1 record's `model`). */
  modelName: string;
  /** Matched tpm_mu detail `skuCode` → `model_deployment_shape`. */
  skuCode: string;
  /** Input quota in kTPM — sent as-is via String(), never ×1000. */
  inputTpm: number;
  /** Output quota in kTPM — sent as-is. */
  outputTpm: number;
  /** PREPAY: months (pricingCycle Month). POSTPAY: fixed 1-hour probe. */
  durationMonths: number;
  billing: DeployBillingMethod;
  /** Resolved deployment region code (D1 detail first, then region fallback). */
  serviceSite: string;
  /** Console site multiplexes the commodity code (_cn/_intl), not service_site. */
  site: ConsoleSite;
  /** VIDEO_GENERATION templates sell by concurrency instead of TPM. */
  concurrency?: number;
}

/** tpm_mu commodity code: prepaid/postpaid × domestic(_cn)/international(_intl). */
export function tpmMuCommodityCode(billing: DeployBillingMethod, site: ConsoleSite): string {
  const siteSuffix = site === "international" ? "_intl" : "_cn";
  return billing === "post"
    ? `sfm_modelunits_public${siteSuffix}`
    : `sfm_modelunitspre_public${siteSuffix}`;
}

type OrderBillingComponent = { code: string; name: string; value: string };

/** Serialize the cssOrderReq per the console's queryTpmMuOrderPrice branches. */
export function buildTpmMuOrderPriceRequest(params: TpmMuPriceQuery): Record<string, unknown> {
  const sharedComponents: OrderBillingComponent[] = [
    { code: "model_name", name: "模型名称", value: params.modelName },
    { code: "service_site", name: "服务区域", value: params.serviceSite },
    { code: "model_deployment_shape", name: "模型部署类型", value: params.skuCode },
  ];

  if (params.concurrency != null) {
    // Video templates sell by concurrency and always quote PREPAY. The console
    // omits chargeType in this branch; mirrored as-is.
    return {
      cssOrderReq: {
        autoPay: false,
        commodityCode: tpmMuCommodityCode("pre", params.site),
        components: [
          [
            { code: "concurrency_quota", name: "模型并发", value: String(params.concurrency) },
            ...sharedComponents,
          ],
        ],
        delayOrder: false,
        duration: params.durationMonths,
        orderType: "BUY",
        pricingCycle: "Month",
      },
    };
  }

  if (params.billing === "post") {
    const postpaySharedComponents: OrderBillingComponent[] = [
      { code: "dtu_model_name", name: "模型名称", value: params.modelName },
      { code: "model_deployment_shape", name: "模型部署类型", value: params.skuCode },
      { code: "service_site", name: "服务区域", value: params.serviceSite },
    ];
    return {
      cssOrderReq: {
        autoPay: false,
        chargeType: "POSTPAY",
        commodityCode: tpmMuCommodityCode("post", params.site),
        components: [
          [
            { code: "tpm_quota", name: "输入TPM配额", value: String(params.inputTpm) },
            { code: "tpm_type", name: "Token类型", value: "input_tpm_quota" },
            ...postpaySharedComponents,
          ],
          [
            { code: "tpm_quota", name: "输出TPM配额", value: String(params.outputTpm) },
            { code: "tpm_type", name: "Token类型", value: "output_tpm_quota" },
            ...postpaySharedComponents,
          ],
        ],
        duration: 1,
        orderType: "BUY",
        pricingCycle: "Hour",
      },
    };
  }

  return {
    cssOrderReq: {
      autoPay: false,
      chargeType: "PREPAY",
      commodityCode: tpmMuCommodityCode("pre", params.site),
      components: [
        [
          { code: "input_tpm_quota", name: "预置输入吞吐额度", value: String(params.inputTpm) },
          { code: "output_tpm_quota", name: "预置输出吞吐额度", value: String(params.outputTpm) },
          ...sharedComponents,
        ],
      ],
      delayOrder: false,
      duration: params.durationMonths,
      orderType: "BUY",
      pricingCycle: "Month",
    },
  };
}

const KTPM_PRICE_UNIT_DEFAULT = "元/(kTPM*月)";
const CONCURRENCY_PRICE_UNIT_DEFAULT = "元/(并发*月)";

function tpmMuModulePriceUnit(moduleItem: Record<string, unknown>, moduleCode: string): string {
  const fromResponse =
    typeof moduleItem.priceUnit === "string"
      ? moduleItem.priceUnit
      : typeof moduleItem.unitPriceUnit4Buy === "string"
        ? moduleItem.unitPriceUnit4Buy
        : undefined;
  if (fromResponse) return fromResponse;
  return moduleCode === "concurrency_quota"
    ? CONCURRENCY_PRICE_UNIT_DEFAULT
    : KTPM_PRICE_UNIT_DEFAULT;
}

function pushTpmMuModulePrice(
  quotaPrices: DeployQuotaPrice[],
  moduleItem: Record<string, unknown>,
  moduleCode: string,
): void {
  const attrs = Array.isArray(moduleItem.moduleAttrs) ? moduleItem.moduleAttrs : [];
  const attr = (attrs[0] ?? {}) as Record<string, unknown>;
  const capacityValue = Number(attr.value ?? 0) || 0;
  const payFeeCents = Number(moduleItem.payFee) || 0;
  const capacityUnit =
    typeof attr.unit === "string"
      ? attr.unit
      : moduleCode === "concurrency_quota"
        ? "并发"
        : "kTPM";
  quotaPrices.push({
    moduleCode,
    moduleName: typeof moduleItem.moduleName === "string" ? moduleItem.moduleName : "",
    capacity: stringifyCapacity(attr.value),
    capacityUnit,
    // payFee is cents; the module total is payFee / 100 yuan.
    totalFee: roundTo(payFeeCents / 100, 4),
    unitFee: capacityValue ? roundTo(payFeeCents / capacityValue / 100, 2) : 0,
    priceUnit: tpmMuModulePriceUnit(moduleItem, moduleCode),
  });
}

/**
 * Parse a `queryOrderPrice` response (tpm_mu chain) into the normalized
 * quote. Handles the split shape (two orderLines: index 0 = input, 1 =
 * output, modules keyed by `tpm_quota`) and the legacy single-line shape
 * (modules keyed by input_tpm_quota/output_tpm_quota/concurrency_quota).
 */
export function parseTpmMuOrderPrice(
  response: Record<string, unknown> | null | undefined,
): DeployOrderQuote {
  if (!response) return emptyQuote();
  const orderLinesRaw = response.orderLines;
  const orderLineList = (
    Array.isArray(orderLinesRaw)
      ? orderLinesRaw
      : Object.values((orderLinesRaw as Record<string, unknown> | undefined) ?? {})
  ) as Record<string, unknown>[];

  const quotaPrices: DeployQuotaPrice[] = [];
  if (orderLineList.length === 2) {
    orderLineList.forEach((orderLine, index) => {
      const modules = Array.isArray(orderLine?.moduleInstance)
        ? (orderLine.moduleInstance as Record<string, unknown>[])
        : [];
      const tpmItem = modules.find((module) => module?.moduleCode === "tpm_quota");
      const concurrencyItem = modules.find((module) => module?.moduleCode === "concurrency_quota");
      if (tpmItem) {
        pushTpmMuModulePrice(
          quotaPrices,
          tpmItem,
          index === 0 ? "input_tpm_quota" : "output_tpm_quota",
        );
      } else if (concurrencyItem) {
        pushTpmMuModulePrice(quotaPrices, concurrencyItem, "concurrency_quota");
      }
    });
  } else {
    for (const orderLine of orderLineList) {
      const modules = Array.isArray(orderLine?.moduleInstance)
        ? (orderLine.moduleInstance as Record<string, unknown>[])
        : [];
      for (const moduleCode of [
        "input_tpm_quota",
        "output_tpm_quota",
        "concurrency_quota",
      ] as const) {
        const moduleItem = modules.find((module) => module?.moduleCode === moduleCode);
        if (moduleItem) pushTpmMuModulePrice(quotaPrices, moduleItem, moduleCode);
      }
    }
  }

  return {
    tradeAmount: roundTo(finiteOrZero(response.tradeAmount), 4),
    originalAmount: roundTo(finiteOrZero(response.originalAmount), 4),
    discountAmount: roundTo(finiteOrZero(response.discountAmount), 4),
    currency: quoteCurrency(response),
    quotaPrices,
  };
}

export async function fetchTpmMuOrderPrice(
  call: ConsoleCall,
  params: TpmMuPriceQuery,
): Promise<DeployOrderQuote> {
  const raw = await call(QUERY_DEPLOY_ORDER_PRICE_API, buildTpmMuOrderPriceRequest(params));
  return parseTpmMuOrderPrice(unwrapConsoleResponse(raw) as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// D7 — tpm_mu pre-quote validation (validateDeployParams)
// ---------------------------------------------------------------------------

export interface TpmMuValidateParams {
  /** Model code (the D1 record's `model`). */
  modelName: string;
  skuCode: string;
  templateCode: string;
  /** kTPM — converted ×1000 on the wire (TPM, unlike the quote components). */
  inputTpm?: number;
  outputTpm?: number;
  /** VIDEO_GENERATION: validate by concurrency instead of TPM. */
  concurrency?: number;
}

/** tpm_mu pre-quote validation business codes from the console form. */
export const TPM_MU_VALIDATE_ERRORS = {
  /**
   * Purchase combination is invalid — the only code that blocks the quote
   * (the console shows a placeholder instead of calling the order-price API).
   */
  INVALID_COMBINATION: "10110421",
  /**
   * Resource stock insufficient — the console keeps quoting and shows the
   * price alongside the error hint.
   */
  RESOURCE_STOCK: "10110521",
  /**
   * Purchasable quota insufficient — the console keeps quoting and shows the
   * dynamic purchasable max as a warning.
   */
  INSUFFICIENT_QUOTA: "10110522",
} as const;

export interface TpmMuValidationResult {
  pass: boolean;
  errorCode?: string | null;
  /** Server-provided message; callers add code-specific wording when absent. */
  error?: string;
}

export function buildTpmMuValidateRequest(params: TpmMuValidateParams): Record<string, unknown> {
  const payload: Record<string, unknown> =
    params.concurrency == null
      ? {
          inputTpm: Number(params.inputTpm) * 1000,
          outputTpm: Number(params.outputTpm) * 1000,
          model: params.modelName,
          skuCode: params.skuCode,
          templateCode: params.templateCode,
        }
      : {
          concurrency: Number(params.concurrency),
          model: params.modelName,
          skuCode: params.skuCode,
          templateCode: params.templateCode,
        };
  return { input: payload };
}

export async function validateTpmMuDeployParams(
  call: ConsoleCall,
  params: TpmMuValidateParams,
): Promise<TpmMuValidationResult> {
  const raw = await call(VALIDATE_TPM_MU_DEPLOY_PARAMS_API, buildTpmMuValidateRequest(params));
  const response = unwrapConsoleResponse(raw) as Record<string, unknown>;
  return {
    pass: response?.pass === true,
    errorCode: typeof response?.errorCode === "string" ? response.errorCode : null,
    error: typeof response?.message === "string" ? response.message : undefined,
  };
}

// ---------------------------------------------------------------------------
// D4 — mu order quote (queryModelUnitsPrepaidOrder / PostpaidOrder)
// ---------------------------------------------------------------------------

export interface MuPriceQuery {
  /** modelUnitsSpec — template-driven spec code (D1 modelUnitSpec / role spec). */
  spec: string;
  /** Number of model units. */
  units: number;
  billing: DeployBillingMethod;
  /** PREPAY only: purchase months (pricingCycle fixed Month). */
  durationMonths?: number;
}

export function muOrderPriceApi(billing: DeployBillingMethod): string {
  return billing === "pre"
    ? QUERY_MODEL_UNITS_PREPAID_ORDER_API
    : QUERY_MODEL_UNITS_POSTPAID_ORDER_API;
}

/** Serialize the cssOrderReq per the console's model-unit quote (min/max args share this). */
export function buildMuOrderPriceRequest(params: MuPriceQuery): Record<string, unknown> {
  const cssOrderReq: Record<string, unknown> = {
    modelUnitsSpec: params.spec,
    modelUnitsNum: params.units,
  };
  if (params.billing === "pre") {
    cssOrderReq.duration = params.durationMonths;
    cssOrderReq.pricingCycle = "Month";
    cssOrderReq.orderType = "BUY";
  }
  return { cssOrderReq };
}

export async function fetchMuOrderPrice(
  call: ConsoleCall,
  params: MuPriceQuery,
): Promise<DeployOrderQuote> {
  const raw = await call(muOrderPriceApi(params.billing), buildMuOrderPriceRequest(params));
  const response = unwrapConsoleResponse(raw) as Record<string, unknown>;
  // mu quotes carry only the trade summary (tradeAmount et al.), no per-module lines.
  return parseQuoteSummary(response);
}

function parseQuoteSummary(response: Record<string, unknown> | null | undefined): DeployOrderQuote {
  if (!response) return emptyQuote();
  return {
    tradeAmount: roundTo(finiteOrZero(response.tradeAmount), 4),
    originalAmount: roundTo(finiteOrZero(response.originalAmount), 4),
    discountAmount: roundTo(finiteOrZero(response.discountAmount), 4),
    currency: quoteCurrency(response),
    quotaPrices: [],
  };
}

// ---------------------------------------------------------------------------
// D5 — ptu_v2 order quote (queryPtuV2Price)
// ---------------------------------------------------------------------------

export interface PtuV2PriceQuery {
  /** Model code (the D1 record's `model`) → `model_name`. */
  modelName: string;
  /** kTPM — converted ×1000 on the wire (TPM), unlike the tpm_mu quote. */
  inputTpm: number;
  outputTpm: number;
  /** Thinking-mode third quota in kTPM; sent only when defined. */
  thinkingOutputTpm?: number;
  billing: DeployBillingMethod;
  /** Service tier (default ptu_fast); callers validate it against D1 tiers. */
  serviceTier?: string;
  /** PREPAY only: Hour | Day; defaults to Day. */
  pricingCycle?: "Hour" | "Day";
  /** PREPAY only: duration in the pricingCycle unit. */
  duration?: number;
  /** PREPAY only: auto-renewal; `autoRenewalDuration` is required when true. */
  autoRenewal?: boolean;
  autoRenewalDuration?: number;
}

/** Serialize the queryPtuV2Price input per the console's buildPtuV2OrderApiInput. */
export function buildPtuV2OrderPriceRequest(params: PtuV2PriceQuery): Record<string, unknown> {
  const ptuCapacity: Record<string, number> = {
    input_tpm: params.inputTpm * 1000,
    output_tpm: params.outputTpm * 1000,
  };
  if (params.thinkingOutputTpm !== undefined) {
    ptuCapacity.thinking_output_tpm = params.thinkingOutputTpm * 1000;
  }

  const input: Record<string, unknown> = {
    order_type: "BUY",
    ptu_capacity: ptuCapacity,
    model_name: params.modelName,
  };
  if (params.serviceTier) input.service_tier = params.serviceTier;
  if (params.billing === "pre") {
    const prePaidInfo: Record<string, unknown> = {
      duration: params.duration,
      auto_renewal: Boolean(params.autoRenewal),
    };
    if (params.autoRenewal && params.autoRenewalDuration !== undefined) {
      prePaidInfo.auto_renewal_duration = params.autoRenewalDuration;
    }
    if (params.pricingCycle) prePaidInfo.pricing_cycle = params.pricingCycle;
    input.pre_paid_info = prePaidInfo;
    // Prepaid only, per the console's supportsVoucher gate: prepaid cycles opt
    // out of auto voucher selection (isAutoOption=false) so quotes align with
    // the console; postpaid carries no voucher fields.
    input.isAutoOption = false;
  }
  return { input };
}

/**
 * Parse a queryPtuV2Price response into the normalized quote. Amounts are
 * strings (or numbers on some wire versions) in the main currency unit —
 * the console normalizes both into strings; 0 is a valid quote and must not
 * be swallowed as empty.
 */
export function parsePtuV2OrderPrice(
  response: Record<string, unknown> | null | undefined,
): DeployOrderQuote {
  if (!response) return emptyQuote();
  const rawPrices = response.quotaPrices ?? response.quota_prices ?? [];
  const quotaPrices = (Array.isArray(rawPrices) ? rawPrices : []).map(
    (item: unknown): DeployQuotaPrice => {
      const quota = (item ?? {}) as Record<string, unknown>;
      return {
        moduleCode: (quota.moduleCode ?? quota.module_code ?? "") as string,
        moduleName: (quota.moduleName ?? quota.module_name ?? "") as string,
        capacity: stringifyCapacity(quota.capacity),
        capacityUnit: (quota.capacityUnit ?? quota.capacity_unit ?? "") as string,
        totalFee: roundTo(finiteOrZero(quota.totalFee ?? quota.total_fee), 4),
        unitFee: roundTo(finiteOrZero(quota.unitFee ?? quota.unit_fee), 4),
        priceUnit: (quota.priceUnit ?? quota.price_unit ?? "") as string,
      };
    },
  );
  return {
    tradeAmount: roundTo(finiteOrZero(response.tradeAmount ?? response.trade_amount), 4),
    originalAmount: roundTo(finiteOrZero(response.originalAmount ?? response.original_amount), 4),
    discountAmount: roundTo(finiteOrZero(response.discountAmount ?? response.discount_amount), 4),
    currency: quoteCurrency(response),
    quotaPrices,
  };
}

export async function fetchPtuV2OrderPrice(
  call: ConsoleCall,
  params: PtuV2PriceQuery,
): Promise<DeployOrderQuote> {
  const raw = await call(QUERY_PTU_V2_PRICE_API, buildPtuV2OrderPriceRequest(params));
  return parsePtuV2OrderPrice(unwrapConsoleResponse(raw) as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// D6 — PTU capacity recommendation (ptucalculator.calculate.m_efm)
// ---------------------------------------------------------------------------

export interface PtuCalculatorParams {
  /** Model code → `model_name`. */
  modelName: string;
  /** Text generation: consumed input tokens. */
  inputTokens?: number;
  /** Text generation: consumed output tokens. */
  outputTokens?: number;
  /** Image/video generation: concurrency. */
  concurrency?: number;
}

export interface PtuCapacityRecommend {
  /** Recommended capacity (kTPM / concurrency based on the token inputs). */
  advice?: number;
  /** Precise computed value. */
  real?: number;
}

export async function fetchPtuCapacityRecommend(
  call: ConsoleCall,
  params: PtuCalculatorParams,
): Promise<PtuCapacityRecommend> {
  const input: Record<string, unknown> = { model_name: params.modelName };
  if (params.inputTokens !== undefined) input.input_tokens = params.inputTokens;
  if (params.outputTokens !== undefined) input.output_tokens = params.outputTokens;
  if (params.concurrency !== undefined) input.concurrency = params.concurrency;
  const raw = await call(PTU_CALCULATOR_API, { input });
  const response = unwrapConsoleResponse(raw) as Record<string, unknown>;
  return {
    advice: response?.advice as number | undefined,
    real: response?.real as number | undefined,
  };
}
