import type { ConfigFile, Identity, Settings } from "../config/schema.ts";
import type { ConsoleCredential, OpenApiCredential } from "../auth/types.ts";
import type { OpenApiCredentialProvider } from "../auth/aliyun-types.ts";
import type { HttpDeps } from "./http.ts";
import type { RequestSignals } from "./request-signals.ts";
import { BailianError } from "../errors/base.ts";
import { CredentialError } from "../errors/credential.ts";
import { resolveTelemetryAccountUid } from "../telemetry/account.ts";
import { mutateConfigFile, readConfigFile, type ResolutionSources } from "../config/loader.ts";
import {
  consoleTokenSignerBinding,
  openApiAccountBinding,
  sameConsoleScope,
  telemetryConsoleScope,
} from "../config/telemetry-account.ts";
import { getConfigPath } from "../config/paths.ts";
import { requirePreConsoleGateway } from "../config/control-plane.ts";
import { callConsoleGateway } from "../console/gateway.ts";
import { oauthConfigurationFingerprint } from "../auth/openapi-provider.ts";
import {
  persistConsoleAccessToken,
  persistOAuthConsoleAccount,
  generateCLIAccessToken,
  resolveCLIAccessTokenTarget,
} from "../auth/refresh-token.ts";

import {
  rejectedConsoleBinding,
  reportAuthExchange,
  retryAuthExchange,
  type AuthExchangeReporter,
} from "../auth/exchange.ts";

interface ConsoleSessionOptions {
  identity: Identity;
  settings: Settings;
  baseUrl: string;
  debug?: HttpDeps["debug"];
  consoleCred?: ConsoleCredential;
  resolveConsoleOpenApiCredential?: () => OpenApiCredential | Promise<OpenApiCredential>;
  openApiProvider?: OpenApiCredentialProvider;
  consoleRecoveryHint?: string;
  onAuthExchange?: AuthExchangeReporter;
  consoleRetryHint?: () => string;
  requestSignals?: RequestSignals;
  consoleAccountSources?: ResolutionSources;
}

interface ConsoleTokenExchange {
  credential: ConsoleCredential;
  persist: boolean;
  file: ConfigFile;
  signer?: OpenApiCredential;
  signerBinding: string;
  allowStaticConsole: boolean;
}

interface ConsoleTokenRefresh {
  previous?: ConsoleCredential;
  promise: Promise<ConsoleTokenExchange | null>;
}

function assertSameConsoleIdentity(
  previous?: ConsoleCredential,
  next?: Pick<OpenApiCredential, "method" | "sessionRef" | "configurationFingerprint">,
): void {
  if (!previous || (previous.method !== "aliyun-oauth" && next?.method !== "aliyun-oauth")) return;
  if (
    previous.method !== next?.method ||
    !previous.sessionRef ||
    previous.sessionRef !== next?.sessionRef ||
    !previous.configurationFingerprint ||
    previous.configurationFingerprint !== next?.configurationFingerprint
  )
    throw new CredentialError(
      "changed-openapi-identity",
      "The Console identity changed during the request. / 请求期间控制台身份已变更。",
    );
}

function oauthUnavailable(error: unknown): boolean {
  return (
    error instanceof BailianError &&
    ((error instanceof CredentialError &&
      (error.reason === "missing-aliyun-session" || error.reason === "aliyun-refresh-uncertain")) ||
      error.api?.apiCode === "invalid_grant")
  );
}

/** Internal Console credential lifecycle; each instance owns its cache and in-flight exchange. */
export class ConsoleSession {
  private boundSigner?: { credential: ConsoleCredential; signerBinding: string };
  private rejected = new Set<string>();
  private readonly pendingAccountUids = new WeakMap<
    ConsoleCredential,
    Promise<string | undefined>
  >();
  private consoleRefresh?: ConsoleTokenRefresh;
  private readonly configurationPath: string;

  constructor(private readonly deps: ConsoleSessionOptions) {
    this.configurationPath =
      deps.settings.configPath ?? getConfigPath(deps.settings.preControlPlane);
  }

  /** 创建仅本次调用链使用的 Console 身份；不修改原 Client、Settings 或持久化配置。 */
  withSwitchAgent(switchAgent: number): ConsoleSession {
    const session = new ConsoleSession({
      ...this.deps,
      settings: {
        ...this.deps.settings,
        configPath: this.configurationPath,
        consoleSwitchAgent: switchAgent,
      },
      consoleCred: this.deps.consoleCred ? { ...this.deps.consoleCred, switchAgent } : undefined,
    });
    session.rejected = this.rejected;
    if (
      session.deps.consoleCred &&
      this.boundSigner &&
      this.boundSigner.credential === this.deps.consoleCred
    )
      session.boundSigner = {
        ...this.boundSigner,
        credential: session.deps.consoleCred,
      };
    return session;
  }

  async request<T>(
    api: string,
    data: Record<string, unknown>,
    beforeSend?: () => Promise<void>,
  ): Promise<T> {
    const { settings, consoleCred } = this.deps;
    const pre = settings.preControlPlane;
    if (pre && (consoleCred || this.deps.resolveConsoleOpenApiCredential)) {
      requirePreConsoleGateway(pre, {
        region: consoleCred?.region ?? settings.consoleRegion,
        site: consoleCred?.site ?? settings.consoleSite,
      });
    }
    const credential = await this.prepare();
    let uid: string | undefined;
    const sources = this.deps.consoleAccountSources;
    if (settings.telemetry && !settings.dryRun && sources) {
      let lookup = this.pendingAccountUids.get(credential);
      if (!lookup) {
        lookup = resolveTelemetryAccountUid(sources, {
          identity: this.deps.identity,
          site: credential.site,
          allowBackfill: true,
          credential,
        })
          .catch(() => undefined)
          .finally(() => this.pendingAccountUids.delete(credential));
        this.pendingAccountUids.set(credential, lookup);
      }
      uid = await lookup;
    }

    await beforeSend?.();
    try {
      const result = await callConsoleGateway(
        credential,
        settings.timeout,
        { api, data },
        {
          debug: this.deps.debug,
          recoveryHint: this.deps.consoleRecoveryHint,
          preControlPlane: pre,
        },
      );
      this.deps.requestSignals?.recordConsoleCredential?.(credential);
      this.deps.requestSignals?.recordAccountUid?.("console", uid);
      return result as T;
    } catch (error) {
      if (!(error instanceof CredentialError) || error.reason !== "expired-console-session")
        throw error;
      await this.markRejected(credential);
      const provider = this.deps.openApiProvider;
      if (credential.source === "config" && provider && this.deps.consoleRetryHint) {
        try {
          provider.assertAvailable("console");
        } catch {
          throw error;
        }
        throw new CredentialError(error.reason, error.message, this.deps.consoleRetryHint(), {
          api: error.api,
          rawResponse: error.rawResponse,
        });
      }
      throw error;
    }
  }

  /** Resolve and persist the target credential before the caller can send a request. */
  async prepare(): Promise<ConsoleCredential> {
    const { openApiProvider } = this.deps;
    const previous = this.deps.consoleCred;
    const profileRenewal = typeof openApiProvider?.getStaticConsoleSigner === "function";
    const file = readConfigFile(this.deps.settings.configName, this.configurationPath);
    const legacyMayCoexistWithOAuth =
      profileRenewal &&
      file.aliyun_oauth?.console_enabled &&
      !(
        previous?.method !== "aliyun-oauth" &&
        file.access_token?.trim() === previous?.token &&
        file._console_token_signer
      );
    if (
      openApiProvider &&
      (!previous || previous.method === "aliyun-oauth" || legacyMayCoexistWithOAuth)
    ) {
      const target =
        previous && (previous.method === "aliyun-oauth" || !legacyMayCoexistWithOAuth)
          ? previous
          : resolveCLIAccessTokenTarget(this.deps.settings, this.deps.baseUrl);
      const cached = await openApiProvider
        .getConsoleCredential(target, profileRenewal ? { includeExpired: true } : undefined)
        .catch((error: unknown) => {
          if (
            profileRenewal &&
            previous &&
            previous.method !== "aliyun-oauth" &&
            oauthUnavailable(error)
          )
            return undefined;
          throw error;
        });
      if (cached) {
        if (profileRenewal && previous?.method === "aliyun-oauth")
          assertSameConsoleIdentity(previous, cached);
        if (
          cached.token !== previous?.token ||
          cached.gateway !== previous.gateway ||
          cached.sessionRef !== previous.sessionRef ||
          cached.configurationFingerprint !== previous.configurationFingerprint
        )
          this.deps.consoleCred = cached;
      } else if (previous?.method === "aliyun-oauth") {
        openApiProvider.resolveConsoleTarget(previous);
        if (!profileRenewal) this.deps.consoleCred = undefined;
      }
    }
    const credential = this.deps.consoleCred;
    if (!credential) {
      const failure = new CredentialError(
        "missing-console-token",
        "No console access token found.",
        this.deps.consoleRecoveryHint,
      );
      if (!this.deps.resolveConsoleOpenApiCredential) throw failure;
      return this.renew(failure);
    }
    const binding = rejectedConsoleBinding(credential);
    const storedRejections = file._rejected_console_tokens;
    const rejectedDuringThisRun = this.rejected.has(binding);
    const unusable =
      rejectedDuringThisRun ||
      storedRejections?.includes(binding) ||
      (credential.expiresAt !== undefined && credential.expiresAt <= Date.now() + 30_000);
    if (!unusable) return credential;

    const failure = new CredentialError(
      "expired-console-session",
      "The Console token has expired or was rejected. / 控制台 Token 已过期或被拒绝。",
      this.deps.consoleRecoveryHint,
    );
    // Recovery is allowed only when a later command starts credential preparation.
    if (rejectedDuringThisRun || credential.source !== "config") throw failure;
    return this.renew(failure, credential);
  }

  private async markRejected(credential: ConsoleCredential): Promise<void> {
    const binding = rejectedConsoleBinding(credential);
    this.rejected.add(binding);
    if (credential.source !== "config" || this.deps.settings.dryRun) return;
    await mutateConfigFile(
      (file) => {
        const matches =
          credential.method === "aliyun-oauth"
            ? file.aliyun_oauth?.console_enabled &&
              file.aliyun_oauth.session_ref === credential.sessionRef &&
              oauthConfigurationFingerprint(file.aliyun_oauth) ===
                credential.configurationFingerprint
            : file.access_token?.trim() === credential.token;
        if (!matches || file._rejected_console_tokens?.includes(binding)) return undefined;
        return {
          ...file,
          _rejected_console_tokens: [...(file._rejected_console_tokens ?? []), binding].slice(-16),
        };
      },
      this.deps.settings.configName,
      { path: this.configurationPath },
    ).catch(() => undefined);
  }

  private async renew(
    failure: CredentialError,
    previous?: ConsoleCredential,
  ): Promise<ConsoleCredential> {
    let refresh = this.consoleRefresh;
    if (!refresh || refresh.previous !== previous) {
      refresh = { previous, promise: this.exchangeConsoleToken(previous) };
      this.consoleRefresh = refresh;
      const pending = refresh;
      pending.promise = pending.promise
        .then(async (exchange) => {
          if (!exchange) return null;
          const { credential } = exchange;
          const binding = rejectedConsoleBinding(credential);
          if (
            this.rejected.has(binding) ||
            readConfigFile(
              this.deps.settings.configName,
              this.configurationPath,
            )._rejected_console_tokens?.includes(binding)
          )
            throw new CredentialError(
              "expired-console-session",
              "The Console exchange returned a token that Zelda already rejected. / 控制台兑换返回了已被 Zelda 拒绝的 Token。",
              this.deps.consoleRecoveryHint,
            );
          if (credential.method === "aliyun-oauth") {
            this.deps.openApiProvider?.resolveConsoleTarget(credential);
          }
          if (exchange.persist && !this.deps.settings.dryRun) {
            const configName = this.deps.settings.configName;
            if (credential.method === "aliyun-oauth") {
              await this.deps.openApiProvider?.saveConsoleCredential(credential);
              const migrated = previous?.method !== "aliyun-oauth" ? previous?.token : undefined;
              if (migrated)
                await persistOAuthConsoleAccount(
                  credential,
                  undefined,
                  exchange.file,
                  configName,
                  this.configurationPath,
                  migrated,
                );
            } else {
              const saved = await persistConsoleAccessToken(
                credential.token,
                configName,
                this.configurationPath,
                { token: exchange.file.access_token },
                exchange.signer && {
                  file: exchange.file,
                  signer: exchange.signer,
                  scope: credential,
                  allowStaticConsole: exchange.allowStaticConsole,
                },
              );
              if (!saved)
                throw new CredentialError(
                  "changed-openapi-identity",
                  "The Profile changed during Console renewal. / 续期期间 Profile 已变更。",
                );
            }
            if (this.deps.consoleAccountSources)
              this.deps.consoleAccountSources = {
                ...this.deps.consoleAccountSources,
                file: readConfigFile(configName, this.configurationPath),
              };
          }
          this.deps.consoleCred = credential;
          this.boundSigner = { credential, signerBinding: exchange.signerBinding };
          if (!this.deps.settings.dryRun)
            reportAuthExchange(this.deps.onAuthExchange, {
              kind: "console-token",
              profile: this.deps.settings.configName ?? "default",
              persisted: exchange.persist,
            });
          return exchange;
        })
        .finally(() => {
          if (this.consoleRefresh === pending) this.consoleRefresh = undefined;
        });
    }
    const exchange = await refresh.promise.catch((error: unknown) => {
      if (error instanceof CredentialError && error.reason === "missing-openapi-pair")
        throw failure;
      throw error;
    });
    if (!exchange) throw failure;
    return exchange.credential;
  }

  private async exchangeConsoleToken(
    previous?: ConsoleCredential,
  ): Promise<ConsoleTokenExchange | null> {
    if (previous?.method === "aliyun-oauth")
      this.deps.openApiProvider?.resolveConsoleTarget(previous);
    const file = readConfigFile(this.deps.settings.configName, this.configurationPath);
    const configToken = file.access_token?.trim();
    const savedSigner = configToken === previous?.token ? file._console_token_signer : undefined;
    const retainedSigner =
      this.boundSigner?.credential === previous ? this.boundSigner?.signerBinding : undefined;
    const expectedSigner = retainedSigner ?? savedSigner;
    const selectedProfile = typeof this.deps.openApiProvider?.getStaticConsoleSigner === "function";
    const provider = this.deps.openApiProvider;
    const accountChanged = () =>
      new CredentialError(
        "changed-openapi-identity",
        "The Profile credentials changed during Console renewal. / 续期期间 Profile 凭据已变更。",
      );
    const staticSigner = (requireNoOAuthToken = false) => {
      try {
        const signer = provider?.getStaticConsoleSigner?.({ requireNoOAuthToken });
        return signer?.source === "config" && !signer.securityToken ? signer : undefined;
      } catch {
        return undefined;
      }
    };
    let credential: OpenApiCredential | undefined;
    if (selectedProfile && previous && expectedSigner && previous.method !== "aliyun-oauth") {
      const candidate = staticSigner();
      if (candidate && consoleTokenSignerBinding(previous.token, candidate) === expectedSigner)
        credential = candidate;
    }
    if (!credential) {
      try {
        credential = this.deps.resolveConsoleOpenApiCredential
          ? await this.deps.resolveConsoleOpenApiCredential()
          : file.access_key_id && file.access_key_secret
            ? {
                source: "config",
                accessKeyId: file.access_key_id,
                accessKeySecret: file.access_key_secret,
                securityToken: file.security_token,
              }
            : undefined;
      } catch (error) {
        if (
          !selectedProfile ||
          previous?.method === "aliyun-oauth" ||
          expectedSigner ||
          !oauthUnavailable(error)
        )
          throw error;
        credential = staticSigner(true);
        if (!credential) throw error;
      }
    }
    if (!credential) return null;
    if (previous?.method === "aliyun-oauth") assertSameConsoleIdentity(previous, credential);
    if (previous && credential.method === "aliyun-oauth" && previous.source !== "config")
      throw accountChanged();
    const unresolvedTarget =
      previous && (previous.method === "aliyun-oauth" || credential.method !== "aliyun-oauth")
        ? {
            region: previous.region,
            site: previous.site,
            ...(previous.switchAgent !== undefined ? { switchAgent: previous.switchAgent } : {}),
            ...(previous.gateway !== undefined ? { gateway: previous.gateway } : {}),
            ...(previous.method === "aliyun-oauth"
              ? {
                  method: previous.method,
                  sessionRef: previous.sessionRef,
                  configurationFingerprint: previous.configurationFingerprint,
                }
              : {}),
          }
        : resolveCLIAccessTokenTarget(this.deps.settings, this.deps.baseUrl);
    const target =
      provider?.resolveConsoleTarget(unresolvedTarget, "console", credential) ?? unresolvedTarget;
    const sameScope = sameConsoleScope(telemetryConsoleScope(file), target);
    const signer =
      credential.source === "config" &&
      credential.method !== "aliyun-oauth" &&
      !credential.securityToken &&
      sameScope
        ? credential
        : undefined;
    const persist = credential.method === "aliyun-oauth" || Boolean(signer);
    const migrate =
      previous?.method !== "aliyun-oauth" && previous?.source === "config" && !expectedSigner;
    if (
      previous?.method !== "aliyun-oauth" &&
      previous &&
      expectedSigner &&
      consoleTokenSignerBinding(previous.token, credential) !== expectedSigner
    )
      throw accountChanged();
    if (
      previous &&
      migrate &&
      (!selectedProfile ||
        !persist ||
        configToken !== previous.token ||
        !sameScope ||
        !sameConsoleScope(previous, target) ||
        this.deps.settings.dryRun)
    )
      throw accountChanged();
    const allowStaticConsole = Boolean(
      signer && selectedProfile && file.aliyun_oauth?.console_enabled,
    );
    // Verify the selected Profile both before issuance and before using the new token.
    const assertCurrentProfile = () => {
      if (!migrate && !signer && credential.method !== "aliyun-oauth") return;
      const current = readConfigFile(this.deps.settings.configName, this.configurationPath);
      const oauth = current.aliyun_oauth;
      const originalOAuth = file.aliyun_oauth;
      if (
        configToken !== current.access_token?.trim() ||
        file._console_token_signer !== current._console_token_signer ||
        !sameConsoleScope(telemetryConsoleScope(current), target) ||
        originalOAuth?.console_enabled !== oauth?.console_enabled ||
        originalOAuth?.session_ref !== oauth?.session_ref ||
        (oauth &&
          originalOAuth &&
          oauthConfigurationFingerprint(oauth) !== oauthConfigurationFingerprint(originalOAuth)) ||
        (signer &&
          (!openApiAccountBinding(file, signer) || !openApiAccountBinding(current, signer)))
      )
        throw accountChanged();
    };
    assertCurrentProfile();

    const { cliAccessToken: token } = await retryAuthExchange(
      {
        path: this.configurationPath,
        configName: this.deps.settings.configName,
        kind: "console-token",
        scope: [
          target.region,
          target.site,
          target.switchAgent,
          target.gateway,
          credential.sessionRef ?? consoleTokenSignerBinding("console-issuance", credential),
        ],
        timeout: this.deps.settings.timeout,
        dryRun: this.deps.settings.dryRun,
      },
      () =>
        generateCLIAccessToken({
          identity: this.deps.identity,
          settings: {
            ...this.deps.settings,
            configPath: this.configurationPath,
            consoleRegion: target.region,
            consoleSite: target.site,
            consoleSwitchAgent: target.switchAgent,
          },
          debug: this.deps.debug,
          baseUrl: this.deps.baseUrl,
          accessKeyId: credential.accessKeyId,
          accessKeySecret: credential.accessKeySecret,
          securityToken: credential.securityToken,
          modelStudioHost: this.deps.openApiProvider?.resolveHost(
            `modelstudio.${target.region}.aliyuncs.com`,
            credential,
            "console",
          ),
        }),
    );
    assertCurrentProfile();
    return {
      credential: {
        ...target,
        token,
        source: credential?.source ?? previous?.source ?? "config",
        ...(credential?.method === "aliyun-oauth"
          ? {
              method: "aliyun-oauth" as const,
              sessionRef: credential.sessionRef,
              configurationFingerprint: credential.configurationFingerprint,
            }
          : {}),
      },
      persist,
      file,
      signer,
      signerBinding: consoleTokenSignerBinding(token, credential),
      allowStaticConsole,
    };
  }
}
