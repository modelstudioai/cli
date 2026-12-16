import { activeConsoleOAuth } from "./console-token.ts";
import { rewriteUrlForPre } from "../config/control-plane.ts";
import { REGIONS } from "../config/schema.ts";
import { normalizeModelBaseUrl } from "../config/model-base-url.ts";
import type { ResolutionSources } from "../config/loader.ts";
import type {
  ApiKeyCredential,
  ConsoleCredential,
  CredentialSource,
  ModelConnectionProvenance,
  OpenApiCredential,
  AuthState,
} from "./types.ts";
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

/**
 * Winning explicit base_url source (flag > env > file).
 * Undefined means the built-in REGIONS.cn default will be used.
 */
export function resolveModelBaseUrlSource(
  sources: ResolutionSources,
): CredentialSource | undefined {
  if (sources.flags.baseUrl) return "flag";
  if (sources.env.DASHSCOPE_BASE_URL?.trim()) return "env";
  if (sources.file.base_url) return "config";
  return undefined;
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

/**
 * Preserve whether the shared base URL chain selected a configured origin or its default.
 *
 * apiKey commands under BAILIAN_PRE keep `sources.preControlPlane` unset (online
 * Profile) and rely on Client `settings.preControlPlane` + applyPreHost /
 * exportApiCredential for outbound host rewrite. This rewrite only runs when
 * sources themselves carry the pre plane (non-apiKey control-plane loads).
 */
export function resolveModelBaseUrlState(
  sources: ResolutionSources,
  fallback: string = REGIONS.cn,
): { baseUrl: string; baseUrlIsDefault: boolean } {
  const configuredBaseUrl =
    sources.flags.baseUrl || sources.env.DASHSCOPE_BASE_URL || sources.file.base_url;
  const explicitKey = sources.flags.apiKey || sources.env.DASHSCOPE_API_KEY?.trim();
  const provisionedOrigin = explicitKey ? undefined : sources.file._model_key_origin?.origin;
  const baseUrl = normalizeModelBaseUrl(configuredBaseUrl || provisionedOrigin || fallback);
  return {
    baseUrl: sources.preControlPlane ? rewriteUrlForPre(baseUrl) : baseUrl,
    baseUrlIsDefault: !configuredBaseUrl,
  };
}

/** Model-domain baseUrl(flag > env > config file > fallback);无需 key 也可解析。 */
export function resolveModelBaseUrl(s: ResolutionSources, fallback: string = REGIONS.cn): string {
  return resolveModelBaseUrlState(s, fallback).baseUrl;
}

/**
 * Model-domain credential from sources. Priority: `--api-key` flag >
 * `DASHSCOPE_API_KEY` env > config.json `api_key`. baseUrl: flag > env > file > cn.
 */
export function resolveApiKey(s: ResolutionSources): ApiKeyCredential {
  const baseUrl = resolveModelBaseUrl(s);
  if (s.flags.apiKey) return { token: s.flags.apiKey, baseUrl, source: "flag" };
  const envKey = s.env.DASHSCOPE_API_KEY?.trim();
  if (envKey) return { token: envKey, baseUrl, source: "env" };
  if (s.file.api_key) return { token: s.file.api_key, baseUrl, source: "config" };
  throw new CredentialError(
    "missing-api-key",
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
  return {
    token,
    // Reload the same gateway used at issuance so a rejected pre-release token stays rejected.
    ...(s.preControlPlane?.consoleGateway ? { gateway: s.preControlPlane.consoleGateway } : {}),
    region: s.flags.consoleRegion || s.file.console_region || "cn-beijing",
    site: (s.flags.consoleSite as ConsoleCredential["site"]) || s.file.console_site || "domestic",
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

/** Full auth snapshot from sources — what would resolve per domain (or undefined). */
export function describeAuthState(s: ResolutionSources): AuthState {
  const state: AuthState = {};
  if (s.file.aliyun_oauth) state.aliyunOAuth = s.file.aliyun_oauth;
  try {
    state.apiKey = resolveApiKey(s);
  } catch {
    /* no model credential */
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
