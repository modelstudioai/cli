import { createOpenApiCredentialProvider } from "../auth/openapi-provider.ts";
import { validateConsoleAccessToken } from "../auth/refresh-token.ts";
import { mutateConfigFile, readConfigFile, type ResolutionSources } from "../config/loader.ts";
import { getConfigPath } from "../config/paths.ts";
import { telemetryAccountBinding, telemetryConsoleScope } from "../config/telemetry-account.ts";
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
  }: {
    identity: Identity;
    site: TelemetrySite;
    allowBackfill: boolean;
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
  if (file._telemetry_account?.uid) return file._telemetry_account.uid;
  if (!allowBackfill || (file._telemetry_account?.retryAfter ?? 0) > Date.now()) return undefined;

  const credential = file.aliyun_oauth?.console_enabled
    ? await createOpenApiCredentialProvider(
        { ...sources, file },
        {
          identity,
          timeout: LOOKUP_TIMEOUT_SEC,
        },
      ).getConsoleCredential(scope)
    : { ...scope, token: file.access_token?.trim() };
  if (!credential?.token) return undefined;

  // Reserve an attempt under the existing config lock before making the network call.
  const retryAfter = Date.now() + RETRY_INTERVAL_MS;
  const options = { path, lockTimeoutMs: CONFIG_LOCK_TIMEOUT_MS };
  const reserved = await mutateConfigFile(
    (current) => {
      if (
        telemetryAccountBinding(current) !== binding ||
        current.telemetry === false ||
        current._telemetry_account?.uid ||
        (current._telemetry_account?.retryAfter ?? 0) > Date.now()
      )
        return undefined;
      return { ...current, _telemetry_account: { binding, retryAfter } };
    },
    configName,
    options,
  );
  if (!reserved) return undefined;

  const uid = await validateConsoleAccessToken(credential, {
    preControlPlane,
    timeout: LOOKUP_TIMEOUT_SEC,
  });
  if (!uid) return undefined;
  const saved = await mutateConfigFile(
    (current) => {
      if (
        telemetryAccountBinding(current) !== binding ||
        current.telemetry === false ||
        current._telemetry_account?.retryAfter !== retryAfter
      )
        return undefined;
      return { ...current, _telemetry_account: { uid, binding } };
    },
    configName,
    options,
  );
  return saved ? uid : undefined;
}
