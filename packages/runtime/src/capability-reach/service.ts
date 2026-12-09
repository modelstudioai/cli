import {
  capabilityIdForCommandPath,
  claimReachTouch,
  clearInstallPending,
  computeCapabilityDelta,
  deltaEntries,
  digestCatalog,
  formatCommand,
  hasInstallPending,
  markInstallPending,
  pickFirstRunEntries,
  pickNextStepEntries,
  readCapabilitySnapshot,
  writeCapabilitySnapshot,
  type CapabilityCatalog,
  type CapabilityEntry,
  type CapabilityListViewData,
  type CapabilityReachAccess,
  type Identity,
  type ReachClaim,
  type ReachItemView,
  type UpdateMode,
} from "bailian-cli-core";

/**
 * Runtime facade for capability reach.
 *
 * The source of truth is the list snapshot shipped with the release (offline-readable,
 * hard-locked to the installed version). This class only claims one reach opportunity and
 * renders entries into executable commands for the current product; it never copies the
 * list and never invents capabilities from memory. All ledger reads and writes go through
 * core's pure logic layer.
 */
export class CapabilityReachService implements CapabilityReachAccess {
  constructor(
    readonly identity: Identity,
    readonly catalog: CapabilityCatalog,
  ) {}

  get version(): string {
    return this.catalog.version;
  }

  get readCommand(): string {
    return formatCommand(this.identity, "capability list");
  }

  /** The entry is filled by the runtime for the installed version: the bin prefix comes from identity, arguments only from template placeholders. */
  renderEntry(entry: CapabilityEntry): string {
    const invocation = formatCommand(this.identity, entry.commandPath);
    return entry.argTemplate ? `${invocation} ${entry.argTemplate}` : invocation;
  }

  toView(entry: CapabilityEntry): ReachItemView {
    return {
      id: entry.id,
      name: entry.name,
      summary: entry.summary,
      entry: this.renderEntry(entry),
      ...(entry.t1Rank === undefined ? {} : { t1Rank: entry.t1Rank }),
    };
  }

  list(): CapabilityListViewData {
    // Establish the diff baseline on first read; an existing baseline is never overwritten, or pending history would be erased.
    this.initBaseline();
    return {
      version: this.catalog.version,
      readCommand: this.readCommand,
      items: this.catalog.entries.map((entry) => this.toView(entry)),
    };
  }

  /** Existing-user migration: with no trustworthy old snapshot only the current baseline is created, never a fabricated delta. */
  initBaseline(): void {
    if (!readCapabilitySnapshot()) writeCapabilitySnapshot(digestCatalog(this.catalog));
  }

  /** T1: first successful install on this machine, once. Content is fixed to the entries product marked with a first-run slot. */
  claimInstall(): ReachClaim {
    const entries = pickFirstRunEntries(this.catalog);
    if (entries.length === 0) return { status: "none", reason: "unavailable" };
    if (!claimReachTouch("t1", "install")) return { status: "none", reason: "already-given" };
    // Persist the baseline at install time: the real main path is install -> ordinary commands -> upgrade,
    // and if only the read entries wrote the baseline, the first upgrade delta would be silently lost.
    this.initBaseline();
    return { status: "granted", trigger: "t1", items: entries.map((entry) => this.toView(entry)) };
  }

  /**
   * Park T1 when the install-time surface cannot deliver it (npm hides lifecycle-script output,
   * or nobody is watching). The diff baseline still goes to disk, or the first upgrade after this
   * install would have no older snapshot to diff and its delta would be silently lost.
   */
  deferInstall(): void {
    markInstallPending();
    this.initBaseline();
  }

  /** Whether a parked T1 is waiting for a surface a human can actually read. */
  hasDeferredInstall(): boolean {
    return hasInstallPending();
  }

  /** Called once the parked T1 was claimed, delivered or lost, so it never fires again. */
  clearDeferredInstall(): void {
    clearInstallPending();
  }

  /** T2: once per machine per capability type. Subcommands under the same capability share that single opportunity. */
  claimFirstUse(commandPath: string): ReachClaim {
    const capabilityId = capabilityIdForCommandPath(this.catalog, commandPath);
    if (!capabilityId) return { status: "none", reason: "unknown-capability" };
    if (!claimReachTouch("used", capabilityId)) {
      return { status: "none", reason: "already-given" };
    }
    const entries = pickNextStepEntries(this.catalog, capabilityId);
    // Claiming a touch already writes into the ledger, so the baseline rides along on the same
    // occasion instead of adding a new write point. Without it, the first upgrade after this
    // version would have no older snapshot to diff and its delta would be silently lost.
    this.initBaseline();
    if (entries.length === 0) return { status: "none", reason: "nothing-to-show" };
    return {
      status: "granted",
      trigger: "t2",
      focusId: capabilityId,
      items: entries.map((entry) => this.toView(entry)),
    };
  }

  /**
   * T3: once per target version, delta only.
   *
   * `disabled` neither shows nor records anything. An empty delta (no capability change in
   * this version) advances the baseline and stays silent. The baseline is pushed to the new
   * version only after a successful claim, which keeps "given counts as delivered" true and
   * prevents a repeat.
   */
  claimUpdates(updateMode: UpdateMode): ReachClaim {
    if (updateMode === "disabled") return { status: "none", reason: "suppressed" };

    const snapshot = readCapabilitySnapshot();
    if (!snapshot) {
      this.initBaseline();
      return { status: "none", reason: "no-delta" };
    }

    const delta = computeCapabilityDelta(this.catalog, snapshot);
    if (!delta) {
      // Nothing comparable: advance the baseline to the current snapshot instead of re-diffing stale data on every call.
      if (snapshot.version !== this.catalog.version) {
        writeCapabilitySnapshot(digestCatalog(this.catalog));
      }
      return { status: "none", reason: "no-delta" };
    }

    if (!claimReachTouch("given", delta.toVersion)) {
      // Self-heal: the marker exists but the baseline did not advance (the process died between the two
      // steps, or the snapshot write failed). Without this, the next version diffs against an even older
      // snapshot and already-shown changes reappear.
      if (snapshot.version !== this.catalog.version) {
        writeCapabilitySnapshot(digestCatalog(this.catalog));
      }
      return { status: "none", reason: "already-given" };
    }
    writeCapabilitySnapshot(digestCatalog(this.catalog));
    const resolved = deltaEntries(this.catalog, delta);
    if (resolved.length === 0) return { status: "none", reason: "nothing-to-show" };

    return {
      status: "granted",
      trigger: "t3",
      delta,
      items: resolved.map(({ entry }) => this.toView(entry)),
    };
  }
}
