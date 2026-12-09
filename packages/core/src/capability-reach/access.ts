import type { ReachClaim, ReachItemView, UpdateMode } from "./types.ts";

/** Return view of `bl capability list`: the full list; reading it consumes no reach opportunity. */
export interface CapabilityListViewData {
  readonly version: string;
  readonly readCommand: string;
  readonly items: readonly ReachItemView[];
}

/**
 * Minimum reach surface visible to commands.
 *
 * core must not depend on runtime, so only the contract is declared here; the
 * implementation is the `CapabilityReachService` injected by a product entry and
 * satisfies it structurally. Commands only read the list and claim deltas;
 * proactive lay-out (terminal printing and markers for T1/T2/T3) belongs to the
 * runtime stage.
 */
export interface CapabilityReachAccess {
  readonly version: string;
  /** Full-list read entry, already prefixed for the current product. */
  readonly readCommand: string;
  list(): CapabilityListViewData;
  claimUpdates(updateMode: UpdateMode): ReachClaim;
}
