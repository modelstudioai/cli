import {
  localizedHeadline,
  localizedSuggestion,
  DoctorReason,
  DoctorSection,
  DoctorStatus,
  buildDoctorReport,
  defineCommand,
  formatCommand,
  getApiKeyLoginKind,
  maskToken,
  type CommandContext,
  type ConsoleCredential,
  type DoctorCheckResult,
  type Identity,
  type LocalizedText,
  type Settings,
} from "bailian-cli-core";
import { LIST_MY_WORKSPACES_API, workspaceListRequest } from "../shared/workspace.ts";
import type { Localize } from "./checks.ts";
import { credentialReentryHint, emitDoctorReport } from "./emit.ts";
import {
  cacheFailureText,
  implicatesCredential,
  probeModelCatalog,
  probeOnce,
  type ProbeFailureKind,
  type SingleProbeOutcome,
} from "./probe.ts";
import {
  buildDoctorLocalContext,
  credentialReplayFields,
  doctorCredentialState,
  type DoctorLocalContext,
} from "./local-context.ts";
import { doctorRuntimeSources } from "./runtime-sources.ts";
import { loginRecoveryCommand } from "./recovery.ts";
import { inspectConsoleWorkspacePage } from "./account-workspace.ts";

type ProbeSurface = Pick<CommandContext, "client" | "identity" | "localize" | "settings">;

/** A model-key fallback changes only the model Profile, never the Console target. */
function modelRecoverySettings(settings: Settings, context: DoctorLocalContext): Settings {
  const selected = settings.configName === "default" ? undefined : settings.configName;
  const effective = context.sources.configName;
  return selected !== effective
    ? { ...settings, recoveryConfigName: effective ?? "default" }
    : settings;
}

const AUTH_TYPES = ["api-key", "console", "openapi"] as const;
type AuthType = (typeof AUTH_TYPES)[number];

function normalizeAuthType(value: string): string {
  return value.trim().toLowerCase();
}

interface KindVerdict {
  status: DoctorCheckResult["status"];
  reason: DoctorCheckResult["reason"];
  headline: string;
  headlineI18n?: DoctorCheckResult["headlineI18n"];
}

/**
 * Map a probe outcome onto a verdict.
 *
 * Distinguish verified / rejected / unauthorized-for-this-read / unverified.
 * A timeout or permission denial must never be reported as an invalid credential.
 */
function verdictForKind(
  kind: ProbeFailureKind,
  localize: Localize,
  host: LocalizedText | string,
  options: {
    localIsVerdict?: boolean;
    localMeaning?: LocalizedText;
  } = {},
): KindVerdict {
  const { localIsVerdict = true } = options;
  const hostText = typeof host === "string" ? { "en-US": host, "zh-CN": host } : host;
  if (kind === "auth") {
    return {
      status: DoctorStatus.Fail,
      reason: null,
      ...localizedHeadline(localize, {
        "en-US": `rejected by ${hostText["en-US"]}`,
        "zh-CN": `${hostText["zh-CN"]} 明确拒绝该凭证`,
      }),
    };
  }
  if (kind === "permission") {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NoPermission,
      ...localizedHeadline(localize, {
        "en-US": `not verified: ${hostText["en-US"]} denied this read-only probe (credential may still be valid)`,
        "zh-CN": `未能核验：${hostText["zh-CN"]} 拒绝了本次只读探针（凭证本身未必失效）`,
      }),
    };
  }
  if (kind === "timeout") {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Timeout,
      ...localizedHeadline(localize, {
        "en-US": "not verified: the probe timed out",
        "zh-CN": "未能核验：探针超时",
      }),
    };
  }
  if (kind === "transport") {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
      ...localizedHeadline(localize, {
        "en-US": "not verified: the platform was unreachable",
        "zh-CN": "未能核验：无法连接到平台",
      }),
    };
  }
  if (kind === "local") {
    return localIsVerdict
      ? {
          status: DoctorStatus.Warn,
          reason: null,
          ...localizedHeadline(
            localize,
            options.localMeaning ?? {
              "en-US": "credential is not usable locally (signed out or expired)",
              "zh-CN": "凭证本地不可用（未登录或已过期）",
            },
          ),
        }
      : {
          status: DoctorStatus.Unknown,
          reason: DoctorReason.NotRun,
          ...localizedHeadline(
            localize,
            options.localMeaning ?? {
              "en-US": "not verified: no credential was injected for this run",
              "zh-CN": "未能核验：本次运行未注入可用凭证",
            },
          ),
        };
  }
  if (kind === "server") {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Inconclusive,
      ...localizedHeadline(localize, {
        "en-US": `${hostText["en-US"]} answered with an error; credential validity is undetermined`,
        "zh-CN": `${hostText["zh-CN"]} 返回了错误，凭证有效性未判定`,
      }),
    };
  }
  return {
    status: DoctorStatus.Unknown,
    reason: DoctorReason.Inconclusive,
    ...localizedHeadline(localize, {
      "en-US": "not verified: the probe result cannot be interpreted",
      "zh-CN": "未能核验：探针结果无法解释",
    }),
  };
}

/**
 * Host only, and never the input verbatim: an unparseable or exotic base URL may
 * still carry userinfo or a query token, and this value is printed in the headline
 * and stored in the persisted report.
 */
function hostOf(url: string): string {
  try {
    const { host } = new URL(url);
    return host || "unknown host";
  } catch {
    return "unparseable base URL";
  }
}

function dryRunSkip(
  base: Pick<DoctorCheckResult, "id" | "section" | "scope">,
  localize: Localize,
): DoctorCheckResult {
  return {
    ...base,
    status: DoctorStatus.Unknown,
    reason: DoctorReason.NotRun,
    ...localizedHeadline(localize, {
      "en-US": "Dry run; no probe sent",
      "zh-CN": "预演，未发送探针",
    }),
  };
}

/** `auth.api_key` — server-side validity of the model API key. */
async function checkApiKeyOnline(
  ctx: ProbeSurface,
  context: DoctorLocalContext,
  localize: Localize,
): Promise<DoctorCheckResult> {
  const identity = ctx.identity;
  const recoverySettings = modelRecoverySettings(ctx.settings, context);
  const scope = localize({
    "en-US": "Whether the model API key can read the catalog (non-billable read-only probe)",
    "zh-CN": "模型 API Key 能否读取模型目录（只读、不计费探针）",
  });
  const base = { id: "auth.api_key", section: DoctorSection.Credentials, scope };
  // Same sources as authStage via DoctorLocalContext; do not call exportApiCredential
  // (lint-scoped to embedded-SDK adapters).
  const credential = context.auth.apiKey;

  if (!credential) {
    return {
      ...base,
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NotRun,
      ...localizedHeadline(localize, {
        "en-US": "no model API key configured",
        "zh-CN": "未配置模型 API Key",
      }),
      evidence: [
        localize({
          "en-US": "API key source: unset",
          "zh-CN": "API Key 来源：未配置",
        }),
      ],
      suggestion: loginRecoveryCommand(identity, recoverySettings, "--api-key <key>"),
      suggestionRisk: "write-user-exec",
    };
  }

  if (ctx.settings.dryRun) return dryRunSkip(base, localize);

  const secrets = [credential.token];
  const masked = maskToken(credential.token);
  const host = hostOf(ctx.client.baseUrl || credential.baseUrl);
  const probed = await probeModelCatalog(ctx.client, secrets, getApiKeyLoginKind(credential.token));
  const keyLine = localize({
    "en-US": `key ${masked} (source ${credential.source})`,
    "zh-CN": `Key ${masked}（来源 ${credential.source}）`,
  });

  if (probed.ok) {
    return {
      ...base,
      status: DoctorStatus.Pass,
      reason: null,
      ...localizedHeadline(localize, {
        "en-US": `model catalog readable · ${probed.elapsedMs}ms`,
        "zh-CN": `模型目录可读 · ${probed.elapsedMs}ms`,
      }),
      // Host stays in structured JSON for scripts; the pass headline stays capability + latency.
      evidence: [keyLine],
      structured: {
        host,
        source: credential.source,
        latency_ms: probed.elapsedMs,
        probe: probed.probe,
      },
    };
  }

  const kind = probed.kind ?? "unknown";
  const verdict = verdictForKind(kind, localize, host);
  return {
    ...base,
    status: verdict.status,
    reason: verdict.reason,
    headline: verdict.headline,
    ...(verdict.headlineI18n ? { headlineI18n: verdict.headlineI18n } : {}),
    evidence: [keyLine, ...probed.attempts.map((attempt) => attempt.message)],
    ...localizedSuggestion(
      localize,
      implicatesCredential(kind)
        ? {
            "en-US": `Re-select a valid key with ${loginRecoveryCommand(identity, recoverySettings, "--api-key <key>")}, or check the key in the Bailian console.`,
            "zh-CN": `请用 ${loginRecoveryCommand(identity, recoverySettings, "--api-key <key>")} 重新配置有效 Key，或在百炼控制台确认该 Key 状态。`,
          }
        : kind === "permission"
          ? {
              // A read-only probe that was refused only says this call is not
              // allowed. Advising a real model call would push the user into a
              // billable request while the row still claims a read-only risk, so
              // the advice stays on the permission side.
              "en-US":
                "The credential was accepted but this read was denied; check the key's model and workspace permissions in the console before rotating it.",
              "zh-CN":
                "凭证已被接受但本次读取被拒绝；请先在控制台确认该 Key 的模型与工作空间权限，再考虑更换凭证。",
            }
          : {
              "en-US":
                "Check proxy, DNS and reachability, then re-run this check before touching the key.",
              "zh-CN": "请先检查代理、DNS 与可达性，再重跑本检查；此时不要动 Key。",
            },
    ),
    suggestionRisk: implicatesCredential(kind) ? "write-user-exec" : "read",
  };
}

/**
 * Probe the stored Console token only. The read-only client never refreshes or
 * persists a session, which keeps the doctor contract intact.
 *
 * Unwrapping the gateway envelope is not by itself proof of a usable session: a
 * success-shaped body carrying no workspace page would still be reported as one.
 * The account-side read already demands `list` to be an array
 * (`readAccountWorkspace`), so this probe holds the response to the same standard.
 * An uninterpretable page is classified by `classifyProbeError` as an unverified
 * result, never as a valid session.
 */
async function probeStoredConsoleToken(
  client: CommandContext["client"],
  credential: ConsoleCredential,
): Promise<SingleProbeOutcome & { workspaceRows?: number }> {
  const secrets = [credential.token];
  const readOnly = client.withReadOnlyConsole(credential);
  let workspaceRows: number | undefined;
  const probed = await probeOnce(
    "console",
    () => readOnly.console(LIST_MY_WORKSPACES_API, workspaceListRequest(1)),
    (raw) => {
      const page = inspectConsoleWorkspacePage(raw);
      if (page.malformed) return false;
      workspaceRows = page.rows.length;
      return true;
    },
    secrets,
  );
  return probed.ok ? { ...probed, workspaceRows } : probed;
}

/** Expiry is judged locally so a doctor run never triggers a token refresh. */
function expiredAt(expiresAt: number | undefined): boolean {
  return typeof expiresAt === "number" && expiresAt - Date.now() <= 0;
}

/**
 * Resolve a Console credential for doctor without minting one. The client is
 * what the probe actually sends with, so its injected session wins; the local
 * config snapshot is only a fallback when the client has none.
 */
async function resolveConsoleCredentialForProbe(
  ctx: ProbeSurface,
  context: DoctorLocalContext,
): Promise<{
  credential?: ConsoleCredential;
  via: "static" | "oauth-cache" | "none";
  /**
   * Set when the cache could not be read — that is not the same as "no session".
   * Already redacted and length-capped: this string is copied straight into evidence.
   */
  cacheUnreadable?: string;
}> {
  const peek = await ctx.client.peekConsoleCredential();
  if (peek.state === "ready") {
    return {
      credential: peek.credential,
      via: peek.credential.method === "aliyun-oauth" ? "oauth-cache" : "static",
    };
  }
  if (peek.state === "indeterminate") {
    // The read failed before any session was in hand, so the secrets worth masking
    // are the ones this run signs with elsewhere. A store error can name a path
    // under a real home directory or echo a header, and the report is persisted.
    const secrets = [
      context.auth.console?.token,
      context.auth.apiKey?.token,
      context.auth.openapi?.accessKeyId,
      context.auth.openapi?.accessKeySecret,
      context.auth.openapi?.securityToken,
    ].filter((value): value is string => typeof value === "string" && value.length > 0);
    return { via: "none", cacheUnreadable: cacheFailureText(peek.message, secrets) };
  }
  if (context.auth.console) return { credential: context.auth.console, via: "static" };
  return { via: "none" };
}

type ConsoleResolution = Awaited<ReturnType<typeof resolveConsoleCredentialForProbe>>;

/** `auth.console` — console gateway session, probed with one read-only page. */
async function checkConsoleOnline(
  ctx: ProbeSurface,
  context: DoctorLocalContext,
  localize: Localize,
  consoleResolution: ConsoleResolution,
): Promise<DoctorCheckResult> {
  const identity = ctx.identity;
  const scope = localize({
    "en-US": "Whether the console session can read a workspace page (read-only probe)",
    "zh-CN": "控制台会话能否只读拉取一页工作空间",
  });
  const base = { id: "auth.console", section: DoctorSection.Credentials, scope };
  const oauthManaged = Boolean(context.auth.aliyunOAuth?.console_enabled);
  const { credential, via } = consoleResolution;

  if (!credential) {
    if (consoleResolution.cacheUnreadable) {
      return {
        ...base,
        status: DoctorStatus.Unknown,
        reason: DoctorReason.Inconclusive,
        ...localizedHeadline(localize, {
          "en-US": "console session cache could not be read",
          "zh-CN": "控制台会话缓存无法读取",
        }),
        evidence: [
          localize({
            "en-US": `cache read failed: ${consoleResolution.cacheUnreadable}`,
            "zh-CN": `缓存读取失败：${consoleResolution.cacheUnreadable}`,
          }),
        ],
        ...localizedSuggestion(localize, {
          "en-US": `Check that the config directory is readable, then re-run ${formatCommand(identity, "doctor auth")}. Doctor never rewrites the session cache.`,
          "zh-CN": `请确认配置目录可读后重跑 ${formatCommand(identity, "doctor auth")}。doctor 不会重写会话缓存。`,
        }),
        suggestionRisk: "read",
      };
    }
    if (!oauthManaged) {
      const openApiReady = Boolean(context.auth.openapi);
      return {
        ...base,
        status: DoctorStatus.Unknown,
        reason: DoctorReason.NotRun,
        ...localizedHeadline(
          localize,
          openApiReady
            ? {
                "en-US":
                  "OpenAPI credentials configured; Console session was not exchanged for this check",
                "zh-CN": "已配置 OpenAPI 凭证；本次检查未换取控制台会话",
              }
            : { "en-US": "no console credential", "zh-CN": "未配置控制台凭证" },
        ),
        ...(openApiReady
          ? localizedSuggestion(localize, {
              "en-US": `Doctor stays read-only and does not mint a Console token. Use ${loginRecoveryCommand(identity, ctx.settings, "--console")} or a Console command when you need a session.`,
              "zh-CN": `doctor 保持只读、不会代为换取控制台令牌。需要会话时请运行 ${loginRecoveryCommand(identity, ctx.settings, "--console")} 或任意控制台命令。`,
            })
          : { suggestion: loginRecoveryCommand(identity, ctx.settings, "--console") }),
        suggestionRisk: "write-user-exec",
      };
    }
    // OAuth is in scope, but there is no cached console token to probe without
    // exchanging. Report "could not verify" (not_run), never invent a pass.
    return {
      ...base,
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NotRun,
      ...localizedHeadline(localize, {
        "en-US": "OAuth-managed · no cached console session to probe",
        "zh-CN": "OAuth 托管 · 无缓存控制台会话可探测",
      }),
      evidence: [
        localize({
          "en-US": "mode oauth · consoleTokens cache miss (doctor never exchanges)",
          "zh-CN": "mode oauth · consoleTokens 缓存未命中（doctor 不会换票）",
        }),
      ],
      ...localizedSuggestion(localize, {
        "en-US": `Run a Console command or ${loginRecoveryCommand(identity, ctx.settings, "--oauth")} to obtain a session, then re-run doctor auth; doctor never refreshes tokens.`,
        "zh-CN": `请先运行控制台命令或 ${loginRecoveryCommand(identity, ctx.settings, "--oauth")} 取得会话，再重跑 doctor auth；doctor 不会刷新令牌。`,
      }),
      suggestionRisk: "write-user-exec",
    };
  }

  const sourceLabel =
    via === "oauth-cache"
      ? localize({ "en-US": "oauth-cache", "zh-CN": "oauth-cache" })
      : credential.source;
  const where = localize({
    "en-US": `key ${maskToken(credential.token)} (${sourceLabel}, ${credential.region})`,
    "zh-CN": `令牌 ${maskToken(credential.token)}（来源 ${sourceLabel}，${credential.region}）`,
  });
  const reauthSuggestionText: LocalizedText =
    via === "oauth-cache"
      ? {
          "en-US": `Sign in again with ${loginRecoveryCommand(identity, ctx.settings, "--oauth")} (doctor never refreshes tokens for you).`,
          "zh-CN": `请运行 ${loginRecoveryCommand(identity, ctx.settings, "--oauth")} 重新登录（doctor 不会代你刷新令牌）。`,
        }
      : {
          "en-US": `Refresh it with ${loginRecoveryCommand(identity, ctx.settings, "--console")} (doctor never refreshes tokens for you).`,
          "zh-CN": `请运行 ${loginRecoveryCommand(identity, ctx.settings, "--console")} 续期（doctor 不会代你刷新令牌）。`,
        };

  if (expiredAt(credential.expiresAt)) {
    return {
      ...base,
      status: DoctorStatus.Warn,
      reason: null,
      ...localizedHeadline(localize, {
        "en-US": "console token expired",
        "zh-CN": "控制台令牌已过期",
      }),
      evidence: [
        where,
        localize({
          "en-US": `expired at ${new Date(credential.expiresAt ?? 0).toISOString()}`,
          "zh-CN": `过期时间 ${new Date(credential.expiresAt ?? 0).toISOString()}`,
        }),
      ],
      ...localizedSuggestion(localize, reauthSuggestionText),
      suggestionRisk: "write-user-exec",
    };
  }

  if (ctx.settings.dryRun) return dryRunSkip(base, localize);

  const probed = await probeStoredConsoleToken(ctx.client, credential);
  if (probed.ok) {
    return {
      ...base,
      status: DoctorStatus.Pass,
      reason: null,
      ...localizedHeadline(localize, {
        "en-US": `console session valid · ${probed.elapsedMs}ms`,
        "zh-CN": `控制台会话有效 · ${probed.elapsedMs}ms`,
      }),
      evidence: [where],
      structured: {
        latency_ms: probed.elapsedMs,
        region: credential.region,
        site: credential.site,
        source: via,
        probe: LIST_MY_WORKSPACES_API,
        // The pass is proven by a well-formed page, so record what was read.
        workspace_rows: probed.workspaceRows,
      },
    };
  }
  const verdict = verdictForKind(probed.kind, localize, CONSOLE_LABEL, {
    localIsVerdict: true,
    localMeaning: {
      "en-US": "console session is not usable locally (signed out or expired)",
      "zh-CN": "控制台会话本地不可用（未登录或已过期）",
    },
  });
  return {
    ...base,
    status: verdict.status,
    reason: verdict.reason,
    headline: verdict.headline,
    ...(verdict.headlineI18n ? { headlineI18n: verdict.headlineI18n } : {}),
    evidence: [where, probed.message ?? ""].filter((line) => line.length > 0),
    ...localizedSuggestion(
      localize,
      probed.recovery
        ? probed.recovery
        : probed.kind === "permission"
          ? {
              "en-US":
                "Check that this identity has permission to read workspace information; a permission denial does not invalidate the credential.",
              "zh-CN": "请确认该身份有权读取工作空间信息；权限拒绝不代表凭证失效。",
            }
          : implicatesCredential(probed.kind)
            ? via === "oauth-cache"
              ? {
                  "en-US": `Sign in again with ${loginRecoveryCommand(identity, ctx.settings, "--oauth")}.`,
                  "zh-CN": `请重新登录：${loginRecoveryCommand(identity, ctx.settings, "--oauth")}。`,
                }
              : {
                  "en-US": `Sign in again with ${loginRecoveryCommand(identity, ctx.settings, "--console")}.`,
                  "zh-CN": `请重新登录：${loginRecoveryCommand(identity, ctx.settings, "--console")}。`,
                }
            : {
                "en-US":
                  "This run could not ask the gateway; retry once, or check proxy and network.",
                "zh-CN": "本次未能向网关求证；请重试一次，或检查代理与网络。",
              },
    ),
    suggestionRisk:
      probed.recovery || implicatesCredential(probed.kind) ? "write-user-exec" : "read",
  };
}

const CONSOLE_LABEL: LocalizedText = {
  "en-US": "the console gateway",
  "zh-CN": "控制台网关",
};

/**
 * `auth.openapi` — presence only. There is no zero-side-effect signing probe
 * wired in yet (it needs an agreed read-only OpenAPI action and the permission
 * profile it requires), so the verdict stays honestly `not_run`.
 */
function checkOpenApiPresence(
  context: DoctorLocalContext,
  identity: Identity,
  settings: Settings,
  localize: Localize,
): DoctorCheckResult {
  const scope = localize({
    "en-US": "OpenAPI credentials presence; server-side validity is not probed yet",
    "zh-CN": "OpenAPI 凭证是否配置；服务端有效性暂未探测",
  });
  const base = { id: "auth.openapi", section: DoctorSection.Credentials, scope };
  const credential = context.auth.openapi;
  const oauthManaged = Boolean(context.auth.aliyunOAuth?.openapi_enabled);

  if (!credential) {
    if (oauthManaged) {
      // Doctor never mints an STS/signing session just to probe; treat as out of
      // scope for this run instead of a not_run gap that looks like a bug.
      return {
        ...base,
        status: DoctorStatus.Unknown,
        reason: DoctorReason.NotApplicable,
        ...localizedHeadline(localize, {
          "en-US": "OAuth-managed · validity not probed this run",
          "zh-CN": "OAuth 托管 · 本次未做有效性探测",
        }),
        evidence: [
          localize({
            "en-US": "mode oauth · no cached OpenAPI credential resolved for this report",
            "zh-CN": "mode oauth · 本报告未解析到缓存的 OpenAPI 凭证",
          }),
        ],
        ...localizedSuggestion(localize, {
          "en-US":
            "OAuth availability locally is not the same as a verified signing session. Use an OpenAPI command when you need a live check.",
          "zh-CN": "本地启用 OAuth 不等于已核验签名会话。需要实时核验时请运行实际的 OpenAPI 命令。",
        }),
        suggestionRisk: "read",
      };
    }
    return {
      ...base,
      status: DoctorStatus.Unknown,
      reason: DoctorReason.NotRun,
      ...localizedHeadline(localize, {
        "en-US": "no OpenAPI AccessKey configured",
        "zh-CN": "未配置 OpenAPI AccessKey",
      }),
      suggestion: loginRecoveryCommand(identity, settings, "--open-api"),
      suggestionRisk: "write-user-exec",
    };
  }

  if (expiredAt(credential.expiresAt)) {
    return {
      ...base,
      status: DoctorStatus.Warn,
      reason: null,
      ...localizedHeadline(localize, {
        "en-US": "OpenAPI session expired",
        "zh-CN": "OpenAPI 会话已过期",
      }),
      evidence: [
        localize({
          "en-US": `AccessKeyId ${maskToken(credential.accessKeyId)}`,
          "zh-CN": `AccessKeyId ${maskToken(credential.accessKeyId)}`,
        }),
        localize({
          "en-US": `expired at ${new Date(credential.expiresAt ?? 0).toISOString()}`,
          "zh-CN": `过期时间 ${new Date(credential.expiresAt ?? 0).toISOString()}`,
        }),
      ],
      ...localizedSuggestion(
        localize,
        credential.method === "aliyun-oauth"
          ? {
              "en-US": `Re-authorize with ${loginRecoveryCommand(identity, settings, "--oauth")}.`,
              "zh-CN": `请通过 ${loginRecoveryCommand(identity, settings, "--oauth")} 重新授权。`,
            }
          : {
              "en-US": `Save fresh AccessKey credentials with ${loginRecoveryCommand(identity, settings, "--open-api")} (static AK/SK does not renew itself).`,
              "zh-CN": `请用 ${loginRecoveryCommand(identity, settings, "--open-api")} 重新保存 AccessKey（静态 AK/SK 不会自动续期）。`,
            },
      ),
      suggestionRisk: "write-user-exec",
    };
  }

  return {
    ...base,
    status: DoctorStatus.Unknown,
    reason: DoctorReason.NotRun,
    ...localizedHeadline(localize, {
      "en-US": "configured; validity not probed",
      "zh-CN": "已配置；有效性未探测",
    }),
    evidence: [
      localize({
        "en-US": `AccessKeyId ${maskToken(credential.accessKeyId)} (source ${credential.source})`,
        "zh-CN": `AccessKeyId ${maskToken(credential.accessKeyId)}（来源 ${credential.source}）`,
      }),
    ],
    ...localizedSuggestion(localize, {
      "en-US": `Verify them with a command that signs as OpenAPI, for example ${formatCommand(identity, "token-plan list-seats")} (read-only).`,
      "zh-CN": `请用真正走 OpenAPI 签名的命令核验，例如 ${formatCommand(identity, "token-plan list-seats")}（只读）。`,
    }),
    suggestionRisk: "read",
  };
}

const TYPE_LABEL: Record<AuthType, LocalizedText> = {
  "api-key": { "en-US": "api-key", "zh-CN": "api-key" },
  console: { "en-US": "console", "zh-CN": "console" },
  openapi: { "en-US": "openapi", "zh-CN": "openapi" },
};

/**
 * `bl doctor auth` — the online half of the credential story. Bare `doctor`
 * only reports local presence; this command asks the platform. It uses
 * non-billable read-only probes, never refreshes a token, and marks anything
 * it cannot safely probe as `not_run` instead of guessing.
 */
export default defineCommand({
  description: {
    "en-US": "Verify Bailian credentials against the platform (online)",
    "zh-CN": "联网核验百炼凭证是否真的可用",
  },
  auth: "apiKey",
  // Verification must still run when one credential domain is missing, so the
  // key is resolved opportunistically and absence becomes a reported gap.
  requiresApiKey: () => "optional",
  optionalConsole: true,
  /** Probes must not pay for a session: no Console exchange, no OAuth refresh. */
  readOnlyCredentials: true,
  usageArgs: "[--type <api-key|console|openapi>] [flags]",
  exampleArgs: ["", "--type api-key", "--type console", "--output json"],
  flags: {
    type: {
      type: "string",
      valueHint: "<type>",
      description: {
        "en-US": `Credential type to verify: ${AUTH_TYPES.join(" | ")} (default: all)`,
        "zh-CN": `核验的凭证类型：${AUTH_TYPES.join(" | ")}（默认全部）`,
      },
    },
  },
  validate: (flags) => {
    // `!== undefined`, not truthiness: `--type ""` is an explicit empty selection
    // and must not silently widen back to "all types".
    if (flags.type === undefined) return undefined;
    // Tolerate `--type API-KEY`: rejecting a case variant is a typo tax on a
    // diagnostic command people copy out of docs.
    if ((AUTH_TYPES as readonly string[]).includes(normalizeAuthType(flags.type))) return undefined;
    return {
      "en-US": `--type must be one of ${AUTH_TYPES.join(", ")}.`,
      "zh-CN": `--type 只能是 ${AUTH_TYPES.join(" / ")}。`,
    };
  },
  notes: [
    {
      "en-US":
        "Touches the network: probes are read-only and non-billable (model list / one workspace page). It never refreshes tokens or writes configuration.",
      "zh-CN":
        "会联网：探针均为只读、不计费（模型列表 / 一页工作空间）。不会刷新令牌，也不会写入配置。",
    },
    {
      "en-US":
        "OpenAPI credentials have no safe probe wired yet, so they are reported as not verified rather than assumed valid.",
      "zh-CN": "OpenAPI 凭证暂未接入安全探针，因此标记为未核验，而不是默认有效。",
    },
  ],
  async run(ctx) {
    const { identity, settings, localize, flags } = ctx;
    const runtime = doctorRuntimeSources(ctx);
    const context = buildDoctorLocalContext(identity, settings, runtime);
    // Normalised once here: `--type API-KEY` must select the api-key check,
    // not silently match nothing and emit an empty report.
    const wanted: AuthType[] = flags.type
      ? [normalizeAuthType(flags.type) as AuthType]
      : [...(AUTH_TYPES as readonly AuthType[])];
    // One peek for the whole run: it answers both the `auth.console` row and the
    // envelope's `credentials.console`, so the two can never disagree depending on
    // `--type`. Read-only — doctor never exchanges a session to make one exist.
    const consoleResolution = await resolveConsoleCredentialForProbe(ctx, context);

    const checks: DoctorCheckResult[] = [];
    if (wanted.includes("api-key")) checks.push(await checkApiKeyOnline(ctx, context, localize));
    if (wanted.includes("console"))
      checks.push(await checkConsoleOnline(ctx, context, localize, consoleResolution));
    if (wanted.includes("openapi"))
      checks.push(checkOpenApiPresence(context, identity, settings, localize));

    const replay = credentialReplayFields(context);
    const report = buildDoctorReport({
      command: "doctor auth",
      mode: "online",
      checks,
      target: {
        profile: context.profileName,
        // Defensive lookup: an unmapped value must not crash a diagnostic on a
        // label when the verdict itself is fine.
        scope: wanted.map((type) => localize(TYPE_LABEL[type] ?? TYPE_LABEL["api-key"])),
        ...replay,
      },
      credentials: doctorCredentialState(context, {
        consoleSession: Boolean(consoleResolution.credential),
      }),
    });
    emitDoctorReport(
      ctx,
      report,
      "doctor auth",
      replay.requires_reentry ? [credentialReentryHint(localize)] : [],
    );
  },
});
