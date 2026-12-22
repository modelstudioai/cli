import { safeMessage } from "./privacy.ts";
import {
  BailianError,
  httpTransport,
  requirePreConsoleOrigin,
  type Settings,
} from "bailian-cli-core";
import { resolveConsoleOrigin } from "../auth/login-console.ts";
const PRODUCT = "occa-payment-aliyun";
const ACTION = "QueryOrderLight";

export function paymentGateway(
  settings: Pick<Settings, "consoleSite" | "preControlPlane">,
  action: "GetCommodity" | "QueryOrderLight",
) {
  const site = settings.consoleSite ?? "domestic";
  const international = site === "international";
  const region = international ? "ap-southeast-1" : "cn-beijing";
  const origin = settings.preControlPlane
    ? requirePreConsoleOrigin(settings.preControlPlane, { site, region })
    : resolveConsoleOrigin(site);
  return {
    endpoint: `${origin}/data/publicCustom.json?product=${PRODUCT}&action=${action}`,
    region: international ? region : "cn-hangzhou",
  };
}
export function monthlyPurchase(
  commodityCode: string,
  commodityName: string,
  international = false,
) {
  return {
    commodityCode,
    specCode: commodityCode,
    commodityName,
    chargeType: "PREPAY",
    chargeTypeTitle: international ? "Prepaid" : "预付费",
    autoRenew: false,
    orderType: "BUY",
    quantity: 1,
    orderParams: {},
    pricingCycle: "Month",
    duration: "1",
    pricingCycleTitle: "个月",
    config: {},
    isMainDataMode: "",
    couponForSpecItem: false,
    couponNum: "",
  };
}
type PaymentRequest = ReturnType<typeof paymentGateway> & { params: object };
interface QuoteItem {
  promotionDetails?: { promotionResultKey?: string; discount?: number }[];
  moduleResults?: { moduleAttributeMap?: Record<string, string> }[];
  settlement?: { pricingCurrency?: string; settlementCurrency?: string };
  price?: { quantity?: number; totalPrice?: number; discountedTotalPrice?: number };
}

function majorUnits(amount?: number) {
  return typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0
    ? amount / 100
    : null;
}

export async function paymentData<T>(
  quote: PaymentRequest,
  timeout: number,
): Promise<T | undefined> {
  const action = new URL(quote.endpoint).searchParams.get("action")!;
  const response = await httpTransport.fetch(quote.endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(timeout * 1000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      product: PRODUCT,
      action,
      region: quote.region,
      language: "en-US",
      params: JSON.stringify(quote.params),
    }).toString(),
  });
  const payload = (await response.json().catch(() => null)) as {
    code?: string | number;
    message?: string;
    successResponse?: boolean;
    data?: T;
  } | null;
  if (!payload && response.ok) throw new BailianError("Invalid payment response. / 计价响应无效。");
  if (!response.ok || String(payload?.code) !== "200" || payload?.successResponse === false) {
    throw new BailianError(payload?.message || `${action} HTTP ${response.status}`);
  }

  return payload?.data;
}
export async function queryPrice(
  quote: PaymentRequest,
  timeout: number,
  expected: Record<string, string>,
  period: BillingPeriod = "month",
) {
  const payload = await paymentData<{
    price?: {
      promotionResults?: Record<
        string,
        { promotionKey?: string; promotionName?: string; promType?: string }
      >;
      articleItemResults?: QuoteItem[];
      order?: { currency?: string };
    };
  }>(quote, timeout);
  const price = payload?.price;
  const item = price?.articleItemResults?.find(
    (candidate) =>
      (!expected.seat_num || Number(candidate.price?.quantity) === 1) &&
      candidate.moduleResults?.some((part) =>
        Object.entries(expected).every(([key, value]) => part.moduleAttributeMap?.[key] === value),
      ),
  );
  const currency =
    item?.settlement?.pricingCurrency ||
    item?.settlement?.settlementCurrency ||
    price?.order?.currency;
  const catalogPrice = majorUnits(item?.price?.totalPrice);
  const discountedPrice = majorUnits(item?.price?.discountedTotalPrice);
  if (
    !currency ||
    !/^[A-Z]{3}$/.test(currency) ||
    (catalogPrice === null && discountedPrice === null)
  ) {
    throw new BailianError("Invalid Token Plan quote. / 套餐报价无效。");
  }
  return {
    catalogPrice,
    discountedPrice,
    currency,
    period,
    promotions: (item?.promotionDetails ?? []).flatMap((detail) => {
      const match = Object.values(price?.promotionResults ?? {}).find(
        (row) => row.promotionKey && row.promotionKey === detail.promotionResultKey,
      );
      return match
        ? [
            {
              name: match.promotionName ?? null,
              type: match.promType ?? null,
              discount: majorUnits(detail.discount),
            },
          ]
        : [];
    }),
    source: ACTION,
    scope: "public",
    unit: expected.seat_num ? "seat" : "subscription",
    region: quote.region === "cn-hangzhou" ? "cn-beijing" : quote.region,
    effectiveAt: null,
    expiresAt: null,
    stale: null,
    fetchedAt: new Date().toISOString(),
  };
}

const cycles = {
  month: { pricingCycle: "Month", duration: "1", pricingCycleTitle: "个月" },
  quarter: { pricingCycle: "Month", duration: "3", pricingCycleTitle: "个月" },
  year: { pricingCycle: "Year", duration: "1", pricingCycleTitle: "年" },
} as const;
type BillingPeriod = keyof typeof cycles;
export type Prices = Partial<Record<BillingPeriod, Awaited<ReturnType<typeof queryPrice>> | null>>;
export type OrderTime = { ord_time?: { value: string }[] };
export function periods(options?: OrderTime) {
  const values = options?.ord_time?.map((o) => o.value);
  const supported = (Object.keys(cycles) as BillingPeriod[]).filter((key) =>
    values?.includes(cycles[key].duration + ":" + cycles[key].pricingCycle),
  );
  if (values?.length && !supported.length)
    throw new BailianError("Unsupported billing cycle. / 暂不支持该付款周期。");
  return supported.length ? supported : ["month" as const];
}
function billingCycle(period: BillingPeriod, annualInMonths: boolean) {
  return period === "year" && annualInMonths
    ? { pricingCycle: "Month", duration: "12", pricingCycleTitle: "个月" }
    : cycles[period];
}
export function previewCycles(
  quote: PaymentRequest,
  available: BillingPeriod[],
  annualInMonths = false,
) {
  return available.map((period) => ({
    ...quote,
    dependsOn: "GetCommodity",
    whenSupported: period,
    params: { ...quote.params, ...billingCycle(period, annualInMonths) },
  }));
}
export async function quotePeriods(
  quote: PaymentRequest,
  timeout: number,
  expected: Record<string, string>,
  available: BillingPeriod[],
  annualInMonths = false,
) {
  const prices: Prices = {};
  const errors: { source: string; message: string }[] = [];
  // Limit concurrency to one quote in flight per tier.
  for (const period of available) {
    try {
      prices[period] = await queryPrice(
        { ...quote, params: { ...quote.params, ...billingCycle(period, annualInMonths) } },
        timeout,
        expected,
        period,
      );
    } catch (error) {
      prices[period] = null;
      errors.push({
        source: period === "month" ? "price" : "price." + period,
        message: safeMessage(error),
      });
    }
  }
  return { prices, price: prices.month ?? null, errors };
}
