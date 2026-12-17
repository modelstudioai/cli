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

const commodityCode = "sfm_tokenplanteams_dp_cn";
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
  return {
    commodity: {
      ...paymentGateway(settings, "GetCommodity"),
      params: { commodityCode, orderType: "BUY", channel: "commonbuy" },
    },
    quote: {
      ...paymentGateway(settings, "QueryOrderLight"),
      dependsOn: "GetCommodity",
      perTier: true,
      params: monthlyPurchase(commodityCode, "Token Plan 团队版"),
    },
  };
}
type TeamOffer = {
  saleStatus?: boolean | null;
  tier: string;
  name: string;
  creditsPerSeatPerMonth: number | null;
  price: NonNullable<Prices["month"]> | null;
  prices: Prices;
};
type TeamError = { edition: "team"; tier?: string; source: string; message: string };
function failure(error: unknown, source: string, tier?: string): TeamError {
  return {
    edition: "team",
    tier,
    source,
    message: error instanceof Error ? error.message : String(error),
  };
}
export async function loadTeam(
  requests: ReturnType<typeof teamRequests>,
  timeout: number,
): Promise<{ offers: TeamOffer[]; errors: TeamError[] }> {
  try {
    const spec = await paymentData<Commodity>(requests.commodity, timeout);
    const options = spec?.components?.subscription_spec;
    const tiers = options?.plan_type;
    const cycle = options?.quota_cycle?.find((o) => o.value === "byDynamicMonth");
    if (
      !spec ||
      spec.viewModel?.id !== commodityCode ||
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
export type { TeamOffer };
