import { safeMessage } from "./privacy.ts";
import { subscriptionRequest } from "./harness-quota.ts";
import { type Client, unwrapConsoleResponse, BailianError } from "bailian-cli-core";
import { check, failureCheck, failureCode, type Translate } from "./diagnostics.ts";
const center = "zeldaHttp.dashscopeModel./zelda/api/v1/modelCenter/";
const detail = "zeldaEasy.broadscope-bailian.token-plan.detail";
const guide = "zeldaEasy.broadscope-bailian.token-plan.aiNativeGuide";
const providers = center + "listModelProviders";
const foundation = center + "listFoundationModels";
export function accountRequests(personal: boolean, models: boolean, international: boolean) {
  const requests = [
    ...(personal ? [detail, guide] : []),
    ...(models ? [providers, foundation] : []),
  ].map((api) => ({ api, when: "authenticated", ...(api === guide ? { dependsOn: detail } : {}) }));
  return personal
    ? [...requests, { ...subscriptionRequest(international), when: "authenticated" }]
    : requests;
}
type Row = Record<string, unknown>;
function rows(data: unknown): Row[] {
  if (!Array.isArray(data) || data.some((item) => !item || typeof item !== "object"))
    throw new BailianError("Invalid catalog list. / 目录列表无效。");
  return data;
}
function clean(value: unknown) {
  return typeof value === "string" && !/(?:sk-|bearer |https?:\/\/|\p{Cc})/iu.test(value)
    ? value
    : null;
}
function doc(value: unknown) {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === "https:" &&
    ["help.aliyun.com", "www.alibabacloud.com", "docs.agent.bailian.aliyun.com"].includes(
      url.hostname,
    ) &&
    !url.search &&
    !url.username &&
    !url.password
    ? url.origin + url.pathname
    : null;
}
export async function accountCatalog(
  client: Client,
  personal: boolean,
  models: { modelId: string; provider?: string }[],
  international: boolean,
  localize: Translate,
  {
    selectedCodes,
    includeSubscription = false,
  }: {
    selectedCodes?: readonly string[];
    includeSubscription?: boolean;
  } = {},
) {
  const checks: ReturnType<typeof check>[] = [];
  const label = (english: string, chinese: string) =>
    localize({ "en-US": english, "zh-CN": chinese });
  const retry = label(
    "Sign in to the matching site for account details.",
    "登录对应站点后可查账号权益。",
  );
  try {
    const credential = await client.prepareConsoleCredential();
    if ((credential.site === "international") !== international)
      return { checks: [check("account", "not_run", "SITE_MISMATCH", {}, retry)], account: null };
  } catch (error) {
    return { checks: [check("account", "not_run", failureCode(error), {}, retry)], account: null };
  }
  async function read(api: string, data: object = {}) {
    return unwrapConsoleResponse(await client.console(api, { ...data })) as Row;
  }
  async function attempt<T>(source: string, fn: () => Promise<T>) {
    try {
      return await fn();
    } catch (error) {
      checks.push(
        failureCheck(
          {
            source,
            reasonCode: failureCode(error),
            message: safeMessage(error),
          },
          localize,
        ),
      );
      return null;
    }
  }
  const ids = new Set(models.map((row) => row.modelId));
  const [subscription, benefits, providerList, specs] = await Promise.all([
    personal && includeSubscription
      ? attempt("subscription", async () => {
          const { api, data } = subscriptionRequest(international);
          const row = await read(api, data);
          return { status: row?.status, specCode: row?.specCode };
        })
      : null,
    personal
      ? attempt("benefits", async () =>
          rows((await read(detail)).items).map((row) => {
            const price = row.priceInfo as Row | undefined;
            return {
              title: clean(row.title),
              type: clean(row.type),
              hasResourcePack: row.hasResourcePack === true,
              planCodes: Array.isArray(row.planCodes)
                ? row.planCodes.filter(
                    (code): code is string => typeof code === "string" && /^[\w.-]+$/.test(code),
                  )
                : [],
              unit: clean(row.quotaUnit) ?? clean(price?.unit),
              price: clean(price?.currentPrice),
              currency: clean(price?.currency),
              documentation: doc((row.docUrl as Row)?.bailian),
            };
          }),
        )
      : null,
    ids.size
      ? attempt("providers", async () => {
          const groups = rows(await read(providers, { input: {} }));
          const names = new Set(models.map((model) => model.provider));
          return groups
            .flatMap((group) => [group, ...rows(group.items ?? [])])
            .filter((row) => typeof row.providerId === "string" && names.has(row.providerId))
            .map((row) => ({
              provider: clean(row.providerId),
              displayName: clean(row.displayName),
            }));
        })
      : null,
    ids.size
      ? attempt("specifications", async () => {
          const specs = new Map<string, Record<string, number>>();
          for (let pageNo = 1; ; pageNo++) {
            const page = await read(foundation, { input: { pageNo, pageSize: 50, group: false } });
            const list = rows(page.list);
            if (
              typeof page.total !== "number" ||
              !Number.isSafeInteger(page.total) ||
              page.total < 0 ||
              (!list.length && (pageNo - 1) * 50 < page.total)
            )
              throw new BailianError("Incomplete specifications. / 模型规格分页不完整。");
            for (const item of list) {
              if (typeof item.model !== "string" || !ids.has(item.model) || !item.modelInfo)
                continue;
              const limits: Record<string, number> = {};
              for (const key of [
                "contextWindow",
                "maxInputTokens",
                "maxOutputTokens",
                "maxReasoningTokens",
              ]) {
                const limit = (item.modelInfo as Row)[key];
                if (typeof limit === "number" && Number.isFinite(limit)) limits[key] = limit;
              }
              if (Object.keys(limits).length) specs.set(item.model, limits);
            }
            if (pageNo * 50 >= page.total || specs.size === ids.size) break;
          }
          return Object.fromEntries(specs);
        })
      : null,
  ]);
  const planCodes = [...new Set(benefits?.flatMap((item) => item.planCodes))].filter(
    (code) => !selectedCodes || selectedCodes.includes(code),
  );
  const access = planCodes.length
    ? await attempt("guide", async () => {
        const text: unknown = await read(guide, { planCodes });
        if (typeof text !== "string" || !text.trim())
          throw new BailianError("Missing access guide. / 未返回接入指南。");
        // Never expose configuration snippets, signed URLs or embedded credentials.
        return {
          source: "aiNativeGuide",
          documentation: [
            ...new Set((text.match(/https?:\/\/[^\s)>"']+/g) ?? []).map(doc).filter(Boolean)),
          ],
        };
      })
    : null;
  if (specs && Object.keys(specs).length < ids.size)
    checks.push(
      check(
        "specifications",
        "unknown",
        "PARTIAL_MAPPING",
        { matched: Object.keys(specs).length, total: ids.size },
        label(
          "Check missing specifications in the console.",
          "部分套餐模型未匹配到规格，请在控制台核对。",
        ),
      ),
    );
  return {
    checks,
    subscription,
    account: {
      benefits,
      access,
      providers: providerList,
      specs,
      eligibility: null,
      actualPrice: null,
      discounts: null,
    },
  };
}
