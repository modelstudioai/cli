import { createHash } from "node:crypto";
/**
 * Host-side bridge to the locally installed `bl` CLI (bailian-cli): reads the
 * credentials an earlier `bl auth login` already stored, so a user who has
 * already set the CLI up does not have to configure this plugin a second time.
 *
 * Reading the CLI's credential file (`~/.bailian/config.json`) is the only way
 * to obtain the value programmatically — CLI commands mask stored keys on
 * output, so there is nothing to parse from stdout.
 *
 * Starting a login is NOT done through the CLI; see `console-login.ts`.
 */

import { KB_ENDPOINT_HOST, isWorkspaceLabel } from "./endpoints.js";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The two values this plugin can adopt from the bl CLI credential file. */
export interface BlCliConfig {
  /** DashScope api key (`api_key`, active profile). */
  apiKey?: string;
  /** Beijing model endpoint label, independent of Console resource scope. */
  workspaceId?: string;
}

/** Default location of the bl CLI credential file (named profiles are root-level blocks). */
export function blCliConfigPath(): string {
  return join(homedir(), ".bailian", "config.json");
}

/**
 * Read the api key and workspace id from the bl CLI credential file.
 * Best-effort: a missing, unreadable, or malformed file reads as empty —
 * callers treat that the same as "the CLI has not logged in yet".
 * @param configPath - override for tests; defaults to `~/.bailian/config.json`.
 * @returns the values found; fields are absent rather than blank.
 */
export function readBlCliConfig(configPath = blCliConfigPath()): BlCliConfig {
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const root = parsed as Record<string, unknown>;
    const selected =
      typeof root.active_config === "string" &&
      root.active_config !== "" &&
      root.active_config !== "default"
        ? root[root.active_config]
        : root;
    if (typeof selected !== "object" || selected === null || Array.isArray(selected)) return {};
    const record = selected as Record<string, unknown>;
    const key = record.api_key;
    if (typeof key !== "string" || !key.trim() || key.trim().startsWith("sk-sp-")) return {};
    const apiKey = key.trim();
    // A standalone plugin can import only a Beijing pair from this one Profile.
    let url = record.base_url;
    const publicOrigin = "https://dashscope.aliyuncs.com";
    if (
      url === undefined ||
      (typeof url === "string" && url.trim().replace(/\/$/, "") === publicOrigin)
    ) {
      const bound = record._model_key_origin as Record<string, unknown> | undefined;
      if (bound) {
        if (
          bound.origin !== publicOrigin ||
          bound.binding !== createHash("sha256").update(apiKey).digest("hex")
        )
          return {};
        url = bound.workspaceOrigin;
      } else {
        const oauth = record.aliyun_oauth as Record<string, unknown> | undefined;
        if (
          [record, ...(oauth?.console_enabled ? [oauth] : [])].some(
            (scope) =>
              scope.console_site === "international" ||
              (scope.console_region && scope.console_region !== "cn-beijing"),
          )
        )
          return {};
        url = undefined;
      }
      if (url === undefined) {
        const id = bound?.workspaceId ?? record.workspace_id;
        const legacyId = typeof id === "string" && id.trim();
        return legacyId && isWorkspaceLabel(legacyId) ? { apiKey, workspaceId: legacyId } : {};
      }
    }
    if (typeof url !== "string") return {};
    const origin = url.trim().toLowerCase().replace(/\/$/, "");
    const suffix = "." + KB_ENDPOINT_HOST;
    if (!origin.startsWith("https://") || !origin.endsWith(suffix)) return {};
    const workspaceId = origin.slice("https://".length, -suffix.length);
    if (!isWorkspaceLabel(workspaceId)) return {};
    return { apiKey, workspaceId };
  } catch {
    return {};
  }
}
