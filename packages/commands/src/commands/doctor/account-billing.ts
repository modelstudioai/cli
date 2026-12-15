import {
  DoctorReason,
  DoctorStatus,
  type CommandContext,
  type DoctorCheckResult,
  type Settings,
} from "bailian-cli-core";
import type { Localize } from "./checks.ts";

type ProbeSurface = Pick<CommandContext, "client" | "identity" | "localize" | "settings">;
type Finding = Omit<DoctorCheckResult, "id" | "section" | "scope">;

const BSS_API_VERSION = "2017-12-14";
const QUERY_ACCOUNT_BALANCE = "QueryAccountBalance";
const QUERY_BILL_OVERVIEW = "QueryBillOverview";

/** Domestic / international BSS OpenAPI hosts (public endpoints). */
export function bssOpenApiHost(site: Settings["consoleSite"]): string {
  return site === "international"
    ? "business.ap-southeast-1.aliyuncs.com"
    : "business.aliyuncs.com";
}

/** Aliyun billing cycles use the Asia/Shanghai calendar month (YYYY-MM). */
export function billingCycleYm(nowMs = Date.now(), offsetMonths = 0): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date(nowMs));
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  if (!Number.isFinite(year) || !Number.isFinite(month)) {
    const fallback = new Date(nowMs);
    fallback.setUTCMonth(fallback.getUTCMonth() + offsetMonths);
    return `${fallback.getUTCFullYear()}-${String(fallback.getUTCMonth() + 1).padStart(2, "0")}`;
  }
  const total = year * 12 + (month - 1) + offsetMonths;
  const shiftedYear = Math.floor(total / 12);
  const shiftedMonth = (total % 12) + 1;
  return `${shiftedYear}-${String(shiftedMonth).padStart(2, "0")}`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Parse BSS money fields that arrive as strings or numbers. */
export function parseMoney(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return undefined;
  const normalized = value.replace(/,/g, "").trim();
  if (!normalized) return undefined;
  const amount = Number(normalized);
  return Number.isFinite(amount) ? amount : undefined;
}

function moneyLabel(amount: number, currency: string | undefined): string {
  const rounded = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  return currency ? `${rounded} ${currency}` : rounded;
}

interface BalanceData {
  availableAmount?: number;
  availableCashAmount?: number;
  creditAmount?: number;
  mybankCreditAmount?: number;
  quotaLimit?: number;
  currency?: string;
}

function readBalanceData(payload: unknown): BalanceData | undefined {
  const root = asRecord(payload);
  const data = asRecord(root?.Data) ?? asRecord(root?.data);
  if (!data) return undefined;
  const currency =
    typeof data.Currency === "string"
      ? data.Currency
      : typeof data.currency === "string"
        ? data.currency
        : undefined;
  return {
    availableAmount: parseMoney(data.AvailableAmount ?? data.availableAmount),
    availableCashAmount: parseMoney(data.AvailableCashAmount ?? data.availableCashAmount),
    creditAmount: parseMoney(data.CreditAmount ?? data.creditAmount),
    mybankCreditAmount: parseMoney(data.MybankCreditAmount ?? data.mybankCreditAmount),
    quotaLimit: parseMoney(data.QuotaLimit ?? data.quotaLimit),
    ...(currency ? { currency } : {}),
  };
}

interface BillOverviewItem {
  outstandingAmount?: number;
  productCode?: string;
  productName?: string;
}

function readBillOverview(payload: unknown): {
  billingCycle?: string;
  items: BillOverviewItem[];
} {
  const root = asRecord(payload);
  const data = asRecord(root?.Data) ?? asRecord(root?.data);
  if (!data) return { items: [] };
  const billingCycle =
    typeof data.BillingCycle === "string"
      ? data.BillingCycle
      : typeof data.billingCycle === "string"
        ? data.billingCycle
        : undefined;
  const itemsWrapper = asRecord(data.Items) ?? asRecord(data.items);
  const rawItems = itemsWrapper?.Item ?? itemsWrapper?.item ?? data.Items ?? data.items;
  const list = Array.isArray(rawItems) ? rawItems : [];
  const items = list.flatMap((entry) => {
    const row = asRecord(entry);
    if (!row) return [];
    const productCode =
      typeof row.ProductCode === "string"
        ? row.ProductCode
        : typeof row.productCode === "string"
          ? row.productCode
          : undefined;
    const productName =
      typeof row.ProductName === "string"
        ? row.ProductName
        : typeof row.productName === "string"
          ? row.productName
          : undefined;
    return [
      {
        outstandingAmount: parseMoney(row.OutstandingAmount ?? row.outstandingAmount),
        ...(productCode ? { productCode } : {}),
        ...(productName ? { productName } : {}),
      },
    ];
  });
  return { ...(billingCycle ? { billingCycle } : {}), items };
}

/** `account.funds` — QueryAccountBalance (RAM: bss:DescribeAcccount). */
export async function checkAccountFunds(ctx: ProbeSurface, localize: Localize): Promise<Finding> {
  const host = bssOpenApiHost(ctx.settings.consoleSite);
  const response = await ctx.client.openApiJson({
    host,
    path: "/",
    action: QUERY_ACCOUNT_BALANCE,
    version: BSS_API_VERSION,
    method: "POST",
  });
  const balance = readBalanceData(response);
  if (
    !balance ||
    (balance.availableAmount === undefined &&
      balance.availableCashAmount === undefined &&
      balance.creditAmount === undefined)
  ) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoData,
      headline: localize({
        "en-US": "Account balance payload missing amount fields",
        "zh-CN": "账户余额响应缺少金额字段",
      }),
      evidence: [
        localize({
          "en-US": `QueryAccountBalance returned no AvailableAmount / AvailableCashAmount / CreditAmount (${host})`,
          "zh-CN": `QueryAccountBalance 未返回 AvailableAmount / AvailableCashAmount / CreditAmount（${host}）`,
        }),
      ],
      structured: { host, action: QUERY_ACCOUNT_BALANCE },
    };
  }

  const available = balance.availableAmount;
  const currency = balance.currency;
  const evidence = [
    ...(available !== undefined
      ? [
          localize({
            "en-US": `available ${moneyLabel(available, currency)}`,
            "zh-CN": `可用额度 ${moneyLabel(available, currency)}`,
          }),
        ]
      : []),
    ...(balance.availableCashAmount !== undefined
      ? [
          localize({
            "en-US": `cash ${moneyLabel(balance.availableCashAmount, currency)}`,
            "zh-CN": `现金余额 ${moneyLabel(balance.availableCashAmount, currency)}`,
          }),
        ]
      : []),
    ...(balance.creditAmount !== undefined
      ? [
          localize({
            "en-US": `credit ${moneyLabel(balance.creditAmount, currency)}`,
            "zh-CN": `信控额度 ${moneyLabel(balance.creditAmount, currency)}`,
          }),
        ]
      : []),
  ];
  const negative = available !== undefined && available < 0;
  return {
    status: negative ? DoctorStatus.Warn : DoctorStatus.Pass,
    reason: null,
    headline: localize(
      available !== undefined
        ? {
            "en-US": `Available balance ${moneyLabel(available, currency)}${negative ? " (negative)" : ""}`,
            "zh-CN": `可用额度 ${moneyLabel(available, currency)}${negative ? "（为负）" : ""}`,
          }
        : {
            "en-US": "Account balance fields returned",
            "zh-CN": "已返回账户余额字段",
          },
    ),
    evidence,
    structured: {
      host,
      action: QUERY_ACCOUNT_BALANCE,
      currency: currency ?? null,
      available_amount: available ?? null,
      available_cash_amount: balance.availableCashAmount ?? null,
      credit_amount: balance.creditAmount ?? null,
      mybank_credit_amount: balance.mybankCreditAmount ?? null,
      quota_limit: balance.quotaLimit ?? null,
    },
  };
}

/** `account.repayment` — QueryBillOverview OutstandingAmount (RAM: bss:DescribeBillList). */
export async function checkAccountRepayment(
  ctx: ProbeSurface,
  localize: Localize,
  nowMs = Date.now(),
): Promise<Finding> {
  const host = bssOpenApiHost(ctx.settings.consoleSite);
  const cycles = [billingCycleYm(nowMs, 0), billingCycleYm(nowMs, -1)];
  const pages = await Promise.allSettled(
    cycles.map((billingCycle) =>
      ctx.client.openApiJson({
        host,
        path: "/",
        action: QUERY_BILL_OVERVIEW,
        version: BSS_API_VERSION,
        method: "POST",
        queryParams: { BillingCycle: billingCycle },
      }),
    ),
  );

  const evidence: string[] = [];
  const cycleRows: Array<{
    billing_cycle: string;
    outstanding_amount: number | null;
    item_count: number | null;
    error?: string;
  }> = [];
  let totalOutstanding = 0;
  let judgedCycles = 0;
  let firstFailure: unknown;

  for (const [index, page] of pages.entries()) {
    const billingCycle = cycles[index]!;
    if (page.status === "rejected") {
      firstFailure ??= page.reason;
      const detail =
        page.reason instanceof Error
          ? page.reason.message
          : typeof page.reason === "string"
            ? page.reason
            : "query failed";
      evidence.push(
        localize({
          "en-US": `${billingCycle}: QueryBillOverview failed (${detail})`,
          "zh-CN": `${billingCycle}：QueryBillOverview 失败（${detail}）`,
        }),
      );
      cycleRows.push({
        billing_cycle: billingCycle,
        outstanding_amount: null,
        item_count: null,
        error: detail,
      });
      continue;
    }
    const overview = readBillOverview(page.value);
    const amounts = overview.items.map((item) => item.outstandingAmount);
    if (amounts.some((amount) => amount === undefined)) {
      evidence.push(
        localize({
          "en-US": `${billingCycle}: overview items missing OutstandingAmount`,
          "zh-CN": `${billingCycle}：总览项缺少 OutstandingAmount`,
        }),
      );
      cycleRows.push({
        billing_cycle: billingCycle,
        outstanding_amount: null,
        item_count: overview.items.length,
      });
      continue;
    }
    const cycleTotal = amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0);
    totalOutstanding += cycleTotal;
    judgedCycles += 1;
    evidence.push(
      localize({
        "en-US": `${billingCycle}: outstanding ${moneyLabel(cycleTotal, undefined)} across ${overview.items.length} overview row(s)`,
        "zh-CN": `${billingCycle}：未结清 ${moneyLabel(cycleTotal, undefined)}，总览 ${overview.items.length} 行`,
      }),
    );
    for (const item of overview.items.slice(0, 3)) {
      if (item.outstandingAmount === undefined || item.outstandingAmount === 0) continue;
      evidence.push(
        localize({
          "en-US": `${billingCycle}: ${item.productCode ?? item.productName ?? "item"} outstanding ${item.outstandingAmount}`,
          "zh-CN": `${billingCycle}：${item.productCode ?? item.productName ?? "项目"} 未结清 ${item.outstandingAmount}`,
        }),
      );
    }
    cycleRows.push({
      billing_cycle: billingCycle,
      outstanding_amount: cycleTotal,
      item_count: overview.items.length,
    });
  }

  if (judgedCycles === 0) {
    if (firstFailure) throw firstFailure;
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoData,
      headline: localize({
        "en-US": "No bill-overview outstanding amounts returned",
        "zh-CN": "账单总览未返回未结清金额",
      }),
      evidence,
      structured: {
        host,
        action: QUERY_BILL_OVERVIEW,
        cycles: cycleRows,
        scope: "billing_cycle_overview",
      },
    };
  }

  const incomplete = judgedCycles < cycles.length;
  const hasDebt = totalOutstanding > 0;
  const status = hasDebt
    ? DoctorStatus.Warn
    : incomplete
      ? DoctorStatus.Unknown
      : DoctorStatus.Pass;
  const reason = hasDebt ? null : incomplete ? DoctorReason.Inconclusive : null;
  return {
    status,
    reason,
    headline: localize(
      hasDebt
        ? {
            "en-US": `Outstanding ${moneyLabel(totalOutstanding, undefined)} across ${judgedCycles}/${cycles.length} billing-cycle overview(s)`,
            "zh-CN": `${judgedCycles}/${cycles.length} 个账期总览未结清合计 ${moneyLabel(totalOutstanding, undefined)}`,
          }
        : incomplete
          ? {
              "en-US": `No outstanding in ${judgedCycles}/${cycles.length} billing-cycle overview(s); other cycle(s) unread`,
              "zh-CN": `${judgedCycles}/${cycles.length} 个账期总览无未结清；其余账期未读到`,
            }
          : {
              "en-US": `No outstanding in billing-cycle overview (${cycles.join(", ")})`,
              "zh-CN": `账期总览无未结清（${cycles.join("、")}）`,
            },
    ),
    evidence: [
      localize({
        "en-US":
          "OutstandingAmount is cycle-scoped bill overview (ordinary arrears or credit settlement); not a live fund-account uncleared total",
        "zh-CN":
          "OutstandingAmount 为账期账单总览口径（普通用户欠费或信用客户信用结算），不是资金账户实时未结清总额",
      }),
      ...evidence,
    ],
    structured: {
      host,
      action: QUERY_BILL_OVERVIEW,
      cycles: cycleRows,
      outstanding_amount: totalOutstanding,
      judged_cycles: judgedCycles,
      scope: "billing_cycle_overview",
    },
    suggestion: hasDebt
      ? localize({
          "en-US":
            "Review the Aliyun billing console for repayment details; doctor does not initiate payment.",
          "zh-CN": "请到阿里云费用与成本控制台核对还款明细；doctor 不会发起充值或还款。",
        })
      : undefined,
  };
}
