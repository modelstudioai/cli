import {
  buildSettings,
  Client,
  httpTransport,
  REGIONS,
  type LocalizedText,
} from "bailian-cli-core";
import { afterEach, expect, test, vi } from "vite-plus/test";
import catalog from "../src/commands/token-plan/catalog.ts";
import { subscriptionRequest } from "../src/commands/token-plan/harness-quota.ts";
import { personalRequests } from "../src/commands/token-plan/personal-offers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

type Input = { edition: string; pageNo: number; pageSize: number };

function gateway(
  reply: (input: Input) => unknown,
  offers?: {
    commodity?: unknown;
    periods?: string[];
    teamQuote?: (values: Record<string, string>, period: string) => unknown;
    quote?: (tier: string, period: string) => unknown;
    stock?: (tier: string) => unknown;
  },
) {
  return vi.spyOn(httpTransport, "fetch").mockImplementation(async (_url, init) => {
    const headers = new Headers(init?.headers);
    expect(headers.has("authorization")).toBe(false);
    expect(headers.has("cookie")).toBe(false);
    const body = typeof init?.body === "string" ? init.body : "";
    const params = JSON.parse(new URLSearchParams(body).get("params")!);
    if (["sfm_tokenplanteams_dp_cn", "sfm_tokenplanteams_dp_intl"].includes(params.commodityCode)) {
      if (!params.components)
        return Response.json(offers?.commodity ?? { code: 403, message: "commodity unavailable" });
      const spec = params.components.find(
        (c: { componentCode: string }) => c.componentCode === "subscription_spec",
      );
      const values = Object.fromEntries(
        spec.instanceProperty.map(({ code, value }: { code: string; value: string }) => [
          code,
          value,
        ]),
      );
      return Response.json(
        offers?.teamQuote?.(values, params.duration + ":" + params.pricingCycle) ?? {
          code: 400,
          message: "quote unavailable",
        },
      );
    }
    if (params.commodityCode) {
      if (!params.components)
        return Response.json({
          code: 200,
          data: {
            viewModel: { id: params.commodityCode },
            components: {
              ord_time: { ord_time: (offers?.periods ?? ["1:Month"]).map((value) => ({ value })) },
            },
          },
        });
      const tier = params.components[0].instanceProperty[0].value;
      return Response.json(
        offers?.quote?.(tier, params.duration + ":" + params.pricingCycle) ?? {
          code: "400",
          message: "quote failed",
        },
      );
    }
    if (params.Api === "zeldaEasy.broadscope-bailian.codingPlan.queryCodingPlanSaleStatus") {
      const tier = params.Data.queryCodingPlanSaleStatusRequest.commodityType;
      return Response.json({
        data: {
          DataV2: {
            data: {
              data:
                offers?.stock?.(tier) ??
                (params.Data.queryCodingPlanSaleStatusRequest.commodityCode ===
                "sfm_tokenplanteams_dp_cn"
                  ? { saleStatus: true }
                  : {}),
            },
          },
        },
      });
    }
    expect(params.Api).toBe(
      "zeldaHttp.dashscopeModel./zelda/api/v1/modelCenter/listTokenPlanModels",
    );
    return Response.json({ data: { DataV2: { data: reply(params.Data.input) } } });
  });
}

async function run(
  flags: {
    edition?: string;
    includeModels?: boolean;
    anonymous?: boolean;
    region?: "cn-beijing" | "ap-southeast-1";
  },
  consoleSite?: "domestic" | "international",
  client: { baseUrl?: string; prepareConsoleCredential?: unknown; console?: unknown } = {},
  locale: "en-US" | "zh-CN" = "en-US",
) {
  const result = vi.fn();
  const debug = vi.fn();
  const baseUrl = client.baseUrl ?? REGIONS.cn;
  const settings = buildSettings({
    flags: { consoleSite, timeout: 5, output: "text" },
    env: {},
    file: {},
  });
  const publicClient = new Client({
    settings,
    baseUrl,
    identity: { binName: "bl", clientName: "fixture", version: "test", npmPackage: "fixture" },
    debug,
  });
  await catalog.run({
    settings,
    flags,
    client: { baseUrl, consoleAnonymous: publicClient.consoleAnonymous, ...client },
    localize: (label: LocalizedText) => (typeof label === "string" ? label : label[locale]),
    output: { result, debug },
  } as never);
  const [data, view] = result.mock.calls[0]!;
  return [data, view, debug] as const;
}

test.each([
  [REGIONS.intl, undefined, "ap-southeast-1", "bailian-singapore-cs.alibabacloud.com"],
  [REGIONS.intl, "cn-beijing", "cn-beijing", "bailian-cs.console.aliyun.com"],
  [REGIONS.cn, "ap-southeast-1", "ap-southeast-1", "bailian-singapore-cs.alibabacloud.com"],
] as const)(
  "public Zelda catalog follows %s with region %s",
  async (baseUrl, region, expected, host) => {
    const fetch = gateway(() => ({ data: { total: 0, list: [] } }));
    const [data, , debug] = await run({ edition: "team", anonymous: true, region }, undefined, {
      baseUrl,
    });
    expect(data.region).toBe(expected);
    const [url, init] = fetch.mock.calls.find(
      ([input]) => typeof input === "string" && input.includes("/cli/api.json"),
    )!;
    expect(url).toMatch(`https://${host}/cli/api.json?`);
    const form = new URLSearchParams(init?.body as string);
    expect(form.get("region")).toBe(expected);
    expect(JSON.parse(form.get("params")!).Data.cornerstoneParam.cli).toEqual({
      channel: "bailian-cli",
      tags: { t1: "public", t2: "bl", t3: "test" },
    });
    expect(debug).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ url: expect.stringContaining(host) }),
      }),
    );
  },
);

test("summary reads only the first page of each edition and preserves zero", async () => {
  const fetch = gateway(({ edition }) => ({
    data: { total: edition === "PERSONAL" ? 101 : 0, list: [] },
  }));
  const [data, view] = await run({});
  expect(fetch).toHaveBeenCalledTimes(12);
  expect(data.editions).toMatchObject([
    { edition: "personal", total: 101 },
    { edition: "team", total: 0 },
  ]);
  expect(view.text).toContain("Team (0)");
});

test("anonymous model pages retain API metadata, order and localized names", async () => {
  const fetch = gateway(({ pageNo, edition }) => {
    expect(edition).toBe("TEAM");
    const model =
      pageNo === 1
        ? { modelId: "first", name: '{"en-US":"First","zh-CN":"首个"}', capabilities: ["text"] }
        : { modelId: "second" };
    return { data: { total: 2, list: [model] } };
  });
  const [data, view] = await run({ edition: "team", includeModels: true });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(data.editions[0].models).toEqual([
    { modelId: "first", name: "First", capabilities: ["text"] },
    { modelId: "second" },
  ]);
  expect(view.text).toContain("first  First");
  expect(data.errors).toMatchObject([{ source: "commodity", message: "commodity unavailable" }]);
});

test("one service error leaves the successful edition visible", async () => {
  gateway(({ edition }) =>
    edition === "TEAM"
      ? { success: false, errorCode: "Denied", message: "original message" }
      : { data: { total: 0, list: [] } },
  );
  const [data, view] = await run({ edition: "all", includeModels: true });
  expect(data.editions).toMatchObject([{ edition: "personal", total: 0, models: [] }]);
  expect(data.errors[0].edition).toBe("team");
  expect(view.text).toContain("original message");
});

test("a repeated page fails instead of looping or reporting an incomplete list", async () => {
  const fetch = gateway(() => ({ data: { total: 2, list: [{ modelId: "same" }] } }));
  await expect(run({ edition: "team", includeModels: true })).rejects.toThrow("Inconsistent");
  expect(fetch).toHaveBeenCalledTimes(3);
});

test("missing model counts are not treated as zero", async () => {
  gateway(() => ({ data: { list: [] } }));
  await expect(run({})).rejects.toThrow("Invalid Token Plan");
});

test("international offers use the Singapore region and international commodity for both APIs", () => {
  const [request] = personalRequests({ consoleSite: "international" });
  expect(request?.quote.region).toBe("ap-southeast-1");
  expect(request?.quote.params.commodityCode).toBe("sfm_tokenplansolo_public_intl");
  expect(request?.stock.data.queryCodingPlanSaleStatusRequest.commodityCode).toBe(
    "sfm_tokenplansolo_public_intl",
  );
});

function quote(tier: string, amount = 1950) {
  const item = {
    promotionDetails: [{ promotionResultKey: "offer", discount: 4050 }],
    moduleResults: [{ moduleAttributeMap: { subscription_type: tier } }],
    price: { totalPrice: 6000, discountedTotalPrice: amount },
    settlement: { pricingCurrency: "CNY" },
  };
  return {
    code: "200",
    data: {
      price: {
        promotionResults: [
          { promotionKey: "offer", promotionName: "Seasonal", promType: "discount" },
          { promotionKey: "different", promotionName: "Excluded" },
        ],
        articleItemResults: [item],
      },
    },
  };
}

function signedIn(subscription: unknown) {
  return {
    prepareConsoleCredential: vi.fn(async () => ({ site: "domestic" })),
    console: vi.fn(async (api: string, _data: unknown) => {
      if (api !== subscriptionRequest(false).api) return { items: [] };
      if (subscription instanceof Error) throw subscription;
      return subscription;
    }),
  };
}

test("personal offers explain current, lower and higher tiers in JSON and the Chinese table", async () => {
  gateway(() => ({ data: { total: 0, list: [] } }), {
    quote: (tier) => quote(tier),
    stock: () => ({ saleStatus: true }),
  });
  const client = signedIn({ status: "VALID", specCode: "standard" });
  const [data, view] = await run({ edition: "personal" }, "domestic", client, "zh-CN");
  const request = subscriptionRequest(false);
  expect(client.console).toHaveBeenCalledWith(request.api, request.data);
  const offers = data.editions[0].offers;
  expect(offers).toMatchObject([
    {
      tier: "lite",
      eligibility: {
        status: "unavailable",
        purchasable: false,
        reasonCode: "DOWNGRADE_NOT_SUPPORTED",
        source: "client_inferred",
        reason: expect.stringContaining("降级"),
      },
    },
    { tier: "essential", eligibility: { status: "unavailable", purchasable: false } },
    { tier: "standard", eligibility: { status: "subscribed", purchasable: false } },
    { tier: "pro", eligibility: { status: "upgrade", purchasable: true } },
  ]);
  expect(view.text).toMatch(/购买状态.*原因/);
  expect(view.text).toMatch(/Lite.*不可购买.*降级/);
  expect(view.text).toMatch(/Standard.*已订阅/);
  expect(view.text).toMatch(/Pro.*可升级/);
});

test("personal purchases require both stock and a quote when no subscription is active", async () => {
  gateway(() => ({ data: { total: 0, list: [] } }), {
    quote: (tier) => (tier === "pro" ? { code: 403, message: "no quote" } : quote(tier, 0)),
    stock: (tier) => (tier === "standard" ? {} : { saleStatus: tier !== "lite" }),
  });
  const [data, view] = await run(
    { edition: "personal" },
    "domestic",
    signedIn({ status: "INVALID" }),
  );
  expect(data.editions[0].offers).toMatchObject([
    { tier: "lite", eligibility: { status: "unavailable", purchasable: false } },
    { tier: "essential", eligibility: { status: "purchasable", purchasable: true } },
    { tier: "standard", eligibility: { status: "unknown", purchasable: null } },
    { tier: "pro", eligibility: { status: "unknown", purchasable: null } },
  ]);
  expect(view.text).toMatch(/Purchase.*Reason/);
});

test("anonymous, failed and unrecognized subscriptions never imply purchase eligibility", async () => {
  gateway(() => ({ data: { total: 0, list: [] } }), {
    quote: (tier) => quote(tier),
    stock: () => ({ saleStatus: true }),
  });
  const client = signedIn({ status: "INVALID" });
  const [anonymous] = await run({ edition: "personal", anonymous: true }, "domestic", client);
  expect(client.prepareConsoleCredential).not.toHaveBeenCalled();
  expect(client.console).not.toHaveBeenCalled();
  const [failed] = await run({ edition: "personal" }, "domestic", signedIn(new Error("offline")));
  const [unknown] = await run(
    { edition: "personal" },
    "domestic",
    signedIn({ status: "VALID", specCode: "future-tier" }),
  );
  for (const data of [anonymous, failed, unknown]) {
    expect(data.editions[0].offers).toHaveLength(4);
    for (const offer of data.editions[0].offers) {
      expect(offer.eligibility).toMatchObject({ status: "unknown", purchasable: null });
    }
  }
});

test("personal offers match tiers, preserve zero and separate quote and stock failures", async () => {
  const fetch = gateway(() => ({ data: { total: 1, list: [] } }), {
    quote: (tier) => {
      if (tier === "essential") return quote("lite");
      if (tier === "pro") return { code: "403", message: "price unavailable" };
      return quote(tier, tier === "standard" ? 0 : 1950);
    },
    stock: (tier) => (tier === "standard" ? {} : { saleStatus: tier !== "lite" }),
  });
  const [data, view] = await run({ edition: "personal" });
  expect(fetch).toHaveBeenCalledTimes(10);
  expect(data.checks).toContainEqual(
    expect.objectContaining({
      source: "buyer",
      reasonCode: "ACCOUNT_QUOTE_UNVERIFIED",
      evidence: expect.objectContaining({
        quoteScope: "public",
        actualPrice: null,
        eligibility: null,
        discounts: null,
      }),
    }),
  );
  expect(data.editions[0].offers).toMatchObject([
    {
      tier: "lite",
      saleStatus: false,
      price: {
        catalogPrice: 60,
        discountedPrice: 19.5,
        promotions: [{ name: "Seasonal", discount: 40.5, type: "discount" }],
        scope: "public",
        unit: "subscription",
        stale: null,
        effectiveAt: null,
        expiresAt: null,
        currency: "CNY",
        source: "QueryOrderLight",
        period: "month",
        fetchedAt: expect.any(String),
      },
    },
    { tier: "essential", saleStatus: true, price: null },
    { tier: "standard", saleStatus: null, price: { discountedPrice: 0 } },
    { tier: "pro", saleStatus: true, price: null },
  ]);
  expect(data.errors).toMatchObject([
    { tier: "essential", source: "price" },
    { tier: "standard", source: "stock" },
    { tier: "pro", source: "price", message: "price unavailable" },
  ]);
  expect(view.text).toContain("CNY 19.50");
  expect(view.text).toContain("Sold out");
  expect(view.text).toContain("Unknown");
});

test("model failure preserves personal offers and never labels missing models as zero", async () => {
  gateway(() => ({ success: false, message: "model error" }), {
    quote: (tier) => quote(tier),
    stock: () => ({ saleStatus: true }),
  });
  const [data] = await run({ edition: "personal" });
  expect(data.editions[0].total).toBeNull();
  expect(data.editions[0].offers).toHaveLength(4);
  expect(data.errors).toMatchObject([{ source: "models" }]);
});

const commodity = {
  code: 200,
  data: {
    viewModel: { id: "sfm_tokenplanteams_dp_cn", name: "Team" },
    componentsMeta: {},
    components: {
      offering_type: { offering_type: [{ value: "total" }] },
      showtime: { showtime: [{ value: "now" }] },
      ord_time: { ord_time: [{ value: "1:Month" }, { value: "1:Year" }] },
      subscription_spec: {
        plan_type: ["custom", "bad", "missing"].map((value) => ({
          value,
          text: value.toUpperCase(),
        })),
        quota_cycle: [{ value: "byDynamicMonth" }],
      },
    },
    constraint: { credit_value: { plan_type: { custom: ["12345"], bad: ["67890"] } } },
  },
};
test("team tiers and monthly credits are dynamic, mismatched quotes and missing credits stay isolated", async () => {
  const fetch = gateway(() => ({ data: { total: 5, list: [] } }), {
    commodity,
    teamQuote: (values) => ({
      code: 200,
      data: {
        price: {
          articleItemResults: [
            {
              moduleResults: [
                {
                  moduleAttributeMap: {
                    ...values,
                    seat_num: values.plan_type === "bad" ? "2" : "1",
                  },
                },
              ],
              price: { quantity: 1, totalPrice: 12300, discountedTotalPrice: 0 },
              settlement: { pricingCurrency: "CNY" },
            },
          ],
        },
      },
    }),
  });
  const [data, view] = await run({ edition: "team" });
  expect(fetch).toHaveBeenCalledTimes(9);
  expect(data.editions[0].offers).toMatchObject([
    {
      tier: "custom",
      creditsPerSeatPerMonth: 12345,
      prices: { year: { period: "year", discountedPrice: 0 } },
      price: { catalogPrice: 123, discountedPrice: 0 },
    },
    { tier: "bad", price: null },
    { tier: "missing", creditsPerSeatPerMonth: null, price: null },
  ]);
  expect(data.errors).toMatchObject([
    { tier: "bad", source: "price" },
    { tier: "bad", source: "price.year" },
    { tier: "missing", source: "commodity" },
  ]);
  expect(view.text).toContain("12,345");
  expect(view.text).toContain("CNY 0.00");
  expect(view.text).not.toMatch(/Purchase.*Reason/);
  expect(data.editions[0].offers[0]).not.toHaveProperty("eligibility");
});
test("team specifications survive model and price failures", async () => {
  gateway(() => ({ success: false, message: "model failure" }), { commodity });
  const [data] = await run({ edition: "team" });
  expect(data.editions[0]).toMatchObject({
    total: null,
    offers: expect.arrayContaining([
      expect.objectContaining({ tier: "custom", creditsPerSeatPerMonth: 12345, price: null }),
    ]),
  });
  expect(data.errors[1].message).toBe("quote unavailable");
});
test("international team discovery never queries the domestic product", async () => {
  const fetch = gateway(() => ({ data: { total: 1, list: [] } }));
  const [data] = await run({ edition: "team" }, "international");
  expect(fetch).toHaveBeenCalledTimes(7);
  expect(data.editions[0]).toMatchObject({
    edition: "team",
    total: 1,
    offers: expect.arrayContaining([expect.objectContaining({ tier: "standard", price: null })]),
  });
  for (const [, init] of fetch.mock.calls) {
    const params = JSON.parse(
      new URLSearchParams(typeof init?.body === "string" ? init.body : "").get("params")!,
    );
    if (params.commodityCode) expect(params.commodityCode).toBe("sfm_tokenplanteams_dp_intl");
  }
});
test("personal period quotes isolate failures and keep monthly prices compatible", async () => {
  const fetch = gateway(() => ({ data: { total: 1, list: [] } }), {
    periods: ["1:Year", "1:Month", "3:Month"],
    stock: () => ({ saleStatus: true }),
    quote: (tier, period) =>
      period === "3:Month"
        ? { code: 403, message: "no quarter" }
        : quote(tier, period === "1:Year" ? 12345 : 900),
  });
  const [data, view] = await run({ edition: "personal" });
  expect(fetch).toHaveBeenCalledTimes(18);
  const offers = data.editions[0].offers;
  expect(
    offers.map((o: { referenceCreditsPerMonth: number }) => o.referenceCreditsPerMonth),
  ).toEqual([20000, 45000, 80000, 200000]);
  expect(offers[0].prices).toMatchObject({
    month: { discountedPrice: 9 },
    quarter: null,
    year: { period: "year", discountedPrice: 123.45 },
  });
  expect(offers[0].price).toEqual(offers[0].prices.month);
  expect(data.errors[0]).toMatchObject({ source: "price.quarter", message: "no quarter" });
  expect(view.text).toContain("CNY 123.45");
});
test("international offers omit domestic reference grants and unverified billing periods", async () => {
  const fetch = gateway(() => ({ data: { total: 1, list: [] } }), {
    quote: (tier) => quote(tier),
    stock: () => ({ saleStatus: true }),
  });
  const [data] = await run({ edition: "personal" }, "international");
  expect(fetch).toHaveBeenCalledTimes(9);
  expect(data.editions[0].offers[0]).not.toHaveProperty("referenceCreditsPerMonth");
  expect(Object.keys(data.editions[0].offers[0].prices)).toEqual(["month"]);
});
function internationalQuote(values: Record<string, string>, period: string, currency = "USD") {
  const price = { standard: 3000, pro: 10000, max: 20000 }[values.plan_type]!;
  const months = period === "12:Month" ? 12 : 1;
  return {
    code: 200,
    data: {
      price: {
        articleItemResults: [
          {
            moduleResults: [{ moduleAttributeMap: values }],
            price: {
              quantity: 1,
              totalPrice: price * months,
              discountedTotalPrice: price * months,
            },
            settlement: { pricingCurrency: currency },
          },
        ],
      },
    },
  };
}
test("international team prices use live USD quotes, explicit factors and full-period totals", async () => {
  const fetch = gateway(() => ({ data: { total: 1, list: [] } }), {
    teamQuote: internationalQuote,
  });
  const [data, view] = await run({ edition: "team" }, "international");
  expect(data.errors).toEqual([]);
  expect(data.quotaWindows.team).toHaveLength(3);
  for (const window of data.quotaWindows.team) {
    expect(window).toMatchObject({
      source: "verifiedProductConfiguration",
      checkedAt: "2026-12-21",
    });
  }
  expect(data.checks).toContainEqual(
    expect.objectContaining({ source: "quotaWindows", reasonCode: "CONFIGURATION_REFERENCE" }),
  );
  expect(view.text).toContain("International team quotes exclude tax");
  expect(data.editions[0].offers).toMatchObject([
    {
      tier: "standard",
      price: { catalogPrice: 30, currency: "USD" },
      prices: { year: { catalogPrice: 360, period: "year" } },
      configurationSource: { source: "verifiedProductConfiguration" },
    },
    { tier: "pro", price: { catalogPrice: 100 }, prices: { year: { catalogPrice: 1200 } } },
    { tier: "max", price: { catalogPrice: 200 }, prices: { year: { catalogPrice: 2400 } } },
  ]);
  expect(data.warnings.map((row: { reasonCode: string }) => row.reasonCode)).not.toContain(
    "REGIONAL_PRICE_UNVERIFIED",
  );
  for (const [, init] of fetch.mock.calls) {
    const form = new URLSearchParams(typeof init?.body === "string" ? init.body : ""),
      params = JSON.parse(form.get("params")!);
    if (params.commodityCode) {
      expect(form.get("action")).toBe("QueryOrderLight");
      expect(form.get("region")).toBe("ap-southeast-1");
      expect(params.components[0].instanceProperty).toContainEqual({
        code: "priceType",
        name: "priceType",
        value: "monthPrice",
      });
    }
  }
});
test("domestic team quota windows retain their live commodity source", async () => {
  const configured = structuredClone(commodity);
  configured.data.components.subscription_spec.plan_type = [{ value: "custom", text: "CUSTOM" }];
  gateway(() => ({ data: { total: 1, list: [] } }), { commodity: configured });
  const [data] = await run({ edition: "team" });
  expect(data.quotaWindows.team).toEqual([
    {
      tier: "custom",
      cycle: "byDynamicMonth",
      amount: 12345,
      unit: "Credits/seat",
      source: "GetCommodity",
    },
  ]);
  expect(data.checks).toContainEqual(
    expect.objectContaining({ source: "quotaWindows", reasonCode: "REPORTED" }),
  );
});
test("catalog help describes international prices and tax in both languages", () => {
  expect(catalog.notes).toContainEqual(
    expect.objectContaining({
      "en-US": expect.stringContaining("monthly and annual USD quotes per seat, before tax"),
      "zh-CN": expect.stringContaining("国际站团队版支持单席月付、年付美元报价，不含税"),
    }),
  );
  expect(JSON.stringify(catalog.notes)).not.toMatch(/list models only|国际站团队版仅查询模型/);
});
test("international quotes isolate missing annual prices and reject wrong currencies and specifications", async () => {
  gateway(() => ({ data: { total: 1, list: [] } }), {
    teamQuote: (values, period) => {
      if (values.plan_type === "standard" && period === "12:Month")
        return { code: 400, message: "year unavailable" };
      if (values.plan_type === "pro") return internationalQuote(values, period, "CNY");
      return internationalQuote(
        { ...values, seat_num: values.plan_type === "max" ? "2" : "1" },
        period,
      );
    },
  });
  const [data] = await run({ edition: "team" }, "international");
  expect(data.editions[0].offers).toMatchObject([
    { tier: "standard", price: { currency: "USD" }, prices: { year: null } },
    { tier: "pro", price: null, prices: { year: null } },
    { tier: "max", price: null },
  ]);
  expect(data.errors).toHaveLength(5);
  expect(data.warnings.map((row: { reasonCode: string }) => row.reasonCode)).toContain(
    "REGIONAL_PRICE_UNVERIFIED",
  );
});
test("international team dry-run includes exact factors and twelve-month annual requests with zero network calls", async () => {
  const fetch = gateway(() => ({}));
  const result = vi.fn();
  await catalog.run({
    settings: { consoleSite: "international", timeout: 5, dryRun: true },
    flags: { edition: "team", anonymous: true },
    client: {},
    localize: (value: LocalizedText) => (typeof value === "string" ? value : value["en-US"]),
    output: { result },
  } as never);
  const requests = result.mock.calls[0][0].requests;
  const quotes = requests.filter(
    (request: { params?: { commodityCode?: string } }) => request.params?.commodityCode,
  );
  expect(quotes).toHaveLength(6);
  expect(
    quotes.filter((request: { params: { duration: string } }) => request.params.duration === "12"),
  ).toHaveLength(3);
  expect(
    quotes.every(
      (request: { params: { pricingCycle: string }; dependsOn: string }) =>
        request.params.pricingCycle === "Month" &&
        request.dependsOn === "verifiedProductConfiguration",
    ),
  ).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
});
