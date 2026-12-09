import { REACH_PUSH_LIMIT, REACH_T2_LIMIT } from "./types.ts";
import type { CapabilityCatalog, CapabilityEntry, ReachDelta } from "./types.ts";
import { findCapabilityEntry } from "./delta.ts";

/**
 * T1 answers "what can this do for me": the content is fixed to the entries product
 * marked with t1Rank. A host does not re-pick, it only renders the marks; marks beyond
 * the hard cap are not shown at all.
 */
export function pickFirstRunEntries(catalog: CapabilityCatalog): CapabilityEntry[] {
  return catalog.entries
    .filter((entry) => entry.t1Rank !== undefined)
    .sort((left, right) => (left.t1Rank ?? 0) - (right.t1Rank ?? 0))
    .slice(0, REACH_PUSH_LIMIT);
}

/**
 * T2 answers "what comes after this step": only other entries are picked, never
 * subcommands under the same entry. Adjacency is organized by the host over the list
 * it read; the terminal fallback takes the first few entries in list order. 3 is a
 * suggestion cap, not a quota — lay fewer when fewer adjacent entries qualify.
 */
export function pickNextStepEntries(
  catalog: CapabilityCatalog,
  focusId: string,
): CapabilityEntry[] {
  return catalog.entries.filter((entry) => entry.id !== focusId).slice(0, REACH_T2_LIMIT);
}

/** Every command-path prefix an entry owns, including its representative path. */
export function entryPrefixes(entry: CapabilityEntry): string[] {
  return [entry.commandPath, ...(entry.matchPrefixes ?? [])]
    .map((prefix) => prefix.trim().replace(/\s+/g, " "))
    .filter((prefix) => prefix.length > 0);
}

/**
 * Map the command path actually run in this invocation to an entry id (one entry = one type).
 *
 * Matching is by **longest declared prefix**, not exact equality: `finetune rl get` must count
 * as a first use of the reinforcement-learning type even though only `finetune rl run` is the
 * representative entry. A group prefix (`finetune`) and a more specific one (`finetune rl`)
 * can coexist because the longest match wins.
 */
export function capabilityIdForCommandPath(
  catalog: CapabilityCatalog,
  commandPath: string,
): string | undefined {
  const normalized = commandPath.trim().replace(/\s+/g, " ");
  if (!normalized) return undefined;

  let matchedId: string | undefined;
  let matchedLength = -1;
  for (const entry of catalog.entries) {
    for (const prefix of entryPrefixes(entry)) {
      const isMatch = normalized === prefix || normalized.startsWith(`${prefix} `);
      if (!isMatch) continue;
      // A longer declared prefix is a more specific capability; ties keep first-wins order.
      if (prefix.length > matchedLength) {
        matchedId = entry.id;
        matchedLength = prefix.length;
      }
    }
  }
  return matchedId;
}

/**
 * Map delta items back to list entries.
 *
 * Deliberately **not** capped: an explicit pull must see the whole delta. The proactive
 * cap is applied where the terminal block is rendered, not here, so entries past the cap
 * stay reachable instead of being silently consumed by the claim.
 */
export function deltaEntries(
  catalog: CapabilityCatalog,
  delta: ReachDelta,
): { entry: CapabilityEntry; item: ReachDelta["items"][number] }[] {
  const resolved: { entry: CapabilityEntry; item: ReachDelta["items"][number] }[] = [];
  for (const item of delta.items) {
    const entry = findCapabilityEntry(catalog, item.id);
    if (!entry) continue;
    resolved.push({ entry, item });
  }
  return resolved;
}
