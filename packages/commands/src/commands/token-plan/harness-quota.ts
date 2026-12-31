import { contract, check } from "./diagnostics.ts";
import { randomUUID } from "node:crypto";
import { defineCommand, unwrapResponse, unwrapConsoleResponse } from "bailian-cli-core";
import { renderQuotaBox, readNumber, type QuotaSection } from "../usage/quota-box.ts";
import { formatNumber } from "../shared/format.ts";
import type { HarnessBenefitItem, TokenPlanEquityInfo } from "./types.ts";

const HARNESS_LIST_API = "zeldaEasy.broadscope-bailian.token-plan.detail";
const EQUITY_INFO_API = "zeldaEasy.bailian-commerce.tokenPlan.queryTokenPlanEquityInfo";

export function subscriptionRequest(international: boolean) {
  return {
    api: "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription",
    data: {
      queryInstanceInfoRequest: {
        commodityCode: "sfm_tokenplansolo_public_" + (international ? "intl" : "cn"),
      },
    },
  };
}
export function harnessRequests(type?: string) {
  return {
    benefits: { api: HARNESS_LIST_API, data: type ? { type } : {} },
    equity: {
      api: EQUITY_INFO_API,
      data: { queryTokenPlanEquityInfoRequest: { requestId: randomUUID() } },
    },
  };
}

/** One harness that carries an entitlement quota, issued or still pending. */
interface HarnessQuotaRow {
  planCode: string;
  title: string;
  type: string;
  /** `issuing` means the harness carries a quota but no entitlement is issued yet. */
  status: "issued" | "issuing";
  quotaUnit: string;
  instanceId?: string;
  totalQuota?: number;
  availableQuota?: number;
  usedQuota?: number;
  /** Used ratio in percent with 0.1 precision, matching the console display. */
  usedPercent?: number;
  instanceStartTime?: number;
  instanceEndTime?: number;
}

function readArray<T>(result: unknown, field: string): T[] {
  const response = unwrapResponse(result as Record<string, unknown>);
  const value = response[field];
  return Array.isArray(value) ? (value as T[]) : [];
}

/**
 * Join the harness list with the issued entitlements, keeping the server order.
 * A harness carrying a resource pack but no matching entitlement is still
 * listed as `issuing` — issuance lags the purchase by a few minutes.
 */
export function buildRows(
  items: HarnessBenefitItem[],
  equityInfos: TokenPlanEquityInfo[],
): HarnessQuotaRow[] {
  const rows: HarnessQuotaRow[] = [];

  for (const item of items) {
    // Only harnesses that carry a resource pack have an entitlement quota at all.
    if (item.hasResourcePack !== true) continue;

    const planCodes = item.planCodes ?? [];
    const equity = equityInfos.find(
      (equityInfo) => equityInfo.equityType && planCodes.includes(equityInfo.equityType),
    );
    const planCode = equity?.equityType ?? planCodes[0] ?? "";
    const row: HarnessQuotaRow = {
      planCode,
      title: item.title ?? planCode,
      type: item.type ?? "",
      status: equity ? "issued" : "issuing",
      quotaUnit: item.quotaUnit ?? item.priceInfo?.unit ?? "",
    };

    if (!equity) {
      rows.push(row);
      continue;
    }

    if (equity.instanceId) row.instanceId = equity.instanceId;
    const totalQuota = readNumber(equity.totalQuota);
    if (totalQuota !== undefined) row.totalQuota = totalQuota;
    const availableQuota = readNumber(equity.availableQuota);
    if (availableQuota !== undefined) row.availableQuota = availableQuota;
    if (totalQuota !== undefined && availableQuota !== undefined) {
      row.usedQuota = Math.max(totalQuota - availableQuota, 0);
      if (totalQuota > 0) {
        row.usedPercent = Math.round((row.usedQuota / totalQuota) * 1000) / 10;
      }
    }
    const instanceStartTime = readNumber(equity.instanceStartTime);
    if (instanceStartTime !== undefined) row.instanceStartTime = instanceStartTime;
    const instanceEndTime = readNumber(equity.instanceEndTime);
    if (instanceEndTime !== undefined) row.instanceEndTime = instanceEndTime;

    rows.push(row);
  }

  return rows;
}

function toSection(row: HarnessQuotaRow): QuotaSection {
  const section: QuotaSection = {
    label: `${row.title} (${row.planCode})`,
    emptyMessage:
      row.status === "issuing"
        ? "Quota is being issued; issuance can take up to 5 minutes."
        : "No positive quota total reported; check the Bailian Token Plan console.",
  };
  if (row.status === "issuing") return section;

  if (row.totalQuota !== undefined && row.usedQuota !== undefined) {
    const unitSuffix = row.quotaUnit ? ` ${row.quotaUnit}` : "";
    section.detail = `Used: ${formatNumber(row.usedQuota)} / ${formatNumber(row.totalQuota)}${unitSuffix}`;
    if (row.totalQuota > 0) section.percentage = row.usedQuota / row.totalQuota;
  }
  if (row.instanceEndTime !== undefined) section.resetTime = row.instanceEndTime;

  return section;
}

export default defineCommand({
  description: {
    "en-US": "Show Token Plan harness entitlement quota usage",
    "zh-CN": "查看 Token Plan harness 权益额度用量",
  },
  auth: "console",
  usageArgs: "[flags]",
  flags: {
    type: {
      type: "string",
      valueHint: "<type>",
      choices: ["official_tool", "infrastructure"] as const,
      description: {
        "en-US": "Filter harness list by type: official_tool, infrastructure",
        "zh-CN": "按类型筛选 harness 列表：official_tool、infrastructure",
      },
    },
  },
  exampleArgs: ["", "--type official_tool", "--output json"],
  async run(ctx) {
    const { settings, flags } = ctx;
    const format = settings.output;
    const { benefits, equity } = harnessRequests(flags.type);
    const international = settings.consoleSite === "international";
    const subscription = subscriptionRequest(international);
    const region = settings.consoleRegion ?? (international ? "ap-southeast-1" : "cn-beijing");

    if (settings.dryRun) {
      ctx.output.result({
        requests: [benefits, equity, subscription],
      });
      return;
    }

    const membership = await ctx.client
      .console(subscription.api, subscription.data)
      .then((response) => unwrapConsoleResponse(response) as { specCode?: string; status?: string })
      .catch(() => null);
    const tier = membership?.specCode ?? null;
    const excluded = membership?.status === "INVALID" || tier === "lite" || tier === "essential";
    if (excluded) {
      ctx.output.result(
        {
          ...contract("personal", "self", region, [
            check(subscription.api, "not_applicable", "NO_TOOL_BENEFIT", { tier }, ""),
          ]),
          generatedAt: Date.now(),
          items: [],
          tier,
          applicability: "not_applicable",
          independentQuota: true,
          overage: "not_applicable",
        },
        {
          text: ctx.localize({
            "en-US": "Token Plan Harness Quota · Not applicable to this subscription.",
            "zh-CN": "Token Plan Harness 权益额度 · 当前订阅不适用。",
          }),
        },
      );
      return;
    }
    const [benefitsResult, equityResult] = await Promise.all([
      ctx.client.console(benefits.api, benefits.data),
      ctx.client.console(equity.api, equity.data),
    ]);
    const rows = buildRows(
      readArray<HarnessBenefitItem>(benefitsResult, "items"),
      readArray<TokenPlanEquityInfo>(equityResult, "tokenPlanEquityInfos"),
    );

    const generatedAt = Date.now();
    ctx.output.result(
      {
        generatedAt,
        items: rows,
        tier,
        ...contract("personal", "self", region, [
          check(
            subscription.api,
            membership?.status === "VALID" ? "ok" : "unknown",
            membership?.status === "VALID" ? "REPORTED" : "SUBSCRIPTION_UNVERIFIED",
            { tier },
            "Check status / 核对订阅",
          ),
          check(
            HARNESS_LIST_API,
            rows.length ? "ok" : "no_data",
            rows.length ? "CATALOG" : "NO_MATCH",
            {},
            "",
          ),
          check(
            EQUITY_INFO_API,
            rows.some((row) => row.status === "issued") ? "ok" : "no_data",
            "GRANTS",
            { count: rows.filter((row) => row.status === "issued").length },
            "",
          ),
        ]),
        independentQuota: true,
        overage: "additional_charges_possible",
        applicability:
          rows.some((row) => row.status === "issued") ||
          (membership?.status === "VALID" && ["standard", "pro"].includes(tier ?? ""))
            ? "personal"
            : "unknown",
      },
      format === "text"
        ? {
            text: rows.length
              ? renderQuotaBox("Token Plan Harness Quota", rows.map(toSection), generatedAt) +
                "\n" +
                ctx.localize({
                  "en-US":
                    "Eligible personal plans only. Tool quotas are independent. Overage may incur fees.",
                  "zh-CN": "仅适用含附赠权益的个人版，工具额度独立，超额可能付费。",
                })
              : ctx.localize({
                  "en-US": "No harness with entitlement quota found.",
                  "zh-CN": "未找到具有权益额度的 harness。",
                }),
          }
        : undefined,
    );
  },
});
