import { safeMessage } from "./privacy.ts";
import { cardRef } from "./card-ref.ts";
import { failureCode } from "./diagnostics.ts";
import { BailianError, type ConsoleCall, unwrapConsoleResponse } from "bailian-cli-core";
import { readNumber } from "../usage/quota-box.ts";
import { readWindows, TOKEN_PLAN_USAGE_API } from "../usage/token-plan.ts";
import { buildRows, harnessRequests, subscriptionRequest } from "./harness-quota.ts";
import type { HarnessBenefitItem, TokenPlanEquityInfo } from "./types.ts";

const PERSONAL = "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/";

export function statusRequests(international: boolean) {
  const suffix = international ? "intl" : "cn";
  return {
    subscription: subscriptionRequest(international),
    usage: { api: TOKEN_PLAN_USAGE_API, data: {} },
    addons: {
      api: PERSONAL + "addon/summary",
      data: { commodityCode: `sfm_tokenplansoloaddon_public_${suffix}` },
    },
    resetCards: { api: PERSONAL + "reset-card/list", data: {} },
    ...harnessRequests(),
  };
}

type Requests = ReturnType<typeof statusRequests>;
type Source = keyof Requests;
type Payload = Record<string, unknown>;

function record(value: unknown): Payload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new BailianError("Invalid Token Plan response. / 套餐响应无效。");
  }
  return value as Payload;
}

function items(value: unknown) {
  if (!Array.isArray(value))
    throw new BailianError("Missing Token Plan list. / 缺少套餐列表数据。");
  return value.map(record);
}

function parseSubscription(data: Payload) {
  return {
    status: typeof data.status === "string" && data.status ? data.status : "UNKNOWN",
    specCode: typeof data.specCode === "string" ? data.specCode : null,
    startTime: readNumber(data.startTime),
    endTime: readNumber(data.endTime),
    remainingDays: readNumber(data.remainingDays),
  };
}

function remainingPercent(usedRatio: number | undefined) {
  if (usedRatio === undefined || usedRatio < 0) return undefined;
  return Math.max(0, 1000 - Math.round(usedRatio * 1000)) / 10;
}

function parseUsage(data: Payload) {
  const windows = readWindows(data).map((window) => ({
    ...window,
    remainingPercent: remainingPercent(window.percentage),
  }));
  const usedCredits = readNumber(data.per1MonthUsedCredits);
  const totalCredits = readNumber(data.per1MonthTotalCredits);
  const remainingCredits =
    usedCredits !== undefined && usedCredits >= 0 && totalCredits !== undefined && totalCredits >= 0
      ? Math.max(0, totalCredits - usedCredits)
      : undefined;
  const hasQuotaData =
    windows.some((window) => window.percentage !== undefined) ||
    usedCredits !== undefined ||
    totalCredits !== undefined;
  return {
    windows,
    hasQuotaData,
    per1MonthRemainingCredits: remainingCredits,
    per1MonthUsedCredits: usedCredits,
    per1MonthTotalCredits: totalCredits,
  };
}

function parseAddons(data: Payload) {
  const summary = {
    activeCount: readNumber(data.activeCount),
    totalCredits: readNumber(data.totalCredits),
    remainingCredits: readNumber(data.remainingCredits),
    nearestExpireTime: readNumber(data.nearestExpireTime),
  };
  if (Object.values(summary).every((value) => value === undefined)) {
    throw new BailianError("Missing add-on summary. / 缺少额外用量包汇总。");
  }
  return summary;
}

function parseCards(data: unknown) {
  // The endpoint lists available cards. Never expose their redeemable card numbers.
  return items(Array.isArray(data) ? data : record(data).result).map((card) => ({
    ...(typeof card.cardNo === "string" && card.cardNo ? { cardRef: cardRef(card.cardNo) } : {}),
    cardType: typeof card.cardType === "string" ? card.cardType : null,
    effectiveAt: readNumber(card.effectiveAt),
    expiresAt: readNumber(card.expiresAt),
  }));
}

async function query<T>(
  call: ConsoleCall,
  request: Requests[Source],
  parse: (payload: unknown) => T,
) {
  try {
    const raw = await call(request.api, request.data);
    return { value: parse(unwrapConsoleResponse(raw)) };
  } catch (error) {
    return { value: null, error };
  }
}

export async function loadPersonalStatus(call: ConsoleCall, requests: Requests) {
  const subscriptionQuery = query(call, requests.subscription, (value) =>
    parseSubscription(record(value)),
  );
  const resources = Promise.all([
    query(call, requests.usage, (value) => parseUsage(record(value))),
    query(call, requests.addons, (value) => parseAddons(record(value))),
    query(call, requests.resetCards, parseCards),
  ]);
  const subscription = await subscriptionQuery;
  const plan = subscription.value;
  const ineligible =
    plan?.status === "INVALID" || plan?.specCode === "lite" || plan?.specCode === "essential";
  const tools = ineligible
    ? null
    : await Promise.all([
        query(call, requests.benefits, (data) => items(record(data).items) as HarnessBenefitItem[]),
        query(
          call,
          requests.equity,
          (data) => items(record(data).tokenPlanEquityInfos) as TokenPlanEquityInfo[],
        ),
      ]);
  const [usage, addons, resetCards] = await resources;
  const [benefits, equity] = tools ?? [];
  const results = { subscription, usage, addons, resetCards, benefits, equity };
  const errors = Object.entries(results).flatMap(([source, result]) => {
    if (!result || result.value !== null) return [];
    const error = result.error;
    return [
      {
        source,
        reasonCode: failureCode(error),
        message: safeMessage(error),
      },
    ];
  });
  if (Object.values(results).every((result) => result?.value == null)) throw subscription.error;

  // A catalog entry alone does not prove that the account is awaiting a grant.
  const eligible =
    plan?.status === "VALID" && (plan.specCode === "standard" || plan.specCode === "pro");
  const issued = equity?.value ?? [];
  // If the catalog is unavailable, retain confirmed grants by their service code.
  const catalog =
    benefits?.value ??
    issued.flatMap(({ equityType }) =>
      equityType ? [{ hasResourcePack: true, planCodes: [equityType] }] : [],
    );
  const rows = buildRows(catalog, issued)
    .filter((row) => row.status === "issued" || (eligible && equity?.value && row.planCode))
    .map(({ instanceId: _instanceId, ...row }) => ({
      ...row,
      remainingPercent:
        row.usedPercent === undefined ? undefined : remainingPercent(row.usedPercent / 100),
    }));
  const harness = {
    status: ineligible
      ? "not_applicable"
      : eligible && benefits?.value && equity?.value
        ? "available"
        : "unknown",
    items: rows,
  };
  return {
    edition: "personal",
    generatedAt: Date.now(),
    partial: errors.length > 0,
    subscription: plan,
    usage: usage.value,
    addons: addons.value,
    resetCards: resetCards.value,
    harness,
    onExhaustion: {
      modelCredits: "blocked",
      harness: ineligible ? "not_applicable" : "additional_charges_possible",
    },
    errors,
  };
}

export type PersonalStatus = Awaited<ReturnType<typeof loadPersonalStatus>>;
