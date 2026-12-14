import {
  DoctorReason,
  DoctorSection,
  DoctorStatus,
  buildDoctorReport,
  defineCommand,
  fetchModelList,
  formatCommand,
  modelsLimitsPath,
  openApiTimestampHint,
  unwrapResponse,
  type CommandContext,
  type DoctorCheckResult,
  type Identity,
  type LocalizedText,
} from "bailian-cli-core";
import { buildQuery } from "../shared/params.ts";
import { readAccountIdentity } from "./account-identity.ts";
import { readAccountWorkspace } from "./account-workspace.ts";
import { readModelLimits, readModelSamples } from "./account-model.ts";
import {
  SLR_STATUS_API,
  TELEMETRY_SUPPORTED_REGIONS,
  getTelemetryGroupSwitch,
  getTelemetryServiceStatus,
  pollTelemetryApi,
  unwrapConsolePrimitive,
} from "../shared/telemetry.ts";
import {
  FREE_TIER_API,
  FREE_TIER_ONLY_STATUS_API,
  OVERVIEW_API,
  extractOverviewData,
  extractQuotas,
  extractFreeTierOnlyStatuses,
} from "../usage/shared.ts";
import {
  TOKEN_PLAN_SUBSCRIPTION_API,
  TOKEN_PLAN_USAGE_API,
  readTokenPlanSubscription,
  readTokenPlanWindows,
} from "../usage/token-plan.ts";
import {
  describePersonalSubscription,
  describePlanUsage,
  describeDelivery,
  deliverySuggestion,
} from "./account-display.ts";
import { fetchLogServiceStatus } from "../log/status.ts";
import { callTokenPlanApi } from "../token-plan/utils.ts";
import type { GetSubscriptionSeatDetailsResponse } from "../token-plan/types.ts";
import { serverCountLabel } from "./counting.ts";
import type { Localize } from "./checks.ts";
import { emitDoctorReport } from "./emit.ts";
import { classifyProbeError, errorText } from "./probe.ts";

type ProbeSurface = Pick<CommandContext, "client" | "identity" | "localize" | "settings">;

/** One fixed row of the account report. The id order is the machine contract. */
interface AccountField {
  id: string;
  scope: LocalizedText;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Read-only OpenAPI action behind `bl token-plan list-seats`; same constants there. */
const SEAT_DETAIL_ACTION = "GetSubscriptionSeatDetails";
const SEAT_DETAIL_PATH = "/tokenplan/subscription/seat-detail";

const MONITOR_SERVICE_TYPE = "ModelMonitor";
const MONITOR_GROUP_TYPE = "Monitor";

const ACCOUNT_FIELDS: AccountField[] = [
  {
    id: "account.identity",
    scope: {
      "en-US": "Masked account id and main-account relationship from Console loginInfo",
      "zh-CN": "控制台 loginInfo 返回的脱敏账号 ID 与主账号关系",
    },
  },
  {
    id: "account.workspace",
    scope: {
      "en-US": "Workspaces this identity can enter",
      "zh-CN": "该身份可进入的工作空间列表",
    },
  },
  {
    id: "account.funds",
    scope: { "en-US": "Account balance", "zh-CN": "账户余额" },
  },
  {
    id: "account.repayment",
    scope: {
      "en-US": "Outstanding amount and repayment status",
      "zh-CN": "欠费金额与还款状态",
    },
  },
  {
    id: "account.free_tier",
    scope: {
      "en-US": "Free-tier remaining quota per model",
      "zh-CN": "各模型免费额度余量",
    },
  },
  {
    id: "account.personal_usage",
    scope: {
      "en-US": "Personal plan usage window",
      "zh-CN": "个人版套餐用量窗口",
    },
  },
  {
    id: "account.personal_subscription",
    scope: {
      "en-US": "Personal Token Plan subscription and expiry",
      "zh-CN": "个人 Token Plan 订阅状态与到期时间",
    },
  },
  {
    id: "account.team_plan",
    scope: {
      "en-US": "Team seats and their assignment",
      "zh-CN": "团队版席位与分配情况",
    },
  },
  {
    id: "account.model_limits",
    scope: {
      "en-US": "Rate-limit rows the platform holds for this key",
      "zh-CN": "平台为当前 Key 返回的限流记录",
    },
  },
  {
    id: "account.recent_usage",
    scope: {
      "en-US": "Usage over the recent window across models",
      "zh-CN": "近期跨模型用量汇总",
    },
  },
  {
    id: "account.log_delivery",
    scope: {
      "en-US": "Inference log delivery configuration",
      "zh-CN": "推理日志投递配置",
    },
  },
  {
    id: "account.monitor_delivery",
    scope: {
      "en-US": "Metrics delivery (CMS authorization and instance state)",
      "zh-CN": "指标投递（CMS 授权与实例状态）",
    },
  },
];

interface FieldVerdict {
  status: DoctorCheckResult["status"];
  reason: DoctorCheckResult["reason"];
  headline: string;
  suggestion?: string;
}

/**
 * Map a failed account query onto a verdict without blaming the account.
 *
 * An account field is a data question, not a credential question, so even a
 * rejection is reported as "this run could not read the field" (`unknown`)
 * rather than a health failure: the credential verdict belongs to `doctor auth`,
 * and doubling it here would make one root cause fail two commands. A server
 * error is inconclusive about the account; preserve its original evidence.
 */
function queryVerdict(
  error: unknown,
  localize: Localize,
  identity: Identity,
  options: { localMeaning?: LocalizedText } = {},
): FieldVerdict {
  const recovery = openApiTimestampHint(error);
  if (recovery) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
      headline: localize({ "en-US": "Request timestamp rejected", "zh-CN": "请求时间戳被拒绝" }),
      suggestion: localize(recovery),
    };
  }
  const kind = classifyProbeError(error);
  if (kind === "auth" || kind === "permission" || kind === "local") {
    return {
      status: DoctorStatus.Unknown,
      reason: kind === "local" ? DoctorReason.NotRun : DoctorReason.NoPermission,
      headline:
        kind === "local"
          ? localize(
              options.localMeaning ?? {
                "en-US": "The local credential could not be used for this query",
                "zh-CN": "本次查询无法使用本地凭证",
              },
            )
          : localize({
              "en-US": "Access was denied for this query (see doctor auth)",
              "zh-CN": "此查询被拒绝访问（见 doctor auth）",
            }),
      suggestion: formatCommand(identity, "doctor auth"),
    };
  }
  if (kind === "timeout") {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Timeout,
      headline: localize({
        "en-US": "not answered: the query timed out",
        "zh-CN": "未取到结果：查询超时",
      }),
    };
  }
  if (kind === "transport") {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
      headline: localize({
        "en-US": "not answered: the platform was unreachable",
        "zh-CN": "未取到结果：无法连接到平台",
      }),
    };
  }
  return {
    status: DoctorStatus.Unknown,
    reason: DoctorReason.Inconclusive,
    headline: localize({
      "en-US": "not answered: the platform returned an error",
      "zh-CN": "未取到结果：平台返回了错误",
    }),
  };
}

/** Billing fields this build cannot read at all, with the exact reason. */
const UNREACHABLE_FIELDS: Record<string, LocalizedText> = {
  "account.funds": {
    "en-US":
      "balance lives in the billing domain, which has no read-only API wired into this CLI; check the Aliyun billing console",
    "zh-CN": "余额属于计费域，本 CLI 未接入对应只读 API；请在阿里云费用与成本控制台查看",
  },
  "account.repayment": {
    "en-US":
      "outstanding amount is in the same billing domain as account.funds and is not reachable from this command",
    "zh-CN": "欠费金额与 account.funds 同属计费域，本命令无法读取",
  },
};

function unreachableCheck(field: AccountField, localize: Localize): DoctorCheckResult {
  return {
    id: field.id,
    section: DoctorSection.Account,
    scope: localize(field.scope),
    status: DoctorStatus.Unknown,
    reason: DoctorReason.NotRun,
    headline: localize({
      "en-US": "not reachable from this CLI",
      "zh-CN": "CLI 侧无该只读接口",
    }),
    evidence: [localize(UNREACHABLE_FIELDS[field.id] ?? field.scope)],
    suggestion: localize({
      "en-US": "Read this field in the Aliyun console; the CLI has no read-only endpoint for it.",
      "zh-CN": "请在阿里云控制台查看该项；CLI 侧没有对应的只读接口。",
    }),
  };
}

function skippedConsole(
  field: AccountField,
  localize: Localize,
  identity: Identity,
  options: { openApiConfigured?: boolean } = {},
): DoctorCheckResult {
  return {
    id: field.id,
    section: DoctorSection.Account,
    scope: localize(field.scope),
    status: DoctorStatus.Unknown,
    reason: DoctorReason.NotRun,
    headline: options.openApiConfigured
      ? localize({
          "en-US": "AK/SK configured; Console session was not exchanged for this check",
          "zh-CN": "已配置 AK/SK；本次检查未换取控制台会话",
        })
      : localize({
          "en-US": "needs a console session (not configured)",
          "zh-CN": "需要控制台会话（当前未配置）",
        }),
    suggestion: options.openApiConfigured
      ? localize({
          "en-US": `Doctor stays read-only and does not mint a Console token. Use ${formatCommand(identity, "auth login --console")} or a Console command when you need a session.`,
          "zh-CN": `doctor 保持只读、不会代为换取控制台令牌。需要会话时请运行 ${formatCommand(identity, "auth login --console")} 或任意控制台命令。`,
        })
      : formatCommand(identity, "doctor auth --type console"),
  };
}

/** The seat query authenticates as OpenAPI, which a model-key-only run lacks. */
function skippedOpenApi(
  field: AccountField,
  localize: Localize,
  identity: Identity,
): DoctorCheckResult {
  return {
    id: field.id,
    section: DoctorSection.Account,
    scope: localize(field.scope),
    status: DoctorStatus.Unknown,
    reason: DoctorReason.NotRun,
    headline: localize({
      "en-US": "needs OpenAPI credentials (AK/SK or OAuth STS, not configured)",
      "zh-CN": "需要 OpenAPI 凭证（AK/SK 或 OAuth STS，当前未配置）",
    }),
    suggestion: formatCommand(identity, "doctor auth --type openapi"),
  };
}

/** Telemetry-backed fields only exist in a subset of console regions. */
function telemetryRegionSkip(
  field: AccountField,
  localize: Localize,
  region: string,
): DoctorCheckResult {
  return {
    id: field.id,
    section: DoctorSection.Account,
    scope: localize(field.scope),
    status: DoctorStatus.Unknown,
    reason: DoctorReason.NotApplicable,
    headline: localize({
      "en-US": `telemetry is not deployed in ${region}`,
      "zh-CN": `${region} 未部署遥测服务`,
    }),
    evidence: [
      localize({
        "en-US": `supported regions: ${TELEMETRY_SUPPORTED_REGIONS.join(", ")}`,
        "zh-CN": `支持的地域：${TELEMETRY_SUPPORTED_REGIONS.join(", ")}`,
      }),
    ],
  };
}

/** Run one field's network reads; a throw becomes a classified verdict, never a crash. */
async function fieldResult(
  field: AccountField,
  localize: Localize,
  identity: Identity,
  read: () => Promise<Omit<DoctorCheckResult, "id" | "section" | "scope">>,
  options: { localMeaning?: LocalizedText; secrets?: readonly string[] } = {},
): Promise<DoctorCheckResult> {
  const base = {
    id: field.id,
    section: DoctorSection.Account,
    scope: localize(field.scope),
  };
  try {
    return { ...base, ...(await read()) };
  } catch (error) {
    const verdict = queryVerdict(error, localize, identity, options);
    const evidence = [errorText(error, options.secrets)];
    return {
      ...base,
      status: verdict.status,
      reason: verdict.reason,
      headline: verdict.headline,
      evidence,
      ...(verdict.suggestion ? { suggestion: verdict.suggestion } : {}),
    };
  }
}

function countValue(value: unknown): number | undefined {
  const numeric = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof numeric === "number" && Number.isSafeInteger(numeric) && numeric >= 0
    ? numeric
    : undefined;
}

/** One catalog page only — bare `doctor account` must not page the full model list. */
const FREE_TIER_CATALOG_QUERY_LIMIT = 20;

/** `account.free_tier` — quota per model, over the catalog this key can see. */
async function checkFreeTier(
  ctx: ProbeSurface,
  localize: Localize,
  identity: Identity,
  target?: string,
  secrets: readonly string[] = [],
): Promise<Omit<DoctorCheckResult, "id" | "section" | "scope">> {
  let models: string[];
  let catalogTotal: number;
  let sampled: boolean;
  if (target) {
    models = [target];
    catalogTotal = 1;
    sampled = false;
  } else {
    const page = await fetchModelList((api, data) => ctx.client.console(api, data), {
      pageNo: 1,
      pageSize: FREE_TIER_CATALOG_QUERY_LIMIT,
    });
    models = page.models
      .map((item) => (typeof item.model === "string" ? item.model.trim() : ""))
      .filter(Boolean)
      .slice(0, FREE_TIER_CATALOG_QUERY_LIMIT);
    catalogTotal =
      Number.isFinite(page.total) && page.total >= models.length ? page.total : models.length;
    sampled = catalogTotal > models.length;
  }
  const result = await ctx.client.console<Record<string, unknown>>(FREE_TIER_API, {
    queryFreeTierQuotaRequest: { models },
  });
  const quotas = extractQuotas(result).filter(
    (quota) => typeof quota?.model === "string" && (!target || quota.model === target),
  );
  const now = Date.now();
  const expired = (expiry: number) => expiry > 0 && expiry <= now;
  const measured = quotas.filter(
    (quota) =>
      Number.isFinite(quota.quotaTotal) &&
      quota.quotaTotal >= 0 &&
      Number.isFinite(quota.quotaInitTotal) &&
      quota.quotaInitTotal > 0,
  );
  const active = measured.filter(
    (quota) => quota.quotaStatus === "VALID" && !expired(quota.quotaValidityPeriod),
  );
  const exhausted = active.filter((quota) => quota.quotaTotal === 0);
  const evidence = [
    localize({ "en-US": "models queried", "zh-CN": "查询模型数" }) +
      ` ${models.length}` +
      (sampled
        ? localize({
            "en-US": ` of ${catalogTotal} (catalog sample)`,
            "zh-CN": ` / ${catalogTotal}（目录抽样）`,
          })
        : "") +
      `, ` +
      localize({ "en-US": "quota rows", "zh-CN": "额度记录" }) +
      ` ${quotas.length}`,
  ];
  // Health uses every measurable row; the sample only limits display / switch probes.
  const unhealthy = measured.filter(
    (quota) => expired(quota.quotaValidityPeriod) || quota.quotaTotal === 0,
  );
  const sample = [...measured]
    .sort((left, right) => {
      const leftBad = expired(left.quotaValidityPeriod) || left.quotaTotal === 0 ? 0 : 1;
      const rightBad = expired(right.quotaValidityPeriod) || right.quotaTotal === 0 ? 0 : 1;
      if (leftBad !== rightBad) return leftBad - rightBad;
      return left.quotaTotal / left.quotaInitTotal - right.quotaTotal / right.quotaInitTotal;
    })
    .slice(0, 3);
  if (!sample.length) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoData,
      headline: localize({
        "en-US": "No measurable free-tier quota returned",
        "zh-CN": "未返回可核验的免费额度",
      }),
      evidence,
      suggestion: formatCommand(identity, "usage free"),
    };
  }
  const stops = new Map<string, boolean>();
  let failure: FieldVerdict | undefined;
  try {
    const raw = await ctx.client.console(FREE_TIER_ONLY_STATUS_API, {
      queryFreeTierOnlyStatusRequest: { models: sample.map((quota) => quota.model) },
    });
    for (const row of extractFreeTierOnlyStatuses(raw))
      if (typeof row?.freeTierOnly === "boolean") stops.set(row.model, row.freeTierOnly);
  } catch (error) {
    failure = queryVerdict(error, localize, identity);
    evidence.push(errorText(error, secrets));
  }
  const details = sample.map((quota) => {
    const expires =
      quota.quotaValidityPeriod > 0 &&
      Number.isFinite(new Date(quota.quotaValidityPeriod).getTime())
        ? quota.quotaValidityPeriod
        : null;
    const autoStop = stops.get(quota.model) ?? null;
    const atEnd = expired(quota.quotaValidityPeriod) || quota.quotaTotal === 0;
    const behavior =
      autoStop === null
        ? localize({ "en-US": "auto-stop unverified", "zh-CN": "用完即停未核验" })
        : autoStop
          ? localize({ "en-US": "auto-stop on", "zh-CN": "用完即停已开" })
          : localize({ "en-US": "auto-stop off", "zh-CN": "用完即停已关" });
    evidence.push(
      localize({
        "en-US": `${quota.model}: ${quota.quotaTotal}/${quota.quotaInitTotal}, expiry: ${expires ? new Date(expires).toISOString() : "unknown"}; ${behavior}${atEnd && autoStop !== null ? (autoStop ? "; requests may stop" : "; paid usage may apply") : ""}`,
        "zh-CN": `${quota.model}：${quota.quotaTotal}/${quota.quotaInitTotal}，到期：${expires ? new Date(expires).toISOString() : "未知"}；${behavior}${atEnd && autoStop !== null ? (autoStop ? "；调用可能停止" : "；可能转入付费") : ""}`,
      }),
    );
    return {
      model: quota.model,
      remaining: quota.quotaTotal,
      total: quota.quotaInitTotal,
      expires_at: expires,
      auto_stop: autoStop,
      quota_status: quota.quotaStatus,
    };
  });
  const partial =
    failure || details.some((row) => row.auto_stop === null || row.expires_at === null);
  const warn = unhealthy.length > 0;
  return {
    status: warn
      ? DoctorStatus.Warn
      : partial || !active.length
        ? DoctorStatus.Unknown
        : DoctorStatus.Pass,
    reason: warn
      ? null
      : partial || !active.length
        ? (failure?.reason ?? DoctorReason.Inconclusive)
        : null,
    headline: localize({
      "en-US": `${sampled ? "at least " : ""}${active.length} free-tier quota(s) active${exhausted.length > 0 ? `, ${exhausted.length} used up` : ""}${unhealthy.length > exhausted.length ? `, ${unhealthy.length - exhausted.length} expired` : ""}${sampled ? ` (sample ${models.length}/${catalogTotal})` : ""}`,
      "zh-CN": `${sampled ? "至少 " : ""}生效免费额度 ${active.length} 项${exhausted.length > 0 ? `，已用尽 ${exhausted.length} 项` : ""}${unhealthy.length > exhausted.length ? `，已过期 ${unhealthy.length - exhausted.length} 项` : ""}${sampled ? `（抽样 ${models.length}/${catalogTotal}）` : ""}`,
    }),
    evidence,
    structured: {
      active: active.length,
      exhausted: exhausted.length,
      expired: unhealthy.filter((quota) => expired(quota.quotaValidityPeriod)).length,
      catalog: catalogTotal,
      catalog_queried: models.length,
      sampled,
      sample: details,
    },
    subchecks: [
      {
        name: "auto_stop",
        status: details.every((row) => row.auto_stop !== null)
          ? DoctorStatus.Pass
          : DoctorStatus.Unknown,
        reason: details.every((row) => row.auto_stop !== null)
          ? null
          : (failure?.reason ?? DoctorReason.NoData),
      },
    ],
    suggestion: failure?.suggestion ?? formatCommand(identity, "usage free"),
  };
}

/** `account.personal_usage` — the personal token-plan metering window. */
async function checkPersonalUsage(
  ctx: ProbeSurface,
  localize: Localize,
  identity: Identity,
): Promise<Omit<DoctorCheckResult, "id" | "section" | "scope">> {
  const raw = await ctx.client.console<Record<string, unknown>>(TOKEN_PLAN_USAGE_API, {});
  return {
    ...describePlanUsage(readTokenPlanWindows(unwrapResponse(raw)), localize),
    suggestion: formatCommand(identity, "usage token-plan"),
  };
}

/** `account.personal_subscription` — personal Token Plan status / expiry. */
async function checkPersonalSubscription(
  ctx: ProbeSurface,
  localize: Localize,
  identity: Identity,
): Promise<Omit<DoctorCheckResult, "id" | "section" | "scope">> {
  const raw = await ctx.client.console<Record<string, unknown>>(TOKEN_PLAN_SUBSCRIPTION_API, {});
  return {
    ...describePersonalSubscription(
      readTokenPlanSubscription(unwrapResponse(raw as Record<string, unknown>)),
      localize,
    ),
    suggestion: formatCommand(identity, "usage token-plan"),
  };
}

/** `account.team_plan` — team seats, on the OpenAPI (AK/SK or OAuth STS) domain. */
async function checkTeamPlan(
  ctx: ProbeSurface,
  localize: Localize,
  identity: Identity,
  secrets: readonly string[] = [],
): Promise<Omit<DoctorCheckResult, "id" | "section" | "scope">> {
  // Released seats often lack cycle surplus fields; doctor only judges active seats.
  const seatQuery = { PageNo: 1, PageSize: 100, StatusList: ["NORMAL"] };
  const packageQuery = { PageNo: 1, PageSize: 100 };
  const pages = await Promise.allSettled([
    callTokenPlanApi<GetSubscriptionSeatDetailsResponse>({
      client: ctx.client,
      action: SEAT_DETAIL_ACTION,
      path: SEAT_DETAIL_PATH,
      method: "GET",
      queryParams: seatQuery,
    }),
    callTokenPlanApi<GetSubscriptionSeatDetailsResponse>({
      client: ctx.client,
      action: "ListSubscriptionSharedPackages",
      path: "/tokenplan/subscription/shared-packages",
      method: "GET",
      queryParams: packageQuery,
    }),
  ]);
  const evidence: string[] = [];
  const structured: Record<string, unknown> = {};
  const subchecks = pages.map((page, index) => {
    const seats = index === 0;
    const name = seats ? "seats" : "shared_packages";
    const label = seats
      ? localize({ "en-US": "Seats", "zh-CN": "席位" })
      : localize({ "en-US": "Shared packages", "zh-CN": "共享包" });
    if (page.status === "rejected") {
      const verdict = queryVerdict(page.reason, localize, identity, {
        localMeaning: {
          "en-US": "OpenAPI signing credential unavailable",
          "zh-CN": "OpenAPI 签名凭证不可用",
        },
      });
      const detail = `${label}: ${errorText(page.reason, secrets)}`;
      evidence.push(detail);
      return { name, status: verdict.status, reason: verdict.reason, detail };
    }
    const items = page.value?.Data?.Items;
    if (
      !Array.isArray(items) ||
      items.some(
        (item) =>
          !item ||
          typeof item !== "object" ||
          (item.EquityList != null &&
            (!Array.isArray(item.EquityList) ||
              item.EquityList.some((equity) => !equity || typeof equity !== "object"))),
      )
    )
      return { name, status: DoctorStatus.Unknown, reason: DoctorReason.NoData, detail: label };
    const total = countValue(page.value.Data?.Total);
    const rows = items.map((item) => ({
      ...(seats ? { expires_at: item.EndTime ?? null } : {}),
      status: item.Status ?? null,
      equities: (item.EquityList ?? []).map((equity) => ({
        type: equity.EquityType,
        start: equity.CycleStartTime,
        end: equity.CycleEndTime,
        remaining: equity.CycleSurplusValue ?? null,
        total: equity.CycleTotalValue ?? null,
      })),
    }));
    structured[name] = { total, page_rows: items.length, rows };
    if (seats) {
      structured.total = total;
      structured.page_rows = items.length;
      const assignedOnPage = items.filter((item) => {
        const status =
          typeof item.AssignedStatus === "string" ? item.AssignedStatus.toUpperCase() : "";
        if (status === "ASSIGNED" || status === "UNASSIGNED") return status === "ASSIGNED";
        return Boolean(item.AccountId);
      }).length;
      const statusKnown = items.every((item) => {
        const status =
          typeof item.AssignedStatus === "string" ? item.AssignedStatus.toUpperCase() : "";
        return status === "ASSIGNED" || status === "UNASSIGNED" || Boolean(item.AccountId);
      });
      // Page-scoped assignment count only; never treat this as the account residual.
      structured.assigned = statusKnown ? assignedOnPage : null;
      structured.assigned_scope = "page";
    }
    evidence.push(
      localize({
        "en-US": `${label}: ${items.length} on page 1; total ${serverCountLabel(total, items.length, localize)}`,
        "zh-CN": `${label}：首页 ${items.length} 项，总数 ${serverCountLabel(total, items.length, localize)}`,
      }),
    );
    for (const row of rows.slice(0, 3)) {
      const remaining = row.equities
        .map((equity) => `${equity.type ?? "?"} ${equity.remaining ?? "?"}/${equity.total ?? "?"}`)
        .join(", ");
      evidence.push(
        localize({
          "en-US": `${label}: ${row.status ?? "?"}${seats ? `; expiry: ${row.expires_at ?? "?"}` : ""}; remaining: ${remaining || "?"}`,
          "zh-CN": `${label}：${row.status ?? "?"}${seats ? `；到期：${row.expires_at ?? "?"}` : ""}；权益余量：${remaining || "?"}`,
        }),
      );
    }
    const incomplete =
      (!items.length && total !== 0) ||
      rows.some(
        (row) =>
          (seats && row.expires_at == null) ||
          !row.equities.length ||
          row.equities.some((equity) => equity.remaining == null),
      );
    return {
      name,
      status: incomplete ? DoctorStatus.Unknown : DoctorStatus.Pass,
      reason: incomplete ? DoctorReason.Inconclusive : null,
    };
  });
  const missing = subchecks.filter((sub) => sub.status === DoctorStatus.Unknown);
  const recovery = pages
    .map((page) => (page.status === "rejected" ? openApiTimestampHint(page.reason) : undefined))
    .find((hint) => hint !== undefined);
  return {
    status: missing.length ? DoctorStatus.Unknown : DoctorStatus.Pass,
    reason: missing[0]?.reason ?? null,
    headline: localize({
      "en-US": `Team plan: ${2 - missing.length}/2 detail pages verified`,
      "zh-CN": `团队套餐：已核验 ${2 - missing.length}/2 类明细首页`,
    }),
    evidence,
    structured,
    subchecks,
    suggestion: recovery
      ? localize(recovery)
      : formatCommand(
          identity,
          missing.some(
            (sub) => sub.reason === DoctorReason.NotRun || sub.reason === DoctorReason.NoPermission,
          )
            ? "doctor auth --type openapi"
            : "token-plan list-seats",
        ),
  };
}

/** `account.model_limits` — the one account field reachable on the API-key domain. */
async function checkModelLimits(
  ctx: ProbeSurface,
  localize: Localize,
  identity: Identity,
  hasKey: boolean,
): Promise<Omit<DoctorCheckResult, "id" | "section" | "scope">> {
  if (!hasKey) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NotRun,
      headline: localize({ "en-US": "no model API key", "zh-CN": "未配置模型 API Key" }),
      suggestion: formatCommand(identity, "doctor auth --type api-key"),
    };
  }
  interface LimitsResponse {
    output?: { total?: number; quotas?: { model?: string; workspace_id?: string }[] };
  }
  const response = await ctx.client.requestJson<LimitsResponse>({
    path: modelsLimitsPath() + buildQuery({ page_no: 1, page_size: 1 }),
  });
  if (!Array.isArray(response.output?.quotas))
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoData,
      headline: localize({
        "en-US": "No model-limit page returned",
        "zh-CN": "未返回模型限额列表",
      }),
    };
  const quotas = response.output.quotas;
  const total = serverCountLabel(response.output?.total, quotas.length, localize);
  const workspaces = [
    ...new Set(quotas.map((quota) => quota.workspace_id).filter((value) => Boolean(value))),
  ];
  return {
    status: DoctorStatus.Pass,
    reason: null,
    headline: localize({
      "en-US": `${total} limit row(s) visible to this key`,
      "zh-CN": `当前 Key 可见限流记录 ${total} 条`,
    }),
    evidence: [
      localize({ "en-US": "rows read", "zh-CN": "本页读取" }) +
        ` ${quotas.length}` +
        `, ` +
        localize({ "en-US": "server total", "zh-CN": "服务端 total" }) +
        ` ${total}`,
      ...(workspaces.length > 0
        ? [`${localize({ "en-US": "workspace", "zh-CN": "工作空间" })} ${workspaces.join(", ")}`]
        : []),
    ],
    structured: { total: response.output?.total, workspaces },
    suggestion: formatCommand(identity, "quota list --model <model>"),
  };
}

/** `account.recent_usage` — telemetry overview over the last 7 days. */
async function checkRecentUsage(
  ctx: ProbeSurface,
  localize: Localize,
  identity: Identity,
): Promise<Omit<DoctorCheckResult, "id" | "section" | "scope">> {
  const endTime = Date.now();
  const startTime = endTime - 7 * DAY_MS;
  const result = await pollTelemetryApi(ctx.client, OVERVIEW_API, {
    startTime,
    endTime,
    modelCallSource: "Online",
    ...(ctx.settings.workspaceId ? { filterWorkspaceId: ctx.settings.workspaceId } : {}),
  });
  const overview = result ? extractOverviewData(result) : undefined;
  if (!result) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Timeout,
      headline: localize({
        "en-US": "the usage report is still being generated",
        "zh-CN": "用量报表仍在生成中",
      }),
      suggestion: formatCommand(identity, "usage summary"),
    };
  }
  if (
    !overview ||
    !Number.isFinite(overview.callSuccessCount) ||
    !Number.isFinite(overview.modelCount)
  ) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoData,
      headline: localize({
        "en-US": "the telemetry endpoint returned no overview",
        "zh-CN": "遥测接口未返回汇总数据",
      }),
      suggestion: formatCommand(identity, "usage summary"),
    };
  }
  const evidence = (overview.usages ?? [])
    .slice(0, 3)
    .map((usage) => `${usage.key} ${usage.value}${usage.unit ? ` ${usage.unit}` : ""}`);
  return {
    status: DoctorStatus.Pass,
    reason: null,
    headline: localize({
      "en-US": `${overview.callSuccessCount} successful call(s) across ${overview.modelCount} model(s) in 7 days`,
      "zh-CN": `近 7 天成功调用 ${overview.callSuccessCount} 次，覆盖 ${overview.modelCount} 个模型`,
    }),
    evidence: [
      ...(Number.isFinite(overview.callCount)
        ? [`${localize({ "en-US": "total calls", "zh-CN": "调用总数" })} ${overview.callCount}`]
        : []),
      ...evidence,
    ],
    structured: {
      window_days: 7,
      models: overview.modelCount,
      success: overview.callSuccessCount,
    },
    suggestion: formatCommand(identity, "usage summary"),
  };
}

/** `account.log_delivery` — audit/inference log delivery state (same reads as `log status`). */
async function checkLogDelivery(
  ctx: ProbeSurface,
  localize: Localize,
  identity: Identity,
): Promise<Omit<DoctorCheckResult, "id" | "section" | "scope">> {
  const status = await fetchLogServiceStatus(ctx.client, ctx.settings.workspaceId);
  const inference = describeDelivery(
    status.inference,
    status.inferenceSwitch,
    status.slrAuthorized,
    localize,
  );
  const audit = describeDelivery(status.audit, status.auditSwitch, status.slrAuthorized, localize);
  const authorization = status.slrAuthorized
    ? localize({ "en-US": "SLS authorized", "zh-CN": "SLS 已授权" })
    : localize({ "en-US": "SLS not authorized", "zh-CN": "SLS 未授权" });
  // Inference delivery requires audit delivery to stay on (same rule as `log status`).
  const auditReady =
    status.slrAuthorized &&
    status.audit.openStatus === true &&
    status.audit.instanceStatus === "Ready" &&
    status.auditSwitch === true;
  let topStatus = inference.status;
  let topReason = inference.reason;
  if (inference.status === DoctorStatus.Pass && !auditReady) {
    topStatus = DoctorStatus.Warn;
    topReason = null;
  }
  return {
    status: topStatus,
    reason: topReason,
    headline: localize({
      "en-US": `${authorization}; inference log: ${inference.detail}${auditReady ? "" : " (audit prerequisite unmet)"}`,
      "zh-CN": `${authorization}；推理日志：${inference.detail}${auditReady ? "" : "（审计日志前置未满足）"}`,
    }),
    evidence: [
      localize({ "en-US": `Audit log: ${audit.detail}`, "zh-CN": `审计日志：${audit.detail}` }),
      localize({
        "en-US": `Inference log: ${inference.detail}`,
        "zh-CN": `推理日志：${inference.detail}`,
      }),
    ],
    structured: {
      slr_authorized: status.slrAuthorized,
      inference_open: status.inference.openStatus,
      audit_open: status.audit.openStatus,
      inference_switch: status.inferenceSwitch,
      audit_switch: status.auditSwitch,
      inference_instance: status.inference.instanceStatus,
      audit_prerequisite_met: auditReady,
    },
    suggestion: deliverySuggestion(
      status.slrAuthorized,
      status.inference,
      status.inferenceSwitch,
      formatCommand(identity, "log status"),
      localize,
    ),
  };
}

/** `account.monitor_delivery` — CMS SLR, Prometheus instance, delivery switch. */
async function checkMonitorDelivery(
  ctx: ProbeSurface,
  localize: Localize,
  identity: Identity,
): Promise<Omit<DoctorCheckResult, "id" | "section" | "scope">> {
  const workspaceId = ctx.settings.workspaceId;
  const [slrRaw, serviceStatus, deliverySwitch] = await Promise.all([
    ctx.client.console(SLR_STATUS_API, {
      reqDTO: { ...(workspaceId ? { workspaceId } : {}), slrType: "Cms" },
    }),
    getTelemetryServiceStatus(ctx.client, MONITOR_SERVICE_TYPE, workspaceId),
    getTelemetryGroupSwitch(ctx.client, MONITOR_GROUP_TYPE, workspaceId),
  ]);
  const slrValue = unwrapConsolePrimitive(slrRaw);
  const slrAuthorized = typeof slrValue === "boolean" ? slrValue : null;
  const delivery = describeDelivery(
    serviceStatus,
    deliverySwitch,
    slrAuthorized === true,
    localize,
  );
  const authorization =
    slrAuthorized === null
      ? localize({ "en-US": "CMS authorization unknown", "zh-CN": "CMS 授权状态未知" })
      : slrAuthorized
        ? localize({ "en-US": "CMS authorized", "zh-CN": "CMS 已授权" })
        : localize({ "en-US": "CMS not authorized", "zh-CN": "CMS 未授权" });
  const status = slrAuthorized === null ? DoctorStatus.Unknown : delivery.status;
  const reason = slrAuthorized === null ? DoctorReason.Inconclusive : delivery.reason;
  return {
    status,
    reason,
    headline: localize({
      "en-US": `${authorization}; ${delivery.detail}`,
      "zh-CN": `${authorization}；${delivery.detail}`,
    }),
    evidence: [authorization, delivery.detail],
    structured: {
      slr_authorized: slrAuthorized,
      open: serviceStatus.openStatus,
      switch: deliverySwitch,
      instance_status: serviceStatus.instanceStatus,
    },
    suggestion: deliverySuggestion(
      slrAuthorized === true,
      serviceStatus,
      deliverySwitch,
      formatCommand(identity, "monitor delivery status"),
      localize,
    ),
  };
}

/**
 * `bl doctor account` — account-side fields, each answered by the cheapest
 * read-only query that exists in this CLI.
 *
 * Balance and outstanding amount stay unreported on purpose: the CLI has no
 * read-only BSS endpoint wired yet, so those rows say exactly that instead of
 * pretending a probe ran. Account id uses Console loginInfo (not STS).
 */
export default defineCommand({
  description: {
    "en-US": "Report account-side fields with read-only queries",
    "zh-CN": "用只读查询报告账号侧各项信息",
  },
  auth: "apiKey",
  requiresApiKey: () => "optional",
  optionalConsole: true,
  optionalOpenApi: true,
  flags: {
    model: {
      type: "string",
      valueHint: "<model>",
      description: {
        "en-US": "Check free quota, rate limits and recent samples for this exact model",
        "zh-CN": "查看指定模型的免费额度、限额和近期采样",
      },
    },
  },
  validate: (flags) =>
    flags.model !== undefined && !flags.model.trim()
      ? { "en-US": "--model must not be blank.", "zh-CN": "--model 不能为空。" }
      : undefined,
  usageArgs: "[--model <model>] [flags]",
  exampleArgs: ["", "--output json"],
  notes: [
    {
      "en-US":
        "Without a target workspace only the first page is read. Seat and shared-package details are page-scoped. Account id comes from Console loginInfo; balance and outstanding amount are not queried.",
      "zh-CN":
        "未指定目标空间时仅读取空间首页。席位和共享包明细为本页口径。账号 ID 来自控制台 loginInfo；余额与欠费金额不做查询。",
    },
    {
      "en-US":
        "Console fields require an already-held session (static token or OAuth cache). Doctor never exchanges or refreshes Console tokens; missing sessions report not_run.",
      "zh-CN":
        "控制台字段需要已有会话（静态令牌或 OAuth 缓存）。doctor 不会换取或刷新控制台令牌；缺少会话时报「未核验」。",
    },
    {
      "en-US": "Without --model, free-tier reads a capped catalog sample rather than every model.",
      "zh-CN": "未指定 --model 时，免费额度只查询目录抽样，不会拉全量模型。",
    },
    {
      "en-US":
        "Telemetry-backed fields (recent usage, log/metrics delivery) only exist in the supported console regions; elsewhere they are not applicable.",
      "zh-CN":
        "依赖遥测服务的字段（近期用量、日志/指标投递）只在支持的控制台地域有效，其余地域报「不适用」。",
    },
  ],
  async run(ctx) {
    const { identity, settings, localize } = ctx;
    const hasApiKey = ctx.client.hasCredential("apiKey");
    const canOpenApi = ctx.client.hasCredential("openapi");
    // Peek only — never treat "can mint via AK/SK" as an available Console session.
    const consoleCredential = await ctx.client.peekCachedConsoleCredential();
    const consoleSurface: ProbeSurface | undefined = consoleCredential
      ? { ...ctx, client: ctx.client.withReadOnlyConsole(consoleCredential) }
      : undefined;
    // Redact peeked Console token; pattern-based redaction still covers Bearer blobs.
    const secrets = [consoleCredential?.token].filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
    const withSecrets = { secrets };
    const model = ctx.flags.model?.trim();
    let workspaceRead: ReturnType<typeof readAccountWorkspace> | undefined;
    const workspace = () => (workspaceRead ??= readAccountWorkspace(consoleSurface!));
    let scopedClient: ProbeSurface["client"] | undefined;
    const telemetry = (id: string, read: typeof checkLogDelivery) => {
      const field = fieldOf(id);
      if (!consoleSurface)
        return skippedConsole(field, localize, identity, { openApiConfigured: canOpenApi });
      return fieldResult(
        field,
        localize,
        identity,
        async () => {
          const { region } = consoleSurface.client.consoleTarget;
          if (!(TELEMETRY_SUPPORTED_REGIONS as readonly string[]).includes(region))
            return telemetryRegionSkip(field, localize, region);
          if (!settings.workspaceId) return read(consoleSurface, localize, identity);
          const { switchAgent } = await workspace();
          if (switchAgent === undefined)
            return {
              status: DoctorStatus.Unknown,
              reason: DoctorReason.NotRun,
              headline: localize({
                "en-US": "Target workspace identity unresolved; no telemetry query sent",
                "zh-CN": "未确定目标空间查询身份，未发送遥测请求",
              }),
              suggestion: formatCommand(identity, "workspace list"),
            };
          scopedClient ??= consoleSurface.client.withConsoleSwitchAgent(switchAgent);
          return read({ ...consoleSurface, client: scopedClient }, localize, identity);
        },
        withSecrets,
      );
    };

    const runners: Record<string, () => Promise<DoctorCheckResult>> = {
      "account.identity": async () =>
        consoleSurface
          ? fieldResult(
              fieldOf("account.identity"),
              localize,
              identity,
              () => readAccountIdentity(consoleSurface),
              withSecrets,
            )
          : skippedConsole(fieldOf("account.identity"), localize, identity, {
              openApiConfigured: canOpenApi,
            }),
      "account.funds": async () => unreachableCheck(fieldOf("account.funds"), localize),
      "account.repayment": async () => unreachableCheck(fieldOf("account.repayment"), localize),
      "account.model_limits": async () =>
        fieldResult(
          fieldOf("account.model_limits"),
          localize,
          identity,
          () =>
            model && (hasApiKey || canOpenApi)
              ? readModelLimits(ctx, model)
              : checkModelLimits(ctx, localize, identity, hasApiKey),
          withSecrets,
        ),
      "account.workspace": async () =>
        consoleSurface
          ? fieldResult(
              fieldOf("account.workspace"),
              localize,
              identity,
              async () => (await workspace()).finding,
              withSecrets,
            )
          : skippedConsole(fieldOf("account.workspace"), localize, identity, {
              openApiConfigured: canOpenApi,
            }),
      "account.free_tier": async () =>
        consoleSurface
          ? fieldResult(
              fieldOf("account.free_tier"),
              localize,
              identity,
              () => checkFreeTier(consoleSurface, localize, identity, model, secrets),
              withSecrets,
            )
          : skippedConsole(fieldOf("account.free_tier"), localize, identity, {
              openApiConfigured: canOpenApi,
            }),
      "account.personal_usage": async () =>
        consoleSurface
          ? fieldResult(
              fieldOf("account.personal_usage"),
              localize,
              identity,
              () => checkPersonalUsage(consoleSurface, localize, identity),
              withSecrets,
            )
          : skippedConsole(fieldOf("account.personal_usage"), localize, identity, {
              openApiConfigured: canOpenApi,
            }),
      "account.personal_subscription": async () =>
        consoleSurface
          ? fieldResult(
              fieldOf("account.personal_subscription"),
              localize,
              identity,
              () => checkPersonalSubscription(consoleSurface, localize, identity),
              withSecrets,
            )
          : skippedConsole(fieldOf("account.personal_subscription"), localize, identity, {
              openApiConfigured: canOpenApi,
            }),
      "account.team_plan": async () =>
        canOpenApi
          ? fieldResult(
              fieldOf("account.team_plan"),
              localize,
              identity,
              () => checkTeamPlan(ctx, localize, identity, secrets),
              {
                localMeaning: {
                  "en-US": "no OpenAPI credential (AK/SK or OAuth STS) was injected for this run",
                  "zh-CN": "本次运行未注入 OpenAPI 凭证（AK/SK 或 OAuth STS）",
                },
                ...withSecrets,
              },
            )
          : skippedOpenApi(fieldOf("account.team_plan"), localize, identity),
      "account.recent_usage": async () =>
        telemetry(
          "account.recent_usage",
          model ? (surface) => readModelSamples(surface, model) : checkRecentUsage,
        ),
      "account.log_delivery": async () => telemetry("account.log_delivery", checkLogDelivery),
      "account.monitor_delivery": async () =>
        telemetry("account.monitor_delivery", checkMonitorDelivery),
    };

    // Independent reads, run together: the wall clock is one query, not twelve.
    const byId = new Map<string, DoctorCheckResult>();
    await Promise.all(
      Object.entries(runners).map(async ([id, run]) => {
        byId.set(
          id,
          settings.dryRun && !(id in UNREACHABLE_FIELDS)
            ? {
                id,
                section: DoctorSection.Account,
                scope: localize(fieldOf(id).scope),
                status: DoctorStatus.Unknown,
                reason: DoctorReason.NotRun,
                headline: localize({
                  "en-US": "Dry run; no query sent",
                  "zh-CN": "预演，未发送查询",
                }),
              }
            : await run(),
        );
      }),
    );
    const checks = ACCOUNT_FIELDS.map((field) => byId.get(field.id) as DoctorCheckResult);

    const report = buildDoctorReport({
      command: "doctor account",
      mode: "online",
      checks,
      target: {
        profile: settings.configName ?? "default",
        ...(model ? { model } : {}),
        ...(settings.workspaceId ? { workspace: settings.workspaceId } : {}),
      },
    });
    emitDoctorReport(ctx, report, "doctor account");
  },
});

function fieldOf(id: string): AccountField {
  const field = ACCOUNT_FIELDS.find((candidate) => candidate.id === id);
  if (!field) throw new Error(`unknown account field id: ${id}`);
  return field;
}
