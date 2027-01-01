import { getApiKeyLoginKind, getModelProfilePreset } from "../config/profile-presets.ts";
import { KNOWN_MODEL_BASE_URLS } from "../config/model-endpoints.ts";
import { activeConsoleOAuth, defaultConsoleRegion } from "./console-token.ts";
import { rewriteUrlForPre } from "../config/control-plane.ts";
import {
  modelGateway,
  resolveGatewayOrigin,
  UnsupportedModelRegionError,
} from "../config/model-gateway.ts";
import type { ResolutionSources } from "../config/loader.ts";
import type {
  ApiKeyCredential,
  ConsoleCredential,
  CredentialSource,
  ModelConnectionIssue,
  ModelConnectionProvenance,
  OpenApiCredential,
  AuthState,
} from "./types.ts";
import { InvalidModelBaseUrlError } from "../config/model-base-url.ts";
import { UsageError } from "../errors/base.ts";
import { CredentialError } from "../errors/credential.ts";

// Resolve the credential for a command's declared domain (model = api-key,
// console = access-token), by priority, or throw. Read only from sources.

/** Winning api_key source (flag > env > file), or undefined if none. */
export function resolveApiKeySource(sources: ResolutionSources): CredentialSource | undefined {
  if (sources.flags.apiKey) return "flag";
  if (sources.env.DASHSCOPE_API_KEY?.trim()) return "env";
  if (sources.file.api_key) return "config";
  return undefined;
}

// A Token Plan key without its own URL has a dedicated preset. Do not
// substitute a lower-priority ordinary key's workspace or proxy.
function configuredModelEndpoint({ flags, env, file }: ResolutionSources) {
  const flagUrl = flags.baseUrl?.trim();
  if (flagUrl) return { url: flagUrl, source: "flag" } as const;
  if (flags.apiKey && getApiKeyLoginKind(flags.apiKey) === "token-plan") return;
  const envUrl = env.DASHSCOPE_BASE_URL?.trim();
  if (envUrl) return { url: envUrl, source: "env" } as const;
  if (env.DASHSCOPE_API_KEY && getApiKeyLoginKind(env.DASHSCOPE_API_KEY) === "token-plan") return;
  if (Object.hasOwn(file, "base_url")) return { url: file.base_url, source: "config" } as const;
}

/** Winning explicit base_url source. Presets and derived URLs have no explicit source. */
export function resolveModelBaseUrlSource(
  sources: ResolutionSources,
): CredentialSource | undefined {
  return configuredModelEndpoint(sources)?.source;
}

/** Provenance for the model connection pair (no secrets). */
export function resolveModelConnectionProvenance(
  sources: ResolutionSources,
): ModelConnectionProvenance {
  return {
    apiKeySource: resolveApiKeySource(sources),
    baseUrlSource: resolveModelBaseUrlSource(sources),
  };
}

/** True only when both sides are explicit and disagree. */
export function isModelConnectionSourceMismatch(provenance: ModelConnectionProvenance): boolean {
  const { apiKeySource, baseUrlSource } = provenance;
  return Boolean(apiKeySource && baseUrlSource && apiKeySource !== baseUrlSource);
}

/** Only the old workspace commands may recover a destination from the Key's own source. */
export function legacyModelWorkspaceId(
  sources: ResolutionSources,
  workspaceFlag?: string,
): string | undefined {
  const { flags, env, file } = sources;
  if (env.DASHSCOPE_BASE_URL?.trim()) return;
  const key = flags.apiKey ?? env.DASHSCOPE_API_KEY?.trim();
  if (key) {
    if (getApiKeyLoginKind(key) !== "ordinary") return;
    if (flags.apiKey) return flags.baseUrl === undefined ? workspaceFlag?.trim() : undefined;
    return env.BAILIAN_WORKSPACE_ID?.trim();
  }
  if (flags.baseUrl !== undefined) return;
  if (!file.api_key || getApiKeyLoginKind(file.api_key) === "token-plan") return;
  if (Object.hasOwn(file, "base_url")) {
    // Older login versions persisted public defaults. Never reinterpret a proxy or invalid URL.
    if (!file.base_url || !KNOWN_MODEL_BASE_URLS.ordinary.includes(file.base_url)) return;
  } else if (file._model_key_origin?.workspaceId) {
    return; // Normal resolution already uses the registered endpoint.
  }
  return file._model_key_origin?.workspaceId ?? file.workspace_id?.trim();
}

/** Materialize a script's same-source pair locally, before normal credential validation. */
export function withLegacyModelWorkspace(
  sources: ResolutionSources,
  legacyWorkspaceId: string,
): ResolutionSources {
  const selected = { ...sources, legacyWorkspaceId };
  const source = resolveApiKeySource(sources);
  if (source === "flag" || source === "env") {
    // A local Profile may belong to a different account, including its region and proxy.
    const baseUrl = resolveGatewayOrigin({
      workspaceId: legacyWorkspaceId,
      region: sources.modelRegion,
    });
    if (source === "flag") selected.flags = { ...sources.flags, baseUrl };
    else {
      // Generated follow-up commands pin the endpoint. Only fold an identical origin
      // into the environment pair. A different override still requires an explicit pair.
      if (sources.flags.baseUrl !== undefined) {
        if (sources.flags.baseUrl !== baseUrl.toLowerCase()) return sources;
        selected.flags = { ...sources.flags, baseUrl: undefined };
      }
      selected.env = { ...sources.env, DASHSCOPE_BASE_URL: baseUrl };
    }
  }
  return selected;
}

/**
 * Preserve whether the shared base URL chain selected a configured origin or its default.
 *
 * Resolve the effective model origin for the selected environment without changing the stored URL.
 */
export function resolveModelBaseUrlState(
  sources: ResolutionSources,
  fallback?: string,
): {
  baseUrl: string;
  baseUrlIsDefault: boolean;
  modelWorkspaceId?: string;
  routingBaseUrl?: string;
} {
  const { flags, env, file } = sources;
  const endpoint = configuredModelEndpoint(sources);
  if (endpoint && !endpoint.url) throw new InvalidModelBaseUrlError();
  const configuredBaseUrl =
    sources.legacyWorkspaceId && endpoint?.source === "config" ? undefined : endpoint?.url;
  const bound = flags.apiKey || env.DASHSCOPE_API_KEY?.trim() ? undefined : file._model_key_origin;
  const key = flags.apiKey || env.DASHSCOPE_API_KEY?.trim() || file.api_key;
  const plan =
    key && getApiKeyLoginKind(key) === "token-plan"
      ? getModelProfilePreset("token-plan")
      : undefined;
  const workspaceId = bound?.workspaceId ?? sources.legacyWorkspaceId;
  const registered = bound?.workspaceOrigin;
  const oauth = activeConsoleOAuth(file, sources.preControlPlane?.consoleGateway);
  const region =
    (bound && modelGateway(bound.origin).region) ||
    (sources.legacyWorkspaceId && endpoint?.url && modelGateway(endpoint.url).region) ||
    sources.modelRegion ||
    oauth?.console_region ||
    file.console_region ||
    ((oauth?.console_site ?? file.console_site) === "international" ? "ap-southeast-1" : undefined);
  const baseUrl = resolveGatewayOrigin({
    configured: configuredBaseUrl || plan?.baseUrl || registered || fallback,
    workspaceId,
    region,
  });
  // The Console-assigned hostname can differ from the logical workspace ID.
  // A shared official endpoint can keep a verified binding for this same Key.
  const gateway = modelGateway(baseUrl);
  const useBinding =
    registered === baseUrl ||
    ((gateway.kind === "legacy" || gateway.kind === "trial") && gateway.region === region);
  const modelWorkspaceId =
    (useBinding && workspaceId) || sources.legacyWorkspaceId || gateway.workspaceId;
  return {
    modelWorkspaceId,
    // Several regions share one pre-release host. Keep their identity for service selection.
    ...(sources.preControlPlane ? { routingBaseUrl: baseUrl } : {}),
    baseUrl: sources.preControlPlane ? rewriteUrlForPre(baseUrl) : baseUrl,
    baseUrlIsDefault: !configuredBaseUrl && !registered && !workspaceId && !plan,
  };
}

/** Control-plane and offline commands can run without a usable model gateway.
 * An empty origin cannot send requests. Model commands always resolve strictly. */
export function optionalModelBaseUrlState(
  sources: ResolutionSources,
): ReturnType<typeof resolveModelBaseUrlState> {
  try {
    return resolveModelBaseUrlState(sources);
  } catch (error) {
    if (!(error instanceof UsageError || error instanceof InvalidModelBaseUrlError)) throw error;
    return { baseUrl: "", baseUrlIsDefault: true };
  }
}

/** Model-domain baseUrl(flag > env > config file > fallback);无需 key 也可解析。 */
export function resolveModelBaseUrl(s: ResolutionSources, fallback?: string): string {
  return resolveModelBaseUrlState(s, fallback).baseUrl;
}

/** Omitted flags may use defaults. Explicit empty flags must never select them. */
export function emptyModelFlagError(apiKey?: string, baseUrl?: string): string | undefined {
  if (apiKey !== undefined && !apiKey.trim())
    return "--api-key cannot be empty. / --api-key 不能为空。";
  if (baseUrl !== undefined && !baseUrl.trim())
    return "--base-url cannot be empty. / --base-url 不能为空。";
}

export function isUnpairedModelKey(key?: string, baseUrl?: string): boolean {
  const token = key?.trim();
  return !!token && !baseUrl?.trim() && getApiKeyLoginKind(token) !== "token-plan";
}

/**
 * Model-domain credential from sources. Priority: `--api-key` flag >
 * `DASHSCOPE_API_KEY` env > config.json `api_key`. A command with its own validated
 * destination only needs the key. Never pair that key with an unrelated model gateway.
 */
export function resolveApiKey(s: ResolutionSources, fixedOrigin?: string): ApiKeyCredential {
  const invalidFlag = emptyModelFlagError(
    s.flags.apiKey,
    fixedOrigin ? undefined : s.flags.baseUrl,
  );
  if (invalidFlag) throw new UsageError(invalidFlag);
  const envKey = s.env.DASHSCOPE_API_KEY?.trim();
  const injectedKey = s.flags.apiKey || envKey;
  const pairedUrl = s.flags.apiKey ? s.flags.baseUrl : s.env.DASHSCOPE_BASE_URL;
  if (!fixedOrigin && isUnpairedModelKey(injectedKey, pairedUrl)) {
    throw new CredentialError(
      "missing-model-url",
      s.flags.apiKey
        ? "Missing --base-url for --api-key. / 请同时提供 --api-key 和 --base-url。"
        : "Missing DASHSCOPE_BASE_URL for DASHSCOPE_API_KEY. / 请同时设置 DASHSCOPE_API_KEY 和 DASHSCOPE_BASE_URL。",
    );
  }
  const baseUrl = fixedOrigin || resolveModelBaseUrlState(s).baseUrl;
  if (s.flags.apiKey) return { token: s.flags.apiKey, baseUrl, source: "flag" };
  if (envKey) return { token: envKey, baseUrl, source: "env" };
  if (s.file.api_key) return { token: s.file.api_key, baseUrl, source: "config" };
  throw new CredentialError(
    fixedOrigin ? "missing-target-api-key" : "missing-api-key",
    "No API key found.",
    "Set DASHSCOPE_API_KEY or pass --api-key.",
  );
}

/** Console-domain credential from sources — access token + 连接目标(flag > file > 默认)。 */
export function resolveConsole(
  s: ResolutionSources,
  options?: { includeLegacyToken?: boolean },
): ConsoleCredential {
  if (activeConsoleOAuth(s.file, s.preControlPlane?.consoleGateway) && !options?.includeLegacyToken)
    throw new CredentialError(
      "aliyun-oauth-session",
      "Console credentials are managed by the Aliyun OAuth session. / 控制台凭据由阿里云 OAuth 会话管理。",
    );
  const token = s.file.access_token?.trim();
  if (!token) {
    throw new CredentialError("missing-console-token", "No console access token found.");
  }
  const site =
    (s.flags.consoleSite as ConsoleCredential["site"]) || s.file.console_site || "domestic";
  return {
    token,
    // Reload the same gateway used at issuance so a rejected pre-release token stays rejected.
    ...(s.preControlPlane?.consoleGateway ? { gateway: s.preControlPlane.consoleGateway } : {}),
    region: s.flags.consoleRegion || s.file.console_region || defaultConsoleRegion(site),
    site,
    switchAgent: s.flags.consoleSwitchAgent || s.file.console_switch_agent || undefined,
    source: "config",
  };
}

/** AK/SK priority: flags > Bailian env > selected config > Alibaba Cloud env. */
export function resolveOpenApi(s: ResolutionSources): OpenApiCredential {
  const flagCred = resolveOpenApiPair(
    "flag",
    s.flags.accessKeyId,
    s.flags.accessKeySecret,
    s.flags.accessKeyId !== undefined || s.flags.accessKeySecret !== undefined,
    s.flags.securityToken,
  );
  if (flagCred) return flagCred;

  const envCred = resolveOpenApiPair(
    "env",
    s.env.BAILIAN_ACCESS_KEY_ID,
    s.env.BAILIAN_ACCESS_KEY_SECRET,
    Boolean(
      trimNonEmpty(s.env.BAILIAN_ACCESS_KEY_ID) || trimNonEmpty(s.env.BAILIAN_ACCESS_KEY_SECRET),
    ),
    s.env.BAILIAN_SECURITY_TOKEN,
    "BAILIAN",
  );
  if (envCred) return envCred;

  if (s.file.aliyun_oauth?.openapi_enabled)
    throw new CredentialError(
      "aliyun-oauth-session",
      "OpenAPI credentials are managed by the Aliyun OAuth session. / OpenAPI 凭据由阿里云 OAuth 会话管理。",
    );

  const configCred = resolveOpenApiPair(
    "config",
    s.file.access_key_id,
    s.file.access_key_secret,
    Boolean(s.file.access_key_id || s.file.access_key_secret),
    s.file.security_token,
  );
  if (configCred) return configCred;

  const aliyunCred = resolveOpenApiPair(
    "env",
    s.env.ALIBABA_CLOUD_ACCESS_KEY_ID,
    s.env.ALIBABA_CLOUD_ACCESS_KEY_SECRET,
    Boolean(
      trimNonEmpty(s.env.ALIBABA_CLOUD_ACCESS_KEY_ID) ||
      trimNonEmpty(s.env.ALIBABA_CLOUD_ACCESS_KEY_SECRET),
    ),
    s.env.ALIBABA_CLOUD_SECURITY_TOKEN,
  );
  if (aliyunCred) return aliyunCred;

  throw new CredentialError(
    "missing-openapi-pair",
    "No OpenAPI AK/SK credentials found.",
    "Set BAILIAN_ACCESS_KEY_ID and BAILIAN_ACCESS_KEY_SECRET (or ALIBABA_CLOUD_ACCESS_KEY_ID and ALIBABA_CLOUD_ACCESS_KEY_SECRET), or pass --access-key-id and --access-key-secret.",
  );
}

function resolveOpenApiPair(
  source: OpenApiCredential["source"],
  rawAccessKeyId: string | undefined,
  rawAccessKeySecret: string | undefined,
  provided: boolean,
  rawSecurityToken?: string,
  envPrefix = "ALIBABA_CLOUD",
): OpenApiCredential | undefined {
  if (!provided) return undefined;

  const accessKeyId = trimNonEmpty(rawAccessKeyId);
  const accessKeySecret = trimNonEmpty(rawAccessKeySecret);

  if (!accessKeyId || !accessKeySecret) {
    throw new CredentialError(
      `incomplete-openapi-${source}`,
      "Incomplete OpenAPI AK/SK credentials found.",
      openApiPairHint(source, envPrefix),
    );
  }

  const securityToken = trimNonEmpty(rawSecurityToken);
  return { accessKeyId, accessKeySecret, securityToken, source };
}

function trimNonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function openApiPairHint(source: OpenApiCredential["source"], envPrefix: string): string {
  if (source === "flag") {
    return "Pass both --access-key-id and --access-key-secret, or remove the partial flags to use env/config credentials.";
  }
  if (source === "env") {
    return `Set both ${envPrefix}_ACCESS_KEY_ID and ${envPrefix}_ACCESS_KEY_SECRET, or unset the partial env vars.`;
  }
  return "Save a complete AccessKey ID and secret pair in the selected configuration.";
}

/** Optional consumers can proceed only for known local model connection failures. */
export function describeModelConnectionIssue(
  sources: ResolutionSources,
  error: unknown,
): ModelConnectionIssue | undefined {
  if (error instanceof UnsupportedModelRegionError) return { issue: "unsupported_model_region" };
  if (error instanceof InvalidModelBaseUrlError) {
    const source = resolveModelBaseUrlSource(sources);
    if (source) return { issue: "invalid_model_base_url", source };
  }
  if (error instanceof CredentialError && error.reason === "missing-model-url") {
    const source = resolveApiKeySource(sources);
    if (source) return { issue: "missing_model_base_url", source };
  }
}

/** Full auth snapshot from sources — what would resolve per domain (or undefined). */
export function describeAuthState(s: ResolutionSources): AuthState {
  const state: AuthState = {};
  if (s.file.aliyun_oauth) state.aliyunOAuth = s.file.aliyun_oauth;
  try {
    state.apiKey = resolveApiKey(s);
  } catch (error) {
    const issue = describeModelConnectionIssue(s, error);
    if (issue) state.modelConnectionIssue = issue;
  }
  try {
    state.console = resolveConsole(s);
  } catch {
    /* no console credential */
  }
  try {
    state.openapi = resolveOpenApi(s);
  } catch {
    /* no OpenAPI credential */
  }
  return state;
}
