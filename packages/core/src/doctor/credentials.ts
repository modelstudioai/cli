/**
 * Credential bridge: inspect both credential domains without throwing and
 * without network. Console counts as resolved when an OAuth session manages it,
 * a legacy access token exists, or an AK/SK pair can be exchanged lazily.
 */
import { activeConsoleOAuth } from "../auth/console-token.ts";
import { resolveApiKey, resolveConsole, resolveOpenApi } from "../auth/resolver.ts";
import { resolveWorkspaceId } from "../config/loader.ts";
import type { ResolutionSources } from "../config/loader.ts";
import type { CredentialState, IdentityView } from "./types.ts";

export function resolveCredentialState(sources: ResolutionSources): CredentialState {
  let apiKey: CredentialState["apiKey"] = "missing";
  try {
    resolveApiKey(sources);
    apiKey = "resolved";
  } catch {
    /* no model credential */
  }
  let consoleStatus: CredentialState["console"] = "missing";
  if (activeConsoleOAuth(sources.file, sources.preControlPlane?.consoleGateway)) {
    consoleStatus = "resolved";
  } else {
    try {
      resolveConsole(sources, { includeLegacyToken: true });
      consoleStatus = "resolved";
    } catch {
      try {
        resolveOpenApi(sources);
        consoleStatus = "resolved";
      } catch {
        /* no console credential in any form */
      }
    }
  }
  return { console: consoleStatus, apiKey };
}

/** Mask an account uid for reports: keep head/tail, never the full value. */
export function maskAccountUid(uid: string): string {
  if (uid.length <= 4) return "****";
  return `${uid.slice(0, 2)}****${uid.slice(-2)}`;
}

export function buildIdentityView(sources: ResolutionSources, accountUid?: string): IdentityView {
  const workspaceId = resolveWorkspaceId(sources);
  const region = sources.flags.consoleRegion || sources.file.console_region;
  const site = sources.flags.consoleSite || sources.file.console_site;
  return {
    profile: sources.configName ?? "default",
    ...(accountUid ? { accountMasked: maskAccountUid(accountUid) } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(site ? { site } : {}),
    ...(region ? { region } : {}),
  };
}
