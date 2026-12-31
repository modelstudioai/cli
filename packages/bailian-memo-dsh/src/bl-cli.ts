import { createHash } from "node:crypto";
import { DEFAULT_ENDPOINT_HOST } from "./endpoints.js";
/**
 * Best-effort read of ~/.bailian/config.json for one-time credential/workspace seed.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface BlCliConfigSeed {
  apiKey?: string;
  workspaceId?: string;
}

export function readBlCliConfig(home: string = homedir()): BlCliConfigSeed {
  try {
    const text = readFileSync(join(home, ".bailian", "config.json"), "utf8");
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const activeName = parsed.active_config;
    const selected =
      typeof activeName === "string" && activeName !== "" && activeName !== "default"
        ? parsed[activeName]
        : parsed;
    if (!selected || typeof selected !== "object") return {};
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
    const suffix = "." + DEFAULT_ENDPOINT_HOST;
    if (!origin.startsWith("https://") || !origin.endsWith(suffix)) return {};
    const workspaceId = origin.slice("https://".length, -suffix.length);
    if (!isWorkspaceLabel(workspaceId)) return {};
    return { apiKey, workspaceId };
  } catch {
    return {};
  }
}

function isWorkspaceLabel(value: string): boolean {
  return /^[a-z0-9_-]+$/i.test(value) && !/^(trial|token-plan)$/i.test(value);
}
