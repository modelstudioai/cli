import { savedConsoleScope } from "./console-token.ts";
import {
  commandCredential,
  reportAuthExchange,
  retryAuthExchange,
  type AuthExchangeReporter,
} from "./exchange.ts";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { readConfigFile, mutateConfigFile, type ResolutionSources } from "../config/loader.ts";
import type { ConfigFile } from "../config/schema.ts";
import { consoleTokenSignerBinding, sameConsoleScope } from "../config/telemetry-account.ts";
import { getConfigPath } from "../config/paths.ts";
import {
  requirePreConsoleGateway,
  resolvePreOpenApiHost,
  validatePreAliyunProfile,
} from "../config/control-plane.ts";
import { CredentialError } from "../errors/credential.ts";
import { UsageError, BailianError } from "../errors/base.ts";
import { withFileLock } from "../utils/file-lock.ts";
import { resolveOpenApi } from "./resolver.ts";
import { createOAuthSecretStore, type OAuthSecretStore } from "./secure-store.ts";
import {
  exchangeAliyunSts,
  oauthLockTimeout,
  refreshAliyunTokens,
  type AliyunOAuthDeps,
} from "./aliyun-oauth.ts";
import { profileSite } from "./aliyun-config.ts";
import type {
  AliyunOAuthProfile,
  AliyunOAuthSession,
  OpenApiCredentialProvider,
  SigningProbe,
} from "./aliyun-types.ts";
import type { ConsoleCredential, OpenApiCredential } from "./types.ts";

type Purpose = "openapi" | "console";
type ConsoleTarget = Omit<ConsoleCredential, "token" | "source">;

export function oauthConfigurationFingerprint(
  profile: Omit<AliyunOAuthProfile, "session_ref" | "console_enabled" | "openapi_enabled">,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        profile.client_id,
        profile.scope,
        profile.authorization_url,
        profile.oauth_base_url,
        profile.modelstudio_host,
        profile.bailiancontrol_host ?? null,
        profile.console_gateway,
        profile.console_region,
        profile.console_site ?? "domestic",
      ]),
    )
    .digest("hex");
}

/** Compare this invocation's snapshots, never the previous token's signing identity. */
export function sameConsoleProfile(
  start: ConfigFile,
  current: ConfigFile,
  allowRenewal = false,
): boolean {
  const before = start.aliyun_oauth;
  const after = current.aliyun_oauth;
  if (
    start.access_key_id !== current.access_key_id ||
    start.access_key_secret !== current.access_key_secret ||
    start.security_token !== current.security_token ||
    !sameConsoleScope(savedConsoleScope(start), savedConsoleScope(current)) ||
    before?.session_ref !== after?.session_ref ||
    (before &&
      after &&
      oauthConfigurationFingerprint(before) !== oauthConfigurationFingerprint(after))
  )
    return false;
  const token = current.access_token?.trim();
  if (start.access_token?.trim() === token && before?.console_enabled === after?.console_enabled)
    return true;
  if (!allowRenewal) return false;
  // OAuth migration retires the old local token without changing the OAuth login.
  if (before?.console_enabled && after?.console_enabled && !token) return true;
  // Only a token written by an overlapping automatic exchange may replace the
  // starting token. A manual login in another terminal must stop this command.
  return Boolean(
    before?.console_enabled === after?.console_enabled &&
    token &&
    current.access_key_id &&
    current.access_key_secret &&
    current._console_token_signer ===
      consoleTokenSignerBinding(token, {
        accessKeyId: current.access_key_id,
        accessKeySecret: current.access_key_secret,
      }),
  );
}

export function assertOAuthConfiguration(
  profile: AliyunOAuthProfile,
  session: AliyunOAuthSession,
): void {
  if (session.configurationFingerprint !== oauthConfigurationFingerprint(profile))
    throw new CredentialError(
      "missing-aliyun-session",
      "The OAuth endpoints or client configuration changed; sign in again. / OAuth 端点或客户端配置已变更，请重新登录。",
    );
}

function assertOAuthRouteBinding(
  profile: AliyunOAuthProfile | undefined,
  credential?: Pick<OpenApiCredential, "method" | "sessionRef" | "configurationFingerprint">,
): void {
  if (
    credential?.method === "aliyun-oauth" &&
    (!profile ||
      profile.session_ref !== credential.sessionRef ||
      credential.configurationFingerprint !== oauthConfigurationFingerprint(profile))
  )
    throw new CredentialError(
      "missing-aliyun-session",
      "The OAuth login changed or was removed. / OAuth 登录已变更或被移除。",
    );
}

export function oauthSessionLockPath(directory: string, reference: string): string {
  return join(directory, "oauth", `${reference}.lock`);
}

function selectedOAuth(
  sources: ResolutionSources,
  purpose: Purpose,
): AliyunOAuthProfile | undefined {
  if (
    sources.flags.accessKeyId !== undefined ||
    sources.flags.accessKeySecret !== undefined ||
    sources.env.BAILIAN_ACCESS_KEY_ID?.trim() ||
    sources.env.BAILIAN_ACCESS_KEY_SECRET?.trim()
  )
    return undefined;
  const profile = sources.file.aliyun_oauth;
  return profile?.[purpose === "console" ? "console_enabled" : "openapi_enabled"]
    ? profile
    : undefined;
}

function hasCompleteCredentialOverride(sources: ResolutionSources): boolean {
  if (sources.flags.accessKeyId !== undefined || sources.flags.accessKeySecret !== undefined)
    return Boolean(sources.flags.accessKeyId?.trim() && sources.flags.accessKeySecret?.trim());
  return Boolean(
    sources.env.BAILIAN_ACCESS_KEY_ID?.trim() && sources.env.BAILIAN_ACCESS_KEY_SECRET?.trim(),
  );
}

function staticCredential(sources: ResolutionSources): OpenApiCredential {
  return resolveOpenApi({ ...sources, file: { ...sources.file, aliyun_oauth: undefined } });
}

export function consoleCredentialKey(target: ConsoleTarget): string {
  // Keep the legacy default key. switchAgent only routes the subsequent Zelda request.
  return JSON.stringify([target.region, target.site, null, target.gateway ?? null]);
}

/** A legacy cache with conflicting per-agent tokens has no reliable issuance order. */
export function cachedOAuthConsoleToken(
  tokens: AliyunOAuthSession["consoleTokens"],
  target: ConsoleTarget,
) {
  if (!tokens) return undefined;
  const cached = tokens[consoleCredentialKey(target)];
  if (!cached || Object.values(tokens).some((entry) => entry.token !== cached.token))
    return undefined;
  return cached;
}

class InvalidOAuthSessionError extends CredentialError {
  constructor(message: string) {
    super("missing-aliyun-session", message);
  }
}

export function parseOAuthSession(raw: string | undefined): AliyunOAuthSession {
  if (!raw)
    throw new CredentialError(
      "missing-aliyun-session",
      "The Aliyun OAuth session is missing. / 阿里云 OAuth 会话缺失。",
    );
  let session: AliyunOAuthSession;
  try {
    session = JSON.parse(raw);
  } catch {
    throw new InvalidOAuthSessionError(
      "The Aliyun OAuth session is corrupted. / 阿里云 OAuth 会话已损坏。",
    );
  }
  if (
    !session ||
    typeof session.accessToken !== "string" ||
    typeof session.refreshToken !== "string" ||
    typeof session.accessTokenExpiresAt !== "number" ||
    !Number.isFinite(session.accessTokenExpiresAt)
  )
    throw new InvalidOAuthSessionError("Invalid Aliyun OAuth session. / 阿里云 OAuth 会话无效。");
  if (
    session.sts &&
    (typeof session.sts.accessKeyId !== "string" ||
      !session.sts.accessKeyId ||
      typeof session.sts.accessKeySecret !== "string" ||
      !session.sts.accessKeySecret ||
      typeof session.sts.securityToken !== "string" ||
      !session.sts.securityToken ||
      typeof session.sts.expiresAt !== "number" ||
      !Number.isFinite(session.sts.expiresAt))
  )
    throw new InvalidOAuthSessionError("Invalid cached STS credentials. / 缓存的 STS 凭据无效。");
  if (session.consoleTokens) {
    if (typeof session.consoleTokens !== "object" || Array.isArray(session.consoleTokens))
      throw new InvalidOAuthSessionError(
        "Invalid cached Console credentials. / 缓存的控制台凭据无效。",
      );
    for (const cached of Object.values(session.consoleTokens))
      if (
        !cached ||
        typeof cached.token !== "string" ||
        !cached.token ||
        (cached.expiresAt !== undefined &&
          (typeof cached.expiresAt !== "number" || !Number.isFinite(cached.expiresAt)))
      )
        throw new InvalidOAuthSessionError(
          "Invalid cached Console credentials. / 缓存的控制台凭据无效。",
        );
  }
  return session;
}

export async function readSigningProbe(provider: OpenApiCredentialProvider): Promise<SigningProbe> {
  try {
    if (provider.probeSigningSnapshot) return await provider.probeSigningSnapshot();
    if (provider.probeSigningState) return { state: await provider.probeSigningState() };
    if (provider.peekCachedOpenApiCredential) {
      const credential = await provider.peekCachedOpenApiCredential();
      return credential ? { state: "ready", credential } : { state: "absent" };
    }
  } catch {
    return { state: "indeterminate" };
  }
  return { state: "indeterminate" };
}

export function bindOpenApiConsoleCredentials(
  provider: OpenApiCredentialProvider,
): OpenApiCredentialProvider {
  let identity: string | undefined;
  const getCredential = commandCredential(async () => {
    const credential = await provider.getCredential();
    const selectedIdentity =
      credential.method === "aliyun-oauth"
        ? `${credential.sessionRef}:${credential.configurationFingerprint}`
        : createHash("sha256")
            .update(
              JSON.stringify([
                credential.accessKeyId,
                credential.accessKeySecret,
                credential.securityToken ?? null,
              ]),
            )
            .digest("hex");
    if (identity !== undefined && identity !== selectedIdentity)
      throw new CredentialError(
        "changed-openapi-identity",
        "OpenAPI credentials changed during this command; rerun it with the intended profile. / 命令执行期间 OpenAPI 凭据已变更，请使用目标配置重新执行。",
      );
    identity = selectedIdentity;
    return credential;
  });
  return {
    ...provider,
    getCredential,
    assertAvailable: () => provider.assertAvailable(),
    resolveHost: (host, credential) => provider.resolveHost(host, credential, "openapi"),
    preserveConsoleLogin: true,
    getStaticConsoleSigner: undefined,
    resolveConsoleTarget: (target, _purpose, signer) =>
      provider.resolveConsoleTarget(target, "openapi", signer),
    saveConsoleCredential: (credential) => provider.saveConsoleCredential(credential, "openapi"),
    async getConsoleCredential(target, options) {
      const credential = await getCredential();
      if (credential.method !== "aliyun-oauth") return undefined;
      const cached = await provider.getConsoleCredential(target, options);
      return cached &&
        cached.sessionRef === credential.sessionRef &&
        cached.configurationFingerprint === credential.configurationFingerprint
        ? cached
        : undefined;
    },
    // Doctor peeks must not pay the getCredential() tax (refresh / STS). A wrapped
    // provider without a peek answers "no cached session" rather than crashing.
    // An async arrow preserves the declared return type: forwarding an optional
    // method with `?.` alone would hand back `undefined` instead of a Promise.
    async peekConsoleCredential(target) {
      return provider.peekConsoleCredential?.(target);
    },
    async peekCachedOpenApiCredential() {
      return provider.peekCachedOpenApiCredential?.();
    },
    async probeSigningState() {
      return (await readSigningProbe(provider)).state;
    },
    async probeSigningSnapshot() {
      return readSigningProbe(provider);
    },
  };
}

export function createOpenApiCredentialProvider(
  sources: ResolutionSources,
  deps: AliyunOAuthDeps & {
    onAuthExchange?: AuthExchangeReporter;
    dryRun?: boolean;
    withRefreshSignal?: <Result>(
      refresh: (signal: AbortSignal) => Promise<Result>,
    ) => Promise<Result>;
  },
  options: {
    store?: OAuthSecretStore;
    directory?: string;
    /**
     * Read-only diagnostics (e.g. `bl doctor account`): sign with a static AK/SK or
     * an already-issued OAuth STS, but never refresh tokens, exchange STS, or write
     * configuration. A session without a usable STS reports a missing credential.
     */
    cachedOnly?: boolean;
  } = {},
): OpenApiCredentialProvider &
  Required<Pick<OpenApiCredentialProvider, "probeSigningState" | "probeSigningSnapshot">> {
  const boundSources: ResolutionSources = {
    ...sources,
    flags: { ...sources.flags },
    file: {
      ...sources.file,
      ...(sources.file.aliyun_oauth ? { aliyun_oauth: { ...sources.file.aliyun_oauth } } : {}),
    },
    env: Object.fromEntries(
      [
        "BAILIAN_ACCESS_KEY_ID",
        "BAILIAN_ACCESS_KEY_SECRET",
        "BAILIAN_SECURITY_TOKEN",
        "ALIBABA_CLOUD_ACCESS_KEY_ID",
        "ALIBABA_CLOUD_ACCESS_KEY_SECRET",
        "ALIBABA_CLOUD_SECURITY_TOKEN",
      ].map((name) => [name, sources.env[name]]),
    ),
  };
  const pre = boundSources.preControlPlane;
  const configurationPath = boundSources.configPath ?? getConfigPath(pre);
  const directory = options.directory ?? dirname(configurationPath);
  let store = options.store;
  const getStore = () => (store ??= createOAuthSecretStore(directory));
  const sessions = new Map<string, AliyunOAuthSession>();
  const pending = new Map<string, Promise<OpenApiCredential>>();
  const now = () => deps.now?.() ?? Date.now();
  const currentSources = (): ResolutionSources => ({
    ...boundSources,
    file: readConfigFile(boundSources.configName, configurationPath),
  });
  const assertReference = (profile: AliyunOAuthProfile, purpose: Purpose) => {
    if (pre) validatePreAliyunProfile(profile);
    const current = currentSources().file.aliyun_oauth;
    if (
      current?.session_ref !== profile.session_ref ||
      !current[purpose === "console" ? "console_enabled" : "openapi_enabled"] ||
      oauthConfigurationFingerprint(current) !== oauthConfigurationFingerprint(profile)
    )
      throw new CredentialError(
        "missing-aliyun-session",
        "The OAuth login changed or was removed. / OAuth 登录已变更或被移除。",
      );
  };
  const credentialFrom = (
    profile: AliyunOAuthProfile,
    session: AliyunOAuthSession,
  ): OpenApiCredential => ({
    ...session.sts!,
    source: "config",
    method: "aliyun-oauth",
    sessionRef: profile.session_ref,
    configurationFingerprint: session.configurationFingerprint,
  });
  const save = async (profile: AliyunOAuthProfile, session: AliyunOAuthSession) => {
    await getStore().write(profile.session_ref, JSON.stringify(session));
    sessions.set(profile.session_ref, session);
  };
  type CachedSigner =
    | { state: "ready"; credential: OpenApiCredential }
    | { state: "absent" | "indeterminate" };
  const reusableSigner = (
    profile: AliyunOAuthProfile,
    session: AliyunOAuthSession | undefined,
  ): OpenApiCredential | undefined => {
    if (
      !session ||
      session.refreshPending ||
      session.configurationFingerprint !== oauthConfigurationFingerprint(profile) ||
      !session.sts ||
      session.sts.expiresAt <= now() + 30_000
    )
      return undefined;
    return credentialFrom(profile, session);
  };
  const readCachedSigner = async (): Promise<CachedSigner> => {
    let current: ResolutionSources;
    try {
      current = currentSources();
    } catch {
      return { state: "indeterminate" };
    }
    let profile: AliyunOAuthProfile | undefined;
    try {
      profile = selectedOAuth(current, "openapi");
    } catch {
      return { state: "indeterminate" };
    }
    if (!profile) {
      try {
        return { state: "ready", credential: staticCredential(current) };
      } catch (error) {
        return {
          state:
            error instanceof CredentialError && error.reason === "missing-openapi-pair"
              ? "absent"
              : "indeterminate",
        };
      }
    }
    try {
      assertReference(profile, "openapi");
    } catch {
      return { state: "indeterminate" };
    }
    const cached = sessions.get(profile.session_ref);
    if (cached) {
      try {
        assertOAuthConfiguration(profile, cached);
      } catch {
        return { state: "indeterminate" };
      }
      if (cached.refreshPending) return { state: "indeterminate" };
      const credential = reusableSigner(profile, cached);
      if (credential) return { state: "ready", credential };
    }
    let stored: AliyunOAuthSession | undefined;
    try {
      const raw = await getStore().read(profile.session_ref);
      stored = raw === undefined ? undefined : parseOAuthSession(raw);
    } catch {
      return { state: "indeterminate" };
    }
    if (!stored) return { state: "absent" };
    if (stored.refreshPending) return { state: "indeterminate" };
    if (stored.configurationFingerprint !== oauthConfigurationFingerprint(profile))
      return { state: "indeterminate" };
    const credential = reusableSigner(profile, stored);
    if (!credential) return { state: "absent" };
    sessions.set(profile.session_ref, stored);
    return { state: "ready", credential };
  };
  // Each provider belongs to one invocation. A second worker must not retry
  // a failed refresh, but it may adopt credentials rotated by another process.
  let failedRefresh: { token: string; error: unknown } | undefined;
  const refreshSession = async (
    profile: AliyunOAuthProfile,
    previous: AliyunOAuthSession,
    purpose: Purpose,
    signal?: AbortSignal,
  ): Promise<AliyunOAuthSession> => {
    if (failedRefresh?.token === previous.refreshToken) throw failedRefresh.error;
    signal?.throwIfAborted();
    await save(profile, { ...previous, refreshPending: true });
    if (signal?.aborted) {
      await save(profile, previous);
      signal.throwIfAborted();
    }
    let tokens;
    try {
      tokens = await refreshAliyunTokens(profile, previous.refreshToken, { ...deps, signal });
    } catch (error) {
      failedRefresh = { token: previous.refreshToken, error };
      if (!(error instanceof BailianError) || error.api?.apiCode !== "invalid_grant") throw error;
      // Retire a definitively rejected RT. Keep the service response as the primary error.
      await save(profile, { ...previous, refreshToken: "", refreshPending: false }).catch(() => {});
      if (!error.hint && deps.recoveryHint)
        throw new BailianError(error.message, error.exitCode, deps.recoveryHint, {
          api: error.api,
          cause: error.cause,
        });
      throw error;
    }
    const rotated = { ...previous, ...tokens, refreshPending: false, sts: undefined };
    try {
      await save(profile, rotated);
    } catch {
      // A local retry must persist the same response, never request another rotation.
      assertReference(profile, purpose);
      try {
        await save(profile, rotated);
      } catch (error) {
        failedRefresh = { token: previous.refreshToken, error };
        // rename may have succeeded before fsync failed. Never overwrite a persisted successor.
        const current = parseOAuthSession(await getStore().read(profile.session_ref));
        if (current.refreshPending && current.refreshToken === previous.refreshToken)
          await save(profile, { ...current, refreshToken: "" }).catch(() => {});
        throw error;
      }
    }
    return rotated;
  };
  const validateTarget = (profile: AliyunOAuthProfile, target: ConsoleTarget) => {
    const gateway = pre ? requirePreConsoleGateway(pre, target) : profile.console_gateway;
    if (
      target.region !== profile.console_region ||
      target.site !== profileSite(profile) ||
      gateway !== profile.console_gateway ||
      (target.gateway !== undefined && target.gateway !== profile.console_gateway)
    )
      throw new UsageError(
        "The Console target differs from the OAuth profile; sign in to a separate profile for that target. / 控制台目标与 OAuth 配置不同，请为该目标登录独立配置。",
      );
  };

  return {
    assertAvailable(purpose = "openapi") {
      if (purpose === "console" && boundSources.file.aliyun_oauth?.console_enabled) return;
      if (!selectedOAuth(boundSources, purpose)) staticCredential(boundSources);
    },
    getStaticConsoleSigner() {
      const { access_key_id, access_key_secret, security_token } = currentSources().file;
      if (!access_key_id?.trim() || !access_key_secret?.trim() || security_token?.trim())
        return undefined;
      return {
        source: "config",
        accessKeyId: access_key_id.trim(),
        accessKeySecret: access_key_secret.trim(),
      };
    },
    resolveConsoleTarget(target, purpose = "console", signer) {
      const profile =
        signer && signer.method !== "aliyun-oauth"
          ? undefined
          : selectedOAuth(currentSources(), purpose);
      assertOAuthRouteBinding(profile, target);
      if (profile) validateTarget(profile, target);
      const gateway = pre
        ? requirePreConsoleGateway(pre, target)
        : (profile?.console_gateway ?? target.gateway);
      return {
        region: target.region,
        site: target.site,
        ...(target.switchAgent !== undefined ? { switchAgent: target.switchAgent } : {}),
        ...(gateway !== undefined ? { gateway } : {}),
      };
    },
    resolveHost(host, credential, purpose = "openapi") {
      const profile = selectedOAuth(currentSources(), purpose);
      assertOAuthRouteBinding(profile, credential);
      let mapped = host;
      if (profile && (!credential || credential.method === "aliyun-oauth")) {
        if (
          /^modelstudio(?:-pre)?(?:\.[a-z0-9-]+)?\.aliyuncs\.com$/u.test(host) ||
          host === profile.modelstudio_host
        )
          mapped = profile.modelstudio_host;
        else if (/^bailiancontrol(?:-pre)?(?:\.[a-z0-9-]+)?\.aliyuncs\.com$/u.test(host)) {
          if (!profile.bailiancontrol_host)
            throw new UsageError(
              "Configure --bailiancontrol-host when signing in before calling BailianControl with this OAuth profile. / 使用此 OAuth 配置调用 BailianControl 前，请在登录时配置 --bailiancontrol-host。",
            );
          mapped = profile.bailiancontrol_host;
        }
      }
      // The profile's site decides the pre-release identity; callers may pass a
      // default-site guess (e.g. token-plan derives hosts from the base URL).
      return pre ? resolvePreOpenApiHost(mapped) : mapped;
    },
    async getCredential(purpose = "openapi") {
      const current = currentSources();
      const profile = selectedOAuth(current, purpose);
      if (!profile) return staticCredential(current);
      assertReference(profile, purpose);
      const cached = sessions.get(profile.session_ref);
      if (cached) assertOAuthConfiguration(profile, cached);
      if (cached?.sts && cached.sts.expiresAt > now() + 30_000 && !cached.refreshPending)
        return credentialFrom(profile, cached);
      // A read-only diagnostic must never trigger a token exchange or persist
      // configuration: only a static AK/SK (the `!profile` branch above) or an
      // already-issued OAuth STS may sign its probes. The in-memory map is cold on
      // the first call of a run, so the store must also be consulted — a plain file
      // read, never a lock, an exchange, or a write.
      if (options.cachedOnly) {
        const cached = await readCachedSigner();
        if (cached.state === "ready") return cached.credential;
        throw new CredentialError(
          "missing-aliyun-session",
          "No reusable cached OAuth session is available; this command never refreshes or exchanges credentials. / 没有可复用的缓存 OAuth 会话，且本命令不会刷新或换取凭据。",
        );
      }
      const existing = pending.get(profile.session_ref);
      if (existing) return existing;
      const exchange = withFileLock(
        oauthSessionLockPath(directory, profile.session_ref),
        async () => {
          assertReference(profile, purpose);
          let session = parseOAuthSession(await getStore().read(profile.session_ref));
          assertOAuthConfiguration(profile, session);
          sessions.set(profile.session_ref, session);
          const cutoff = now() + 30_000;
          // An interrupted refresh can be resumed only from the expired session read
          // under this lock. Never trust an inconsistent cache or a retired token.
          if (
            session.refreshPending &&
            (!session.refreshToken || (session.sts && session.sts.expiresAt > cutoff))
          )
            throw new CredentialError(
              "aliyun-refresh-uncertain",
              "The previous OAuth refresh did not finish safely; sign in again. / 上次 OAuth 刷新未安全完成，请重新登录。",
            );
          if (!session.sts || session.sts.expiresAt <= cutoff) {
            if (session.refreshPending || session.accessTokenExpiresAt <= cutoff) {
              if (!session.refreshToken)
                throw new CredentialError(
                  "missing-aliyun-session",
                  "No OAuth refresh token is available. / 没有可用的 OAuth 刷新令牌。",
                );
              const previous = session;
              const rotate = (signal?: AbortSignal) =>
                refreshSession(profile, previous, purpose, signal);
              session = deps.withRefreshSignal
                ? await deps.withRefreshSignal(rotate)
                : await rotate(deps.signal);
            }
            session = {
              ...session,
              sts: await retryAuthExchange(
                {
                  path: configurationPath,
                  configName: boundSources.configName,
                  kind: "oauth-sts",
                  scope: [profile.session_ref, oauthConfigurationFingerprint(profile)],
                  timeout: deps.timeout,
                  dryRun: deps.dryRun,
                },
                () => exchangeAliyunSts(profile, session.accessToken, deps),
              ),
            };
            await save(profile, session);
            await mutateConfigFile(
              (file) => {
                if (
                  file.aliyun_oauth?.session_ref !== profile.session_ref ||
                  oauthConfigurationFingerprint(file.aliyun_oauth) !==
                    oauthConfigurationFingerprint(profile)
                )
                  return undefined;
                return {
                  ...file,
                  aliyun_oauth: {
                    ...file.aliyun_oauth,
                    access_token_expires_at: session.accessTokenExpiresAt,
                    sts_expires_at: session.sts!.expiresAt,
                  },
                };
              },
              sources.configName,
              { path: configurationPath },
            );
            if (!deps.dryRun)
              reportAuthExchange(deps.onAuthExchange, {
                kind: "oauth-sts",
                via: "OAuth",
                profile: boundSources.configName ?? "default",
                persisted: true,
              });
          }
          assertReference(profile, purpose);
          return credentialFrom(profile, session);
        },
        oauthLockTimeout(deps.timeout),
      );
      pending.set(profile.session_ref, exchange);
      try {
        return await exchange;
      } finally {
        if (pending.get(profile.session_ref) === exchange) pending.delete(profile.session_ref);
      }
    },
    async getConsoleCredential(target, options) {
      const current = currentSources();
      const profile = current.file.aliyun_oauth;
      if (options?.includeExpired && profile?.console_enabled) {
        const original = boundSources.file.aliyun_oauth;
        if (
          !original ||
          original.session_ref !== profile.session_ref ||
          oauthConfigurationFingerprint(original) !== oauthConfigurationFingerprint(profile)
        )
          throw new CredentialError(
            "changed-openapi-identity",
            "The Console login changed during this command. / 命令执行期间控制台登录已变更。",
            deps.recoveryHint,
          );
      }
      if (!profile?.console_enabled || hasCompleteCredentialOverride(current)) return undefined;
      validateTarget(profile, target);
      const scopedTarget = {
        region: target.region,
        site: target.site,
        ...(target.switchAgent !== undefined ? { switchAgent: target.switchAgent } : {}),
        gateway: profile.console_gateway,
      };
      let session = options?.reload ? undefined : sessions.get(profile.session_ref);
      if (!session) {
        session = parseOAuthSession(await getStore().read(profile.session_ref));
        sessions.set(profile.session_ref, session);
      }
      assertReference(profile, "console");
      assertOAuthConfiguration(profile, session);
      const cached = cachedOAuthConsoleToken(session.consoleTokens, scopedTarget);
      if (
        !cached ||
        (!options?.includeExpired &&
          cached.expiresAt !== undefined &&
          cached.expiresAt <= now() + 30_000)
      )
        return undefined;
      return {
        ...scopedTarget,
        token: cached.token,
        source: "config",
        method: "aliyun-oauth",
        sessionRef: profile.session_ref,
        configurationFingerprint: session.configurationFingerprint,
        ...(cached.expiresAt !== undefined ? { expiresAt: cached.expiresAt } : {}),
      };
    },
    // Raw provider already cache-only; expose the same path for doctor peeks.
    async peekConsoleCredential(target) {
      // Doctor needs to observe an expired cache entry and report its expiry;
      // it still never uses that entry for a request.
      try {
        return await this.getConsoleCredential(target, { includeExpired: true });
      } catch (error) {
        if (error instanceof InvalidOAuthSessionError)
          throw new CredentialError("invalid-aliyun-session", error.message, error.hint, {
            cause: error,
          });
        throw error;
      }
    },
    async peekCachedOpenApiCredential() {
      const cached = await readCachedSigner();
      return cached.state === "ready" ? cached.credential : undefined;
    },
    async probeSigningSnapshot() {
      const cached = await readCachedSigner();
      return cached.state === "ready"
        ? { state: cached.state, credential: cached.credential }
        : { state: cached.state };
    },
    async probeSigningState() {
      return (await readCachedSigner()).state;
    },
    async saveConsoleCredential(credential, purpose = "console") {
      if (credential.method !== "aliyun-oauth" || credential.source !== "config") return;
      const initial = boundSources.file;
      const restore = purpose === "openapi" && initial.aliyun_oauth?.console_enabled === false;
      const changed = () =>
        new CredentialError(
          "changed-openapi-identity",
          "The Console login changed during this command. / 命令执行期间控制台登录已变更。",
          deps.recoveryHint,
        );
      const checkedProfile = (file: ConfigFile) => {
        const profile = file.aliyun_oauth;
        if (
          !profile ||
          credential.sessionRef !== profile.session_ref ||
          credential.configurationFingerprint !== oauthConfigurationFingerprint(profile) ||
          (purpose === "openapi" && !profile.openapi_enabled) ||
          (!restore && !profile.console_enabled) ||
          (restore && (file.access_token?.trim() || !sameConsoleProfile(initial, file)))
        )
          throw changed();
        return profile;
      };
      const profile = checkedProfile(currentSources().file);
      validateTarget(profile, credential);
      await withFileLock(
        oauthSessionLockPath(directory, profile.session_ref),
        async () => {
          checkedProfile(currentSources().file);
          const session = parseOAuthSession(await getStore().read(profile.session_ref));
          assertOAuthConfiguration(profile, session);
          const key = consoleCredentialKey({ ...credential, gateway: profile.console_gateway });
          await save(profile, {
            ...session,
            consoleTokens: {
              // validateTarget pins a session to one gateway, region and site.
              [key]: {
                token: credential.token,
                ...(credential.expiresAt !== undefined ? { expiresAt: credential.expiresAt } : {}),
              },
            },
          });
          // Keep the session lock until the saved token is available to later commands.
          if (restore)
            await mutateConfigFile(
              (file) => ({
                ...file,
                aliyun_oauth: { ...checkedProfile(file), console_enabled: true },
              }),
              boundSources.configName,
              { path: configurationPath },
            );
        },
        oauthLockTimeout(deps.timeout),
      );
    },
  };
}
