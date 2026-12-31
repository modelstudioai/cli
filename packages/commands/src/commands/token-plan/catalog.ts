import { safeMessage } from "./privacy.ts";
import { queryPreview } from "./query-preview.ts";
import { querySource } from "./query-source.ts";
import { formatDateTime } from "../shared/format.ts";
import { translator } from "./presentation.ts";
import { accountCatalog, accountRequests } from "./catalog-account.ts";
import { check, contract, failureCheck } from "./diagnostics.ts";
import { STOCK_API } from "./personal-offers.ts";
import {
  teamRequests,
  loadTeam,
  internationalTeamTiers,
  internationalTeamQuote,
  type TeamOffer,
} from "./team-offers.ts";
import {
  BailianError,
  catalogConsoleSettings,
  type ConsoleCall,
  defineCommand,
  ExitCode,
  type LocalizedText,
  unwrapConsoleResponse,
} from "bailian-cli-core";
import { previewCycles } from "./catalog-pricing.ts";
import {
  personalCommodity,
  personalPeriods,
  loadOffer,
  withEligibility,
  personalRequests,
  renderOffers,
} from "./personal-offers.ts";

const MODEL_API = "zeldaHttp.dashscopeModel./zelda/api/v1/modelCenter/listTokenPlanModels";
const EDITIONS = ["personal", "team"] as const;
type Edition = (typeof EDITIONS)[number];

interface CatalogModel {
  modelId: string;
  name?: string;
  provider?: string;
  capabilities?: string[];
}

// Some model names arrive as serialized locale maps, others as plain strings.
function modelName(name: string): LocalizedText {
  if (!name.startsWith("{")) return name;
  try {
    const labels = JSON.parse(name);
    if (typeof labels["zh-CN"] === "string" && typeof labels["en-US"] === "string") return labels;
  } catch {
    // Preserve plain display names starting with a brace.
  }
  return name;
}

function requestFor(edition: Edition, pageNo: number) {
  return {
    api: MODEL_API,
    data: { input: { edition: edition.toUpperCase(), pageNo, pageSize: 100 } },
  };
}

export async function loadEdition(
  call: ConsoleCall,
  edition: Edition,
  includeModels: boolean,
  localize: (label: LocalizedText) => string,
) {
  const models = new Map<string, CatalogModel>();
  for (let pageNo = 1; ; pageNo++) {
    const { api, data } = requestFor(edition, pageNo);
    const page = unwrapConsoleResponse(await call(api, data)) as {
      total: number;
      list: CatalogModel[];
    } | null;
    if (!page || !Number.isSafeInteger(page.total) || page.total < 0 || !Array.isArray(page.list)) {
      throw new BailianError(
        "Invalid Token Plan model list. / 套餐模型列表无效。",
        ExitCode.GENERAL,
      );
    }
    if (!includeModels) return { edition, total: page.total };

    const previousSize = models.size;
    for (const model of page.list) {
      if (typeof model?.modelId !== "string" || !model.modelId) {
        throw new BailianError("Missing model ID. / 缺少模型 ID。", ExitCode.GENERAL);
      }
      const name = typeof model.name === "string" ? localize(modelName(model.name)) : undefined;
      const fields = Object.fromEntries(
        Object.entries(model).filter(
          ([key, value]) =>
            [
              "provider",
              "badgeLabel",
              "badgeDescription",
              "isNew",
              "capabilities",
              "editions",
            ].includes(key) &&
            (typeof value === "string" ||
              typeof value === "boolean" ||
              (Array.isArray(value) && value.every((item) => typeof item === "string"))),
        ),
      );
      models.set(model.modelId, { modelId: model.modelId, ...fields, ...(name ? { name } : {}) });
    }
    if (models.size === page.total)
      return { edition, total: page.total, models: [...models.values()] };
    if (models.size === previousSize || models.size > page.total) {
      throw new BailianError(
        "Inconsistent Token Plan model count. / 套餐模型数量不一致。",
        ExitCode.GENERAL,
      );
    }
  }
}

export default defineCommand({
  auth: "none",
  optionalConsole: true,
  description: {
    "en-US":
      "Compare Token Plan billing cycles, quotes, monthly credits, availability and models without signing in",
    "zh-CN": "免登录查询 Token Plan 各周期报价、每月额度、售卖状态及各版本可用模型",
  },
  usageArgs: "[--edition <personal|team|all>] [--include-models] [--anonymous] [--region <region>]",
  flags: {
    edition: {
      type: "string",
      valueHint: "<personal|team|all>",
      choices: [...EDITIONS, "all"] as const,
      description: {
        "en-US": "Select personal, team or all (default).",
        "zh-CN": "选择个人版 personal、团队版 team 或全部 all（默认）。",
      },
    },
    region: {
      type: "string",
      valueHint: "<region>",
      choices: ["cn-beijing", "ap-southeast-1"] as const,
      description: {
        "en-US": "Catalog region, Beijing or Singapore.",
        "zh-CN": "选择北京或新加坡目录。",
      },
    },
    anonymous: {
      type: "switch",
      description: { "en-US": "Skip account enrichment.", "zh-CN": "只查公共目录，跳过账号增强。" },
    },
    includeModels: {
      type: "switch",
      description: {
        "en-US": "Include the model list alongside each edition's count.",
        "zh-CN": "在各版本的模型数量下展开模型列表。",
      },
    },
  },
  notes: [
    {
      "en-US":
        "Sign in for estimated personal purchase status and reasons (JSON: editions[].offers[].eligibility). Confirm billing cycle and eligibility on Buy.",
      "zh-CN":
        "登录后可查看个人版各档位的预计购买状态和原因（JSON 字段 editions[].offers[].eligibility）。计费周期和最终资格以购买页为准。",
    },
    {
      "en-US":
        "Domestic quotes are totals for each supported payment period, per seat for teams. Personal monthly Credits are plan card references. International teams support monthly and annual USD quotes per seat, before tax; check taxes on Buy. Their tier quotas use verified product configuration, not live subscription balances.",
      "zh-CN":
        "国内站按付款周期展示整期报价，团队版按单席计价。个人版月度额度为套餐卡片参考值。国际站团队版支持单席月付、年付美元报价，不含税，税费以购买页为准；档位额度来自已核对的商品配置，并非实时订阅余额。",
    },
  ],
  exampleArgs: [
    "",
    "--edition team",
    "--anonymous",
    "--anonymous --region ap-southeast-1",
    "--edition personal --include-models",
    "--include-models --output json",
  ],
  async run(ctx) {
    const result = await readCatalog(ctx, ctx.flags);
    if (result) ctx.output.result(result.data, { text: result.text });
  },
});
export async function readCatalog(
  ctx: Pick<
    import("bailian-cli-core").CommandContext,
    "client" | "settings" | "localize" | "output"
  >,
  flags: {
    edition?: Edition | "all";
    region?: "cn-beijing" | "ap-southeast-1";
    anonymous: boolean;
    includeModels: boolean;
  },
) {
  const { settings, localize } = ctx;
  const editions = EDITIONS.filter(
    (edition) => !flags.edition || flags.edition === "all" || flags.edition === edition,
  );
  const config = catalogConsoleSettings(
    flags.region
      ? {
          ...settings,
          consoleRegion: flags.region,
          consoleSite: flags.region === "cn-beijing" ? "domestic" : "international",
        }
      : settings,
    ctx.client.baseUrl,
  );
  const international = config.consoleSite === "international";
  const region = international ? "ap-southeast-1" : "cn-beijing";
  const requests = editions.includes("personal") ? personalRequests(config) : [];
  const personal =
    requests.length && config.consoleSite !== "international"
      ? personalCommodity(config)
      : undefined;
  const team = editions.includes("team") ? teamRequests(config) : undefined;
  const stockRequest = (tier: string) => ({
    api: STOCK_API,
    data: {
      queryCodingPlanSaleStatusRequest: {
        commodityCode: "sfm_tokenplanteams_dp_cn",
        commodityType: tier,
      },
    },
  });
  if (settings.dryRun) {
    const data = {
      requests: [
        ...editions.map((edition) => requestFor(edition, 1)),
        ...(team
          ? config.consoleSite === "international"
            ? internationalTeamTiers.flatMap((tier) =>
                previewCycles(
                  internationalTeamQuote(team, tier).quote,
                  ["month", "year"],
                  true,
                ).map((request) => ({ ...request, dependsOn: "verifiedProductConfiguration" })),
              )
            : [team.commodity, ...previewCycles(team.quote, ["month", "year"])]
          : []),
        ...(team && config.consoleSite !== "international"
          ? [{ ...stockRequest("<plan_type>"), dependsOn: "GetCommodity", perTier: true }]
          : []),
        ...(personal ? [personal] : []),
        ...requests.flatMap(({ stock, quote }) => [
          stock,
          ...(personal ? previewCycles(quote, ["month", "quarter", "year"]) : [quote]),
        ]),
        ...(flags.anonymous
          ? []
          : accountRequests(
              editions.includes("personal"),
              flags.includeModels,
              config.consoleSite === "international",
            )),
      ],
    };
    const translate = translator(ctx);
    queryPreview(
      ctx,
      data,
      translate("Plan catalog · Preview", "套餐目录 · 查询预览"),
      [
        translate("Plan tiers and prices by billing cycle", "套餐档位及各付款周期的报价"),
        (requests.length > 0 || config.consoleSite !== "international") &&
          translate("Availability by tier", "各档位售卖状态"),
        flags.includeModels
          ? translate("Supported models", "支持的模型清单")
          : translate("Number of supported models", "支持的模型数量"),
        !flags.anonymous &&
          editions.includes("personal") &&
          translate(
            "Estimated personal purchase eligibility if signed in",
            "登录后预估个人版购买资格",
          ),
      ],
      { edition: flags.edition ?? "all", region },
    );
    return;
  }

  const target = { consoleRegion: config.consoleRegion, consoleSite: config.consoleSite };
  const call: ConsoleCall = (api, data) => ctx.client.consoleAnonymous(api, data, { target });
  const [results, personalData, teamData] = await Promise.all([
    Promise.allSettled(
      editions.map((edition) => loadEdition(call, edition, flags.includeModels, localize)),
    ),
    personalPeriods(personal, settings.timeout).then(async ({ available, errors }) => ({
      errors,
      pricing: await Promise.all(
        requests.map((request) => loadOffer(call, request, settings.timeout, available)),
      ),
    })),
    team ? loadTeam(team, settings.timeout) : undefined,
  ]);
  const { pricing } = personalData;
  const offers = pricing.map(({ offer }) => offer);
  const errors: { edition: Edition; source: string; tier?: string; message: string }[] = [];
  const rawEntries: {
    edition: Edition;
    total: number | null;
    models?: CatalogModel[];
    offers?: typeof offers | TeamOffer[];
  }[] = [];
  const hasOffer = offers.some(
    ({ prices, saleStatus }) => Object.values(prices).some(Boolean) || saleStatus !== null,
  );
  for (const [index, result] of results.entries()) {
    const edition = editions[index]!;
    if (result.status === "rejected") {
      errors.push({
        edition,
        source: "models",
        message: safeMessage(result.reason),
      });
      if (edition === "personal" ? !hasOffer : !teamData?.offers.length) continue;
    }
    rawEntries.push({
      ...(result.status === "fulfilled" ? result.value : { edition, total: null }),
      ...(edition === "personal"
        ? { offers }
        : teamData?.offers.length
          ? { offers: teamData.offers }
          : {}),
    });
  }
  if (!rawEntries.length && results[0]?.status === "rejected") throw results[0].reason;
  errors.push(
    ...personalData.errors,
    ...pricing.flatMap((entry) => entry.errors),
    ...(teamData?.errors ?? []),
  );

  const label = (english: string, chinese: string) =>
    localize({ "en-US": english, "zh-CN": chinese });
  const models = rawEntries.flatMap((entry) => entry.models ?? []);
  const [enrichment, stockErrors] = await Promise.all([
    flags.anonymous
      ? { account: null, checks: [] }
      : accountCatalog(ctx.client, editions.includes("personal"), models, international, localize, {
          includeSubscription: true,
        }),
    Promise.all(
      (config.consoleSite === "international" ? [] : (teamData?.offers ?? [])).map(
        async (offer) => {
          const request = stockRequest(offer.tier);
          try {
            const result = unwrapConsoleResponse(await call(request.api, request.data)) as {
              saleStatus?: boolean;
            };
            if (typeof result?.saleStatus !== "boolean")
              throw new BailianError("Missing sale status. / 未返回售卖状态。");
            offer.saleStatus = result.saleStatus;
          } catch (error) {
            offer.saleStatus = null;
            return {
              edition: "team" as const,
              tier: offer.tier,
              source: "stock",
              message: safeMessage(error),
            };
          }
        },
      ),
    ),
  ]);
  for (const error of stockErrors) if (error) errors.push(error);
  const subscription = "subscription" in enrichment ? enrichment.subscription : null;
  const accountIssue = flags.anonymous
    ? "ANONYMOUS"
    : enrichment.checks.find((item) => item.source === "account" || item.source === "subscription")
        ?.reasonCode;
  const entries = rawEntries.map(({ offers: prices, ...entry }) => ({
    ...entry,
    offers: prices?.map((offer) =>
      "creditsPerSeatPerMonth" in offer
        ? offer
        : withEligibility(offer, subscription, accountIssue, localize),
    ),
  }));
  const origin = international
    ? "https://common-buy-intl.alibabacloud.com"
    : "https://common-buy.aliyun.com";
  const buy = Object.fromEntries(
    editions.map((edition) => [
      edition,
      origin + "/token-plan" + (edition === "personal" ? "/personal" : ""),
    ]),
  );
  const confirm = label(
    "Verify account eligibility, offers and the final amount on Buy. Stop if the amount changes.",
    "请在购买页核对资格、账号优惠和最终金额，金额变化时请停止确认。",
  );
  const teamWindows =
    teamData?.offers.flatMap((offer) =>
      offer.quotaCycle && offer.creditsPerSeatPerMonth !== null
        ? [
            {
              tier: offer.tier,
              cycle: offer.quotaCycle,
              amount: offer.creditsPerSeatPerMonth,
              unit: "Credits/seat",
              source: offer.configurationSource?.source ?? "GetCommodity",
              ...(offer.configurationSource
                ? { checkedAt: offer.configurationSource.checkedAt }
                : {}),
            },
          ]
        : [],
    ) ?? [];
  const windowsComplete =
    editions.length === 1 &&
    teamWindows.length > 0 &&
    teamWindows.length === teamData?.offers.length;
  const windowsReported = teamWindows.every((window) => window.source === "GetCommodity");
  const checks = [
    ...enrichment.checks,
    ...errors.map((error) =>
      failureCheck(
        { ...error, source: [error.edition, error.tier, error.source].filter(Boolean).join(".") },
        localize,
      ),
    ),
    ...entries.map((entry) =>
      check(
        entry.edition,
        entry.total === null ? "unknown" : "ok",
        entry.total === null ? "MODEL_COUNT_UNKNOWN" : "CATALOG",
        { models: entry.total, tiers: entry.offers?.length ?? null },
        confirm,
      ),
    ),
    check(
      "buyer",
      "unavailable",
      "ACCOUNT_QUOTE_UNVERIFIED",
      {
        buy,
        quoteScope: "public",
        actualPrice: null,
        eligibility: null,
        discounts: null,
      },
      confirm,
    ),
    check(
      "quotaWindows",
      windowsComplete ? "ok" : "unavailable",
      windowsComplete
        ? windowsReported
          ? "REPORTED"
          : "CONFIGURATION_REFERENCE"
        : "WINDOWS_NOT_REPORTED",
      { teamTiers: teamWindows.length },
      label("Check your subscription with status.", "订阅后通过 status 核对实际窗口。"),
    ),
  ];
  if (
    international &&
    editions.includes("team") &&
    !teamData?.offers.every((offer) => offer.prices.month && offer.prices.year)
  )
    checks.push(check("team.price", "unavailable", "REGIONAL_PRICE_UNVERIFIED", {}, confirm));
  const meta = contract(
    flags.edition ?? "all",
    enrichment.account ? "public+self" : "public",
    region,
    checks,
  );
  const sections = entries.map(({ edition, total, models, offers: prices }) => {
    const title =
      edition === "personal"
        ? localize({ "en-US": "Personal", "zh-CN": "个人版" })
        : localize({ "en-US": "Team", "zh-CN": "团队版" });
    const heading =
      total === null
        ? title
        : localize({
            "en-US": `${title} (${total})`,
            "zh-CN": `${title}（${total} 个模型）`,
          });
    const rows = models?.map(({ modelId, name, provider, capabilities }) =>
      [
        name && name !== modelId ? `  ${modelId}  ${name}` : `  ${modelId}`,
        provider,
        capabilities?.join(", "),
        enrichment.account?.specs?.[modelId]?.contextWindow
          ? label("Context", "上下文") +
            " " +
            enrichment.account.specs[modelId]?.contextWindow +
            " tokens"
          : null,
      ]
        .filter(Boolean)
        .join(" · "),
    );
    const promotions = [
      ...new Set(
        prices?.flatMap((offer) =>
          Object.values(offer.prices).flatMap(
            (price) => price?.promotions.map((item) => item.name).filter(Boolean) ?? [],
          ),
        ),
      ),
    ];
    return [
      heading,
      ...(prices ? renderOffers(prices, localize) : []),
      ...promotions.map((name) => "  " + name),
      ...(rows ?? []),
    ].join("\n");
  });
  for (const error of errors) {
    const location = [error.edition, error.tier, error.source].filter(Boolean).join(".");
    sections.push(querySource(location, localize) + " · " + error.message);
  }
  const account = enrichment.account;
  sections.unshift(
    region +
      " · " +
      label("Public prices", "套餐公开报价") +
      " · " +
      formatDateTime(Date.parse(meta.queriedAt)) +
      " " +
      meta.timeZone +
      "\n" +
      label(
        "Public quotes. Validity is unknown. Team tier quotas include their source; configured quotas are references, not live subscription balances.",
        "公开报价，生效与截止时间未提供。团队档位额度注明来源；商品配置额度为参考值，并非实时订阅余额。",
      ),
    ...(international && editions.includes("team")
      ? [
          label(
            "International team quotes exclude tax; check taxes on Buy.",
            "国际站团队报价不含税，税费以购买页为准。",
          ),
        ]
      : []),
  );
  if (account?.benefits?.length)
    sections.push(
      [
        label(
          "Personal tools and infrastructure · tier mapping unverified",
          "个人工具与基础设施 · 档位对应关系待核对",
        ),
        ...account.benefits.map((row) =>
          [row.title, row.currency, row.price, row.unit, row.documentation]
            .filter(Boolean)
            .join(" "),
        ),
      ].join("\n"),
    );
  if (account?.access)
    sections.push([label("Access guide", "接入指南"), ...account.access.documentation].join("\n"));
  sections.push(
    [
      confirm,
      ...Object.entries(buy).map(([edition, url]) => querySource(edition, localize) + " · " + url),
    ].join("\n"),
  );
  if (meta.warnings.length)
    sections.push(
      meta.warnings
        .filter((row) => !["buyer", "quotaWindows"].includes(row.source))
        .map((row) => querySource(row.source, localize) + " · " + row.nextAction)
        .join("\n"),
    );
  return {
    data: {
      ...meta,
      editions: entries,
      errors,
      account,
      buy,
      quotaWindows: teamWindows.length ? { team: teamWindows, personal: null } : null,
    },
    text: sections.filter(Boolean).join("\n\n"),
  };
}
