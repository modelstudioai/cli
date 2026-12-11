import type { HttpDeps } from "../client/http.ts";
import type { ConfigFile, Identity, Settings } from "../config/schema.ts";
import { validatePreConsoleScope } from "../config/control-plane.ts";
import { BailianError } from "../errors/base.ts";
import { ExitCode } from "../errors/codes.ts";
import {
  callConsoleGateway,
  defaultConsoleRegion,
  type ConsoleGatewayTarget,
} from "../console/gateway.ts";
import { readConfigFile, mutateConfigFile } from "../config/loader.ts";
import { getConfigPath } from "../config/paths.ts";
import { Client } from "../client/client.ts";
import type { OpenApiCredential } from "./types.ts";
import { oauthConfigurationFingerprint } from "./openapi-provider.ts";
import {
  bindVerifiedConsoleAccount,
  consoleTokenSignerBinding,
  normalizeAccountUid,
  openApiAccountBinding,
  sameConsoleScope,
  telemetryAccountBinding,
  telemetryConsoleScope,
} from "../config/telemetry-account.ts";

const API_VERSION = "2026-02-10";
const API_ACTION = "GenerateCLIAccessToken";
const API_PATH = "/modelstudio/cli/generateAccessToken";

const MODEL_STUDIO_HOSTS = new Map([
  ["cn-beijing", "modelstudio.cn-beijing.aliyuncs.com"],
  ["ap-southeast-1", "modelstudio.ap-southeast-1.aliyuncs.com"],
]);

export function resolveModelStudioHost(region: string): string | undefined {
  return MODEL_STUDIO_HOSTS.get(region);
}

/** Console 目标优先；仅在地域缺省时从已知模型域名推导，不猜测未知站点。 */
export function resolveCLIAccessTokenTarget(
  settings: Pick<
    Settings,
    "consoleRegion" | "consoleSite" | "consoleSwitchAgent" | "preControlPlane"
  >,
  baseUrl: string,
): Omit<ConsoleGatewayTarget, "token"> {
  if (settings.preControlPlane) {
    const site = settings.consoleSite ?? "domestic";
    const region = settings.consoleRegion ?? defaultConsoleRegion(site);
    validatePreConsoleScope({ region, site });
    return { region, site, switchAgent: settings.consoleSwitchAgent };
  }
  let region = settings.consoleRegion;
  if (!region) {
    let hostname: string | undefined;
    try {
      hostname = new URL(baseUrl).hostname;
    } catch {
      // 无法识别的地址统一走下方地域校验。
    }
    if (hostname === "dashscope.aliyuncs.com") region = "cn-beijing";
    else if (hostname === "dashscope-intl.aliyuncs.com") region = "ap-southeast-1";
    else
      region = hostname?.match(
        /^[a-z0-9-]+\.(cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com$/,
      )?.[1];
  }
  if (!region || !MODEL_STUDIO_HOSTS.has(region)) {
    throw new BailianError(
      "Cannot resolve a supported CLI token region. / 无法确定受支持的 CLI token 地域。",
      ExitCode.USAGE,
      "Set console_region to cn-beijing or ap-southeast-1. / 请配置 console_region 为 cn-beijing 或 ap-southeast-1。",
    );
  }
  return {
    region,
    site: settings.consoleSite ?? "domestic",
    switchAgent: settings.consoleSwitchAgent,
  };
}

/** 首次登录只读验证；直接调用网关，避免错误触发递归刷新。 */
export async function validateConsoleAccessToken(
  target: ConsoleGatewayTarget,
  settings: Pick<Settings, "timeout" | "preControlPlane">,
  options: Pick<HttpDeps, "debug"> & { signal?: AbortSignal } = {},
): Promise<string | undefined> {
  const caller = await readConsoleCaller(target, settings, options);
  return caller?.accountId;
}

async function readConsoleCaller(
  target: ConsoleGatewayTarget,
  settings: Pick<Settings, "timeout" | "preControlPlane">,
  options: Pick<HttpDeps, "debug"> & { signal?: AbortSignal } = {},
): Promise<{ userId: string; accountId: string } | undefined> {
  const response = (await callConsoleGateway(
    target,
    settings.timeout,
    { api: "zeldaEasy.cornerstone-portal.cs-console.loginInfo", data: {} },
    { ...options, preControlPlane: settings.preControlPlane },
  )) as {
    data?: {
      success?: boolean;
      DataV2?: {
        data?: {
          success?: boolean;
          data?: { loginStatus?: string; aliyun?: { uid?: unknown; parentUid?: unknown } };
        };
      };
    };
  } | null;
  if (response?.data?.success !== true) {
    throw new BailianError(
      "Console token validation did not return success. / 控制台 token 校验未返回成功结果。",
      ExitCode.GENERAL,
      undefined,
      { rawResponse: JSON.stringify(response) },
    );
  }
  const result = response.data.DataV2?.data;
  const account = result?.data;
  if (result?.success === false || account?.loginStatus !== "ALIYUN_LOGINED") return undefined;
  const uid = normalizeAccountUid(account.aliyun?.uid);
  return uid
    ? { userId: uid, accountId: normalizeAccountUid(account.aliyun?.parentUid) ?? uid }
    : undefined;
}

/** Best-effort account lookup must not turn a working business credential into an auth failure. */
export async function identifyConsoleAccount(
  target: ConsoleGatewayTarget,
  settings: Pick<Settings, "timeout" | "preControlPlane">,
): Promise<string | undefined> {
  return validateConsoleAccessToken(target, {
    ...settings,
    timeout: Math.min(settings.timeout, 1),
  }).catch(() => undefined);
}

/** Only compare identities that both services can identify at the user level. */
export async function verifyLegacyConsoleCaller(
  previous: ConsoleGatewayTarget,
  signer: OpenApiCredential,
  deps: { identity: Identity; settings: Settings; baseUrl: string },
): Promise<boolean> {
  if (deps.settings.preControlPlane || previous.switchAgent !== undefined) return false;
  const settings = { ...deps.settings, timeout: Math.min(deps.settings.timeout, 1) };
  const caller = await readConsoleCaller(previous, settings).catch(() => undefined);
  if (!caller) return false;
  const signedCaller = await getOpenApiCallerIdentity(deps, signer, previous.site).catch(
    () => undefined,
  );
  return Boolean(
    signedCaller &&
    ((signedCaller.IdentityType === "Account" && caller.userId === caller.accountId) ||
      (signedCaller.IdentityType === "RAMUser" && caller.userId !== caller.accountId)) &&
    normalizeAccountUid(signedCaller.UserId) === caller.userId &&
    normalizeAccountUid(signedCaller.AccountId) === caller.accountId,
  );
}

export function getOpenApiCallerIdentity(
  deps: { identity: Identity; settings: Settings; baseUrl: string },
  signer: OpenApiCredential,
  site: ConsoleGatewayTarget["site"] | undefined,
): Promise<{ IdentityType?: unknown; UserId?: unknown; AccountId?: unknown; Success?: boolean }> {
  const client = new Client({
    identity: deps.identity,
    settings: { ...deps.settings, timeout: Math.min(deps.settings.timeout, 1) },
    baseUrl: deps.baseUrl,
    openApiCred: signer,
  });
  return client.openApiQueryJson({
    host:
      site === "international" ? "sts.ap-southeast-1.aliyuncs.com" : "sts.cn-beijing.aliyuncs.com",
    path: "/",
    action: "GetCallerIdentity",
    version: "2015-04-01",
    method: "POST",
    queryParams: {},
  });
}

export type GenerateCLIAccessTokenOptions = {
  identity: Identity;
  settings: Settings;
  debug?: HttpDeps["debug"];
  baseUrl: string;
  modelStudioHost?: string;
  signal?: AbortSignal;
} & (
  | { client: Client; accessKeyId?: never; accessKeySecret?: never; securityToken?: never }
  | {
      client?: undefined;
      accessKeyId: string;
      accessKeySecret: string;
      securityToken?: string;
    }
);

export async function generateCLIAccessToken(opts: GenerateCLIAccessTokenOptions) {
  const { identity, settings, baseUrl, accessKeyId, accessKeySecret, securityToken } = opts;

  const client =
    opts.client ??
    new Client({
      identity,
      settings,
      debug: opts.debug,
      baseUrl,
      openApiCred: {
        accessKeyId: accessKeyId!,
        accessKeySecret: accessKeySecret!,
        securityToken,
        source: "flag",
      },
    });

  const target = resolveCLIAccessTokenTarget(settings, baseUrl);
  const host = opts.modelStudioHost ?? resolveModelStudioHost(target.region)!;

  const response = await client.openApiQueryJson<{ cliAccessToken?: unknown; Success?: boolean }>({
    host,
    path: API_PATH,
    action: API_ACTION,
    version: API_VERSION,
    method: "POST",
    queryParams: {},
    signal: opts.signal,
  });
  if (typeof response.cliAccessToken !== "string" || !response.cliAccessToken.trim()) {
    throw new BailianError(
      "CLI token response is missing cliAccessToken. / CLI token 响应缺少有效的 cliAccessToken。",
      ExitCode.GENERAL,
    );
  }
  return { ...response, cliAccessToken: response.cliAccessToken.trim() };
}

/**
 * Obtain a Console token using resolved AK/SK, or selected-config AK/SK for legacy callers.
 * Returns the new token on success, or null if AK/SK are not available.
 */
export async function refreshAccessToken(opts: {
  identity: Identity;
  settings: Settings;
  debug?: HttpDeps["debug"];
  baseUrl: string;
  /** 重试原请求作为验证；独立调用时默认通过只读 loginInfo 校验。 */
  validateToken?: (token: string) => Promise<void>;
  /** Already selected by the shared credential chain; legacy callers use the selected config. */
  credential?: OpenApiCredential;
  modelStudioHost?: string;
  /** Defaults to persistence only for local config credentials; temporary credentials stay in memory. */
  persist?: boolean;
}): Promise<string | null> {
  const configName = opts.settings.configName;
  const configurationPath =
    opts.settings.configPath ?? getConfigPath(opts.settings.preControlPlane);
  const config =
    !opts.credential ||
    (opts.credential.source === "config" && opts.credential.method !== "aliyun-oauth")
      ? readConfigFile(configName, configurationPath)
      : undefined;
  const accessKeyId = opts.credential?.accessKeyId ?? config?.access_key_id;
  const accessKeySecret = opts.credential?.accessKeySecret ?? config?.access_key_secret;
  if (!accessKeyId || !accessKeySecret) return null;

  opts.debug?.({ message: { "en-US": "Refreshing access token", "zh-CN": "正在刷新访问令牌" } });

  const resp = await generateCLIAccessToken({
    identity: opts.identity,
    settings: opts.settings,
    debug: opts.debug,
    baseUrl: opts.baseUrl,
    accessKeyId,
    accessKeySecret,
    securityToken: opts.credential ? opts.credential.securityToken : config?.security_token,
    modelStudioHost: opts.modelStudioHost,
  });

  const token = resp.cliAccessToken;
  if (opts.validateToken) {
    await opts.validateToken(token);
  } else {
    await validateConsoleAccessToken(
      { ...resolveCLIAccessTokenTarget(opts.settings, opts.baseUrl), token },
      opts.settings,
      { debug: opts.debug },
    );
  }

  const persist =
    opts.credential?.method !== "aliyun-oauth" &&
    (opts.persist ?? (!opts.credential || opts.credential.source === "config"));
  if (persist)
    await persistConsoleAccessToken(
      token,
      configName,
      configurationPath,
      config
        ? {
            token: config.access_token,
            accessKeyId: config.access_key_id,
            accessKeySecret: config.access_key_secret,
          }
        : undefined,
    );

  return token;
}

/** Called only after a successful Console validation or business request. */
export async function persistConsoleAccessToken(
  token: string,
  configName?: string,
  path = getConfigPath(),
  expected?: { token?: string; accessKeyId?: string; accessKeySecret?: string },
  verified?: {
    file: ConfigFile;
    signer: OpenApiCredential;
    scope: ConsoleGatewayTarget;
    uid?: string;
    allowStaticConsole?: boolean;
  },
): Promise<void> {
  await mutateConfigFile(
    (current) => {
      if (
        expected &&
        (current.access_token !== expected.token ||
          (expected.accessKeyId !== undefined && current.access_key_id !== expected.accessKeyId) ||
          (expected.accessKeySecret !== undefined &&
            current.access_key_secret !== expected.accessKeySecret))
      )
        return undefined;
      if (!verified) return { ...current, access_token: token };
      const { file, signer, scope, uid } = verified;
      const binding = openApiAccountBinding(file, signer);
      const originalOAuth = file.aliyun_oauth;
      const currentOAuth = current.aliyun_oauth;
      const consoleRouteUnchanged = verified.allowStaticConsole
        ? originalOAuth?.console_enabled &&
          currentOAuth?.console_enabled &&
          originalOAuth.session_ref === currentOAuth.session_ref &&
          oauthConfigurationFingerprint(originalOAuth) ===
            oauthConfigurationFingerprint(currentOAuth)
        : !currentOAuth?.console_enabled;
      if (
        !binding ||
        binding !== openApiAccountBinding(current, signer) ||
        !consoleRouteUnchanged ||
        !sameConsoleScope(telemetryConsoleScope(current), telemetryConsoleScope(file)) ||
        !sameConsoleScope(telemetryConsoleScope(current), scope)
      )
        return undefined;
      return bindVerifiedConsoleAccount(
        {
          ...current,
          access_token: token,
          _console_token_signer: consoleTokenSignerBinding(token, signer),
          ...(current.aliyun_oauth?.console_enabled
            ? {
                aliyun_oauth: { ...current.aliyun_oauth, console_enabled: false },
                console_region: scope.region,
                console_site: scope.site,
                console_switch_agent: scope.switchAgent,
              }
            : {}),
        },
        uid,
        scope,
        current._telemetry_account?.uid === uid &&
          current._telemetry_account?.modelKeyVerified === true,
      );
    },
    configName,
    { path },
  );
}

/** The refreshed secure OAuth entry and its verified account must still belong to the same Profile. */
export async function persistOAuthConsoleAccount(
  credential: ConsoleGatewayTarget & { sessionRef?: string },
  uid: string | undefined,
  original: ConfigFile,
  configName: string | undefined,
  path: string,
  previousToken?: string,
): Promise<void> {
  await mutateConfigFile(
    (current) => {
      if (
        !current.aliyun_oauth?.console_enabled ||
        credential.sessionRef !== current.aliyun_oauth.session_ref ||
        telemetryAccountBinding(original) !== telemetryAccountBinding(current) ||
        (previousToken !== undefined && current.access_token?.trim() !== previousToken) ||
        !sameConsoleScope(telemetryConsoleScope(current), credential)
      )
        return undefined;
      const next = { ...current };
      if (previousToken !== undefined) {
        delete next.access_token;
        delete next._console_token_signer;
      }
      return bindVerifiedConsoleAccount(
        next,
        uid,
        credential,
        current._telemetry_account?.uid === uid &&
          current._telemetry_account?.modelKeyVerified === true,
      );
    },
    configName,
    { path, lockTimeoutMs: 100 },
  );
}
