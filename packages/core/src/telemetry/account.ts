import { activeConsoleOAuth } from "../auth/console-token.ts";
import { createOpenApiCredentialProvider } from "../auth/openapi-provider.ts";
import { validateConsoleAccessToken } from "../auth/refresh-token.ts";
import {
  mutateConfigFile,
  normalizeConfigName,
  readConfigFile,
  type ResolutionSources,
} from "../config/loader.ts";
import { getConfigPath } from "../config/paths.ts";
import {
  openApiAccountBinding,
  sameConsoleAccountScope,
  telemetryAccountBinding,
  telemetryConsoleScope,
} from "../config/telemetry-account.ts";
import type { ConsoleCredential, OpenApiCredential } from "../auth/types.ts";
import type { ConfigFile, Identity } from "../config/schema.ts";
import { withFileLock } from "../utils/file-lock.ts";
import type { TelemetrySite } from "./site.ts";

const LOOKUP_TIMEOUT_SEC = 1;
const CONFIG_LOCK_TIMEOUT_MS = 100;
const RETRY_INTERVAL_MS = 15 * 60 * 1000;

/** Resolve attribution while the selected Profile still matches the command's starting identity. */
export async function resolveTelemetryAccountUid(
  sources: ResolutionSources,
  {
    identity,
    site,
    allowBackfill,
    credential: effectiveCredential,
  }: {
    identity: Identity;
    site: TelemetrySite;
    allowBackfill: boolean;
    credential?: ConsoleCredential;
  },
): Promise<string | undefined> {
  const { configName, preControlPlane, flags } = sources;
  const path = sources.configPath ?? getConfigPath(preControlPlane);
  const file = readConfigFile(configName, path);
  const scope = telemetryConsoleScope(file);
  const binding = telemetryAccountBinding(file);
  if (
    !binding ||
    binding !== telemetryAccountBinding(sources.file) ||
    file.telemetry === false ||
    site !== scope.site ||
    (file.console_site && file.console_site !== scope.site) ||
    (file.console_region && file.console_region !== scope.region) ||
    (flags.consoleSite && flags.consoleSite !== scope.site) ||
    (flags.consoleRegion && flags.consoleRegion !== scope.region)
  )
    return undefined;
  if (
    effectiveCredential &&
    (effectiveCredential.source !== "config" ||
      !sameConsoleAccountScope(effectiveCredential, scope) ||
      // Older Profiles can contain a legacy token beside an OAuth-bound UID.
      (effectiveCredential.method === "aliyun-oauth") !== Boolean(activeConsoleOAuth(file)) ||
      (effectiveCredential.method === "aliyun-oauth"
        ? effectiveCredential.sessionRef !== file.aliyun_oauth?.session_ref
        : effectiveCredential.token !== file.access_token?.trim()))
  )
    return undefined;
  if (file._telemetry_account?.uid) return file._telemetry_account.uid;
  if (!allowBackfill || (file._telemetry_account?.retryAfter ?? 0) > Date.now()) return undefined;

  const credential =
    effectiveCredential ??
    (activeConsoleOAuth(file)
      ? await createOpenApiCredentialProvider(
          { ...sources, file },
          {
            identity,
            timeout: LOOKUP_TIMEOUT_SEC,
          },
        ).getConsoleCredential(scope)
      : { ...scope, token: file.access_token?.trim() });
  if (!credential?.token) return undefined;

  return resolveBoundAccount(sources, "_telemetry_account", binding, telemetryAccountBinding, () =>
    validateConsoleAccessToken(
      credential,
      { preControlPlane, timeout: LOOKUP_TIMEOUT_SEC },
      { identity },
    ),
  );
}

/** Resolve the account of the actual OpenAPI signer, independently of Console/Key attribution. */
export async function resolveOpenApiAccountUid(
  sources: ResolutionSources,
  credential: OpenApiCredential,
  lookup: () => Promise<string | undefined>,
): Promise<string | undefined> {
  if (sources.preControlPlane) return undefined;
  if (credential.source !== "config") return lookup();
  const bindingFor = (file: ResolutionSources["file"]) => openApiAccountBinding(file, credential);
  const binding = bindingFor(sources.file);
  return binding && resolveBoundAccount(sources, "_telemetry_openapi", binding, bindingFor, lookup);
}

/** Serialize lookup per credential with a recoverable lock distinct from the config lock. */
async function resolveBoundAccount(
  sources: ResolutionSources,
  field: "_telemetry_account" | "_telemetry_openapi",
  binding: string,
  bindingFor: (file: ResolutionSources["file"]) => string | undefined,
  lookup: () => Promise<string | undefined>,
): Promise<string | undefined> {
  const { configName, preControlPlane } = sources;
  const path = sources.configPath ?? getConfigPath(preControlPlane);
  const isBound = (file: ConfigFile) => file.telemetry !== false && bindingFor(file) === binding;
  const cachedAccount = (file: ConfigFile) => {
    const entry = file[field];
    return entry?.binding === binding && (entry.uid || (entry.retryAfter ?? 0) > Date.now())
      ? entry
      : undefined;
  };

  const file = readConfigFile(configName, path);
  if (!isBound(file)) return undefined;
  const cached = cachedAccount(file);
  if (cached) return cached.uid;

  const profile = normalizeConfigName(configName) ?? "default";
  // A process can disappear mid-lookup. Only a completed attempt may set retryAfter.
  return withFileLock(
    `${path}.uid-${profile}-${field}-${binding}.lock`,
    async () => {
      const current = readConfigFile(configName, path);
      if (!isBound(current)) return undefined;
      const cached = cachedAccount(current);
      if (cached) return cached.uid;

      let uid: string | undefined;
      try {
        uid = await lookup();
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return undefined;
      }

      const result = uid
        ? { binding, uid }
        : { binding, retryAfter: Date.now() + RETRY_INTERVAL_MS };
      const saved = await mutateConfigFile(
        (current) => {
          if (!isBound(current) || cachedAccount(current)) return undefined;
          return { ...current, [field]: result };
        },
        configName,
        { path, lockTimeoutMs: CONFIG_LOCK_TIMEOUT_MS },
      );
      return saved ? uid : undefined;
    },
    CONFIG_LOCK_TIMEOUT_MS,
  ).catch(() => undefined);
}
