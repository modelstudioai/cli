import { describe, expect, test, vi } from "vite-plus/test";
import {
  CALC_DATASETS_TOKENS_API,
  ESTIMATE_FINETUNE_TOKENS_API,
  LIST_TRAIN_UNIT_SPECS_API,
  QUERY_ORDER_PRICE_API,
  TRAINING_MODEL_PRICE_API,
  buildLegacyHyperParamsString,
  epochsFactorForModel,
  estimateCptTokens,
  estimateSftDpoTokens,
  fetchTrainingModelPrice,
  fetchTrainUnitPrice,
  fetchTrainUnitSpecs,
  parseTrainUnitPrice,
  type TrainingEstimateHyperParams,
} from "../src/index.ts";

const hyperParams: TrainingEstimateHyperParams = { nEpochs: 2, batchSize: 32, maxLength: 4096 };

function consoleCallMock(returnValue: unknown) {
  return vi.fn(async () => returnValue);
}

describe("training token estimation parameters", () => {
  test("SFT/DPO forwards baseModel, trainingType and the legacy hyperParams string", async () => {
    const consoleCall = consoleCallMock({});

    await estimateSftDpoTokens(consoleCall, {
      datasetIds: ["file-a", "file-b"],
      baseModel: "qwen3-8b",
      trainingType: "efficient_sft",
      hyperParams,
    });

    expect(consoleCall).toHaveBeenCalledWith(CALC_DATASETS_TOKENS_API, {
      input: {
        trainDatasetIds: ["file-a", "file-b"],
        baseModel: "qwen3-8b",
        trainingType: "efficient_sft",
        hyperParams: buildLegacyHyperParamsString(hyperParams),
      },
    });
  });

  test("SFT/DPO attaches qwenMixedStrategy only when mixed datasets are present", async () => {
    const consoleCall = consoleCallMock({});

    await estimateSftDpoTokens(consoleCall, {
      datasetIds: ["file-a"],
      baseModel: "qwen3-14b",
      trainingType: "sft",
      hyperParams,
      mixedStrategy: { mix_v2: 2, mix_v3: 1 },
    });

    const [api, request] = consoleCall.mock.calls[0] as unknown as [
      string,
      { input: { qwenMixedStrategy?: unknown; hyperParams: string } },
    ];
    expect(api).toBe(CALC_DATASETS_TOKENS_API);
    expect(request.input.qwenMixedStrategy).toEqual({ mix_v2: 2, mix_v3: 1 });
    expect(JSON.parse(request.input.hyperParams).userDefinedObj).toMatchObject({
      n_epochs: 2,
      batch_size: 32,
      max_length: 4096,
    });
  });

  test("legacy hyperParams string carries vision fields when provided", () => {
    const serialized = buildLegacyHyperParamsString({
      ...hyperParams,
      maxPixels: 1024,
      maxSteps: 1000,
      maxTokenLength: 128,
    });
    expect(JSON.parse(serialized)).toEqual({
      useDefault: false,
      userDefinedObj: {
        batch_size: 32,
        max_length: 4096,
        n_epochs: 2,
        max_pixels: 1024,
        max_steps: 1000,
        max_token_length: 128,
      },
    });
  });

  test("CPT writes the same values into userDefinedObj", async () => {
    const consoleCall = consoleCallMock({});

    await estimateCptTokens(consoleCall, "qwen-test", "file-a,file-b", hyperParams);

    const [api, request] = consoleCall.mock.calls[0] as unknown as [
      string,
      { input: { hyperParams: string } },
    ];
    expect(api).toBe(ESTIMATE_FINETUNE_TOKENS_API);
    expect(JSON.parse(request.input.hyperParams).userDefinedObj).toMatchObject({
      n_epochs: 2,
      batch_size: 32,
      max_length: 4096,
    });
  });
});

describe("epoch factor for image models", () => {
  test("wan2.7-image models ignore the epoch multiplier", () => {
    expect(epochsFactorForModel("wan2.7-image", 3)).toBe(1);
    expect(epochsFactorForModel("wan2.7-image-pro", 5)).toBe(1);
  });

  test("regular text models multiply per-epoch estimates by n_epochs", () => {
    expect(epochsFactorForModel("qwen3-8b", 3)).toBe(3);
  });
});

describe("training-unit (MTU) specs and pricing", () => {
  test("specs tolerate both a bare array and a legacy result envelope", async () => {
    const bareCall = consoleCallMock([{ specCode: "MTU1" }, { specCode: "MTU2" }]);
    expect(await fetchTrainUnitSpecs(bareCall)).toEqual([
      { specCode: "MTU1" },
      { specCode: "MTU2" },
    ]);
    expect(bareCall).toHaveBeenCalledWith(LIST_TRAIN_UNIT_SPECS_API, { input: {} });

    const envelopedCall = consoleCallMock({ result: [{ specCode: "MTU1" }] });
    expect(await fetchTrainUnitSpecs(envelopedCall)).toEqual([{ specCode: "MTU1" }]);
  });

  test("postpaid quote uses the domestic commodity code and component map", async () => {
    const consoleCall = consoleCallMock({ orderLines: [] });

    await fetchTrainUnitPrice(consoleCall, { specCode: "MTU1", count: 1 });

    expect(consoleCall).toHaveBeenCalledWith(QUERY_ORDER_PRICE_API, {
      cssOrderReq: {
        chargeType: "POSTPAY",
        orderType: "BUY",
        pricingCycle: "Hour",
        commodityCode: "sfm_training_public_cn",
        duration: 1,
        components: [
          [
            { code: "training_units_type", name: "训练单元类型", value: "MTU1" },
            { code: "training_units_num", name: "训练单元数量", value: "1" },
            { code: "service_site", name: "服务地域", value: "asia-pacific-china" },
          ],
        ],
      },
    });
  });

  test("international site switches the commodity code, component code and service site", async () => {
    const consoleCall = consoleCallMock({ orderLines: [] });

    await fetchTrainUnitPrice(consoleCall, {
      specCode: "MTU2",
      count: 2,
      region: "ap-southeast-1",
      site: "international",
    });

    const [api, request] = consoleCall.mock.calls[0] as unknown as [
      string,
      { cssOrderReq: { commodityCode: string; components: unknown[] } },
    ];
    expect(api).toBe(QUERY_ORDER_PRICE_API);
    const cssOrderReq = request.cssOrderReq;
    expect(cssOrderReq.commodityCode).toBe("sfm_training_public_intl");
    const components = cssOrderReq.components[0] as { code: string; value: string }[];
    expect(components[0]).toMatchObject({ code: "training_units_spec", value: "MTU2" });
    expect(components[2]).toMatchObject({ code: "service_site", value: "international" });
  });

  test("parseTrainUnitPrice reads originUnitFee in cents from the training_units_num module", () => {
    const price = parseTrainUnitPrice(
      {
        orderLines: [
          {
            moduleInstance: [
              { moduleCode: "training_units_type", originUnitFee: "0" },
              { moduleCode: "training_units_num", originUnitFee: "26118" },
            ],
          },
        ],
      },
      { specCode: "MTU1", count: 1, commodityCode: "sfm_training_public_cn" },
    );
    expect(price.unitPricePerHour).toBe(261.18);
  });

  test("parseTrainUnitPrice falls back to the whole-order tradeAmount", () => {
    const price = parseTrainUnitPrice(
      { orderLines: [], tradeAmount: 12 },
      { specCode: "MTU1", count: 2, commodityCode: "sfm_training_public_cn" },
    );
    // tradeAmount covers the whole order (2 units × 1 hour) → 6 per unit hour.
    expect(price.unitPricePerHour).toBe(6);
  });

  test("fetchTrainingModelPrice keeps the query wrapper contract", async () => {
    const consoleCall = consoleCallMock({ price: "0.0012", priceUnit: "元/千Token" });

    const priceInfo = await fetchTrainingModelPrice(consoleCall, "qwen3-8b");

    expect(consoleCall).toHaveBeenCalledWith(TRAINING_MODEL_PRICE_API, {
      query: { type: 0, modelId: "qwen3-8b" },
    });
    expect(priceInfo.priceUnit).toBe("元/千Token");
  });
});
