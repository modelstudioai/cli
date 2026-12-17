import type { TeamOffer } from "./team-offers.ts";
import {
  BailianError,
  type ConsoleCall,
  type LocalizedText,
  type Settings,
  unwrapConsoleResponse,
} from "bailian-cli-core";
import { renderBoxTable } from "bailian-cli-runtime";
import { paymentGateway, monthlyPurchase, queryPrice } from "./catalog-pricing.ts";

const STOCK_API = "zeldaEasy.broadscope-bailian.codingPlan.queryCodingPlanSaleStatus";
const TIERS = ["lite", "essential", "standard", "pro"] as const;
type Tier = (typeof TIERS)[number];

function title(tier: Tier) {
  return tier.charAt(0).toUpperCase() + tier.slice(1);
}

export function personalRequests(settings: Pick<Settings, "consoleSite" | "preControlPlane">) {
  const site = settings.consoleSite ?? "domestic";
  const international = site === "international";
  const region = international ? "ap-southeast-1" : "cn-beijing";
  const commodityCode = international
    ? "sfm_tokenplansolo_public_intl"
    : "sfm_tokenplansolo_public_cn";
  const gateway = paymentGateway(settings, "QueryOrderLight");
  return TIERS.map((tier) => ({
    tier,
    stock: {
      api: STOCK_API,
      data: { queryCodingPlanSaleStatusRequest: { commodityCode, commodityType: tier } },
    },
    // OneConsole prices a one-month purchase configuration. No order is submitted.
    quote: {
      ...gateway,
      params: {
        ...monthlyPurchase(commodityCode, "Token Plan 个人版", international),
        components: [
          {
            componentCode: "subscription_type",
            componentName: "套餐类型",
            instanceProperty: [
              {
                code: "subscription_type",
                name: tier === "lite" ? "基础套餐" : title(tier),
                value: tier,
              },
            ],
          },
          {
            componentCode: "region",
            componentName: "地域",
            instanceProperty: [
              { code: "region", name: international ? "新加坡" : "北京", value: region },
            ],
          },
        ],
      },
    },
  }));
}

type Request = ReturnType<typeof personalRequests>[number];

async function queryStock(call: ConsoleCall, { stock }: Request) {
  const payload = unwrapConsoleResponse(await call(stock.api, stock.data)) as {
    saleStatus?: boolean;
  } | null;
  if (typeof payload?.saleStatus !== "boolean") {
    throw new BailianError("Missing sale status. / 未返回售卖状态。");
  }
  return payload.saleStatus;
}

export async function loadOffer(call: ConsoleCall, request: Request, timeout: number) {
  const [price, stock] = await Promise.allSettled([
    queryPrice(request.quote, timeout, { subscription_type: request.tier }),
    queryStock(call, request),
  ]);
  const errors = [];
  for (const [source, result] of [
    ["price", price],
    ["stock", stock],
  ] as const) {
    if (result.status === "rejected") {
      errors.push({
        edition: "personal" as const,
        tier: request.tier,
        source,
        message: result.reason instanceof Error ? result.reason.message : String(result.reason),
      });
    }
  }
  return {
    offer: {
      tier: request.tier,
      price: price.status === "fulfilled" ? price.value : null,
      saleStatus: stock.status === "fulfilled" ? stock.value : null,
    },
    errors,
  };
}

export function renderOffers(
  offers: Awaited<ReturnType<typeof loadOffer>>["offer"][] | TeamOffer[],
  localize: (text: LocalizedText) => string,
) {
  const label = (english: string, chinese: string) =>
    localize({ "en-US": english, "zh-CN": chinese });
  const team = offers[0] && "creditsPerSeatPerMonth" in offers[0];
  const lines = renderBoxTable({
    headers: [
      label("Tier", "档位"),
      label("List/month", "目录价/月"),
      label("Quote/month", "折后报价/月"),
      team ? label("Credits/seat/month", "额度/席/月") : label("Availability", "售卖状态"),
    ],
    align: ["left", "right", "right", team ? "right" : "left"],
    rows: offers.map((offer) => {
      const { price } = offer;
      const amount = (value?: number | null) =>
        value == null ? "—" : `${price?.currency} ${value.toFixed(2)}`;
      if ("creditsPerSeatPerMonth" in offer)
        return [
          offer.name,
          amount(price?.catalogPrice),
          amount(price?.discountedPrice),
          offer.creditsPerSeatPerMonth?.toLocaleString("en-US") ?? "—",
        ];
      const { saleStatus } = offer;
      const status =
        saleStatus === null
          ? label("Unknown", "未知")
          : saleStatus
            ? label("Available", "可售")
            : label("Sold out", "售罄");
      return [
        title(offer.tier),
        amount(price?.catalogPrice),
        amount(price?.discountedPrice),
        status,
      ];
    }),
  });
  return [
    ...(team ? [label("Per seat per month (Credits)", "单席月价及每月额度（Credits）")] : []),
    ...lines,
    label(
      "Public quotes only. Check the final price in the console.",
      "匿名报价仅供参考，实际成交价以控制台为准。",
    ),
  ];
}
