import type { ConfigFile, Identity, Settings } from "../config/schema.ts";
import type { ConsoleCredential, OpenApiCredential } from "../auth/types.ts";
import type { OpenApiCredentialProvider } from "../auth/aliyun-types.ts";
import type { HttpDeps } from "./http.ts";
import type { RequestSignals } from "./request-signals.ts";
import { BailianError } from "../errors/base.ts";
import { CredentialError } from "../errors/credential.ts";
import { ExitCode } from "../errors/codes.ts";
import { resolveTelemetryAccountUid } from "../telemetry/account.ts";
import { readConfigFile, type ResolutionSources } from "../config/loader.ts";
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
  identifyConsoleAccount,
  verifyLegacyConsoleCaller,
  persistConsoleAccessToken,
  persistOAuthConsoleAccount,
  generateCLIAccessToken,
  resolveCLIAccessTokenTarget,
} from "../auth/refresh-token.ts";

export type ConsoleMigrationConfirmation = (method: "oauth" | "aksk") => Promise<boolean>;

interface ConsoleSessionOptions {
  identity: Identity;
  settings: Settings;
  baseUrl: string;
  debug?: HttpDeps["debug"];
  consoleCred?: ConsoleCredential;
  resolveConsoleOpenApiCredential?: () => OpenApiCredential | Promise<OpenApiCredential>;
  openApiProvider?: OpenApiCredentialProvider;
  consoleRecoveryHint?: string;
  confirmConsoleMigration?: ConsoleMigrationConfirmation;
  requestSignals?: RequestSignals;
  consoleAccountSources?: ResolutionSources;
}

interface ConsoleTokenExchange {
  credential: ConsoleCredential;
  persist: boolean;
  uid?: string;
  file: ConfigFile;
  signer?: OpenApiCredential;
  signerBinding: string;
  allowStaticConsole: boolean;
}

interface ConsoleTokenRefresh {
  previous?: ConsoleCredential;
  promise: Promise<ConsoleTokenExchange | null>;
  users: number;
  commit?: Promise<void>;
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
  private verifiedAccount?: { credential: ConsoleCredential; uid?: string; signerBinding: string };
  private consoleRefresh?: ConsoleTokenRefresh;
  private legacyMigration?: { previous: ConsoleCredential; credential: ConsoleCredential };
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
    if (
      session.deps.consoleCred &&
      this.verifiedAccount &&
      this.verifiedAccount.credential === this.deps.consoleCred
    )
      session.verifiedAccount = {
        ...this.verifiedAccount,
        credential: session.deps.consoleCred,
        uid: undefined,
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
    return this.dispatch<T>(async (credential) => {
      const verified = this.verifiedAccount;
      const sources = this.deps.consoleAccountSources;
      const uid =
        verified?.credential === credential
          ? verified.uid
          : settings.telemetry && !settings.dryRun && sources
            ? await resolveTelemetryAccountUid(sources, {
                identity: this.deps.identity,
                site: credential.site,
                allowBackfill: true,
                credential,
              }).catch(() => undefined)
            : undefined;
      await beforeSend?.();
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
    });
  }

  /** Shared credential lifecycle: lazy issuance and expired-session refresh. */
  private async dispatch<T>(invoke: (credential: ConsoleCredential) => Promise<T>): Promise<T> {
    const { openApiProvider, confirmConsoleMigration } = this.deps;
    const previous = this.deps.consoleCred;
    const profileRenewal = openApiProvider?.getStaticConsoleSigner && confirmConsoleMigration;
    const legacyMayCoexistWithOAuth =
      profileRenewal && this.deps.consoleAccountSources?.file.aliyun_oauth?.console_enabled;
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
      const failure = new BailianError("This command needs a console access token.", ExitCode.AUTH);
      if (!this.deps.resolveConsoleOpenApiCredential) throw failure;
      return this.refreshConsole<T>(invoke, failure);
    }
    if (
      profileRenewal &&
      credential.expiresAt !== undefined &&
      credential.expiresAt <= Date.now() + 30_000
    ) {
      const recovery = new CredentialError(
        "expired-console-session",
        "The Console token has expired. / 控制台 Token 已过期。",
        this.deps.consoleRecoveryHint,
      );
      return this.refreshConsole<T>(invoke, recovery, credential);
    }
    try {
      return await invoke(credential);
    } catch (error) {
      if (!(error instanceof CredentialError) || error.reason !== "expired-console-session")
        throw error;
      return this.refreshConsole<T>(invoke, error, credential);
    }
  }

  /** Share issuance only; every caller retries and validates its own business request. */
  private async refreshConsole<T>(
    invoke: (credential: ConsoleCredential) => Promise<T>,
    failure: BailianError,
    previous?: ConsoleCredential,
  ): Promise<T> {
    const retry = (credential: ConsoleCredential) => {
      if (
        !this.legacyMigration ||
        this.legacyMigration.previous !== previous ||
        this.legacyMigration.credential !== credential
      )
        assertSameConsoleIdentity(previous, credential);
      if (credential.method === "aliyun-oauth")
        this.deps.openApiProvider?.resolveConsoleTarget(credential);
      return invoke(credential);
    };
    if (this.deps.consoleCred && this.deps.consoleCred !== previous)
      return retry(this.deps.consoleCred);

    let refresh = this.consoleRefresh;
    if (!refresh || refresh.previous !== previous) {
      refresh = { previous, promise: this.exchangeConsoleToken(previous), users: 0 };
      this.consoleRefresh = refresh;
    }
    refresh.users++;
    try {
      const exchange = await refresh.promise.catch((error: unknown) => {
        if (error instanceof CredentialError && error.reason === "missing-openapi-pair")
          throw failure;
        throw error;
      });
      if (!exchange) throw failure;
      if (
        previous &&
        previous.method !== "aliyun-oauth" &&
        exchange.credential.method === "aliyun-oauth"
      )
        this.legacyMigration = { previous, credential: exchange.credential };
      this.verifiedAccount = {
        credential: exchange.credential,
        uid: exchange.uid,
        signerBinding: exchange.signerBinding,
      };
      const result = await retry(exchange.credential);
      refresh.commit ??= (async () => {
        if (this.deps.consoleCred !== previous) return;
        if (exchange.persist) {
          if (exchange.credential.method === "aliyun-oauth") {
            await this.deps.openApiProvider?.saveConsoleCredential(exchange.credential);
            const migrated = previous?.method !== "aliyun-oauth" ? previous?.token : undefined;
            if (exchange.uid || migrated)
              await persistOAuthConsoleAccount(
                exchange.credential,
                exchange.uid,
                exchange.file,
                this.deps.settings.configName,
                this.configurationPath,
                migrated,
              ).catch(() => undefined);
          } else
            await persistConsoleAccessToken(
              exchange.credential.token,
              this.deps.settings.configName,
              this.configurationPath,
              { token: exchange.file.access_token },
              exchange.signer && {
                file: exchange.file,
                signer: exchange.signer,
                scope: exchange.credential,
                uid: exchange.uid,
                allowStaticConsole: exchange.allowStaticConsole,
              },
            );
        }
        this.deps.consoleCred = exchange.credential;
      })();
      await refresh.commit;
      return result;
    } finally {
      refresh.users--;
      if (refresh.users === 0 && this.consoleRefresh === refresh) this.consoleRefresh = undefined;
    }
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
      this.verifiedAccount?.credential === previous
        ? this.verifiedAccount?.signerBinding
        : undefined;
    const expectedSigner = retainedSigner ?? savedSigner;
    const selectedProfile = this.deps.confirmConsoleMigration;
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
    if (previous && migrate) {
      const unverified = () =>
        new CredentialError(
          "unverified-console-renewal",
          "The expired Console login could not be renewed under a verified or confirmed identity. / 过期的控制台登录需要验证原调用身份，或确认后重新兑换。",
          this.deps.consoleRecoveryHint,
        );
      // An interactive migration can only select a reusable credential from the same Profile.
      if (!persist || configToken !== previous.token || !sameScope || this.deps.settings.dryRun)
        throw unverified();
      const sameCaller =
        sameConsoleScope(previous, target) &&
        (await verifyLegacyConsoleCaller(previous, credential, this.deps));
      if (
        !sameCaller &&
        !(await selectedProfile?.(credential.method === "aliyun-oauth" ? "oauth" : "aksk"))
      )
        throw unverified();
    }
    const allowStaticConsole = Boolean(
      signer && selectedProfile && file.aliyun_oauth?.console_enabled,
    );
    // A prompt or a fallback may outlive the selected Profile. Validate it before
    // issuing the token and again before any replay.
    const assertCurrentProfile = () => {
      if (!migrate && !allowStaticConsole) return;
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
        (signer && !openApiAccountBinding(current, signer))
      )
        throw accountChanged();
    };
    assertCurrentProfile();

    const { cliAccessToken: token } = await generateCLIAccessToken({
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
    });
    const mayAttribute =
      persist &&
      this.deps.consoleAccountSources &&
      this.deps.settings.telemetry &&
      !this.deps.settings.dryRun &&
      sameScope;
    const uid = mayAttribute
      ? await identifyConsoleAccount({ ...target, token }, this.deps.settings)
      : undefined;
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
      uid: mayAttribute ? uid : undefined,
      file,
      signer,
      signerBinding: consoleTokenSignerBinding(token, credential),
      allowStaticConsole,
    };
  }
}
