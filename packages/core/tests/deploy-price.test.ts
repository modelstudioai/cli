import { describe, expect, test, vi } from "vite-plus/test";
import {
  GET_FOUNDATION_MODEL_API,
  GET_MODEL_PRICE_API,
  LIST_SUPPORT_DEPLOYED_MODEL_API,
  PTU_CALCULATOR_API,
  QUERY_DEPLOY_ORDER_PRICE_API,
  QUERY_MODEL_UNITS_POSTPAID_ORDER_API,
  QUERY_MODEL_UNITS_PREPAID_ORDER_API,
  QUERY_PTU_V2_PRICE_API,
  VALIDATE_TPM_MU_DEPLOY_PARAMS_API,
  buildMuOrderPriceRequest,
  buildPtuV2OrderPriceRequest,
  buildTpmMuOrderPriceRequest,
  buildTpmMuValidateRequest,
  fetchDeployUnitPrice,
  fetchDeployableModel,
  fetchFoundationPriceDocUrl,
  fetchMuOrderPrice,
  fetchPtuCapacityRecommend,
  fetchPtuV2OrderPrice,
  fetchTpmMuOrderPrice,
  findDeployPlan,
  findDeployPlanDetail,
  muOrderPriceApi,
  parsePtuV2OrderPrice,
  parseTpmMuOrderPrice,
  resolveMuModelUnitsSpec,
  resolvePtuFieldConstraints,
  resolvePtuThinkingConstraint,
  resolveServiceSite,
  supportsBillingMethod,
  tpmMuCommodityCode,
  validateTpmMuDeployParams,
  type DeployPriceModel,
} from "../src/index.ts";

function consoleCallMock(sideEffects: Array<() => unknown>) {
  return vi.fn<(api: string, data: Record<string, unknown>) => Promise<unknown>>(async () =>
    sideEffects.shift()?.(),
  );
}

const quotaRange = (init: number, max: number, step = 1) => ({ init, max, step });

// ---------------------------------------------------------------------------
// D1 — listSupportDeployedModel
// ---------------------------------------------------------------------------

describe("deploy price: D1 deployable-model lookup", () => {
  test("queries both providerType tanks and merges records", async () => {
    const presetRecord: DeployPriceModel = { model: "m-preset", providerType: 0, deployPlans: [] };
    const customRecord: DeployPriceModel = { model: "m-custom", providerType: 1, deployPlans: [] };
    const consoleCall = consoleCallMock([
      () => ({ records: [presetRecord] }),
      () => ({ records: [customRecord] }),
    ]);

    const found = await fetchDeployableModel(consoleCall, "m-custom");

    expect(consoleCall).toHaveBeenCalledTimes(2);
    expect(consoleCall.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
      { input: { providerType: 0, modelNameList: ["m-custom"] } },
      { input: { providerType: 1, modelNameList: ["m-custom"] } },
    ]);
    expect(consoleCall.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      LIST_SUPPORT_DEPLOYED_MODEL_API,
      LIST_SUPPORT_DEPLOYED_MODEL_API,
    ]);
    expect(found).toEqual(customRecord);
  });

  test("returns undefined when no record matches and when records are missing", async () => {
    const consoleCall = consoleCallMock([
      () => ({ records: [{ model: "m-other" }] }),
      () => ({ records: [] }),
    ]);
    expect(await fetchDeployableModel(consoleCall, "m-custom")).toBeUndefined();

    const emptyCall = consoleCallMock([() => ({}), () => ({}), undefined as never]);
    emptyCall.mockImplementationOnce(async () => undefined);
    emptyCall.mockImplementationOnce(async () => undefined);
    expect(await fetchDeployableModel(emptyCall, "m-custom")).toBeUndefined();
  });

  test("findDeployPlan / findDeployPlanDetail / supportsBillingMethod dispatch by chargeType", () => {
    const model: DeployPriceModel = {
      model: "m-1",
      deployPlans: [
        {
          plan: "tpm_mu",
          details: [
            { chargeType: "PRE_PAY", skuCode: "sku-pre" },
            { chargeType: "POST_PAY", skuCode: "sku-post" },
          ],
        },
      ],
    };
    const planEntry = findDeployPlan(model, "tpm_mu");
    expect(planEntry?.details).toHaveLength(2);
    expect(findDeployPlanDetail(planEntry, "pre")?.skuCode).toBe("sku-pre");
    expect(findDeployPlanDetail(planEntry, "post")?.skuCode).toBe("sku-post");
    expect(supportsBillingMethod(planEntry, "pre")).toBe(true);
    expect(findDeployPlan(model, "cu")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// service_site / mu spec / ptu_v2 constraints
// ---------------------------------------------------------------------------

describe("deploy price: resolution helpers", () => {
  test("resolveServiceSite prefers default, then supported[0], then region mapping", () => {
    const detail = {
      defaultServiceSite: { code: "cn-hangzhou" },
      supportedServiceSites: [{ code: "cn-beijing" }],
    };
    expect(resolveServiceSite(detail)).toBe("cn-hangzhou");
    expect(resolveServiceSite({ supportedServiceSites: [{ code: "cn-shanghai" }] })).toBe(
      "cn-shanghai",
    );
    // service_site is orthogonal to the console site: it never takes site input.
    expect(resolveServiceSite(undefined, "ap-southeast-1")).toBe("international");
    expect(resolveServiceSite(undefined, "cn-beijing")).toBe("asia-pacific-china");
    expect(resolveServiceSite(undefined, undefined)).toBe("asia-pacific-china");
  });

  test("resolveMuModelUnitsSpec falls through ONE → PREFILL → DECODE and skips the template id", () => {
    expect(
      resolveMuModelUnitsSpec({
        modelUnitSpec: "dps-template-id",
        deployTemplate: { roles: { ONE: { modelUnitSpec: "MU1" } } },
      }),
    ).toBe("MU1");
    expect(
      resolveMuModelUnitsSpec({
        deployTemplate: { roles: { ONE: { modelUnitSpec: "mu.one" } } },
      }),
    ).toBe("mu.one");
    expect(
      resolveMuModelUnitsSpec({
        deployTemplate: {
          roles: {
            PREFILL: { modelUnitSpec: "mu.prefill" },
            DECODE: { modelUnitSpec: "mu.decode" },
          },
        },
      }),
    ).toBe("mu.prefill");
    expect(
      resolveMuModelUnitsSpec({
        deployTemplate: { roles: { DECODE: { modelUnitSpec: "mu.decode" } } },
      }),
    ).toBe("mu.decode");
    expect(resolveMuModelUnitsSpec(undefined)).toBeUndefined();
    expect(resolveMuModelUnitsSpec({ deployTemplate: { roles: {} } })).toBeUndefined();
  });

  test("resolvePtuFieldConstraints requires tier fields with both TPM quotas", () => {
    const fields = {
      input_tpm_quota: quotaRange(1000, 50000),
      output_tpm_quota: quotaRange(1000, 50000),
    };
    const detail = { ptuApproachInfo: { ptu_fast: { fields } } };
    expect(resolvePtuFieldConstraints(detail, "ptu_fast")).toEqual(fields);
    expect(resolvePtuFieldConstraints(detail, "ptu_plus")).toBeUndefined();
    expect(
      resolvePtuFieldConstraints(
        { ptuApproachInfo: { ptu_fast: { fields: { input_tpm_quota: quotaRange(1, 2) } } } },
        "ptu_fast",
      ),
    ).toBeUndefined();
    expect(resolvePtuFieldConstraints(undefined, "ptu_fast")).toBeUndefined();
  });

  test("resolvePtuThinkingConstraint gates on fields_constraints and extracts min_sum", () => {
    const thinking = resolvePtuThinkingConstraint(
      {
        ptuApproachInfo: {
          ptu_fast: {
            fields_constraints: [
              {
                field_list: ["output_tpm_quota", "thinking_output_tpm_quota"],
                min_sum: 6000,
              },
            ],
          },
        },
      },
      "ptu_fast",
    );
    expect(thinking).toEqual({ thinking: true, minSumTpm: 6000 });
    // A constraint list without the joint entry still marks the thinking mode.
    expect(
      resolvePtuThinkingConstraint(
        { ptuApproachInfo: { ptu_fast: { fields_constraints: [{ field_list: ["x"] }] } } },
        "ptu_fast",
      ),
    ).toEqual({ thinking: true });
    // Empty / missing / non-array constraints mean a non-thinking model.
    expect(resolvePtuThinkingConstraint({ ptuApproachInfo: { ptu_fast: {} } }, "ptu_fast")).toEqual(
      { thinking: false },
    );
    expect(resolvePtuThinkingConstraint(undefined, "ptu_fast")).toEqual({ thinking: false });
    expect(
      resolvePtuThinkingConstraint(
        { ptuApproachInfo: { ptu_fast: { fields_constraints: "nonsense" } } },
        "ptu_fast",
      ),
    ).toEqual({ thinking: false });
  });
});

// ---------------------------------------------------------------------------
// D2 — catalog unit price
// ---------------------------------------------------------------------------

describe("deploy price: D2 catalog unit price", () => {
  test("type 13 never carries modelId; type 4/6 carry it; type 2 carries poweredBy", async () => {
    const consoleCall = consoleCallMock([() => ({}), () => ({}), () => ({})]);

    await fetchDeployUnitPrice(consoleCall, { type: 13 });
    await fetchDeployUnitPrice(consoleCall, { type: 4, modelId: "mod-a" });
    await fetchDeployUnitPrice(consoleCall, { type: 2, poweredBy: "dashscope" });

    const payloads = consoleCall.mock.calls.map((call) => (call as unknown[])[1]);
    expect(payloads).toEqual([
      { query: { type: 13 } },
      { query: { type: 4, modelId: "mod-a" } },
      { query: { type: 2, poweredBy: "dashscope" } },
    ]);
    expect(
      consoleCall.mock.calls.every((call) => (call as unknown[])[0] === GET_MODEL_PRICE_API),
    ).toBe(true);
  });

  test("fetchFoundationPriceDocUrl quotes the model with queryPrice and reads the doc url", async () => {
    const consoleCall = consoleCallMock([
      () => ({ inferenceOutputPriceDocUrl: "https://example.invalid/price-doc" }),
    ]);
    const docUrl = await fetchFoundationPriceDocUrl(consoleCall, "mod-base");
    expect(docUrl).toBe("https://example.invalid/price-doc");
    expect(consoleCall.mock.calls).toEqual([
      [GET_FOUNDATION_MODEL_API, { input: { model: "mod-base", queryPrice: true } }],
    ]);

    const emptyCall = consoleCallMock([() => ({}), () => ({})]);
    expect(await fetchFoundationPriceDocUrl(emptyCall, "mod-base")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// D3 — tpm_mu order quote (kTPM as-is, yuan/cents red line)
// ---------------------------------------------------------------------------

describe("deploy price: tpm_mu order quote", () => {
  test("commodity code multiplexes billing × site", () => {
    expect(tpmMuCommodityCode("pre", "domestic")).toBe("sfm_modelunitspre_public_cn");
    expect(tpmMuCommodityCode("pre", "international")).toBe("sfm_modelunitspre_public_intl");
    expect(tpmMuCommodityCode("post", "domestic")).toBe("sfm_modelunits_public_cn");
    expect(tpmMuCommodityCode("post", "international")).toBe("sfm_modelunits_public_intl");
  });

  test("prepaid request sends kTPM as-is with PREPAY / Month / BUY", () => {
    const request = buildTpmMuOrderPriceRequest({
      modelName: "qwen3-14b",
      skuCode: "sku-a",
      inputTpm: 5,
      outputTpm: 2,
      durationMonths: 3,
      billing: "pre",
      serviceSite: "cn-hangzhou",
      site: "domestic",
    });
    const css = request.cssOrderReq as Record<string, unknown>;
    expect(css.chargeType).toBe("PREPAY");
    expect(css.commodityCode).toBe("sfm_modelunitspre_public_cn");
    expect(css.duration).toBe(3);
    expect(css.pricingCycle).toBe("Month");
    expect(css.orderType).toBe("BUY");
    const components = (css.components as unknown as Record<string, unknown>[][])[0] ?? [];
    const valueByCode = Object.fromEntries(
      components.map((component) => [component.code, component.value]),
    );
    // kTPM as-is — the inversion red line: never ×1000 on this chain.
    expect(valueByCode).toMatchObject({
      input_tpm_quota: "5",
      output_tpm_quota: "2",
      model_name: "qwen3-14b",
      service_site: "cn-hangzhou",
      model_deployment_shape: "sku-a",
    });
  });

  test("postpaid request splits tpm_quota/tpm_type groups with POSTPAY / Hour / duration 1", () => {
    const request = buildTpmMuOrderPriceRequest({
      modelName: "qwen3-14b",
      skuCode: "sku-a",
      inputTpm: 5,
      outputTpm: 2,
      durationMonths: 3,
      billing: "post",
      serviceSite: "cn-hangzhou",
      site: "international",
    });
    const css = request.cssOrderReq as Record<string, unknown>;
    expect(css.chargeType).toBe("POSTPAY");
    expect(css.commodityCode).toBe("sfm_modelunits_public_intl");
    expect(css.duration).toBe(1);
    expect(css.pricingCycle).toBe("Hour");
    const groups = css.components as Record<string, unknown>[][];
    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.map((component) => component.value)[0])).toEqual(["5", "2"]);
    expect(groups[0].map((component) => component.code)).toContain("tpm_type");
    expect(groups[0].find((component) => component.code === "tpm_type")?.value).toBe(
      "input_tpm_quota",
    );
    expect(groups[1].find((component) => component.code === "tpm_type")?.value).toBe(
      "output_tpm_quota",
    );
  });

  test("video request sells concurrency without chargeType on the pre commodity", () => {
    const request = buildTpmMuOrderPriceRequest({
      modelName: "wan-video",
      skuCode: "sku-video",
      inputTpm: 0,
      outputTpm: 0,
      concurrency: 3,
      durationMonths: 1,
      billing: "pre",
      serviceSite: "cn-hangzhou",
      site: "domestic",
    });
    const css = request.cssOrderReq as Record<string, unknown>;
    expect(css.chargeType).toBeUndefined();
    expect(css.commodityCode).toBe("sfm_modelunitspre_public_cn");
    expect(css.pricingCycle).toBe("Month");
    const components = (css.components as unknown as Record<string, unknown>[][])[0] ?? [];
    expect(components[0]).toEqual({ code: "concurrency_quota", name: "模型并发", value: "3" });
  });

  test("parse: two-line shape maps index 0/1 to input/output and divides payFee by 100", () => {
    const line = (moduleAttrsValue: number, payFee: number) => ({
      moduleInstance: [
        {
          moduleCode: "tpm_quota",
          moduleName: "单元",
          moduleAttrs: [{ value: moduleAttrsValue, unit: "kTPM" }],
          payFee,
        },
      ],
    });
    const quote = parseTpmMuOrderPrice({
      tradeAmount: 78.5, // yuan — stays as-is, NOT divided by 100
      originalAmount: 100,
      discountAmount: 21.5,
      currency: "CNY",
      orderLines: [line(5, 12500), line(2, 3000)],
    });
    expect(quote.tradeAmount).toBe(78.5);
    expect(quote.originalAmount).toBe(100);
    expect(quote.discountAmount).toBe(21.5);
    expect(quote.quotaPrices).toEqual([
      {
        moduleCode: "input_tpm_quota",
        moduleName: "单元",
        capacity: "5",
        capacityUnit: "kTPM",
        totalFee: 125, // 12500 cents / 100
        unitFee: 25, // 12500 / 5 / 100
        priceUnit: "元/(kTPM*月)",
      },
      {
        moduleCode: "output_tpm_quota",
        moduleName: "单元",
        capacity: "2",
        capacityUnit: "kTPM",
        totalFee: 30,
        unitFee: 15,
        priceUnit: "元/(kTPM*月)",
      },
    ]);
  });

  test("parse: legacy single-line shape keys modules by code directly", () => {
    const quote = parseTpmMuOrderPrice({
      orderLines: [
        {
          moduleInstance: [
            {
              moduleCode: "input_tpm_quota",
              moduleAttrs: [{ value: 5 }],
              payFee: 5000,
              priceUnit: "元/(kTPM*月)",
            },
            {
              moduleCode: "concurrency_quota",
              moduleAttrs: [{ value: 2 }],
              payFee: 10000,
            },
          ],
        },
      ],
    });
    expect(quote.quotaPrices.map((row) => row.moduleCode)).toEqual([
      "input_tpm_quota",
      "concurrency_quota",
    ]);
    expect(quote.quotaPrices[1]).toMatchObject({
      capacityUnit: "并发",
      totalFee: 100,
      unitFee: 50,
      priceUnit: "元/(并发*月)",
    });
  });

  test("parse: tolerates object-shaped orderLines and missing responses", () => {
    const quote = parseTpmMuOrderPrice({
      orderLines: { "0": { moduleInstance: [] }, "1": { moduleInstance: [] } },
    });
    expect(quote).toEqual({
      tradeAmount: 0,
      originalAmount: 0,
      discountAmount: 0,
      currency: "CNY",
      quotaPrices: [],
    });
    expect(parseTpmMuOrderPrice(null)).toEqual(quote);
    expect(parseTpmMuOrderPrice(undefined)).toEqual(quote);
  });

  test("fetchTpmMuOrderPrice wires the gateway payload through the parser", async () => {
    const consoleCall = consoleCallMock([
      () => ({
        success: true,
        data: {
          tradeAmount: 42.25,
          orderLines: [
            {
              moduleInstance: [
                {
                  moduleCode: "tpm_quota",
                  moduleAttrs: [{ value: 5 }],
                  payFee: 500,
                },
              ],
            },
            {
              moduleInstance: [
                {
                  moduleCode: "tpm_quota",
                  moduleAttrs: [{ value: 2 }],
                  payFee: 200,
                },
              ],
            },
          ],
        },
      }),
    ]);
    const quote = await fetchTpmMuOrderPrice(consoleCall, {
      modelName: "qwen3-14b",
      skuCode: "sku-a",
      inputTpm: 5,
      outputTpm: 2,
      durationMonths: 1,
      billing: "pre",
      serviceSite: "cn-hangzhou",
      site: "domestic",
    });
    expect(consoleCall.mock.calls[0]?.[0]).toBe(QUERY_DEPLOY_ORDER_PRICE_API);
    expect(quote.tradeAmount).toBe(42.25);
    expect(quote.quotaPrices).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// D7 — tpm_mu pre-quote validation (×1000 direction)
// ---------------------------------------------------------------------------

describe("deploy price: tpm_mu pre-quote validation", () => {
  test("TPM validation converts kTPM ×1000 (opposite of the quote chain)", () => {
    const request = buildTpmMuValidateRequest({
      modelName: "qwen3-14b",
      skuCode: "sku-a",
      templateCode: "tpl-a",
      inputTpm: 5,
      outputTpm: 2,
    });
    expect(request).toEqual({
      input: {
        inputTpm: 5000,
        outputTpm: 2000,
        model: "qwen3-14b",
        skuCode: "sku-a",
        templateCode: "tpl-a",
      },
    });
  });

  test("concurrency validation keeps the raw value and drops TPM fields", () => {
    const request = buildTpmMuValidateRequest({
      modelName: "wan-video",
      skuCode: "sku-video",
      templateCode: "tpl-video",
      concurrency: 4,
    });
    expect(request).toEqual({
      input: {
        concurrency: 4,
        model: "wan-video",
        skuCode: "sku-video",
        templateCode: "tpl-video",
      },
    });
  });

  test("validateTpmMuDeployParams surfaces pass and serializes business codes", async () => {
    const failedCall = consoleCallMock([
      () => ({ success: true, data: { pass: false, errorCode: "10110421", message: "bad combo" } }),
    ]);
    expect(
      await validateTpmMuDeployParams(failedCall, {
        modelName: "qwen3-14b",
        skuCode: "sku-a",
        templateCode: "tpl-a",
        inputTpm: 1,
        outputTpm: 1,
      }),
    ).toEqual({ pass: false, errorCode: "10110421", error: "bad combo" });

    const passedCall = consoleCallMock([() => ({ success: true, data: { pass: true } })]);
    expect(
      await validateTpmMuDeployParams(passedCall, {
        modelName: "qwen3-14b",
        skuCode: "sku-a",
        templateCode: "tpl-a",
        inputTpm: 1,
        outputTpm: 1,
      }),
    ).toEqual({ pass: true, errorCode: null, error: undefined });
    expect(passedCall.mock.calls[0]?.[0]).toBe(VALIDATE_TPM_MU_DEPLOY_PARAMS_API);
  });
});

// ---------------------------------------------------------------------------
// D4 — mu order quote
// ---------------------------------------------------------------------------

describe("deploy price: mu order quote", () => {
  test("buildMuOrderPriceRequest: postpaid minimal, prepaid adds Month/BUY/duration", () => {
    expect(buildMuOrderPriceRequest({ spec: "mu.spec", units: 2, billing: "post" })).toEqual({
      cssOrderReq: { modelUnitsSpec: "mu.spec", modelUnitsNum: 2 },
    });
    expect(
      buildMuOrderPriceRequest({
        spec: "mu.spec",
        units: 3,
        billing: "pre",
        durationMonths: 6,
      }),
    ).toEqual({
      cssOrderReq: {
        modelUnitsSpec: "mu.spec",
        modelUnitsNum: 3,
        duration: 6,
        pricingCycle: "Month",
        orderType: "BUY",
      },
    });
  });

  test("muOrderPriceApi picks the prepaid/postpaid endpoints", () => {
    expect(muOrderPriceApi("pre")).toBe(QUERY_MODEL_UNITS_PREPAID_ORDER_API);
    expect(muOrderPriceApi("post")).toBe(QUERY_MODEL_UNITS_POSTPAID_ORDER_API);
  });

  test("fetchMuOrderPrice returns only the trade summary (yuan as-is)", async () => {
    const consoleCall = consoleCallMock([
      () => ({
        success: true,
        data: { tradeAmount: "5.5", originalAmount: "6", discountAmount: "0.5" },
      }),
    ]);
    const quote = await fetchMuOrderPrice(consoleCall, {
      spec: "mu.spec",
      units: 2,
      billing: "post",
    });
    expect(consoleCall.mock.calls[0]?.[0]).toBe(QUERY_MODEL_UNITS_POSTPAID_ORDER_API);
    expect(quote).toEqual({
      tradeAmount: 5.5,
      originalAmount: 6,
      discountAmount: 0.5,
      currency: "CNY",
      quotaPrices: [],
    });
  });
});

// ---------------------------------------------------------------------------
// D5 — ptu_v2 order quote (×1000 direction)
// ---------------------------------------------------------------------------

describe("deploy price: ptu_v2 order quote", () => {
  test("request converts kTPM ×1000 and carries no voucher fields on postpaid", () => {
    const request = buildPtuV2OrderPriceRequest({
      modelName: "qwen3-14b",
      inputTpm: 10,
      outputTpm: 5,
      billing: "post",
    });
    expect(request).toEqual({
      input: {
        order_type: "BUY",
        ptu_capacity: { input_tpm: 10000, output_tpm: 5000 },
        model_name: "qwen3-14b",
      },
    });
  });

  test("request attaches thinking quota, service tier and prepaid info when present", () => {
    const request = buildPtuV2OrderPriceRequest({
      modelName: "qwen3-14b",
      inputTpm: 10,
      outputTpm: 5,
      thinkingOutputTpm: 3,
      billing: "pre",
      serviceTier: "ptu_fast",
      pricingCycle: "Day",
      duration: 7,
      autoRenewal: true,
      autoRenewalDuration: 30,
    });
    const input = request.input as Record<string, unknown>;
    expect(input.ptu_capacity).toEqual({
      input_tpm: 10000,
      output_tpm: 5000,
      thinking_output_tpm: 3000,
    });
    expect(input.service_tier).toBe("ptu_fast");
    expect(input.pre_paid_info).toEqual({
      duration: 7,
      auto_renewal: true,
      auto_renewal_duration: 30,
      pricing_cycle: "Day",
    });
    // Prepaid opts out of auto voucher selection (console supportsVoucher gate)
    expect(input.isAutoOption).toBe(false);
  });

  test("parse: camel and snake fields normalize with zero kept as a valid quote", () => {
    const camelQuote = parsePtuV2OrderPrice({
      tradeAmount: "12.34",
      quotaPrices: [
        {
          moduleCode: "ptu",
          moduleName: "PTU 容量",
          capacity: 10,
          capacityUnit: "kTPM",
          totalFee: "8.8",
          unitFee: "0.88",
          priceUnit: "元/(kTPM*月)",
        },
      ],
    });
    expect(camelQuote.tradeAmount).toBe(12.34);
    expect(camelQuote.quotaPrices[0]).toEqual({
      moduleCode: "ptu",
      moduleName: "PTU 容量",
      capacity: "10",
      capacityUnit: "kTPM",
      totalFee: 8.8,
      unitFee: 0.88,
      priceUnit: "元/(kTPM*月)",
    });

    const snakeQuote = parsePtuV2OrderPrice({
      trade_amount: "0", // zero is a valid offer and must not degrade to empty
      quota_prices: [
        { module_code: "ptu", capacity: "5", total_fee: "0", unit_fee: "0", price_unit: "元" },
      ],
    });
    expect(snakeQuote.tradeAmount).toBe(0);
    expect(snakeQuote.quotaPrices[0].moduleCode).toBe("ptu");
    expect(snakeQuote.quotaPrices[0].totalFee).toBe(0);
    expect(parsePtuV2OrderPrice(null).tradeAmount).toBe(0);
    expect(parsePtuV2OrderPrice(null).quotaPrices).toEqual([]);
  });

  test("fetchPtuV2OrderPrice goes through the queryPtuV2Price API", async () => {
    const consoleCall = consoleCallMock([
      () => ({ success: true, data: { tradeAmount: "3.5", quotaPrices: [] } }),
    ]);
    const quote = await fetchPtuV2OrderPrice(consoleCall, {
      modelName: "qwen3-14b",
      inputTpm: 1,
      outputTpm: 1,
      billing: "post",
    });
    expect(consoleCall.mock.calls[0]?.[0]).toBe(QUERY_PTU_V2_PRICE_API);
    expect(quote.tradeAmount).toBe(3.5);
  });
});

// ---------------------------------------------------------------------------
// D6 — PTU capacity recommendation
// ---------------------------------------------------------------------------

describe("deploy price: PTU capacity recommendation", () => {
  test("fetchPtuCapacityRecommend forwards the token/concurrency inputs", async () => {
    const consoleCall = consoleCallMock([
      () => ({ success: true, data: { advice: 3, real: 2.7 } }),
    ]);
    const recommend = await fetchPtuCapacityRecommend(consoleCall, {
      modelName: "qwen3-14b",
      inputTokens: 1_000_000,
      outputTokens: 300_000,
    });
    expect(consoleCall.mock.calls[0]?.[0]).toBe(PTU_CALCULATOR_API);
    expect((consoleCall.mock.calls[0] as unknown[])[1]).toEqual({
      input: { model_name: "qwen3-14b", input_tokens: 1_000_000, output_tokens: 300_000 },
    });
    expect(recommend).toEqual({ advice: 3, real: 2.7 });

    const concurrencyCall = consoleCallMock([() => ({ success: true, data: { advice: 2 } })]);
    await fetchPtuCapacityRecommend(concurrencyCall, {
      modelName: "wan-video",
      concurrency: 4,
    });
    expect((concurrencyCall.mock.calls[0] as unknown[])[1]).toEqual({
      input: { model_name: "wan-video", concurrency: 4 },
    });
  });
});
