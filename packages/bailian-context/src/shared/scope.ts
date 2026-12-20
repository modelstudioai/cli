import { ContextError } from "./errors.ts";
import type { PctxConfig, Scope } from "./schemas.ts";

export function resolveAllowedScopes(
  config: PctxConfig,
  hostProfile?: string,
  requestedScope?: Scope,
): Scope[] {
  const profileKey = hostProfile ?? "cli";
  // A change in the owner's default write scope cannot grant private reads to a new host.
  const hostScopes: Scope[] = Object.hasOwn(config.scopes.profiles, profileKey)
    ? config.scopes.profiles[profileKey]
    : [config.v3 ? "default" : config.scopes.default];

  if (!requestedScope) {
    return [...new Set(hostScopes)];
  }

  if (!hostScopes.includes(requestedScope)) {
    throw new ContextError(
      "SCOPE_DENIED",
      `Host profile "${profileKey}" is not permitted to access scope "${requestedScope}". Allowed: [${hostScopes.join(", ")}]`,
      403,
      { hostProfile: profileKey, requestedScope, allowed: hostScopes },
    );
  }

  return [requestedScope];
}

export function isScopeAllowed(allowed: readonly Scope[], scope: Scope): boolean {
  return allowed.includes(scope);
}

/**
 * Check whether an entry with bi-temporal bounds is valid at the requested point in time.
 * When `asOf` is omitted, only currently active entries (`valid_until == null`) are valid.
 */
export function isBiTemporalValid(
  entry: { valid_from?: string; valid_until?: string | null },
  asOf?: string,
): boolean {
  if (!asOf) {
    return !entry.valid_until;
  }
  const targetMs = Date.parse(asOf);
  if (Number.isNaN(targetMs)) {
    throw new ContextError("INVALID_INPUT", `Invalid asOf timestamp: "${asOf}"`, 400);
  }
  if (entry.valid_from) {
    const fromMs = Date.parse(entry.valid_from);
    if (!Number.isNaN(fromMs) && fromMs > targetMs) {
      return false;
    }
  }
  if (entry.valid_until) {
    const untilMs = Date.parse(entry.valid_until);
    if (!Number.isNaN(untilMs) && untilMs <= targetMs) {
      return false;
    }
  }
  return true;
}
