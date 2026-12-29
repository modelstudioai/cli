import type { Identity, Settings } from "bailian-cli-core";
import { doctorCommand, doctorProfileArgs } from "./formatting.ts";

/** The login modes this CLI can suggest as recovery. */
export type LoginMode = "--api-key <key>" | "--console" | "--oauth" | "--open-api";

/**
 * A copy-paste `auth login` instruction that lands on the account this run measured.
 *
 * `--config` is what separates a named Profile from whichever Profile happens to be
 * active, and the Console domain must repeat the site that was probed: without them
 * a reader following the advice re-signs a *different* account while the report still
 * describes the one it just measured. The suggestion only pins values the run
 * resolved, so a default run keeps producing the plain command.
 *
 * Deliberately narrower than `commandTargetArgs`: `auth login` accepts neither
 * `--workspace-id` nor `--console-switch-agent`, so emitting them would suggest a
 * command that fails its own flag validation. A mode is mandatory for the same
 * reason — bare `auth login` rejects itself.
 */
export function loginRecoveryCommand(
  identity: Identity,
  target: Pick<Settings, "configName" | "recoveryConfigName" | "consoleSite">,
  mode: LoginMode,
): string {
  const consoleDomain = mode === "--console" || mode === "--oauth";
  const args = consoleDomain && target.consoleSite ? ["--console-site", target.consoleSite] : [];
  let safeMode: string = mode;
  if (mode === "--api-key <key>") {
    const windows = process.platform === "win32";
    if (windows) safeMode = "--api-key KEY_REQUIRES_REENTRY";
    if ((target.recoveryConfigName ?? target.configName) !== "token-plan") {
      safeMode += windows ? " --base-url URL_REQUIRES_REENTRY" : " --base-url <url>";
    }
  }
  return doctorCommand(
    identity,
    `auth login ${safeMode}`,
    [...args, ...doctorProfileArgs(target)],
    process.platform,
  );
}
