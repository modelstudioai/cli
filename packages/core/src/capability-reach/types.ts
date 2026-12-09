import type { LocalizedText } from "../types/command.ts";

/**
 * One entry is one capability type. `id` is the stable accounting key across
 * releases: the display name may be reworded per release while the id stays.
 * First-use accounting and dedup key on the id; there is no extra taxonomy.
 */
export interface CapabilityEntry {
  readonly id: string;
  readonly name: LocalizedText;
  readonly summary: LocalizedText;
  /** Product command path without the bin prefix, e.g. `image generate`. */
  readonly commandPath: string;
  /**
   * Additional command-path prefixes owned by this entry, e.g. `finetune rl` for every
   * subcommand of that group. One entry is one capability type, so running any command
   * under a declared prefix counts as the same first use. Matching takes the longest
   * declared prefix, which lets a group entry and a more specific entry coexist.
   */
  readonly matchPrefixes?: readonly string[];
  /** Argument template for the executable entry: placeholders only, never real values or credentials. */
  readonly argTemplate: string;
  /** Fixed first-run slot (1..5) for the T1 overview; absent means the entry is not in T1. */
  readonly t1Rank?: number;
  /** Change note for this version; absent means the purpose did not change (i.e. not a T3 "changed" item). */
  readonly changeNote?: LocalizedText;
}

/** Full capability snapshot shipped with the release; array order is display order, curated per release by product. */
export interface CapabilityCatalog {
  /** CLI version the snapshot belongs to; hard-locked to the installed version. */
  readonly version: string;
  readonly entries: readonly CapabilityEntry[];
}

export type ReachTrigger = "t1" | "t2" | "t3";

/**
 * The three silent-upgrade tiers. Reach only reads the mode and never writes it:
 * the writer belongs to the auto-update project. Until that seam is wired,
 * `bl capability updates` runs on the default tier, and proactive terminal
 * printing of T3 happens only on `notify`.
 */
export const UPDATE_MODES = ["disabled", "automatic", "notify"] as const;
export type UpdateMode = (typeof UPDATE_MODES)[number];
export const DEFAULT_UPDATE_MODE: UpdateMode = "automatic";

/** Rendered entry: `entry` already carries the current product's bin prefix. */
export interface ReachItemView {
  readonly id: string;
  readonly name: LocalizedText;
  readonly summary: LocalizedText;
  readonly entry: string;
  /** Fixed first-run slot (1..5); lets a host know which 5 items a first install should present, without re-picking. */
  readonly t1Rank?: number;
}

export type ReachDeltaKind = "added" | "changed";

export interface ReachDeltaItem {
  readonly id: string;
  readonly kind: ReachDeltaKind;
  readonly note: LocalizedText;
}

/** T3 delta: new capabilities and changed purposes only. Incompatible changes are the auto-update notice's job. */
export interface ReachDelta {
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly items: readonly ReachDeltaItem[];
}

export type ReachSkipReason =
  | "already-given"
  | "no-delta"
  | "suppressed"
  | "unknown-capability"
  | "nothing-to-show"
  | "unavailable"
  /** The install-time surface could not deliver T1, so the opportunity was parked, not burned. */
  | "deferred";

/**
 * Result of one claim. `granted` means this call recorded the trigger as delivered
 * (given counts as seen); afterwards every surface gets `none` + `already-given`
 * for the same trigger.
 */
export type ReachClaim =
  | {
      readonly status: "granted";
      readonly trigger: ReachTrigger;
      readonly items: readonly ReachItemView[];
      readonly delta?: ReachDelta;
      readonly focusId?: string;
    }
  | { readonly status: "none"; readonly reason: ReachSkipReason };

/** Snapshot digest: id → purpose fingerprint only, used to diff T3 across versions. */
export interface CapabilitySnapshot {
  readonly version: string;
  readonly digests: Readonly<Record<string, string>>;
}

/** Hard cap on proactive (pushed) lay-out; an explicit full-list pull is not capped. */
export const REACH_PUSH_LIMIT = 5;
/** T2 is a suggestion cap, not a quota: lay fewer when fewer adjacent entries qualify. Max 3. */
export const REACH_T2_LIMIT = 3;
