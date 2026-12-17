import { teamRequests, loadTeam, type TeamOffer } from "./team-offers.ts";
import {
  anonymousConsoleCall,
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

async function loadEdition(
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
      models.set(model.modelId, { ...model, name });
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
  description: {
    "en-US":
      "Compare Token Plan billing cycles, quotes, monthly credits, personal availability and models without signing in",
    "zh-CN": "免登录查询 Token Plan 各周期报价、每月额度、个人版售卖状态及各版本可用模型",
  },
  usageArgs: "[--edition <personal|team|all>] [--include-models]",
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
        "Domestic quotes are totals for each supported payment period, per seat for teams. Personal monthly Credits are plan card references. International team queries list models only.",
      "zh-CN":
        "国内站按付款周期展示整期报价，团队版按单席计价。个人版月度额度为套餐卡片参考值。国际站团队版仅查询模型。",
    },
  ],
  exampleArgs: [
    "",
    "--edition team",
    "--edition personal --include-models",
    "--include-models --output json",
  ],
  async run(ctx) {
    const { flags, settings, localize } = ctx;
    const editions = EDITIONS.filter(
      (edition) => !flags.edition || flags.edition === "all" || flags.edition === edition,
    );
    const config = catalogConsoleSettings(settings, ctx.client.baseUrl);
    const requests = editions.includes("personal") ? personalRequests(config) : [];
    const personal =
      requests.length && config.consoleSite !== "international"
        ? personalCommodity(config)
        : undefined;
    const team =
      editions.includes("team") && config.consoleSite !== "international"
        ? teamRequests(config)
        : undefined;
    if (settings.dryRun) {
      ctx.output.result({
        requests: [
          ...editions.map((edition) => requestFor(edition, 1)),
          ...(team ? [team.commodity, ...previewCycles(team.quote, ["month", "year"])] : []),
          ...(personal ? [personal] : []),
          ...requests.flatMap(({ stock, quote }) => [
            stock,
            ...(personal ? previewCycles(quote, ["month", "quarter", "year"]) : [quote]),
          ]),
        ],
      });
      return;
    }

    const call = anonymousConsoleCall(config, {
      debug: (details) => ctx.output.debug(details),
    });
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
    const entries: {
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
          message: result.reason instanceof Error ? result.reason.message : String(result.reason),
        });
        if (edition === "personal" ? !hasOffer : !teamData?.offers.length) continue;
      }
      entries.push({
        ...(result.status === "fulfilled" ? result.value : { edition, total: null }),
        ...(edition === "personal"
          ? { offers }
          : teamData?.offers.length
            ? { offers: teamData.offers }
            : {}),
      });
    }
    if (!entries.length && results[0]?.status === "rejected") throw results[0].reason;
    errors.push(
      ...personalData.errors,
      ...pricing.flatMap((entry) => entry.errors),
      ...(teamData?.errors ?? []),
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
      const rows = models?.map(({ modelId, name }) =>
        name && name !== modelId ? `  ${modelId}  ${name}` : `  ${modelId}`,
      );
      return [heading, ...(prices ? renderOffers(prices, localize) : []), ...(rows ?? [])].join(
        "\n",
      );
    });
    for (const error of errors) {
      const location = [error.edition, error.tier, error.source].filter(Boolean).join("/");
      sections.push(`${location}: ${error.message}`);
    }
    ctx.output.result({ editions: entries, errors }, { text: sections.join("\n\n") });
  },
});
