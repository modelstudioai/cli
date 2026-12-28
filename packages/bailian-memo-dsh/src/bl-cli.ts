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
    // Earlier CLI releases kept the auto-created endpoint only in the key's binding.
    const bound = record._model_key_origin as Record<string, unknown> | undefined;
    const url =
      record.base_url ??
      (bound?.origin === "https://dashscope.aliyuncs.com" &&
      bound.binding === createHash("sha256").update(apiKey).digest("hex")
        ? bound.workspaceOrigin
        : undefined);
    if (typeof url !== "string") return {};
    const origin = url.trim().toLowerCase().replace(/\/$/, "");
    const suffix = "." + DEFAULT_ENDPOINT_HOST;
    if (!origin.startsWith("https://") || !origin.endsWith(suffix)) return {};
    const workspaceId = origin.slice("https://".length, -suffix.length);
    if (!(/^[a-z0-9_-]+$/.test(workspaceId) && !/^(trial|token-plan)$/.test(workspaceId)))
      return {};
    return { apiKey, workspaceId };
  } catch {
    return {};
  }
}
