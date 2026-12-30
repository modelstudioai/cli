import {
  localizedHeadline,
  localizedSuggestion,
  DoctorReason,
  DoctorSection,
  DoctorStatus,
  buildDoctorReport,
  defineCommand,
  fetchModelList,
  formatCommand,
  modelsLimitsPath,
  resolveDiagnosticWindow,
  unwrapConsoleResponse,
  unwrapResponse,
  type CommandContext,
  type BilingualText,
  type DoctorCheckResult,
  type Identity,
  type LocalizedText,
  type ResolvedWindow,
  type Settings,
} from "bailian-cli-core";
import { deliveryStep, type DeliveryStep } from "./delivery-step.ts";
import { buildQuery } from "../shared/params.ts";
import { readAccountIdentity } from "./account-identity.ts";
import { readAccountWorkspace } from "./account-workspace.ts";
import {
  limitRoute,
  readModelLimits,
  readModelSamples,
  safeBaseUrlView,
  tryModelStudioHost,
} from "./account-model.ts";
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
  type FreeTierQuota,
} from "../usage/shared.ts";
import {
  TOKEN_PLAN_SUBSCRIPTION_API,
  TOKEN_PLAN_USAGE_API,
  readTokenPlanSubscription,
  readTokenPlanWindows,
} from "./token-plan-read.ts";
import {
  describePersonalSubscription,
  describePlanUsage,
  describeDelivery,
  deliverySuggestionText,
} from "./account-display.ts";
import { fetchLogServiceStatus, logNext, logSuggestionText } from "./log-diagnostic.ts";
import { doctorCommand, doctorTargetArgs } from "./formatting.ts";
import { callTokenPlanApi } from "../token-plan/utils.ts";
import type { GetSubscriptionSeatDetailsResponse } from "../token-plan/types.ts";
import { serverCountLabel, serverCountLabelText } from "./counting.ts";
import type { Localize } from "./checks.ts";
import { credentialReentryHint, emitDoctorReport } from "./emit.ts";
import {
  cacheFailureText,
  classifyProbeError,
  errorText,
  openApiTimestampHint,
  redactSecrets,
} from "./probe.ts";
import {
  buildDoctorLocalContext,
  credentialReplayFields,
  doctorCredentialState,
  modelConnectionFinding,
} from "./local-context.ts";
import { doctorRuntimeSources } from "./runtime-sources.ts";
import { loginRecoveryCommand } from "./recovery.ts";

type ProbeSurface = Pick<CommandContext, "client" | "identity" | "localize" | "settings">;

/** One fixed row of the account report. The id order is the machine contract. */
interface AccountField {
  id: string;
  scope: LocalizedText;
}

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
      "en-US": "Rate-limit rows visible to the selected model identity",
      "zh-CN": "当前模型身份可见的限流记录",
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
  headlineI18n?: DoctorCheckResult["headlineI18n"];
  suggestion?: string;
  suggestionI18n?: DoctorCheckResult["suggestionI18n"];
  suggestionRisk?: DoctorCheckResult["suggestionRisk"];
}

function deliverySuggestionRisk(step: DeliveryStep): DoctorCheckResult["suggestionRisk"] {
  return step === "authorize" ||
    step === "activate" ||
    step === "provision" ||
    step === "enable_switch"
    ? "write-user-exec"
    : "read";
}

/**
 * A Console login instruction that lands on the account this run measured.
 *
 * `--config` is what separates a named Profile from whichever Profile is active,
 * and the Console domain repeats the site that was probed. Without the pin the
 * reader re-signs a *different* account while the report still describes the one
 * it just measured. `formatCommand` remains the fallback for callers that have no
 * resolved settings to pin.
 */
function consoleLoginCommand(identity: Identity, settings: Settings | undefined): string {
  return settings
    ? loginRecoveryCommand(identity, settings, "--console")
    : formatCommand(identity, "auth login --console");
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
      ...localizedHeadline(localize, {
        "en-US": "Request timestamp rejected",
        "zh-CN": "请求时间戳被拒绝",
      }),
      ...localizedSuggestion(localize, recovery),
      suggestionRisk: "write-user-exec",
    };
  }
  const kind = classifyProbeError(error);
  if (kind === "auth" || kind === "permission" || kind === "local") {
    return {
      status: DoctorStatus.Unknown,
      reason: kind === "local" ? DoctorReason.NotRun : DoctorReason.NoPermission,
      ...localizedHeadline(
        localize,
        kind === "local"
          ? (options.localMeaning ?? {
              "en-US": "The local credential could not be used for this query",
              "zh-CN": "本次查询无法使用本地凭证",
            })
          : {
              "en-US": "Access was denied for this query (see doctor auth)",
              "zh-CN": "此查询被拒绝访问（见 doctor auth）",
            },
      ),
      suggestion: formatCommand(identity, "doctor auth"),
      suggestionRisk: "read",
    };
  }
  if (kind === "timeout") {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Timeout,
      ...localizedHeadline(localize, {
        "en-US": "not answered: the query timed out",
        "zh-CN": "未取到结果：查询超时",
      }),
    };
  }
  if (kind === "transport") {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
      ...localizedHeadline(localize, {
        "en-US": "not answered: the platform was unreachable",
        "zh-CN": "未取到结果：无法连接到平台",
      }),
    };
  }
  return {
    status: DoctorStatus.Unknown,
    reason: DoctorReason.Inconclusive,
    ...localizedHeadline(localize, {
      "en-US": "not answered: the platform returned an error",
      "zh-CN": "未取到结果：平台返回了错误",
    }),
  };
}

function skippedConsole(
  field: AccountField,
  localize: Localize,
  identity: Identity,
  options: {
    openApiConfigured?: boolean;
    cacheUnreadable?: string;
    expiredAt?: number;
    settings?: Settings;
  } = {},
): DoctorCheckResult {
  if (options.cacheUnreadable) {
    return {
      id: field.id,
      section: DoctorSection.Account,
      scope: localize(field.scope),
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
      ...localizedHeadline(localize, {
        "en-US": "console session cache could not be read",
        "zh-CN": "控制台会话缓存无法读取",
      }),
      evidence: [
        localize({
          "en-US": `cache read failed: ${options.cacheUnreadable}`,
          "zh-CN": `缓存读取失败：${options.cacheUnreadable}`,
        }),
      ],
      ...localizedSuggestion(localize, {
        "en-US": `Check that the config directory is readable, then re-run ${formatCommand(identity, "doctor auth --type console")}. Doctor never rewrites the session cache.`,
        "zh-CN": `请确认配置目录可读后重跑 ${formatCommand(identity, "doctor auth --type console")}。doctor 不会重写会话缓存。`,
      }),
      suggestionRisk: "read" as const,
    };
  }
  if (options.expiredAt !== undefined) {
    const login = options.settings
      ? loginRecoveryCommand(identity, options.settings, "--oauth")
      : formatCommand(identity, "auth login --oauth");
    return {
      id: field.id,
      section: DoctorSection.Account,
      scope: localize(field.scope),
      status: DoctorStatus.Warn,
      reason: null,
      ...localizedHeadline(localize, {
        "en-US": "console token expired; query skipped",
        "zh-CN": "控制台令牌已过期；已跳过查询",
      }),
      evidence: [
        localize({
          "en-US": `expired at ${new Date(options.expiredAt).toISOString()}`,
          "zh-CN": `过期时间 ${new Date(options.expiredAt).toISOString()}`,
        }),
      ],
      ...localizedSuggestion(localize, {
        "en-US": `Re-authorize with ${login}; doctor does not refresh tokens.`,
        "zh-CN": `请通过 ${login} 重新授权；doctor 不会刷新令牌。`,
      }),
      suggestionRisk: "write-user-exec",
    };
  }
  return {
    id: field.id,
    section: DoctorSection.Account,
    scope: localize(field.scope),
    status: DoctorStatus.Unknown,
    reason: DoctorReason.NotRun,
    ...localizedHeadline(
      localize,
      options.openApiConfigured
        ? {
            "en-US":
              "OpenAPI credentials configured; Console session was not exchanged for this check",
            "zh-CN": "已配置 OpenAPI 凭证；本次检查未换取控制台会话",
          }
        : {
            "en-US": "needs a console session (not configured)",
            "zh-CN": "需要控制台会话（当前未配置）",
          },
    ),
    ...(options.openApiConfigured
      ? {
          ...localizedSuggestion(localize, {
            "en-US": `Doctor stays read-only and does not mint a Console token. Use ${consoleLoginCommand(identity, options.settings)} or a Console command when you need a session.`,
            "zh-CN": `doctor 保持只读、不会代为换取控制台令牌。需要会话时请运行 ${consoleLoginCommand(identity, options.settings)} 或任意控制台命令。`,
          }),
          suggestionRisk: "write-user-exec" as const,
        }
      : {
          suggestion: formatCommand(identity, "doctor auth --type console"),
          suggestionRisk: "read",
        }),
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
    ...localizedHeadline(localize, {
      "en-US": "needs OpenAPI credentials (AK/SK or reusable OAuth STS, unavailable)",
      "zh-CN": "需要 OpenAPI 凭证（AK/SK 或可复用 OAuth STS，当前不可用）",
    }),
    suggestion: formatCommand(identity, "doctor auth --type openapi"),
    suggestionRisk: "read",
  };
}

function unverifiedOpenApi(field: AccountField, localize: Localize): DoctorCheckResult {
  return {
    id: field.id,
    section: DoctorSection.Account,
    scope: localize(field.scope),
    status: DoctorStatus.Unknown,
    reason: DoctorReason.Inconclusive,
    ...localizedHeadline(localize, {
      "en-US": "signing configuration could not be verified; team plan was not queried",
      "zh-CN": "无法核实签名配置，未查询团队套餐",
    }),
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
    ...localizedHeadline(localize, {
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
  options: {
    localMeaning?: LocalizedText;
    secrets?: readonly string[];
    /**
     * Field context decided before the request (e.g. which auth domain was
     * selected). Kept on the failure result so a caller can still tell "the API-key
     * domain was asked and refused" from "nothing was decided".
     */
    planned?: Record<string, unknown>;
  } = {},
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
      ...(verdict.headlineI18n ? { headlineI18n: verdict.headlineI18n } : {}),
      evidence,
      ...(options.planned ? { structured: options.planned } : {}),
      ...(verdict.suggestion ? { suggestion: verdict.suggestion } : {}),
      ...(verdict.suggestionI18n ? { suggestionI18n: verdict.suggestionI18n } : {}),
      ...(verdict.suggestionRisk ? { suggestionRisk: verdict.suggestionRisk } : {}),
    };
  }
}

async function guarded(
  id: string,
  localize: Localize,
  run: () => Promise<DoctorCheckResult>,
): Promise<DoctorCheckResult> {
  try {
    return await run();
  } catch {
    return {
      id,
      section: DoctorSection.Account,
      scope: localize(fieldOf(id).scope),
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
      ...localizedHeadline(localize, {
        "en-US": "Could not interpret this check",
        "zh-CN": "无法解析此项检查结果",
      }),
    };
  }
}

function countValue(value: unknown): number | undefined {
  const numeric = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof numeric === "number" && Number.isSafeInteger(numeric) && numeric >= 0
    ? numeric
    : undefined;
}

/**
 * A quota amount the platform really stated: a finite non-negative number.
 * Anything else (null, text, an object, a negative) is unknown, because printing
 * it would put a server-side type error into the report as if it were a balance.
 */
function amountValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A millisecond epoch we can render as a date; a bogus timestamp is unknown. */
function timestampValue(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return Number.isFinite(new Date(value).getTime()) ? value : null;
}

/** One catalog page only — bare `doctor account` must not page the full model list. */
const FREE_TIER_CATALOG_QUERY_LIMIT = 20;

/**
 * The single classification a free-tier quota row can hold. `unknown` means this run
 * cannot say: the amounts were unusable, the status is not `VALID`, or the row carries
 * no end date while it still has balance.
 */
type QuotaState = "active" | "exhausted" | "expired" | "unknown";

interface QuotaRow {
  quota: FreeTierQuota;
  state: QuotaState;
  /** Both balances are usable numbers, so the row can be shown as a measurement. */
  measurable: boolean;
  /** The service stated when this quota ends. Zero-with-unknown-expiry is spent. */
  expiryKnown: boolean;
}

/** `account.free_tier` — quota per model, over the catalog this key can see. */
async function checkFreeTier(
  ctx: ProbeSurface,
  localize: Localize,
  identity: Identity,
  target?: string,
  secrets: readonly string[] = [],
): Promise<Omit<DoctorCheckResult, "id" | "section" | "scope">> {
  let models: string[];
  /**
   * `null` means the service did not state a catalog size. It must never collapse
   * into the page length: "we read the whole catalog" and "we do not know how big
   * it is" are different claims, and the free-tier headline is used to judge how
   * much of the account is covered.
   */
  let catalogTotal: number | null;
  let reportedTotal: number | null;
  let sampled: boolean;
  if (target) {
    models = [target];
    // A pinned model is not a catalog measurement. Reporting `catalog: 1` would
    // claim the catalog holds exactly one model, which the caller can read as
    // "this key sees nothing else". `catalog_queried: 1` with `catalog: null`
    // plus `sampled: false` is the honest shape, and it is unambiguous because
    // the paged branch always sets `sampled` when the size stays unknown.
    catalogTotal = null;
    reportedTotal = null;
    sampled = false;
  } else {
    let catalogResponse: Record<string, unknown> | undefined;
    const page = await fetchModelList(
      async (api, data) => {
        const response = await ctx.client.console<Record<string, unknown>>(api, data);
        catalogResponse = response;
        return response;
      },
      {
        pageNo: 1,
        pageSize: FREE_TIER_CATALOG_QUERY_LIMIT,
      },
    );
    const names = page.models.map((item) =>
      typeof item.model === "string" ? item.model.trim() : "",
    );
    models = [...new Set(names.filter(Boolean))].slice(0, FREE_TIER_CATALOG_QUERY_LIMIT);
    const catalogData = catalogResponse ? unwrapResponse(catalogResponse) : undefined;
    reportedTotal = countValue(catalogData?.total) ?? null;
    const catalogGroups = (catalogData?.list as Record<string, unknown>[] | undefined) ?? [];
    const grouped = catalogGroups.some(
      (group) => (group.items as Record<string, unknown>[] | undefined)?.length,
    );
    const comparable = !grouped;
    catalogTotal =
      comparable && reportedTotal !== null && reportedTotal >= models.length ? reportedTotal : null;
    sampled =
      catalogTotal === null || catalogTotal > models.length || names.length !== models.length;
  }
  if (models.length === 0) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoData,
      ...localizedHeadline(localize, {
        "en-US": "No models available for the quota query",
        "zh-CN": "没有可查询免费额度的模型",
      }),
      structured: {
        catalog: catalogTotal,
        catalog_reported_total: reportedTotal,
        catalog_queried: 0,
        sampled,
        sample: [],
      },
    };
  }
  const requested = new Set(models);
  const result = await ctx.client.console<Record<string, unknown>>(FREE_TIER_API, {
    queryFreeTierQuotaRequest: { models: [...requested] },
  });
  const quotas = extractQuotas(result).filter(
    (quota) => typeof quota?.model === "string" && requested.has(quota.model),
  );
  const now = Date.now();
  const expiryKnown = (value: unknown): value is number =>
    typeof value === "number" && value > 0 && Number.isFinite(new Date(value).getTime());
  /**
   * One state per row, then every count and the warning derived from that single
   * list. Deriving them separately let the headline claim a used-up quota while
   * `exhausted` read `0`: a row at zero with no stated end date was unhealthy but
   * never `active`, so it fell between the two definitions.
   */
  const quotaStates = quotas.map((quota) => {
    const measurable =
      Number.isFinite(quota.quotaTotal) &&
      quota.quotaTotal >= 0 &&
      Number.isFinite(quota.quotaInitTotal) &&
      quota.quotaInitTotal > 0;
    const expiry = expiryKnown(quota.quotaValidityPeriod) ? quota.quotaValidityPeriod : undefined;
    const state: QuotaState = !measurable
      ? "unknown"
      : expiry !== undefined && expiry <= now
        ? "expired"
        : // A balance of zero is spent whatever the service says about its status or
          // end date; the missing end date is carried as its own flag.
          quota.quotaTotal === 0
          ? "exhausted"
          : quota.quotaStatus !== "VALID" || expiry === undefined
            ? "unknown"
            : "active";
    return { quota, state, measurable, expiryKnown: expiry !== undefined };
  });
  const active = quotaStates.filter((row) => row.state === "active");
  const exhausted = quotaStates.filter((row) => row.state === "exhausted");
  const expiredRows = quotaStates.filter((row) => row.state === "expired");
  const unclassifiedRows = quotaStates.filter((row) => row.state === "unknown");
  const incompleteRows = quotas.filter(
    (quota) =>
      !Number.isFinite(quota.quotaTotal) ||
      quota.quotaTotal < 0 ||
      !Number.isFinite(quota.quotaInitTotal) ||
      quota.quotaInitTotal <= 0 ||
      !expiryKnown(quota.quotaValidityPeriod) ||
      (quota.quotaStatus !== "VALID" &&
        !(expiryKnown(quota.quotaValidityPeriod) && quota.quotaValidityPeriod <= now)),
  );
  /**
   * Sampling wording that never invents a denominator. `catalogTotal` is null when
   * the service did not state a size, and printing "20/20" there would read as
   * "the whole catalog" — the exact claim this field exists to withhold.
   */
  const unknownSize =
    reportedTotal === null
      ? {
          "en-US": " (catalog sample; total not reported)",
          "zh-CN": "（目录抽样，总数未披露）",
        }
      : {
          "en-US": " (catalog sample; model count not confirmed)",
          "zh-CN": "（目录抽样，模型总数未确认）",
        };
  const sampleEvidence = sampled
    ? catalogTotal === null
      ? localize(unknownSize)
      : localize({
          "en-US": ` of ${catalogTotal} (catalog sample)`,
          "zh-CN": ` / ${catalogTotal}（目录抽样）`,
        })
    : "";
  const sampleHeadlineEn = sampled
    ? catalogTotal === null
      ? reportedTotal === null
        ? ` (sampled ${models.length}, catalog size unknown)`
        : ` (sampled ${models.length}, model count not confirmed)`
      : ` (sample ${models.length}/${catalogTotal})`
    : "";
  const sampleHeadlineZh = sampled
    ? catalogTotal === null
      ? reportedTotal === null
        ? `（抽样 ${models.length} 个，目录总数未知）`
        : `（抽样 ${models.length} 个，模型总数未确认）`
      : `（抽样 ${models.length}/${catalogTotal}）`
    : "";
  const evidence = [
    localize({ "en-US": "models queried", "zh-CN": "查询模型数" }) +
      ` ${models.length}` +
      sampleEvidence +
      `, ` +
      localize({ "en-US": "quota rows", "zh-CN": "额度记录" }) +
      ` ${quotas.length}`,
  ];
  // Health is judged on every measurable row; the sample only bounds the display and
  // the auto-stop probe. A row that is spent or past its end date is unhealthy, and
  // that is the same set the counts below report — no warning can appear without a
  // number behind it.
  const measurableRows = quotaStates.filter((row) => row.measurable);
  const warn = exhausted.length > 0 || expiredRows.length > 0;
  /** Rows the reader has to act on come first, then the ones that simply lack an answer. */
  const displayRank = (row: QuotaRow) =>
    row.state === "expired" || row.state === "exhausted" ? 0 : row.state === "unknown" ? 1 : 2;
  const sample = [...measurableRows]
    .sort((left, right) => {
      if (left.state !== right.state) return displayRank(left) - displayRank(right);
      return (
        left.quota.quotaTotal / left.quota.quotaInitTotal -
        right.quota.quotaTotal / right.quota.quotaInitTotal
      );
    })
    .slice(0, 3);
  if (!sample.length) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoData,
      ...localizedHeadline(localize, {
        "en-US": "No measurable free-tier quota returned",
        "zh-CN": "未返回可核验的免费额度",
      }),
      evidence,
      structured: {
        active: null,
        exhausted: null,
        expired: null,
        unclassified: null,
        expiry_unknown_rows: null,
        catalog: catalogTotal,
        catalog_reported_total: reportedTotal,
        catalog_queried: models.length,
        sampled,
        incomplete_rows: incompleteRows.length,
        auto_stop_checked: false,
        sample: [],
      },
      suggestion: formatCommand(identity, "benefit free-tier"),
      suggestionRisk: "read",
    };
  }
  const stops = new Map<string, boolean>();
  let failure: FieldVerdict | undefined;
  try {
    const raw = await ctx.client.console(FREE_TIER_ONLY_STATUS_API, {
      queryFreeTierOnlyStatusRequest: { models: sample.map((row) => row.quota.model) },
    });
    for (const row of extractFreeTierOnlyStatuses(raw))
      if (typeof row?.freeTierOnly === "boolean") stops.set(row.model, row.freeTierOnly);
  } catch (error) {
    failure = queryVerdict(error, localize, identity);
    evidence.push(errorText(error, secrets));
  }
  const details = sample.map((row) => {
    const quota = row.quota;
    const expires = row.expiryKnown ? quota.quotaValidityPeriod : null;
    const expiryText = expires
      ? new Date(expires).toISOString()
      : localize({ "en-US": "unknown", "zh-CN": "未知" });
    const autoStop = stops.get(quota.model) ?? null;
    const atEnd = row.state === "expired" || row.state === "exhausted";
    const behavior =
      autoStop === null
        ? localize({ "en-US": "auto-stop unverified", "zh-CN": "用完即停未核验" })
        : autoStop
          ? localize({ "en-US": "auto-stop on", "zh-CN": "用完即停已开" })
          : localize({ "en-US": "auto-stop off", "zh-CN": "用完即停已关" });
    evidence.push(
      localize({
        "en-US": `${quota.model}: ${quota.quotaTotal}/${quota.quotaInitTotal}, expiry: ${expiryText}; ${behavior}${atEnd && autoStop !== null ? (autoStop ? "; requests may stop" : "; paid usage may apply") : ""}`,
        "zh-CN": `${quota.model}：${quota.quotaTotal}/${quota.quotaInitTotal}，到期：${expiryText}；${behavior}${atEnd && autoStop !== null ? (autoStop ? "；调用可能停止" : "；可能转入付费") : ""}`,
      }),
    );
    return {
      model: quota.model,
      remaining: quota.quotaTotal,
      total: quota.quotaInitTotal,
      expires_at: expires,
      expiry_known: row.expiryKnown,
      auto_stop: autoStop,
      quota_status: quota.quotaStatus,
      state: row.state,
    };
  });
  const partial =
    Boolean(failure) || incompleteRows.length > 0 || details.some((row) => row.auto_stop === null);
  const expiryUnknownRows = quotaStates.filter((row) => !row.expiryKnown).length;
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
    ...localizedHeadline(localize, {
      "en-US": `${sampled ? "at least " : ""}${active.length} free-tier quota(s) active${exhausted.length > 0 ? `, ${exhausted.length} used up` : ""}${expiredRows.length > 0 ? `, ${expiredRows.length} expired` : ""}${unclassifiedRows.length > 0 ? `, ${unclassifiedRows.length} unclear` : ""}${sampleHeadlineEn}`,
      "zh-CN": `${sampled ? "至少 " : ""}生效免费额度 ${active.length} 项${exhausted.length > 0 ? `，已用尽 ${exhausted.length} 项` : ""}${expiredRows.length > 0 ? `，已过期 ${expiredRows.length} 项` : ""}${unclassifiedRows.length > 0 ? `，${unclassifiedRows.length} 项无法判定` : ""}${sampleHeadlineZh}`,
    }),
    evidence,
    structured: {
      active: active.length,
      exhausted: exhausted.length,
      expired: expiredRows.length,
      unclassified: unclassifiedRows.length,
      expiry_unknown_rows: expiryUnknownRows,
      catalog: catalogTotal,
      catalog_reported_total: reportedTotal,
      catalog_queried: models.length,
      sampled,
      incomplete_rows: incompleteRows.length,
      auto_stop_checked: details.every((row) => row.auto_stop !== null),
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
    suggestion: failure?.suggestion ?? formatCommand(identity, "benefit free-tier"),
    suggestionRisk: failure?.suggestionRisk ?? "read",
  };
}

/** `account.personal_usage` — the personal token-plan metering window. */
/**
 * The innermost Console payload, after every protocol layer was verified.
 *
 * `unwrapResponse` only digs through the envelope, so an inner permission or
 * business failure read as "no data" (and a failure payload carrying leftover
 * fields could even read as a real answer). `unwrapConsoleResponse` checks each
 * layer first and throws, which routes the failure into `queryVerdict` with its
 * code and request id.
 */
function consolePayload(raw: Record<string, unknown>): Record<string, unknown> {
  const payload = unwrapConsoleResponse(raw);
  // A successful call may legitimately state a null payload: that is "no data",
  // not a crash inside a diagnostic.
  return payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : {};
}

async function checkPersonalUsage(
  ctx: ProbeSurface,
  localize: Localize,
  identity: Identity,
): Promise<Omit<DoctorCheckResult, "id" | "section" | "scope">> {
  const raw = await ctx.client.console<Record<string, unknown>>(TOKEN_PLAN_USAGE_API, {});
  return {
    ...describePlanUsage(readTokenPlanWindows(consolePayload(raw)), localize),
    suggestion: formatCommand(identity, "usage token-plan"),
    suggestionRisk: "read",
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
    ...describePersonalSubscription(readTokenPlanSubscription(consolePayload(raw)), localize),
    suggestion: formatCommand(identity, "usage token-plan"),
    suggestionRisk: "read",
  };
}

/** `account.team_plan` — team seats, on the OpenAPI (AK/SK or OAuth STS) domain. */
async function checkTeamPlan(
  ctx: ProbeSurface,
  localize: Localize,
  identity: Identity,
  secrets: readonly string[] = [],
): Promise<Omit<DoctorCheckResult, "id" | "section" | "scope">> {
  // `callTokenPlanApi` maps an unattributable base URL to cn-beijing, so without this
  // gate a Singapore-only account got Beijing's seat list reported as its own. The
  // model-limit row already refuses that guess; this row must not be the exception.
  if (!tryModelStudioHost(ctx.client.baseUrl)) {
    const detail = localize({
      "en-US": "ModelStudio site could not be determined; no request was sent",
      "zh-CN": "无法判定 ModelStudio 站点；未发送请求",
    });
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
      ...localizedHeadline(localize, {
        "en-US": "Team plan: ModelStudio site could not be determined from the base URL",
        "zh-CN": "团队套餐：无法从 Base URL 判定 ModelStudio 站点",
      }),
      evidence: [
        localize({
          "en-US": `base URL host did not map to cn/intl; neither seat nor shared-package query ran (${safeBaseUrlView(ctx.client.baseUrl)})`,
          "zh-CN": `Base URL 未能映射到 cn/intl；席位与共享包查询均未发送（${safeBaseUrlView(ctx.client.baseUrl)}）`,
        }),
      ],
      structured: { total: null, seats: null, shared_packages: null, site_unresolved: true },
      subchecks: [
        { name: "seats", status: DoctorStatus.Unknown, reason: DoctorReason.Inconclusive, detail },
        {
          name: "shared_packages",
          status: DoctorStatus.Unknown,
          reason: DoctorReason.Inconclusive,
          detail,
        },
      ],
      suggestion: formatCommand(identity, "token-plan list-seats"),
      suggestionRisk: "read",
    };
  }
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
    const rawTotal: unknown = page.value.Data?.Total;
    const total = countValue(rawTotal);
    const contradictoryTotal = total !== undefined && total < items.length;
    /**
     * A stated-but-unusable total is a malformed field, not silence. Reporting it as
     * "the endpoint gave no total" would hide a server that answered with garbage, so
     * the raw value stays in the evidence and the row is never a clean Pass.
     */
    const invalidTotal = total === undefined && rawTotal !== undefined && rawTotal !== null;
    const safeTotal = contradictoryTotal || invalidTotal ? undefined : total;
    const rows = items.map((item) => ({
      ...(seats ? { expires_at: timestampValue(item.EndTime) } : {}),
      status: item.Status ?? null,
      equities: (item.EquityList ?? []).map((equity) => ({
        type: typeof equity.EquityType === "string" ? equity.EquityType : null,
        start: timestampValue(equity.CycleStartTime),
        end: timestampValue(equity.CycleEndTime),
        remaining: amountValue(equity.CycleSurplusValue),
        total: amountValue(equity.CycleTotalValue),
      })),
    }));
    structured[name] = {
      total: safeTotal ?? null,
      total_field_invalid: invalidTotal,
      page_rows: items.length,
      rows,
    };
    /**
     * Whether every row on this page states its assignment. Rows that fall back to
     * `AccountId` still answer "assigned?", so they do not count as a gap.
     */
    const assignmentStated = items.every((item) => {
      const status =
        typeof item.AssignedStatus === "string" ? item.AssignedStatus.toUpperCase() : "";
      return status === "ASSIGNED" || status === "UNASSIGNED" || Boolean(item.AccountId);
    });
    if (seats) {
      structured.total = safeTotal ?? null;
      structured.total_field_invalid = invalidTotal;
      structured.page_rows = items.length;
      const assignedOnPage = items.filter((item) => {
        const status =
          typeof item.AssignedStatus === "string" ? item.AssignedStatus.toUpperCase() : "";
        if (status === "ASSIGNED" || status === "UNASSIGNED") return status === "ASSIGNED";
        return Boolean(item.AccountId);
      }).length;
      // Page-scoped assignment count only; never treat this as the account residual.
      structured.assigned = assignmentStated ? assignedOnPage : null;
      structured.assigned_scope = "page";
    }
    evidence.push(
      localize({
        "en-US": `${label}: ${items.length} on page 1; total ${serverCountLabel(safeTotal, items.length, localize)}`,
        "zh-CN": `${label}：首页 ${items.length} 项，总数 ${serverCountLabel(safeTotal, items.length, localize)}`,
      }),
    );
    if (contradictoryTotal) {
      evidence.push(
        localize({
          "en-US": `${label}: the server total is smaller than the ${items.length} returned rows; the exact total was withheld.`,
          "zh-CN": `${label}：服务端总数小于已返回的 ${items.length} 条，未展示精确总数。`,
        }),
      );
    }
    if (invalidTotal) {
      // Keep what the server actually sent, short and redacted, so the reader can
      // tell "no total field" from "a total field we could not read". Containers are
      // described by type only: dumping them could paste a nested payload into a report.
      const scalar =
        typeof rawTotal === "string" ||
        typeof rawTotal === "number" ||
        typeof rawTotal === "boolean";
      const rawText = redactSecrets(scalar ? String(rawTotal) : typeof rawTotal, secrets);
      evidence.push(
        localize({
          "en-US": `${label}: the server total field is not a usable count (${rawText.slice(0, 60)}); the exact total was withheld.`,
          "zh-CN": `${label}：服务端总数字段不是可用计数（${rawText.slice(0, 60)}），未展示精确总数。`,
        }),
      );
    }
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
    // The missing-assignment case must move the verdict too: `assigned: null` says
    // "we could not read this", and a row that reports itself complete while one of
    // its own fields is unknown contradicts the report contract.
    const incomplete =
      contradictoryTotal ||
      invalidTotal ||
      (!items.length && total !== 0) ||
      (seats && !assignmentStated) ||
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
    ...localizedHeadline(localize, {
      "en-US": `Team plan: ${2 - missing.length}/2 detail pages verified`,
      "zh-CN": `团队套餐：已核验 ${2 - missing.length}/2 类明细首页`,
    }),
    evidence,
    structured,
    subchecks,
    ...(recovery
      ? {
          ...localizedSuggestion(localize, recovery),
          suggestionRisk: "write-user-exec" as const,
        }
      : {
          suggestion: formatCommand(
            identity,
            missing.some(
              (sub) =>
                sub.reason === DoctorReason.NotRun || sub.reason === DoctorReason.NoPermission,
            )
              ? "doctor auth --type openapi"
              : "token-plan list-seats",
          ),
          suggestionRisk: "read" as const,
        }),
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
      ...localizedHeadline(localize, {
        "en-US": "no model API key",
        "zh-CN": "未配置模型 API Key",
      }),
      suggestion: formatCommand(identity, "doctor auth --type api-key"),
      suggestionRisk: "read",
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
      ...localizedHeadline(localize, {
        "en-US": "No model-limit page returned",
        "zh-CN": "未返回模型限额列表",
      }),
    };
  const quotas = response.output.quotas;
  const rawTotal: unknown = response.output?.total;
  const parsedTotal = countValue(rawTotal);
  const malformedTotal =
    rawTotal != null && (parsedTotal === undefined || parsedTotal < quotas.length);
  /** A row that never names a model cannot be attributed, so it is not usable evidence. */
  const unnamedRows = quotas.some(
    (quota) => typeof quota?.model !== "string" || quota.model.trim() === "",
  );
  /**
   * The first page is empty while the server claims a positive total. `page_size: 1`
   * means one row is enough, so this shape is inconsistent rather than "no limits":
   * reporting it as a clean count would hide a payload we cannot read.
   */
  const emptyPageWithTotal = quotas.length === 0 && parsedTotal !== undefined && parsedTotal > 0;
  const inconsistent = malformedTotal || unnamedRows || emptyPageWithTotal;
  // A page that contradicts its own total cannot keep an exact total either.
  // Publishing it printed "5 limit row(s)" beside rows read 0, while the evidence
  // line claimed only a lower bound was shown — the report argued with itself.
  const safeTotal = malformedTotal || emptyPageWithTotal ? undefined : parsedTotal;
  const count = serverCountLabelText(safeTotal, quotas.length);
  const total = localize(count);
  const countEn = typeof count === "string" ? count : count["en-US"];
  const countZh = typeof count === "string" ? count : count["zh-CN"];
  const workspaces = [
    ...new Set(quotas.map((quota) => quota.workspace_id).filter((value) => Boolean(value))),
  ];
  return {
    status: inconsistent ? DoctorStatus.Unknown : DoctorStatus.Pass,
    reason: inconsistent ? DoctorReason.Inconclusive : null,
    ...localizedHeadline(localize, {
      "en-US": `${countEn} limit row(s) visible to this key`,
      "zh-CN": `当前 Key 可见限流记录 ${countZh} 条`,
    }),
    evidence: [
      localize({ "en-US": "rows read", "zh-CN": "本页读取" }) +
        ` ${quotas.length}` +
        `, ` +
        localize({ "en-US": "server total", "zh-CN": "服务端 total" }) +
        ` ${total}`,
      ...(malformedTotal
        ? [
            localize({
              "en-US":
                "The server total is invalid or smaller than the returned rows; only the lower bound is shown.",
              "zh-CN": "服务端总数无效或小于已返回条数，仅展示本页下限。",
            }),
          ]
        : []),
      ...(emptyPageWithTotal
        ? [
            localize({
              "en-US":
                "The first page returned no rows although the server reports a positive total; the page shape is inconsistent.",
              "zh-CN": "服务端 total 为正但首页无记录，分页结构不一致。",
            }),
          ]
        : []),
      ...(unnamedRows
        ? [
            localize({
              "en-US":
                "At least one limit row carries no model id, so the visible rows cannot all be attributed to a model.",
              "zh-CN": "至少一条限流记录缺少模型标识，无法全部归属到具体模型。",
            }),
          ]
        : []),
      ...(workspaces.length > 0
        ? [`${localize({ "en-US": "workspace", "zh-CN": "工作空间" })} ${workspaces.join(", ")}`]
        : []),
    ],
    structured: {
      total: safeTotal ?? null,
      rows_read: quotas.length,
      unnamed_rows: quotas.filter(
        (quota) => typeof quota?.model !== "string" || quota.model.trim() === "",
      ).length,
      workspaces,
    },
    suggestion: formatCommand(identity, "monitor quota list --model <model>"),
    suggestionRisk: "read",
  };
}

/** `account.recent_usage` — telemetry overview over the last 7 days. */
async function checkRecentUsage(
  ctx: ProbeSurface,
  localize: Localize,
  identity: Identity,
  window: ResolvedWindow,
): Promise<Omit<DoctorCheckResult, "id" | "section" | "scope">> {
  const endTime = window.end;
  const startTime = window.start;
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
      ...localizedHeadline(localize, {
        "en-US": "the usage report is still being generated",
        "zh-CN": "用量报表仍在生成中",
      }),
      suggestion: formatCommand(identity, "usage summary"),
      suggestionRisk: "read",
    };
  }
  // `Number.isFinite` admitted -1, 2.5 and "more successes than calls", and the row
  // then printed a figure that cannot be a call count. `countValue` is the guard the
  // seat and limit rows already use: a non-negative safe integer, or no answer.
  const success = overview ? countValue(overview.callSuccessCount) : undefined;
  const models = overview ? countValue(overview.modelCount) : undefined;
  // `!overview` is stated here too so the later field reads stay narrowed; an
  // absent overview already leaves `success` undefined, so the verdict is unchanged.
  if (!overview || success === undefined || models === undefined) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoData,
      ...localizedHeadline(localize, {
        "en-US": "the telemetry endpoint returned no overview",
        "zh-CN": "遥测接口未返回汇总数据",
      }),
      suggestion: formatCommand(identity, "usage summary"),
      suggestionRisk: "read",
    };
  }
  const evidence = (overview.usages ?? [])
    .slice(0, 3)
    .map((usage) => `${usage.key} ${usage.value}${usage.unit ? ` ${usage.unit}` : ""}`);
  const statedTotal =
    overview.callCount === undefined || overview.callCount === null
      ? undefined
      : countValue(overview.callCount);
  /** A stated total that is not a usable count is a contradiction, not silence. */
  const unusableStatedTotal =
    statedTotal === undefined && overview.callCount !== undefined && overview.callCount !== null;
  /** More successes than calls is arithmetic the platform cannot mean. */
  const contradictory = unusableStatedTotal || (statedTotal !== undefined && success > statedTotal);
  if (contradictory) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
      ...localizedHeadline(localize, {
        "en-US": "The telemetry usage counters contradict each other",
        "zh-CN": "遥测用量计数相互矛盾",
      }),
      evidence: [
        localize({
          "en-US": `successful ${success}; stated total ${statedTotal ?? String(overview.callCount)} — not judged from these figures`,
          "zh-CN": `成功 ${success}；服务端总数 ${statedTotal ?? String(overview.callCount)} — 未据此判定`,
        }),
        ...evidence,
      ],
      structured: {
        window_days: 7,
        models,
        success,
        total_calls: statedTotal ?? null,
        contradictory: true,
      },
      suggestion: formatCommand(identity, "usage summary"),
      suggestionRisk: "read",
    };
  }
  return {
    status: DoctorStatus.Pass,
    reason: null,
    ...localizedHeadline(localize, {
      "en-US": `${success} successful call(s) across ${models} model(s) in 7 days`,
      "zh-CN": `近 7 天成功调用 ${success} 次，覆盖 ${models} 个模型`,
    }),
    evidence: [
      ...(statedTotal !== undefined
        ? [`${localize({ "en-US": "total calls", "zh-CN": "调用总数" })} ${statedTotal}`]
        : []),
      ...evidence,
    ],
    structured: {
      window_days: 7,
      models,
      success,
      total_calls: statedTotal ?? null,
      contradictory: false,
    },
    suggestion: formatCommand(identity, "usage summary"),
    suggestionRisk: "read",
  };
}

/** `account.log_delivery` — audit/inference log delivery state (same reads as `monitor log status`). */
async function checkLogDelivery(
  ctx: ProbeSurface,
  localize: Localize,
  identity: Identity,
): Promise<Omit<DoctorCheckResult, "id" | "section" | "scope">> {
  const status = await fetchLogServiceStatus(ctx.client, ctx.settings.workspaceId);
  const inference = describeDelivery(
    status.inference,
    status.inferenceSwitch,
    status.slrAuthorized === true,
    localize,
  );
  const audit = describeDelivery(
    status.audit,
    status.auditSwitch,
    status.slrAuthorized === true,
    localize,
  );
  const authorizationText: BilingualText =
    status.slrAuthorized === null
      ? { "en-US": "SLS authorization unknown", "zh-CN": "SLS 授权状态未知" }
      : status.slrAuthorized
        ? { "en-US": "SLS authorized", "zh-CN": "SLS 已授权" }
        : { "en-US": "SLS not authorized", "zh-CN": "SLS 未授权" };
  // Inference delivery requires audit delivery to stay on (same rule as `monitor log status`).
  const auditReady =
    status.slrAuthorized === true &&
    status.audit.openStatus === true &&
    status.audit.instanceStatus === "Ready" &&
    status.auditSwitch === true;
  /**
   * The audit service reported itself open but never named an instance state, so
   * the prerequisite is unknown rather than refused. Every other not-ready shape —
   * not activated, no instance, a switch that is off or was never configured — is a
   * real unmet prerequisite and keeps that wording. Claiming "unmet" for a state the
   * platform never reported is the kind of over-claim the report contract forbids.
   */
  const auditStateKnown =
    status.slrAuthorized !== null &&
    typeof status.audit.openStatus === "boolean" &&
    (status.audit.openStatus === false ||
      ["Ready", "NotReady", "NotExist"].includes(status.audit.instanceStatus ?? ""));
  const auditUnverified = !auditReady && !auditStateKnown;
  const prerequisiteText: LocalizedText = auditReady
    ? ""
    : auditUnverified
      ? {
          "en-US": " (audit prerequisite unverified)",
          "zh-CN": "（审计日志前置未核验）",
        }
      : {
          "en-US": " (audit prerequisite unmet)",
          "zh-CN": "（审计日志前置未满足）",
        };
  let topStatus = inference.status;
  let topReason = inference.reason;
  if (status.slrAuthorized === null) {
    topStatus = DoctorStatus.Unknown;
    topReason = DoctorReason.Inconclusive;
  } else if (inference.status === DoctorStatus.Pass && !auditReady) {
    topStatus = auditUnverified ? DoctorStatus.Unknown : DoctorStatus.Warn;
    topReason = auditUnverified ? DoctorReason.Inconclusive : null;
  }
  const prerequisiteEn =
    typeof prerequisiteText === "string" ? prerequisiteText : prerequisiteText["en-US"];
  const prerequisiteZh =
    typeof prerequisiteText === "string" ? prerequisiteText : prerequisiteText["zh-CN"];
  const suggestion = logSuggestionText(status, identity, ctx.settings);
  const next = logNext(status);
  return {
    status: topStatus,
    reason: topReason,
    ...localizedHeadline(localize, {
      "en-US": `${authorizationText["en-US"]}; inference log: ${inference.detailI18n["en-US"]}${prerequisiteEn}`,
      "zh-CN": `${authorizationText["zh-CN"]}；推理日志：${inference.detailI18n["zh-CN"]}${prerequisiteZh}`,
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
      audit_prerequisite_met: auditStateKnown ? auditReady : null,
      audit_prerequisite_verified: auditStateKnown,
    },
    ...(suggestion
      ? {
          ...localizedSuggestion(localize, suggestion),
          suggestionRisk: deliverySuggestionRisk(next.step),
        }
      : {}),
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
  const authorizationText: BilingualText =
    slrAuthorized === null
      ? { "en-US": "CMS authorization unknown", "zh-CN": "CMS 授权状态未知" }
      : slrAuthorized
        ? { "en-US": "CMS authorized", "zh-CN": "CMS 已授权" }
        : { "en-US": "CMS not authorized", "zh-CN": "CMS 未授权" };
  const authorization = localize(authorizationText);
  const status = slrAuthorized === null ? DoctorStatus.Unknown : delivery.status;
  const reason = slrAuthorized === null ? DoctorReason.Inconclusive : delivery.reason;
  const statusCommand = doctorCommand(
    identity,
    "monitor delivery status",
    doctorTargetArgs(ctx.settings, { console: true }),
    process.platform,
  );
  return {
    status,
    reason,
    ...localizedHeadline(localize, {
      "en-US": `${authorizationText["en-US"]}; ${delivery.detailI18n["en-US"]}`,
      "zh-CN": `${authorizationText["zh-CN"]}；${delivery.detailI18n["zh-CN"]}`,
    }),
    evidence: [authorization, delivery.detail],
    structured: {
      slr_authorized: slrAuthorized,
      open: serviceStatus.openStatus,
      switch: deliverySwitch,
      instance_status: serviceStatus.instanceStatus,
    },
    ...localizedSuggestion(
      localize,
      deliverySuggestionText(slrAuthorized, serviceStatus, deliverySwitch, statusCommand),
    ),
    suggestionRisk: deliverySuggestionRisk(
      deliveryStep(slrAuthorized, serviceStatus, deliverySwitch),
    ),
  };
}

/**
 * `bl doctor account` — account-side fields, each answered by the cheapest
 * read-only query that exists in this CLI.
 *
 * Balance and outstanding amount are not reported. Account id uses Console
 * loginInfo (not STS).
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
  /** Every query here is a probe: static or cached credentials only, never a mint. */
  readOnlyCredentials: true,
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
        "Without a target workspace only the first page is read. Seat and shared-package details are page-scoped. Account id comes from Console loginInfo.",
      "zh-CN":
        "未指定目标空间时仅读取空间首页。席位和共享包明细为本页口径。账号 ID 来自控制台 loginInfo。",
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
    const signingProbe = await ctx.client.probeSigningSnapshot();
    const cachedSigner = signingProbe.credential;
    const canOpenApi = signingProbe.state === "ready";
    // Same sources authStage resolved, so the reported credential state and the
    // redaction list describe the credentials this run actually holds.
    const localContext = buildDoctorLocalContext(identity, settings, doctorRuntimeSources(ctx));
    // Peek only — never treat "can mint via AK/SK" as an available Console session.
    // An unreadable cache is its own answer, not "signed out".
    const consolePeek = await ctx.client.peekConsoleCredential();
    const consoleCredential = consolePeek.state === "ready" ? consolePeek.credential : undefined;
    const expiredConsoleAt =
      consoleCredential?.expiresAt !== undefined &&
      consoleCredential.expiresAt <= Date.now() + 30_000
        ? consoleCredential.expiresAt
        : undefined;
    // Redact every secret this run can put on the wire, not only the Console token.
    // A server message may echo an Authorization header or an AccessKeyId back, and
    // that text lands in evidence. The explicit list is complete by construction
    // (flag / env / config all resolve into these same fields) and, unlike a pattern
    // scan over messages, it cannot mangle a model name or a path.
    const signing = cachedSigner ?? localContext.auth.openapi;
    const secrets = [
      consoleCredential?.token,
      localContext.auth.apiKey?.token,
      signing?.accessKeyId,
      signing?.accessKeySecret,
      signing?.securityToken,
    ].filter((value): value is string => typeof value === "string" && value.length > 0);
    const withSecrets = { secrets };
    // Sanitised here so no consumer can forget: a store error is text we did not
    // author and this run holds no session token to leak past it.
    const consoleCacheMessage =
      consolePeek.state === "indeterminate"
        ? cacheFailureText(consolePeek.message, secrets)
        : undefined;
    const consoleSkipOptions = {
      openApiConfigured: canOpenApi,
      cacheUnreadable: consoleCacheMessage,
      expiredAt: expiredConsoleAt,
      settings,
    };
    const consoleSurface: ProbeSurface | undefined =
      consoleCredential && expiredConsoleAt === undefined
        ? { ...ctx, client: ctx.client.withReadOnlyConsole(consoleCredential) }
        : undefined;
    const model = ctx.flags.model?.trim();
    const windowEnd = Date.now();
    const queryWindow = model
      ? {
          ...resolveDiagnosticWindow({}, windowEnd),
          start: windowEnd - 5 * 60_000,
          source: "relative-resolved" as const,
        }
      : resolveDiagnosticWindow({}, windowEnd);
    let workspaceRead: ReturnType<typeof readAccountWorkspace> | undefined;
    const workspace = () => (workspaceRead ??= readAccountWorkspace(consoleSurface!));
    let scopedClient: ProbeSurface["client"] | undefined;
    const telemetry = (
      id: string,
      read: (
        surface: ProbeSurface,
        localize: Localize,
        identity: Identity,
        window: ResolvedWindow,
      ) => ReturnType<typeof checkLogDelivery>,
    ) => {
      const field = fieldOf(id);
      let region: string | undefined;
      if (consoleSurface) {
        try {
          region = consoleSurface.client.consoleTarget.region;
        } catch {
          return skippedConsole(field, localize, identity, consoleSkipOptions);
        }
      } else {
        region = settings.consoleRegion;
        if (region === undefined) {
          try {
            region = ctx.client.consoleTarget.region;
          } catch {
            return skippedConsole(field, localize, identity, consoleSkipOptions);
          }
        }
      }
      if (!(TELEMETRY_SUPPORTED_REGIONS as readonly string[]).includes(region))
        return telemetryRegionSkip(field, localize, region);
      if (!consoleSurface) return skippedConsole(field, localize, identity, consoleSkipOptions);
      return fieldResult(
        field,
        localize,
        identity,
        async () => {
          if (!settings.workspaceId) return read(consoleSurface, localize, identity, queryWindow);
          let switchAgent: number | undefined;
          try {
            ({ switchAgent } = await workspace());
          } catch (error) {
            return {
              status: DoctorStatus.Unknown,
              reason: DoctorReason.NotRun,
              ...localizedHeadline(localize, {
                "en-US": "Target workspace identity could not be resolved; no telemetry query sent",
                "zh-CN": "无法确定目标空间查询身份，未发送遥测请求",
              }),
              evidence: [errorText(error, secrets)],
              suggestion: formatCommand(identity, "workspace list"),
              suggestionRisk: "read",
            };
          }
          if (switchAgent === undefined)
            return {
              status: DoctorStatus.Unknown,
              reason: DoctorReason.NotRun,
              ...localizedHeadline(localize, {
                "en-US": "Target workspace identity unresolved; no telemetry query sent",
                "zh-CN": "未确定目标空间查询身份，未发送遥测请求",
              }),
              suggestion: formatCommand(identity, "workspace list"),
              suggestionRisk: "read",
            };
          scopedClient ??= consoleSurface.client.withConsoleSwitchAgent(switchAgent);
          return read({ ...consoleSurface, client: scopedClient }, localize, identity, queryWindow);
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
          : skippedConsole(fieldOf("account.identity"), localize, identity, consoleSkipOptions),
      "account.model_limits": async () => {
        if (localContext.auth.modelConnectionIssue && !(model && canOpenApi && ctx.client.baseUrl))
          return {
            id: "account.model_limits",
            section: DoctorSection.Account,
            scope: localize(fieldOf("account.model_limits").scope),
            ...modelConnectionFinding(localContext.auth.modelConnectionIssue, localize),
          };
        if (!model) {
          return fieldResult(
            fieldOf("account.model_limits"),
            localize,
            identity,
            () => checkModelLimits(ctx, localize, identity, hasApiKey),
            withSecrets,
          );
        }
        // Decide the auth domain before the request so a failing call still reports
        // which domain was asked; otherwise the row only says "it failed".
        const domain = limitRoute(signingProbe.state, hasApiKey);
        return fieldResult(
          fieldOf("account.model_limits"),
          localize,
          identity,
          () => readModelLimits(ctx, model, domain),
          {
            ...withSecrets,
            planned: { model, attempted_domain: domain, limits: [] },
          },
        );
      },
      "account.workspace": async () =>
        consoleSurface
          ? fieldResult(
              fieldOf("account.workspace"),
              localize,
              identity,
              async () => (await workspace()).finding,
              withSecrets,
            )
          : skippedConsole(fieldOf("account.workspace"), localize, identity, consoleSkipOptions),
      "account.free_tier": async () =>
        consoleSurface
          ? fieldResult(
              fieldOf("account.free_tier"),
              localize,
              identity,
              () => checkFreeTier(consoleSurface, localize, identity, model, secrets),
              withSecrets,
            )
          : skippedConsole(fieldOf("account.free_tier"), localize, identity, consoleSkipOptions),
      "account.personal_usage": async () =>
        consoleSurface
          ? fieldResult(
              fieldOf("account.personal_usage"),
              localize,
              identity,
              () => checkPersonalUsage(consoleSurface, localize, identity),
              withSecrets,
            )
          : skippedConsole(
              fieldOf("account.personal_usage"),
              localize,
              identity,
              consoleSkipOptions,
            ),
      "account.personal_subscription": async () =>
        consoleSurface
          ? fieldResult(
              fieldOf("account.personal_subscription"),
              localize,
              identity,
              () => checkPersonalSubscription(consoleSurface, localize, identity),
              withSecrets,
            )
          : skippedConsole(
              fieldOf("account.personal_subscription"),
              localize,
              identity,
              consoleSkipOptions,
            ),
      "account.team_plan": async () => {
        if (signingProbe.state === "indeterminate")
          return unverifiedOpenApi(fieldOf("account.team_plan"), localize);
        return canOpenApi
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
          : skippedOpenApi(fieldOf("account.team_plan"), localize, identity);
      },
      "account.recent_usage": async () =>
        telemetry(
          "account.recent_usage",
          model
            ? (surface, localize, identity, window) => readModelSamples(surface, model, window)
            : checkRecentUsage,
        ),
      "account.log_delivery": async () => telemetry("account.log_delivery", checkLogDelivery),
      "account.monitor_delivery": async () =>
        telemetry("account.monitor_delivery", checkMonitorDelivery),
    };

    // Independent reads, run together: the wall clock is one query, not ten.
    const byId = new Map<string, DoctorCheckResult>();
    await Promise.all(
      Object.entries(runners).map(async ([id, run]) => {
        byId.set(
          id,
          settings.dryRun
            ? {
                id,
                section: DoctorSection.Account,
                scope: localize(fieldOf(id).scope),
                status: DoctorStatus.Unknown,
                reason: DoctorReason.NotRun,
                ...localizedHeadline(localize, {
                  "en-US": "Dry run; no query sent",
                  "zh-CN": "预演，未发送查询",
                }),
              }
            : await guarded(id, localize, run),
        );
      }),
    );
    const checks = ACCOUNT_FIELDS.map((field) => {
      const row = byId.get(field.id) as DoctorCheckResult;
      if (!model) return row;
      if (field.id === "account.recent_usage") {
        return {
          ...row,
          scope: localize({
            "en-US": "Selected model, last five minutes",
            "zh-CN": "指定模型最近五分钟采样",
          }),
        };
      }
      if (field.id !== "account.model_limits") return row;
      const source = row.structured?.source;
      const domain =
        source === "ListModelLimits" ? "openapi" : source === "models/limits" ? "apiKey" : null;
      const scope =
        domain === "openapi"
          ? {
              "en-US": "Selected model limits for the signing identity",
              "zh-CN": "签名身份下的指定模型限额",
            }
          : domain === "apiKey"
            ? {
                "en-US": "Selected model limits visible to this API key",
                "zh-CN": "当前模型 Key 可见的指定模型限额",
              }
            : { "en-US": "Selected model limits", "zh-CN": "指定模型限额" };
      return {
        ...row,
        scope: localize(scope),
        structured: { ...row.structured, auth_domain: domain },
      };
    });

    const replay = credentialReplayFields(localContext);
    const report = buildDoctorReport({
      command: "doctor account",
      mode: "online",
      checks,
      target: {
        profile: settings.configName ?? "default",
        ...(model ? { model } : {}),
        ...(settings.workspaceId ? { workspace: settings.workspaceId } : {}),
        ...replay,
      },
      credentials: doctorCredentialState(
        localContext,
        // The envelope must agree with the rows: this run only has a Console session
        // if the peek found one, because doctor never exchanges a token to make one.
        { consoleSession: Boolean(consoleCredential?.token?.trim()) },
      ),
      window: queryWindow,
    });
    emitDoctorReport(
      ctx,
      report,
      "doctor account",
      replay.requires_reentry ? [credentialReentryHint(localize)] : [],
    );
  },
});

function fieldOf(id: string): AccountField {
  const field = ACCOUNT_FIELDS.find((candidate) => candidate.id === id);
  if (!field) throw new Error(`unknown account field id: ${id}`);
  return field;
}
