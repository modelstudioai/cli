import { safeMessage } from "./privacy.ts";
import { BailianError, type Settings } from "bailian-cli-core";
import {
  paymentGateway,
  monthlyPurchase,
  paymentData,
  periods,
  quotePeriods,
  type Prices,
  type OrderTime,
} from "./catalog-pricing.ts";

const domesticCommodity = "sfm_tokenplanteams_dp_cn";
interface Option {
  value: string;
  text: string;
}
interface Commodity {
  viewModel: { id: string; name: string };
  components: {
    ord_time?: OrderTime;
    subscription_spec: { plan_type: Option[]; quota_cycle: Option[] };
    offering_type: { offering_type: Option[] };
    showtime: { showtime: Option[] };
  };
  componentsMeta: Record<string, { name: string }>;
  constraint: { credit_value: { plan_type: Record<string, string[]> } };
}
export function teamRequests(settings: Settings) {
  const international = settings.consoleSite === "international";
  const commodityCode = international ? "sfm_tokenplanteams_dp_intl" : domesticCommodity;
  return {
    commodity: {
      ...paymentGateway(settings, "GetCommodity"),
      params: { commodityCode, orderType: "BUY", channel: "commonbuy" },
    },
    quote: {
      ...paymentGateway(settings, "QueryOrderLight"),
      dependsOn: "GetCommodity",
      perTier: true,
      params: monthlyPurchase(commodityCode, "Token Plan 团队版", international),
    },
  };
}
type TeamOffer = {
  saleStatus?: boolean | null;
  tier: string;
  name: string;
  creditsPerSeatPerMonth: number | null;
  quotaCycle?: string;
  price: NonNullable<Prices["month"]> | null;
  prices: Prices;
  configurationSource?: { source: string; checkedAt: string };
};
type TeamError = { edition: "team"; tier?: string; source: string; message: string };
function failure(error: unknown, source: string, tier?: string): TeamError {
  return {
    edition: "team",
    tier,
    source,
    message: safeMessage(error),
  };
}
export async function loadTeam(
  requests: ReturnType<typeof teamRequests>,
  timeout: number,
): Promise<{ offers: TeamOffer[]; errors: TeamError[] }> {
  if (requests.quote.params.commodityCode === "sfm_tokenplanteams_dp_intl")
    return loadInternationalTeam(requests, timeout);
  try {
    const spec = await paymentData<Commodity>(requests.commodity, timeout);
    const options = spec?.components?.subscription_spec;
    const tiers = options?.plan_type;
    const cycle = options?.quota_cycle?.find((o) => o.value === "byDynamicMonth");
    if (
      !spec ||
      spec.viewModel?.id !== requests.commodity.params.commodityCode ||
      !Array.isArray(tiers) ||
      !tiers.length ||
      tiers.some((t) => !t?.value) ||
      !cycle
    ) {
      throw new BailianError("Invalid team specifications. / 团队版规格无效。");
    }
    const available = periods(spec.components.ord_time).filter((p) => p !== "quarter");
    const results = await Promise.all(
      tiers.map(async ({ value: tier, text }) => {
        const offer: TeamOffer = {
          tier,
          name: text || tier,
          creditsPerSeatPerMonth: null,
          price: null,
          prices: {},
        };
        try {
          const credits = spec.constraint?.credit_value?.plan_type?.[tier]?.[0];
          if (!credits || !/^\d+$/.test(credits) || !Number.isSafeInteger(Number(credits)))
            throw new BailianError("Invalid team credits. / 团队版额度无效。");
          offer.creditsPerSeatPerMonth = Number(credits);
          offer.quotaCycle = cycle.value;
          const expected = {
            plan_type: tier,
            credit_value: credits,
            quota_cycle: cycle.value,
            seat_num: "1",
          };
          const components = ["offering_type", "showtime"].map((key) => {
            const option =
              key === "offering_type"
                ? spec.components.offering_type.offering_type[0]
                : spec.components.showtime.showtime[0];
            if (!option?.value)
              throw new BailianError("Invalid team component. / 团队版商品组件无效。");
            return {
              componentCode: key,
              componentName: spec.componentsMeta[key]?.name ?? key,
              instanceProperty: [{ code: key, name: option.text, value: option.value }],
            };
          });
          components.push({
            componentCode: "subscription_spec",
            componentName: "权益规格",
            instanceProperty: [
              { code: "plan_type", name: offer.name, value: tier },
              { code: "credit_value", name: credits, value: credits },
              { code: "quota_cycle", name: cycle.text, value: cycle.value },
              { code: "seat_num", name: "坐席", value: "1" },
            ],
          });
          const quotes = await quotePeriods(
            {
              ...requests.quote,
              params: { ...requests.quote.params, commodityName: spec.viewModel.name, components },
            },
            timeout,
            expected,
            available,
          );
          offer.price = quotes.price;
          offer.prices = quotes.prices;
          return {
            offer,
            errors: quotes.errors.map((error) => ({ ...error, edition: "team" as const, tier })),
          };
        } catch (error) {
          return {
            offer,
            errors: [
              failure(error, offer.creditsPerSeatPerMonth === null ? "commodity" : "price", tier),
            ],
          };
        }
      }),
    );
    return { offers: results.map((r) => r.offer), errors: results.flatMap((r) => r.errors) };
  } catch (error) {
    return { offers: [], errors: [failure(error, "commodity")] };
  }
}
// International GetCommodity does not expose this product. Specifications were
// checked against the live product configuration and purchase page.
// All monetary amounts are retrieved from QueryOrderLight.
export const internationalTeamTiers = [
  { tier: "standard", name: "Standard", credits: 25000 },
  { tier: "pro", name: "Pro", credits: 100000 },
  { tier: "max", name: "Max", credits: 250000 },
] as const;
export function internationalTeamQuote(
  requests: ReturnType<typeof teamRequests>,
  tier: (typeof internationalTeamTiers)[number],
) {
  const expected = {
    plan_type: tier.tier,
    priceType: "monthPrice",
    credit_value: String(tier.credits),
    quota_cycle: "byDynamicMonth",
    seat_num: "1",
  };
  const quote = {
    ...requests.quote,
    dependsOn: "verifiedProductConfiguration",
    params: {
      ...requests.quote.params,
      components: [
        {
          componentCode: "subscription_spec",
          componentName: "权益规格",
          instanceProperty: Object.entries(expected).map(([code, value]) => ({
            code,
            name: code,
            value,
          })),
        },
      ],
    },
  };
  return { quote, expected };
}
async function loadInternationalTeam(requests: ReturnType<typeof teamRequests>, timeout: number) {
  const results = await Promise.all(
    internationalTeamTiers.map(async (tier) => {
      const { quote, expected } = internationalTeamQuote(requests, tier);
      const result = await quotePeriods(quote, timeout, expected, ["month", "year"], true);
      for (const period of ["month", "year"] as const) {
        if (result.prices[period] && result.prices[period]?.currency !== "USD") {
          result.prices[period] = null;
          result.errors.push({
            source: period === "month" ? "price" : "price.year",
            message: "Unexpected quote currency / 报价币种不匹配",
          });
        }
      }
      const offer: TeamOffer = {
        tier: tier.tier,
        name: tier.name,
        creditsPerSeatPerMonth: tier.credits,
        quotaCycle: "byDynamicMonth",
        price: result.prices.month ?? null,
        prices: result.prices,
        configurationSource: { source: "verifiedProductConfiguration", checkedAt: "2026-12-21" },
      };
      return {
        offer,
        errors: result.errors.map((error) => ({
          ...error,
          edition: "team" as const,
          tier: tier.tier,
        })),
      };
    }),
  );
  return {
    offers: results.map((result) => result.offer),
    errors: results.flatMap((result) => result.errors),
  };
}
export type { TeamOffer };
