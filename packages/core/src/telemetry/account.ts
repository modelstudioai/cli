import { createOpenApiCredentialProvider } from "../auth/openapi-provider.ts";
import { validateConsoleAccessToken } from "../auth/refresh-token.ts";
import { mutateConfigFile, readConfigFile, type ResolutionSources } from "../config/loader.ts";
import { getConfigPath } from "../config/paths.ts";
import {
  openApiAccountBinding,
  sameConsoleScope,
  telemetryAccountBinding,
  telemetryConsoleScope,
} from "../config/telemetry-account.ts";
import type { ConsoleCredential, OpenApiCredential } from "../auth/types.ts";
import type { Identity } from "../config/schema.ts";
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
    requireVerifiedModelKey,
  }: {
    identity: Identity;
    site: TelemetrySite;
    allowBackfill: boolean;
    credential?: ConsoleCredential;
    requireVerifiedModelKey?: boolean;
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
    (flags.consoleRegion && flags.consoleRegion !== scope.region) ||
    (flags.consoleSwitchAgent && flags.consoleSwitchAgent !== scope.switchAgent)
  )
    return undefined;
  if (
    effectiveCredential &&
    (effectiveCredential.source !== "config" ||
      !sameConsoleScope(effectiveCredential, scope) ||
      (effectiveCredential.method === "aliyun-oauth"
        ? effectiveCredential.sessionRef !== file.aliyun_oauth?.session_ref
        : effectiveCredential.token !== file.access_token?.trim()))
  )
    return undefined;
  if (requireVerifiedModelKey && !file._telemetry_account?.modelKeyVerified) return undefined;
  if (file._telemetry_account?.uid) return file._telemetry_account.uid;
  if (!allowBackfill || (file._telemetry_account?.retryAfter ?? 0) > Date.now()) return undefined;

  const credential =
    effectiveCredential ??
    (file.aliyun_oauth?.console_enabled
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
    validateConsoleAccessToken(credential, { preControlPlane, timeout: LOOKUP_TIMEOUT_SEC }),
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

/** Reserve a best-effort lookup across concurrent CLI commands without holding a lock over I/O. */
async function resolveBoundAccount(
  sources: ResolutionSources,
  field: "_telemetry_account" | "_telemetry_openapi",
  binding: string,
  bindingFor: (file: ResolutionSources["file"]) => string | undefined,
  lookup: () => Promise<string | undefined>,
): Promise<string | undefined> {
  const { configName, preControlPlane } = sources;
  const path = sources.configPath ?? getConfigPath(preControlPlane);
  const file = readConfigFile(configName, path);
  if (file.telemetry === false || bindingFor(file) !== binding) return undefined;
  const cached = file[field];
  if (cached?.binding === binding) {
    if (cached.uid) return cached.uid;
    if ((cached.retryAfter ?? 0) > Date.now()) return undefined;
  }
  const retryAfter = Date.now() + RETRY_INTERVAL_MS;
  const options = { path, lockTimeoutMs: CONFIG_LOCK_TIMEOUT_MS };
  const reserved = await mutateConfigFile(
    (current) => {
      if (
        bindingFor(current) !== binding ||
        current.telemetry === false ||
        (current[field]?.binding === binding &&
          (current[field]?.uid || (current[field]?.retryAfter ?? 0) > Date.now()))
      )
        return undefined;
      const existing = current[field];
      const modelKeyVerified = existing?.binding === binding && existing.modelKeyVerified;
      return {
        ...current,
        [field]: { binding, retryAfter, ...(modelKeyVerified ? { modelKeyVerified } : {}) },
      };
    },
    configName,
    options,
  );
  if (!reserved) return undefined;

  const uid = await lookup();
  if (!uid) return undefined;
  const saved = await mutateConfigFile(
    (current) => {
      if (
        bindingFor(current) !== binding ||
        current.telemetry === false ||
        current[field]?.binding !== binding ||
        current[field]?.retryAfter !== retryAfter
      )
        return undefined;
      return { ...current, [field]: { ...current[field], uid, binding, retryAfter: undefined } };
    },
    configName,
    options,
  );
  return saved ? uid : undefined;
}
