import type { LocalizedText } from "../types/command.ts";
import { entryDigest } from "./snapshot.ts";
import type {
  CapabilityCatalog,
  CapabilityEntry,
  CapabilitySnapshot,
  ReachDelta,
  ReachDeltaItem,
} from "./types.ts";

/** Fallback note used when a newly added entry carries no change note of its own. */
const ADDED_NOTE: LocalizedText = {
  "en-US": "New capability in this version",
  "zh-CN": "本版新增能力",
};

export function findCapabilityEntry(
  catalog: CapabilityCatalog,
  id: string,
): CapabilityEntry | undefined {
  return catalog.entries.find((entry) => entry.id === id);
}

/**
 * The CLI derives the delta by diffing two version snapshots; it is not a second
 * list maintained in parallel.
 *
 * Rules, deliberately conservative:
 * - an id missing from the old digest → added
 * - same id, purpose fingerprint changed and this version carries a changeNote → changed
 * - same id without a changeNote → treated as a rename or translation polish, not a capability change
 * - ids removed from the old snapshot (deprecated) never enter the delta and are never suggested
 *
 * Returns null — i.e. stays silent — when there is no trustworthy old snapshot (existing-user
 * migration), when the versions match, or when the delta is empty.
 */
export function computeCapabilityDelta(
  catalog: CapabilityCatalog,
  snapshot: CapabilitySnapshot | undefined,
): ReachDelta | null {
  if (!snapshot) return null;
  if (snapshot.version === catalog.version) return null;

  const items: ReachDeltaItem[] = [];
  for (const entry of catalog.entries) {
    const previous = snapshot.digests[entry.id];
    if (previous === undefined) {
      items.push({ id: entry.id, kind: "added", note: entry.changeNote ?? ADDED_NOTE });
      continue;
    }
    if (previous !== entryDigest(entry) && entry.changeNote) {
      items.push({ id: entry.id, kind: "changed", note: entry.changeNote });
    }
  }

  if (items.length === 0) return null;
  return { fromVersion: snapshot.version, toVersion: catalog.version, items };
}
