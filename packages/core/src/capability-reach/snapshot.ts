import { createHash } from "node:crypto";
import type { LocalizedText } from "../types/command.ts";
import type { CapabilityCatalog, CapabilityEntry, CapabilitySnapshot } from "./types.ts";

/**
 * Purpose fingerprint: the one-sentence purpose in both locales only, excluding the
 * capability name and ordering. Renaming, reordering or rewording an entry can never
 * be mistaken for a capability change; only a genuinely changed purpose can.
 */
export function summaryDigest(summary: LocalizedText): string {
  const normalized =
    typeof summary === "string" ? summary : `${summary["en-US"]}\u0000${summary["zh-CN"]}`;
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

export function entryDigest(entry: CapabilityEntry): string {
  return summaryDigest(entry.summary);
}

/** Fold the current list into a comparable digest, used as the baseline for the next upgrade diff. */
export function digestCatalog(catalog: CapabilityCatalog): CapabilitySnapshot {
  const digests: Record<string, string> = {};
  for (const entry of catalog.entries) digests[entry.id] = entryDigest(entry);
  return { version: catalog.version, digests };
}
