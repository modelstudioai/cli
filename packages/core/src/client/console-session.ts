import { savedConsoleScope } from "../auth/console-token.ts";
import type { ConfigFile, Identity, Settings } from "../config/schema.ts";
import type { ConsoleCredential, OpenApiCredential } from "../auth/types.ts";
import type { OpenApiCredentialProvider } from "../auth/aliyun-types.ts";
import type { RequestSignals } from "./request-signals.ts";
import { BailianError } from "../errors/base.ts";
import { CredentialError } from "../errors/credential.ts";
import { resolveTelemetryAccountUid } from "../telemetry/account.ts";
import { mutateConfigFile, readConfigFile, type ResolutionSources } from "../config/loader.ts";
import {
  consoleTokenSignerBinding,
  openApiAccountBinding,
  sameConsoleScope,
} from "../config/telemetry-account.ts";
import { getConfigPath } from "../config/paths.ts";
import { requirePreConsoleGateway } from "../config/control-plane.ts";
import { callConsoleGateway, type ConsoleRequestOptions } from "../console/gateway.ts";
import { oauthConfigurationFingerprint, sameConsoleProfile } from "../auth/openapi-provider.ts";
import {
  persistConsoleAccessToken,
  persistOAuthConsoleAccount,
  generateCLIAccessToken,
  resolveCLIAccessTokenTarget,
} from "../auth/refresh-token.ts";

import {
  commandCredential,
  consoleExchangeAgent,
  rejectedConsoleBinding,
  reportAuthExchange,
  withAuthExchangeLock,
  type AuthExchangeReporter,
} from "../auth/exchange.ts";

interface ConsoleSessionOptions extends ConsoleRequestOptions {
  identity: Identity;
  settings: Settings;
  consoleCred?: ConsoleCredential;
  resolveConsoleOpenApiCredential?: () => OpenApiCredential | Promise<OpenApiCredential>;
  openApiProvider?: OpenApiCredentialProvider;
  consoleRecoveryHint?: string;
  onAuthExchange?: AuthExchangeReporter;
  consoleRetryHint?: () => string;
  requestSignals?: RequestSignals;
  consoleAccountSources?: ResolutionSources;
  /** Doctor-style probes: never call GenerateCLIAccessToken or persist. */
  consoleReadOnly?: boolean;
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
  private rejected = new Set<string>();
  // An OpenAPI exchange can issue a command-only token alongside a separate Console login.
  private temporaryOAuth?: ConsoleCredential;
  private readonly pendingAccountUids = new WeakMap<
    ConsoleCredential,
    Promise<string | undefined>
  >();
  private readonly scopes = new Map<number, ConsoleSession>();
  private readonly configurationPath: string;

  constructor(private readonly deps: ConsoleSessionOptions) {
    this.configurationPath =
      deps.settings.configPath ?? getConfigPath(deps.settings.preControlPlane);
  }

  /** 创建仅本次调用链使用的 Console 身份；不修改原 Client、Settings 或持久化配置。 */
  withSwitchAgent(switchAgent: number): ConsoleSession {
    const existing = this.scopes.get(switchAgent);
    if (existing) return existing;
    const current = this.deps.consoleCred;
    const session = new ConsoleSession({
      ...this.deps,
      settings: {
        ...this.deps.settings,
        configPath: this.configurationPath,
        consoleSwitchAgent: switchAgent,
      },
      consoleCred: current ? { ...current, switchAgent } : undefined,
    });
    session.rejected = this.rejected;
    this.scopes.set(switchAgent, session);
    return session;
  }

  async request<T>(
    api: string,
    data: Record<string, unknown>,
    options?: (() => Promise<void>) | { readOnly: true },
  ): Promise<T> {
    const { settings, consoleCred } = this.deps;
    const pre = settings.preControlPlane;
    if (pre && (consoleCred || this.deps.resolveConsoleOpenApiCredential)) {
      requirePreConsoleGateway(pre, {
        region: consoleCred?.region ?? settings.consoleRegion,
        site: consoleCred?.site ?? settings.consoleSite,
      });
    }
    let attempted: ConsoleCredential | undefined;
    try {
      attempted = await this.prepare();
      const beforeSend = typeof options === "function" ? options : undefined;
      return await this.send<T>(attempted, api, data, beforeSend);
    } catch (error) {
      const rejected = attempted ?? this.deps.consoleCred;
      if (
        typeof options !== "function" &&
        options?.readOnly &&
        error instanceof CredentialError &&
        error.reason === "expired-console-session" &&
        !settings.dryRun &&
        this.deps.openApiProvider &&
        rejected?.source === "config" &&
        rejected.method === "aliyun-oauth" &&
        this.rejected.has(rejectedConsoleBinding(rejected))
      ) {
        const renewed = await this.exchangeConsoleToken(rejected, true);
        if (renewed) return this.send<T>(renewed, api, data);
      }
      throw error;
    }
  }

  private async send<T>(
    credential: ConsoleCredential,
    api: string,
    data: Record<string, unknown>,
    beforeSend?: () => Promise<void>,
  ): Promise<T> {
    const { settings } = this.deps;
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
          cli: this.deps.cli,
          debug: this.deps.debug,
          recoveryHint: this.deps.consoleRecoveryHint,
          preControlPlane: settings.preControlPlane,
        },
      );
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
    if (previous && previous.method !== "aliyun-oauth" && this.isUsable(previous, file))
      return previous;
    if (this.deps.consoleReadOnly) {
      if (previous && this.isUsable(previous, file)) return previous;
      throw new CredentialError(
        previous ? "expired-console-session" : "missing-console-token",
        previous
          ? "The Console token has expired or was rejected. / 控制台 Token 已过期或被拒绝。"
          : "No console access token found.",
        this.deps.consoleRecoveryHint,
      );
    }
    if (
      openApiProvider &&
      (!previous ||
        previous.method === "aliyun-oauth" ||
        (profileRenewal && file.aliyun_oauth?.console_enabled))
    ) {
      const target =
        previous?.method === "aliyun-oauth"
          ? previous
          : resolveCLIAccessTokenTarget(this.deps.settings);
      const cached = await openApiProvider
        .getConsoleCredential(target, profileRenewal ? { includeExpired: true } : undefined)
        .catch((error: unknown) => {
          if (profileRenewal && oauthUnavailable(error)) return undefined;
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
        if (!profileRenewal && previous !== this.temporaryOAuth) this.deps.consoleCred = undefined;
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
    if (this.isUsable(credential, file)) return credential;

    const failure = new CredentialError(
      "expired-console-session",
      "The Console token has expired or was rejected. / 控制台 Token 已过期或被拒绝。",
      this.deps.consoleRecoveryHint,
    );
    // Requests with a rejected token need a new credential before any further send.
    if (this.rejected.has(rejectedConsoleBinding(credential)) || credential.source !== "config")
      throw failure;
    return this.renew(failure);
  }

  private isUsable(credential: ConsoleCredential, file: ConfigFile): boolean {
    const binding = rejectedConsoleBinding(credential);
    return (
      !this.rejected.has(binding) &&
      !file._rejected_console_tokens?.includes(binding) &&
      (credential.expiresAt === undefined || credential.expiresAt > Date.now() + 30_000)
    );
  }

  private async markRejected(credential: ConsoleCredential): Promise<void> {
    const binding = rejectedConsoleBinding(credential);
    this.rejected.add(binding);
    if (credential.source !== "config" || this.deps.settings.dryRun || this.deps.consoleReadOnly)
      return;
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

  // Remember exchange failures only. A token saved by another invocation can
  // still become usable, and an individual business error never poisons auth.
  private readonly exchange = commandCredential(() =>
    this.exchangeConsoleToken(this.deps.consoleCred),
  );

  private async renew(failure: CredentialError): Promise<ConsoleCredential> {
    const exchange = await this.exchange().catch((error: unknown) => {
      if (error instanceof CredentialError && error.reason === "missing-openapi-pair")
        throw failure;
      throw error;
    });
    if (!exchange) throw failure;
    return exchange;
  }

  /** First acquisition and renewal use the same current credentials. */
  private async resolveSigner(
    file: ConfigFile,
    requireSameOAuth: boolean,
  ): Promise<OpenApiCredential | undefined> {
    if (!this.deps.resolveConsoleOpenApiCredential)
      return file.access_key_id && file.access_key_secret
        ? {
            source: "config",
            accessKeyId: file.access_key_id,
            accessKeySecret: file.access_key_secret,
            securityToken: file.security_token,
          }
        : undefined;
    try {
      return await this.deps.resolveConsoleOpenApiCredential();
    } catch (error) {
      if (requireSameOAuth || !oauthUnavailable(error)) throw error;
      const fallback = this.deps.openApiProvider?.getStaticConsoleSigner?.();
      if (!fallback) throw error;
      return fallback;
    }
  }

  private async exchangeConsoleToken(
    previous?: ConsoleCredential,
    requireSameOAuth = false,
  ): Promise<ConsoleCredential | null> {
    // Read-only doctor clients must not fall through to config AK/SK minting.
    if (this.deps.consoleReadOnly) return null;
    if (previous?.method === "aliyun-oauth")
      this.deps.openApiProvider?.resolveConsoleTarget(previous);
    // Pin the Profile selected by authStage even when a sibling has already renewed on disk.
    const { configName, dryRun } = this.deps.settings;
    const readProfile = () => readConfigFile(configName, this.configurationPath);
    const file = this.deps.consoleAccountSources?.file ?? readProfile();
    const provider = this.deps.openApiProvider;
    const accountChanged = () =>
      new CredentialError(
        "changed-openapi-identity",
        "The Profile credentials changed during Console renewal. / 续期期间 Profile 凭据已变更。",
      );
    const credential = await this.resolveSigner(file, requireSameOAuth);
    if (!credential) return null;
    if (requireSameOAuth) assertSameConsoleIdentity(previous, credential);
    // OAuth gateway and session metadata must never follow a fallback to static AK/SK.
    const unresolvedTarget =
      previous && previous.method === credential.method
        ? {
            region: previous.region,
            site: previous.site,
            switchAgent: previous.switchAgent,
            gateway: previous.gateway,
          }
        : resolveCLIAccessTokenTarget(this.deps.settings);
    const target =
      provider?.resolveConsoleTarget(unresolvedTarget, "console", credential) ?? unresolvedTarget;
    const sameScope = sameConsoleScope(savedConsoleScope(file), target);
    // An OpenAPI-bound call may use a different account than the default Console login.
    // OAuth keeps its own secure session cache even when that login must stay untouched.
    const canUpdateDefault =
      sameScope &&
      !(
        provider?.preserveConsoleLogin &&
        (file.access_token?.trim() || file.aliyun_oauth?.console_enabled)
      );
    const signer =
      credential.source === "config" &&
      credential.method !== "aliyun-oauth" &&
      !credential.securityToken &&
      canUpdateDefault
        ? credential
        : undefined;
    const persist =
      credential.method === "aliyun-oauth"
        ? Boolean(file.aliyun_oauth?.console_enabled || canUpdateDefault)
        : Boolean(signer);
    // A delegated static exchange neither adopts nor writes the default token. Its
    // signer may renew the default token independently while this call runs.
    const allowDefaultRenewal =
      !sameScope && credential.method !== "aliyun-oauth" && !credential.securityToken;
    const assertCurrentProfile = (current: ConfigFile) => {
      if (credential.source !== "config") return;
      if (
        !sameConsoleProfile(file, current, allowDefaultRenewal) ||
        (credential.method !== "aliyun-oauth" && !openApiAccountBinding(file, credential))
      )
        throw accountChanged();
    };
    return withAuthExchangeLock(
      {
        path: this.configurationPath,
        configName: this.deps.settings.configName,
        kind: "console-token",
        scope: [
          target.region,
          target.site,
          consoleExchangeAgent(credential.method, target.switchAgent),
          target.gateway,
          credential.sessionRef ?? consoleTokenSignerBinding("console-issuance", credential),
        ],
        timeout: this.deps.settings.timeout,
        dryRun: this.deps.settings.dryRun,
      },
      async (retry) => {
        const current = readProfile();
        const currentToken = current.access_token?.trim();
        if (
          !dryRun &&
          signer &&
          currentToken &&
          currentToken !== file.access_token?.trim() &&
          sameConsoleProfile(file, current, true) &&
          openApiAccountBinding(file, signer)
        ) {
          const cached: ConsoleCredential = { ...target, token: currentToken, source: "config" };
          if (this.isUsable(cached, current)) return this.adopt(cached, current);
        }
        assertCurrentProfile(current);
        if (!dryRun && credential.method === "aliyun-oauth" && provider) {
          const cached = await provider.getConsoleCredential(target, { reload: true });
          if (cached) {
            assertSameConsoleIdentity(cached, credential);
            const refreshed = readProfile();
            assertCurrentProfile(refreshed);
            if (this.isUsable(cached, refreshed)) return this.adopt(cached, refreshed);
          }
        }
        const { cliAccessToken: token } = await retry(() =>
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
        const latest = readProfile();
        assertCurrentProfile(latest);
        const issued: ConsoleCredential = {
          ...target,
          token,
          source: credential.source,
          ...(credential.method === "aliyun-oauth"
            ? {
                method: credential.method,
                sessionRef: credential.sessionRef,
                configurationFingerprint: credential.configurationFingerprint,
              }
            : {}),
        };
        if (!this.isUsable(issued, latest))
          throw new CredentialError(
            "expired-console-session",
            "The Console exchange returned a token that Zelda already rejected. / 控制台兑换返回了已被 Zelda 拒绝的 Token。",
            this.deps.consoleRecoveryHint,
          );
        if (issued.method === "aliyun-oauth") provider?.resolveConsoleTarget(issued);
        if (persist && !dryRun) {
          if (issued.method === "aliyun-oauth") {
            await provider?.saveConsoleCredential(issued);
            if (canUpdateDefault && file.access_token)
              await persistOAuthConsoleAccount(
                issued,
                undefined,
                file,
                configName,
                this.configurationPath,
                file.access_token,
              );
          } else if (signer) {
            const saved = await persistConsoleAccessToken(
              token,
              configName,
              this.configurationPath,
              { token: file.access_token },
              { file, signer, scope: issued },
            );
            if (!saved) throw accountChanged();
          }
        }
        const committed = persist && !dryRun ? readProfile() : undefined;
        // A concurrent logout can finish after the secure-store write. Allow
        // migration of a legacy token, but never adopt a disabled OAuth session.
        if (committed && issued.method === "aliyun-oauth") {
          const expected = file.aliyun_oauth
            ? { ...file, aliyun_oauth: { ...file.aliyun_oauth, console_enabled: true } }
            : file;
          if (
            !committed.aliyun_oauth?.console_enabled ||
            !sameConsoleProfile(expected, committed, true)
          )
            throw accountChanged();
        }
        if (!dryRun)
          reportAuthExchange(this.deps.onAuthExchange, {
            kind: "console-token",
            via:
              credential.method === "aliyun-oauth"
                ? "OAuth"
                : credential.securityToken
                  ? "STS"
                  : "AK/SK",
            profile: configName ?? "default",
            persisted: persist,
          });
        if (!persist && issued.method === "aliyun-oauth") this.temporaryOAuth = issued;
        return this.adopt(issued, committed);
      },
    );
  }

  private adopt(credential: ConsoleCredential, file?: ConfigFile): ConsoleCredential {
    if (file && this.deps.consoleAccountSources)
      this.deps.consoleAccountSources = { ...this.deps.consoleAccountSources, file };
    this.deps.consoleCred = credential;
    return credential;
  }
}
