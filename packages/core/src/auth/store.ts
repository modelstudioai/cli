import { REGIONS, type ConfigFile } from "../config/schema.ts";
import type { ResolutionSources } from "../config/loader.ts";
import { readConfigFile, mutateConfigFile } from "../config/loader.ts";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { withFileLock } from "../utils/file-lock.ts";
import { createOAuthSecretStore, type OAuthSecretStore } from "./secure-store.ts";
import {
  oauthSessionLockPath,
  parseOAuthSession,
  oauthConfigurationFingerprint,
  assertOAuthConfiguration,
} from "./openapi-provider.ts";
import { oauthLockTimeout, revokeAliyunTokens, type AliyunOAuthDeps } from "./aliyun-oauth.ts";
import { profileSite, parseAliyunOAuthProfile } from "./aliyun-config.ts";
import type { AliyunOAuthProfile, AliyunOAuthSession } from "./aliyun-types.ts";
import { CredentialError } from "../errors/credential.ts";
import { getConfigPath } from "../config/paths.ts";
import { validatePreAliyunProfile } from "../config/control-plane.ts";
import { modelKeyOriginBinding, normalizeModelBaseUrl } from "../config/model-base-url.ts";
import { getApiKeyLoginKind, resolveApiKeyLoginConfigName } from "../config/profile-presets.ts";
import {
  hasPinnedModelOrigin,
  lookupModelWorkspace,
  type ModelAccessOptions,
  type WorkspaceConnection,
} from "./model-api-key.ts";
import type { AuthExchangeReporter } from "./exchange.ts";
import type { AuthState } from "./types.ts";
import { describeAuthState, resolveModelBaseUrl } from "./resolver.ts";
import { hasUsableConsoleToken } from "./console-token.ts";
import {
  bindVerifiedConsoleAccount,
  telemetryConsoleScope,
  normalizeAccountUid,
} from "../config/telemetry-account.ts";
import type { ConsoleGatewayTarget, ConsoleSite } from "../console/gateway.ts";

const LOGOUT_KEYS = {
  console: ["access_token", "_console_token_signer"],
  openapi: ["access_key_id", "access_key_secret", "security_token", "_telemetry_openapi"],
  aliyun: ["_telemetry_openapi"],
  all: [
    "aliyun_oauth",
    "api_key",
    "base_url",
    "access_token",
    "access_key_id",
    "access_key_secret",
    "security_token",
    "_console_token_signer",
    "_telemetry_openapi",
    "_model_key_request",
    "_model_key_origin",
  ],
} as const;

/** 登录允许落盘的键:凭证本体 + 登录回调携带的连接/作用域字段。 */
export type AuthPersistPatch = Pick<
  ConfigFile,
  | "api_key"
  | "access_token"
  | "access_key_id"
  | "access_key_secret"
  | "security_token"
  | "base_url"
  | "console_site"
  | "console_region"
  | "console_switch_agent"
  | "workspace_id"
  | "default_text_model"
  | "default_video_model"
  | "default_image_to_video_model"
  | "default_reference_to_video_model"
  | "default_image_model"
  | "default_speech_model"
  | "default_speech_recognition_model"
  | "api_key_capabilities"
> & {
  workspaceConnection?: WorkspaceConnection;
  validatedPublic?: { workspaceId?: string };
  accountUid?: string;
  accountScope?: Pick<ConsoleGatewayTarget, "region" | "site" | "switchAgent">;
};

type AuthLoginResult = { configName: string } & (
  | { kind: "console"; site: ConsoleSite; uid?: string; workspaceId?: string }
  | { kind: "apiKey"; baseUrl?: string }
);

/**
 * auth 命令族的凭证能力面(lint 限定 commands/auth/** 使用)。
 * 登录产生的全部落盘走 login,不放宽 configStore 的边界。
 */
export interface AuthStore {
  /** Result of the last login committed by this store instance. */
  readonly lastLogin?: AuthLoginResult;
  /** 各域"将会解析出"的凭证快照(auth status 用)。 */
  describe(): AuthState;
  /** 磁盘上当前是否存有各域凭证，以及 model baseUrl/capability 配置（只看 file，不含 flag/env 源）。 */
  stored(): {
    apiKey: boolean;
    console: boolean;
    openapi: boolean;
    baseUrl?: string;
    apiKeyCapabilities?: string[];
    aliyunOAuth?: boolean;
  };
  /** model 域 baseUrl 链(flag > env > config file > fallback)。 */
  resolveBaseUrl(fallback?: string): string;
  resolveApiKeyLogin(
    key: string,
    options: ModelAccessOptions,
    explicitBaseUrl?: string,
  ): Promise<{ storedBaseUrl?: string; workspace?: WorkspaceConnection; autoAddress: boolean }>;
  /** 登录落盘:合并写入,undefined 键忽略；显式 --config 成功后同时激活目标 Profile。 */
  login(patch: AuthPersistPatch): Promise<void>;
  loginAliyun(
    profile: Omit<AliyunOAuthProfile, "session_ref">,
    session: AliyunOAuthSession,
    accountUid?: string,
  ): Promise<void>;
  /** 清凭证:console/openapi 只删对应域;all 清全部登录凭证和 model baseUrl。返回是否有变更。 */
  logout(scope: "console" | "openapi" | "aliyun" | "all"): Promise<boolean>;
  /** 实际写入的 config.json 路径(不受命名配置影响,一直是同一个文件)。 */
  path: string;
}

export function makeAuthStore(
  sources: ResolutionSources,
  oauthDeps?: AliyunOAuthDeps & { onAuthExchange?: AuthExchangeReporter },
  options: { store?: OAuthSecretStore; directory?: string } = {},
): AuthStore {
  const configName = sources.configName;
  const activateAfterLogin = sources.flags.config !== undefined;
  const keyProfile = (key: string) =>
    resolveApiKeyLoginConfigName(key, configName, activateAfterLogin);
  const pre = sources.preControlPlane;
  const configurationPath = sources.configPath ?? getConfigPath(pre);
  const directory = options.directory ?? dirname(configurationPath);
  const readBoundConfig = (name = configName) => readConfigFile(name, configurationPath);
  // Recovery reads/writes tolerate a corrupted aliyun_oauth block so logout and
  // re-login stay usable; normal reads stay strict to surface the corruption.
  const readRecoverableConfig = () =>
    readConfigFile(configName, configurationPath, { tolerateInvalidOAuth: true });
  const strictOAuthProfile = (value: unknown): AliyunOAuthProfile | undefined => {
    if (value === undefined) return undefined;
    try {
      return parseAliyunOAuthProfile(value);
    } catch {
      return undefined;
    }
  };
  let secretStore = options.store;
  const getSecretStore = () => (secretStore ??= createOAuthSecretStore(directory));
  let lastLogin: AuthLoginResult | undefined;
  return {
    get lastLogin() {
      return lastLogin;
    },
    // Read the config block live (not the startup `sources.file` snapshot) so
    // long-lived processes like `config ui` reflect a fresh login without a
    // restart. For one-shot commands this reads the same content the snapshot
    // held, so behavior is unchanged.
    describe: () => describeAuthState({ ...sources, file: readBoundConfig() }),
    stored() {
      const file = readRecoverableConfig();
      return {
        apiKey: !!file.api_key,
        console: !!(file.access_token || file.aliyun_oauth?.console_enabled),
        openapi: !!(
          file.access_key_id ||
          file.access_key_secret ||
          file.security_token ||
          file.aliyun_oauth?.openapi_enabled
        ),
        ...(file.aliyun_oauth ? { aliyunOAuth: true } : {}),
        baseUrl: file.base_url,
        apiKeyCapabilities: file.api_key_capabilities,
      };
    },
    resolveBaseUrl: (fallback) => resolveModelBaseUrl(sources, fallback),
    async resolveApiKeyLogin(key, options, explicitBaseUrl) {
      const target = keyProfile(key);
      const file = readConfigFile(target, configurationPath, { tolerateInvalidOAuth: true });
      const autoAddress =
        !explicitBaseUrl && getApiKeyLoginKind(key) === "ordinary" && !hasPinnedModelOrigin(file);
      const workspace = autoAddress
        ? await lookupModelWorkspace(
            { ...sources, configName: target, file },
            { ...options, onAuthExchange: oauthDeps?.onAuthExchange },
          )
        : undefined;
      return { storedBaseUrl: workspace ? undefined : file.base_url, workspace, autoAddress };
    },
    async login({ accountUid, accountScope, workspaceConnection, validatedPublic, ...patch }) {
      const targetConfigName = patch.api_key ? keyProfile(patch.api_key) : configName;
      const shouldActivate = activateAfterLogin || targetConfigName !== configName;
      let result: AuthLoginResult | undefined;
      await mutateConfigFile(
        (current) => {
          const existing = { ...current } as Record<string, unknown>;
          for (const [key, value] of Object.entries(patch)) {
            // Re-authentication must not replace a saved image-model choice with a login preset.
            if (key === "default_image_model" && current.default_image_model) continue;
            if (value !== undefined) {
              if (key === "api_key_capabilities" && Array.isArray(value)) {
                const storedCapabilities = Array.isArray(existing[key]) ? existing[key] : [];
                existing[key] = [...new Set([...storedCapabilities, ...value])];
              } else
                existing[key] = key === "base_url" ? normalizeModelBaseUrl(String(value)) : value;
            }
          }
          if (current.aliyun_oauth) {
            existing.aliyun_oauth = {
              ...current.aliyun_oauth,
              ...(patch.access_key_id !== undefined || patch.access_key_secret !== undefined
                ? { openapi_enabled: false }
                : {}),
            };
          }
          const next = existing as ConfigFile;
          if (patch.api_key) {
            delete next._model_key_request;
            if (workspaceConnection) {
              next._model_key_origin = {
                ...workspaceConnection,
                binding: modelKeyOriginBinding(patch.api_key),
              };
              delete next.base_url;
            } else if (
              validatedPublic &&
              (next.base_url === REGIONS.cn || next.base_url === REGIONS.intl)
            ) {
              next._model_key_origin = {
                autoDetectedBaseUrl: true,
                publicWorkspaceId: validatedPublic.workspaceId,
                origin: next.base_url,
                binding: modelKeyOriginBinding(patch.api_key),
              };
            } else delete next._model_key_origin;
          }
          if (patch.access_key_id && patch.access_key_secret) {
            delete next._telemetry_openapi;
            if (patch.security_token === undefined) delete next.security_token;
          }
          const profileName = targetConfigName ?? "default";
          if (patch.access_token !== undefined) {
            delete next._console_token_signer;
            bindVerifiedConsoleAccount(next, accountUid, accountScope);
            result = {
              kind: "console",
              configName: profileName,
              site: telemetryConsoleScope(next).site,
              uid: next._telemetry_account?.uid,
              workspaceId: typeof next.workspace_id === "string" ? next.workspace_id : undefined,
            };
          } else if (patch.api_key !== undefined) {
            result = {
              kind: "apiKey",
              configName: profileName,
              baseUrl: workspaceConnection?.workspaceOrigin ?? next.base_url,
            };
          }
          return next;
        },
        targetConfigName,
        { activate: shouldActivate, path: configurationPath, tolerateInvalidOAuth: true },
      );
      lastLogin = result;
    },
    async loginAliyun(profile, session, accountUid) {
      if (pre) validatePreAliyunProfile(profile);
      const reference = randomUUID();
      let previous: AliyunOAuthProfile | undefined;
      let verifiedUid: string | undefined;
      const metadata: AliyunOAuthProfile = {
        ...profile,
        session_ref: reference,
        console_enabled: true,
        openapi_enabled: true,
        access_token_expires_at: session.accessTokenExpiresAt,
        sts_expires_at: session.sts?.expiresAt,
      };
      await withFileLock(oauthSessionLockPath(directory, reference), async () => {
        await getSecretStore().write(
          reference,
          JSON.stringify({
            ...session,
            configurationFingerprint: oauthConfigurationFingerprint(metadata),
          }),
        );
        try {
          await mutateConfigFile(
            (current) => {
              previous = strictOAuthProfile(current.aliyun_oauth);
              // A separate Console login owns its token, target and UID. Only the
              // OAuth login result belongs to the newly authorized account.
              if (hasUsableConsoleToken(current, pre?.consoleGateway)) {
                verifiedUid =
                  current.telemetry === false ? undefined : normalizeAccountUid(accountUid);
                return { ...current, aliyun_oauth: metadata, _telemetry_openapi: undefined };
              }
              const next = bindVerifiedConsoleAccount(
                {
                  ...current,
                  aliyun_oauth: metadata,
                  access_token: undefined,
                  _console_token_signer: undefined,
                  _telemetry_openapi: undefined,
                  console_region: profile.console_region,
                  console_site: profileSite(profile),
                  console_switch_agent: undefined,
                },
                accountUid,
              );
              verifiedUid = next._telemetry_account?.uid;
              return next;
            },
            configName,
            { activate: activateAfterLogin, path: configurationPath, tolerateInvalidOAuth: true },
          );
        } catch (error) {
          await getSecretStore()
            .remove(reference)
            .catch(() => {});
          throw error;
        }
      });
      lastLogin = {
        kind: "console",
        configName: configName ?? "default",
        site: profileSite(profile),
        uid: verifiedUid,
      };
      if (previous) {
        const previousProfile = previous;
        const referenceToRemove = previous.session_ref;
        try {
          await withFileLock(
            oauthSessionLockPath(directory, referenceToRemove),
            async () => {
              // The old refresh token stays valid on the server for its full
              // lifetime unless revoked; failure here must not block the new login.
              if (oauthDeps) {
                try {
                  const raw = await getSecretStore().read(referenceToRemove);
                  const previousSession = raw ? parseOAuthSession(raw) : undefined;
                  if (previousSession?.refreshToken) {
                    assertOAuthConfiguration(previousProfile, previousSession);
                    await revokeAliyunTokens(
                      previousProfile,
                      previousSession.refreshToken,
                      oauthDeps,
                    );
                  }
                } catch {
                  oauthDeps.warning?.({
                    message: {
                      "en-US":
                        "Signed in, but the previous refresh token could not be revoked; it remains valid on the server until it expires.",
                      "zh-CN": "登录成功，但未能撤销之前的刷新令牌；它在服务端到期前仍然有效。",
                    },
                  });
                }
              }
              await getSecretStore().remove(referenceToRemove);
            },
            oauthLockTimeout(oauthDeps?.timeout),
          );
        } catch {
          oauthDeps?.warning?.({
            message: {
              "en-US": "Signed in, but the previous OAuth session file could not be removed.",
              "zh-CN": "登录成功，但未能清理之前的 OAuth 会话文件。",
            },
          });
        }
      }
    },
    async logout(scope) {
      const profile = readRecoverableConfig().aliyun_oauth;
      const validProfile = strictOAuthProfile(profile);
      const reference = validProfile?.session_ref;
      const removeOAuth = scope === "all" || scope === "aliyun";
      const keys =
        pre && scope === "all"
          ? [...LOGOUT_KEYS.console, ...LOGOUT_KEYS.openapi]
          : LOGOUT_KEYS[scope];
      const changedSession = () =>
        new CredentialError(
          "changed-openapi-identity",
          "The OAuth login changed during logout. / 退出期间 OAuth 登录已变更。",
        );
      const clearConfig = () =>
        mutateConfigFile(
          (current) => {
            if (validProfile) {
              if (current.aliyun_oauth?.session_ref !== reference) throw changedSession();
            } else if (strictOAuthProfile(current.aliyun_oauth)) {
              throw changedSession();
            }
            const invalidOAuthPresent =
              current.aliyun_oauth !== undefined && !strictOAuthProfile(current.aliyun_oauth);
            if (
              !reference &&
              !invalidOAuthPresent &&
              !keys.some((key) => current[key] !== undefined)
            )
              return undefined;
            const existing = { ...current };
            for (const key of keys) delete existing[key];
            if (removeOAuth) delete existing.aliyun_oauth;
            else if (existing.aliyun_oauth)
              existing.aliyun_oauth = {
                ...existing.aliyun_oauth,
                ...(scope === "console" ? { console_enabled: false } : {}),
                ...(scope === "openapi" ? { openapi_enabled: false } : {}),
              };
            return existing;
          },
          configName,
          { path: configurationPath, tolerateInvalidOAuth: true },
        );
      if (!profile || scope === "openapi") return clearConfig();
      if (!validProfile) {
        // A corrupted profile cannot be revoked; drop its secret by raw reference.
        const rawReference =
          typeof profile.session_ref === "string" ? profile.session_ref : undefined;
        if (removeOAuth && rawReference)
          await getSecretStore()
            .remove(rawReference)
            .catch(() => {});
        return clearConfig();
      }
      const sessionReference = validProfile.session_ref;
      return withFileLock(
        oauthSessionLockPath(directory, sessionReference),
        async () => {
          const current = readRecoverableConfig().aliyun_oauth;
          if (current?.session_ref !== sessionReference) throw changedSession();
          const currentValid = strictOAuthProfile(current);
          if (pre && currentValid) validatePreAliyunProfile(currentValid);
          const raw = await getSecretStore().read(sessionReference);
          if (removeOAuth) {
            if (raw && currentValid) {
              const session = parseOAuthSession(raw);
              assertOAuthConfiguration(currentValid, session);
              if (session.refreshToken) {
                if (!oauthDeps)
                  throw new CredentialError(
                    "missing-aliyun-session",
                    "OAuth logout requires OAuth transport dependencies. / OAuth 退出需要 OAuth 传输配置。",
                  );
                // Local sign-out must work offline; a failed revoke only leaves the
                // server-side token alive until it expires, so warn instead of blocking.
                try {
                  await revokeAliyunTokens(currentValid, session.refreshToken, oauthDeps);
                } catch {
                  oauthDeps.warning?.({
                    message: {
                      "en-US":
                        "Signed out locally, but the refresh token could not be revoked; it remains valid on the server until it expires.",
                      "zh-CN": "已在本地退出，但未能撤销刷新令牌；它在服务端到期前仍然有效。",
                    },
                  });
                }
              }
            }
            await getSecretStore().remove(sessionReference);
          } else if (raw) {
            const session = parseOAuthSession(raw);
            await getSecretStore().write(
              sessionReference,
              JSON.stringify({ ...session, consoleTokens: {} }),
            );
          }
          return clearConfig();
        },
        oauthLockTimeout(oauthDeps?.timeout),
      );
    },
    get path() {
      return configurationPath;
    },
  };
}
