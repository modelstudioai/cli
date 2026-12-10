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
  sameConsoleScope,
  telemetryConsoleScope,
} from "../config/telemetry-account.ts";
import { getConfigPath } from "../config/paths.ts";
import { requirePreConsoleGateway } from "../config/control-plane.ts";
import { callConsoleGateway } from "../console/gateway.ts";
import {
  identifyConsoleAccount,
  persistConsoleAccessToken,
  persistOAuthConsoleAccount,
  generateCLIAccessToken,
  resolveCLIAccessTokenTarget,
} from "../auth/refresh-token.ts";

interface ConsoleSessionOptions {
  identity: Identity;
  settings: Settings;
  baseUrl: string;
  debug?: HttpDeps["debug"];
  consoleCred?: ConsoleCredential;
  resolveConsoleOpenApiCredential?: () => OpenApiCredential | Promise<OpenApiCredential>;
  openApiProvider?: OpenApiCredentialProvider;
  consoleRecoveryHint?: string;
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

/** Internal Console credential lifecycle; each instance owns its cache and in-flight exchange. */
export class ConsoleSession {
  private verifiedAccount?: { credential: ConsoleCredential; uid?: string; signerBinding: string };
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
    if (
      this.deps.openApiProvider &&
      (!this.deps.consoleCred || this.deps.consoleCred.method === "aliyun-oauth")
    ) {
      const target =
        this.deps.consoleCred ?? resolveCLIAccessTokenTarget(this.deps.settings, this.deps.baseUrl);
      const cached = await this.deps.openApiProvider.getConsoleCredential(target);
      if (
        !cached ||
        cached.token !== this.deps.consoleCred?.token ||
        cached.gateway !== this.deps.consoleCred?.gateway ||
        cached.sessionRef !== this.deps.consoleCred?.sessionRef ||
        cached.configurationFingerprint !== this.deps.consoleCred?.configurationFingerprint
      )
        this.deps.consoleCred = cached;
    }
    const credential = this.deps.consoleCred;
    if (!credential) {
      const failure = new BailianError("This command needs a console access token.", ExitCode.AUTH);
      if (!this.deps.resolveConsoleOpenApiCredential) throw failure;
      return this.refreshConsole<T>(invoke, failure);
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
            if (exchange.uid)
              await persistOAuthConsoleAccount(
                exchange.credential,
                exchange.uid,
                exchange.file,
                this.deps.settings.configName,
                this.configurationPath,
              ).catch(() => undefined);
          } else
            await persistConsoleAccessToken(
              exchange.credential.token,
              this.deps.settings.configName,
              this.configurationPath,
              { token: previous?.token },
              exchange.signer && {
                file: exchange.file,
                signer: exchange.signer,
                scope: exchange.credential,
                uid: exchange.uid,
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
    const credential = this.deps.resolveConsoleOpenApiCredential
      ? await this.deps.resolveConsoleOpenApiCredential()
      : file.access_key_id && file.access_key_secret
        ? {
            source: "config" as const,
            accessKeyId: file.access_key_id,
            accessKeySecret: file.access_key_secret,
            securityToken: file.security_token,
          }
        : undefined;
    if (!credential) return null;
    assertSameConsoleIdentity(previous, credential);
    const unresolvedTarget = previous
      ? {
          region: previous.region,
          site: previous.site,
          ...(previous.switchAgent !== undefined ? { switchAgent: previous.switchAgent } : {}),
          ...(previous.gateway !== undefined ? { gateway: previous.gateway } : {}),
        }
      : resolveCLIAccessTokenTarget(this.deps.settings, this.deps.baseUrl);
    const target =
      this.deps.openApiProvider?.resolveConsoleTarget(unresolvedTarget) ?? unresolvedTarget;
    const defaultScope = telemetryConsoleScope(file);
    const sameScope = sameConsoleScope(defaultScope, target);
    const signer =
      credential.source === "config" &&
      credential.method !== "aliyun-oauth" &&
      !credential.securityToken &&
      sameScope
        ? credential
        : undefined;
    const persist = credential.method === "aliyun-oauth" || Boolean(signer);
    const previousSigner = previous
      ? consoleTokenSignerBinding(previous.token, credential)
      : undefined;
    const retainedSigner =
      this.verifiedAccount?.credential === previous
        ? this.verifiedAccount?.signerBinding
        : undefined;
    const verifyReplacement =
      previous?.method !== "aliyun-oauth" &&
      previous &&
      previous.source === "config" &&
      file._console_token_signer !== previousSigner &&
      retainedSigner !== previousSigner;
    const previousUid =
      sameScope && file.access_token === previous?.token ? file._telemetry_account?.uid : undefined;
    const accountChanged = () =>
      new CredentialError(
        "changed-openapi-identity",
        "The expired Console login cannot be refreshed with a verified matching signer. / 无法用已验证的同一身份刷新过期的控制台登录。",
        this.deps.consoleRecoveryHint,
      );
    if (verifyReplacement && !previousUid) throw accountChanged();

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
    const uid =
      verifyReplacement || mayAttribute
        ? await identifyConsoleAccount({ ...target, token }, this.deps.settings)
        : undefined;
    if (verifyReplacement && uid !== previousUid) throw accountChanged();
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
    };
  }
}
