import { BailianError, type Client } from "bailian-cli-core";
import { prepareTokenPlanRequest } from "./utils.ts";

export function billingTarget(client: Client) {
  const international = prepareTokenPlanRequest(client, "/", {}).host.includes("ap-southeast-1");
  return {
    international,
    host: international ? "business.ap-southeast-1.aliyuncs.com" : "business.aliyuncs.com",
    commodity: international ? "sfm_tokenplanteams_dp_intl" : "sfm_tokenplanteams_dp_cn",
    addon: international ? "sfm_tokenplanteamsaddon_dp_intl" : "sfm_tokenplanteamsaddon_dp_cn",
  };
}

// OneConsole calls these actions BssOpenAPI-V3. Renewal uses a different RPC version.
export function summaryRequests(client: Client) {
  const { host, commodity, addon } = billingTarget(client);
  function request(action: string, ProductCode: string) {
    return {
      host,
      path: "/",
      method: "POST" as const,
      version: "2023-09-30",
      action,
      queryParams: { ProductCode },
    };
  }
  return {
    tiers: request("GetSeatSubscriptionSummary", commodity),
    seats: request("GetSubscriptionSummary", commodity),
    packages: request("GetSubscriptionSummary", addon),
  };
}
type Request = ReturnType<typeof summaryRequests>["tiers"];
function invalid(request: Request) {
  return new BailianError(request.action + ": Invalid subscription summary. / 订阅汇总数据无效。");
}
async function read<Data extends { ProductCode?: string }>(client: Client, request: Request) {
  const response = await client.openApiQueryJson<{
    Success?: boolean;
    Code?: string;
    Message?: string;
    Data?: Data;
  }>(request);
  if (response.Success === false)
    throw new BailianError(response.Message || response.Code || request.action);
  if (response.Data?.ProductCode !== request.queryParams.ProductCode) throw invalid(request);
  return response.Data;
}
function numeric(value: unknown) {
  const parsed = typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value;
  return typeof parsed === "number" && parsed >= 0 && parsed <= Number.MAX_SAFE_INTEGER
    ? parsed
    : null;
}
function date(value: unknown) {
  const time = numeric(value);
  return time !== null && Number.isSafeInteger(time) && time >= 1e12 && time <= 8.64e15
    ? time
    : null;
}
function count(value: unknown, request: Request) {
  const number = numeric(value);
  if (number === null || !Number.isSafeInteger(number)) throw invalid(request);
  return number;
}
function balance(total: unknown, remaining: unknown, request: Request) {
  const totalCredits = numeric(total);
  const remainingCredits = numeric(remaining);
  if (totalCredits === null || remainingCredits === null || remainingCredits > totalCredits)
    throw invalid(request);
  return { totalCredits, remainingCredits };
}
interface SubscriptionGroup {
  SpecType?: string;
  SubscriptionTotalNumber?: number;
  SubscriptionAssignedNumber?: number;
  NextCycleFlushTime?: unknown;
  EquityList?: { EquityType?: string; TotalValue?: unknown; SurplusValue?: unknown }[];
}
export async function loadBillingStats(client: Client, request: Request) {
  const data = await read<{
    ProductCode: string;
    StartTime?: unknown;
    EndTime?: unknown;
    SubscriptionGroupList?: SubscriptionGroup[];
  }>(client, request);
  if (!Array.isArray(data.SubscriptionGroupList)) throw invalid(request);
  const tiers = data.SubscriptionGroupList.map((group) => {
    const credits = group.EquityList?.find((item) => item.EquityType === "CREDITS");
    const total = count(group.SubscriptionTotalNumber, request);
    const assigned = count(group.SubscriptionAssignedNumber, request);
    if (!group.SpecType || assigned > total) throw invalid(request);
    return {
      tier: group.SpecType,
      total,
      assigned,
      resetTime: date(group.NextCycleFlushTime),
      ...balance(credits?.TotalValue, credits?.SurplusValue, request),
    };
  });
  return { startTime: date(data.StartTime), endTime: date(data.EndTime), tiers };
}
export async function loadBillingQuota(client: Client, request: Request) {
  const data = await read<{
    ProductCode: string;
    TotalCount?: unknown;
    TotalValue?: unknown;
    TotalSurplusValue?: unknown;
    NearestExpireDate?: unknown;
  }>(client, request);
  const total = count(data.TotalCount, request);
  const credits = balance(data.TotalValue, data.TotalSurplusValue, request);
  if (!total && credits.totalCredits > 0) throw invalid(request);
  return { total, ...credits, nearestExpireTime: date(data.NearestExpireDate) };
}
