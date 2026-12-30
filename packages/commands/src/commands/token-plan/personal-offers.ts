import { safeMessage } from "./privacy.ts";
import type { TeamOffer } from "./team-offers.ts";
import {
  BailianError,
  type ConsoleCall,
  type LocalizedText,
  type Settings,
  unwrapConsoleResponse,
} from "bailian-cli-core";
import { renderBoxTable } from "bailian-cli-runtime";
import {
  paymentGateway,
  monthlyPurchase,
  paymentData,
  periods,
  quotePeriods,
  type OrderTime,
  type Prices,
} from "./catalog-pricing.ts";

export const STOCK_API = "zeldaEasy.broadscope-bailian.codingPlan.queryCodingPlanSaleStatus";
const TIERS = ["lite", "essential", "standard", "pro"] as const;
type Tier = (typeof TIERS)[number];

// Domestic plan card copy, checked 2026-12-17. Actual account grants come from status.
const referenceCredits: Record<Tier, number> = {
  lite: 20000,
  essential: 45000,
  standard: 80000,
  pro: 200000,
};
export function personalCommodity(settings: Settings) {
  return {
    ...paymentGateway(settings, "GetCommodity"),
    params: {
      commodityCode: "sfm_tokenplansolo_public_cn",
      orderType: "BUY",
      channel: "commonbuy",
    },
  };
}
export async function personalPeriods(
  request: ReturnType<typeof personalCommodity> | undefined,
  timeout: number,
) {
  try {
    if (!request) return { available: periods(), errors: [] };
    const spec = await paymentData<{
      viewModel?: { id: string };
      components?: { ord_time?: OrderTime };
    }>(request, timeout);
    if (
      spec?.viewModel?.id !== request.params.commodityCode ||
      !spec?.components?.ord_time?.ord_time?.length
    )
      throw new BailianError("Missing personal billing cycles. / 未返回个人版付款周期。");
    return { available: periods(spec.components.ord_time), errors: [] };
  } catch (error) {
    return {
      available: periods(),
      errors: [
        {
          edition: "personal" as const,
          source: "commodity",
          message: safeMessage(error),
        },
      ],
    };
  }
}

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
    // Monthly base configuration for the supported purchase periods. No order is submitted.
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

export async function loadOffer(
  call: ConsoleCall,
  request: Request,
  timeout: number,
  available: ReturnType<typeof periods>,
) {
  const tier = request.tier;
  const [quotes, stock] = await Promise.all([
    quotePeriods(request.quote, timeout, { subscription_type: tier }, available),
    queryStock(call, request)
      .then((value) => ({ value, errors: [] }))
      .catch((error: unknown) => ({
        value: null,
        errors: [{ source: "stock", message: safeMessage(error) }],
      })),
  ]);
  return {
    offer: {
      tier,
      price: quotes.price,
      prices: quotes.prices,
      saleStatus: stock.value,
      ...(request.quote.params.commodityCode === "sfm_tokenplansolo_public_cn"
        ? {
            referenceCreditsPerMonth: referenceCredits[tier],
            creditsSource: "consolePlanCard",
            creditsAsOf: "2026-12-17",
          }
        : {}),
    },
    errors: [...quotes.errors, ...stock.errors].map((error) => ({
      ...error,
      edition: "personal" as const,
      tier,
    })),
  };
}

type PersonalOffer = Awaited<ReturnType<typeof loadOffer>>["offer"];
type PurchaseStatus = "unknown" | "unavailable" | "subscribed" | "upgrade" | "purchasable";

export function withEligibility(
  offer: PersonalOffer,
  subscription: { status: unknown; specCode: unknown } | null | undefined,
  accountIssue: string | undefined,
  localize: (text: LocalizedText) => string,
) {
  function result(status: PurchaseStatus, reasonCode: string, english: string, chinese: string) {
    return {
      ...offer,
      eligibility: {
        status,
        purchasable: status === "unknown" ? null : status === "purchasable" || status === "upgrade",
        reasonCode,
        reason: localize({ "en-US": english, "zh-CN": chinese }),
        source: "client_inferred",
      },
    };
  }
  const current =
    subscription?.status === "VALID"
      ? TIERS.find((tier) => tier === subscription.specCode)
      : undefined;
  if (current === offer.tier)
    return result("subscribed", "ALREADY_SUBSCRIBED", "Current plan", "当前已订阅");
  if (current && TIERS.indexOf(current) > TIERS.indexOf(offer.tier))
    return result(
      "unavailable",
      "DOWNGRADE_NOT_SUPPORTED",
      `No downgrade from ${title(current)}`,
      `${title(current)} 不支持降级`,
    );
  if (offer.saleStatus === false)
    return result("unavailable", "SOLD_OUT", "Sold out", "当前套餐已售罄");
  if (accountIssue === "ANONYMOUS")
    return result("unknown", accountIssue, "Account check skipped", "已跳过账号查询");
  if (accountIssue === "AUTH_REQUIRED" || accountIssue === "SITE_MISMATCH")
    return result("unknown", accountIssue, "Sign in to this site", "请登录对应站点");
  if (!current && subscription?.status !== "INVALID")
    return result(
      "unknown",
      accountIssue ?? "SUBSCRIPTION_UNKNOWN",
      "Subscription unknown",
      "无法确认订阅状态",
    );
  if (offer.saleStatus !== true)
    return result("unknown", "STOCK_UNKNOWN", "Stock unknown", "无法确认库存");
  if (!Object.values(offer.prices).some(Boolean))
    return result("unknown", "PRICE_UNKNOWN", "No quote", "未获取到报价");
  if (current)
    return result(
      "upgrade",
      "UPGRADE_AVAILABLE",
      `Upgrade from ${title(current)}`,
      `可从 ${title(current)} 升级`,
    );
  return result("purchasable", "AVAILABLE", "In stock, no active plan", "有库存，未订阅");
}

export function renderOffers(
  offers: (ReturnType<typeof withEligibility> | TeamOffer)[],
  localize: (text: LocalizedText) => string,
) {
  const label = (english: string, chinese: string) =>
    localize({ "en-US": english, "zh-CN": chinese });
  const team = offers[0] && "creditsPerSeatPerMonth" in offers[0];
  const personalReference = offers.some((o) => "referenceCreditsPerMonth" in o);
  const quarter = offers.some((o) => "quarter" in o.prices);
  const year = offers.some((o) => "year" in o.prices);
  const hasCredits = team || personalReference;
  const purchaseLabels = {
    unknown: label("Unknown", "待确认"),
    unavailable: label("Unavailable", "不可购买"),
    subscribed: label("Subscribed", "已订阅"),
    upgrade: label("Upgrade", "可升级"),
    purchasable: label("Eligible", "可购买"),
  };
  const lines = renderBoxTable({
    headers: [
      label("Tier", "档位"),
      label("List/mo", "月原价"),
      label("Monthly", "月付"),
      ...(quarter ? [label("Quarterly", "季付")] : []),
      ...(year ? [label("Yearly", "年付")] : []),
      ...(hasCredits
        ? [team ? label("Credits/seat/mo", "额度/席/月") : label("Ref. Credits/mo", "参考额度/月")]
        : []),
      label("Availability", "售卖状态"),
      ...(team ? [] : [label("Purchase", "购买状态"), label("Reason", "原因")]),
    ],
    align: [
      "left",
      "right",
      "right",
      ...(quarter ? ["right" as const] : []),
      ...(year ? ["right" as const] : []),
      ...(hasCredits ? ["right" as const] : []),
      "left",
      ...(team ? [] : ["left" as const, "left" as const]),
    ],
    rows: offers.map((offer) => {
      const amount = (
        price: Prices["month"],
        field: "catalogPrice" | "discountedPrice" = "discountedPrice",
      ) => (price?.[field] == null ? "—" : price.currency + " " + price[field].toFixed(2));
      const { prices } = offer;
      const amounts = [
        amount(prices.month, "catalogPrice"),
        amount(prices.month),
        ...(quarter ? [amount(prices.quarter)] : []),
        ...(year ? [amount(prices.year)] : []),
      ];
      if ("creditsPerSeatPerMonth" in offer)
        return [
          offer.name,
          ...amounts,
          offer.creditsPerSeatPerMonth?.toLocaleString("en-US") ?? "—",
          offer.saleStatus == null
            ? label("Unknown", "未知")
            : offer.saleStatus
              ? label("Available", "可售")
              : label("Sold out", "售罄"),
        ];
      const status =
        offer.saleStatus === null
          ? label("Unknown", "未知")
          : offer.saleStatus
            ? label("Available", "可售")
            : label("Sold out", "售罄");
      return [
        title(offer.tier),
        ...amounts,
        ...(personalReference
          ? [offer.referenceCreditsPerMonth?.toLocaleString("en-US") ?? "—"]
          : []),
        status,
        purchaseLabels[offer.eligibility.status],
        offer.eligibility.reason,
      ];
    }),
  });
  return [
    ...(team ? [label("Prices per seat · Monthly Credits", "单席报价 · 每月额度（Credits）")] : []),
    ...lines,
    ...(team
      ? []
      : [
          label(
            "Purchase estimates are per tier. Confirm the billing cycle and final eligibility on Buy.",
            "购买状态按档位预估，计费周期和最终购买资格以购买页为准。",
          ),
        ]),
    ...(personalReference
      ? [
          label(
            "Monthly Credits are plan card references (2026-12-17). Check status for your actual quota.",
            "月度 Credits 参考控制台套餐卡片（2026-12-17），实际额度请查 status。",
          ),
        ]
      : []),
    label(
      "Public quotes only. Check the final price in the console.",
      "匿名报价仅供参考，实际成交价以控制台为准。",
    ),
  ];
}
