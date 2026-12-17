import { httpTransport, type LocalizedText } from "bailian-cli-core";
import { afterEach, expect, test, vi } from "vite-plus/test";
import catalog from "../src/commands/token-plan/catalog.ts";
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
    teamQuote?: (values: Record<string, string>) => unknown;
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
    if (params.commodityCode === "sfm_tokenplanteams_dp_cn") {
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
        offers?.teamQuote?.(values) ?? { code: 400, message: "quote unavailable" },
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

async function run(flags: { edition?: string; includeModels?: boolean }, consoleSite = "domestic") {
  const result = vi.fn();
  await catalog.run({
    settings: { consoleSite, timeout: 5, output: "text" },
    flags,
    client: {},
    localize: (label: LocalizedText) => (typeof label === "string" ? label : label["en-US"]),
    output: { result, debug: vi.fn() },
  } as never);
  return result.mock.calls[0]!;
}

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
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(data.editions).toEqual([{ edition: "team", total: 1 }]);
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
