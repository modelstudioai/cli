import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getConfigDir } from "../config/paths.ts";
import type { CapabilitySnapshot } from "./types.ts";

/** Reach ledger directory. Completely separate from telemetry's install.json / first-install-reported.json. */
const REACH_DIR_NAME = "capability-reach";
const SNAPSHOT_FILE_NAME = "snapshot.json";

/** Kind of a single reach opportunity. */
export type ReachTouchKind = "t1" | "used" | "given" | "pending";

function reachPath(...segments: string[]): string {
  return join(getConfigDir(), REACH_DIR_NAME, ...segments);
}

/**
 * Readable prefix plus a stable hash forms the file name: odd characters in an id or
 * version can never produce a broken file name, and the same input always yields the
 * same key, so "already delivered" records stay consistent across hosts and install channels.
 */
function touchFileName(kind: ReachTouchKind, value: string): string {
  const readable = value
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/^[.-]+/, "")
    .slice(0, 48);
  const digest = createHash("sha256").update(value).digest("hex").slice(0, 16);
  return `${kind}-${readable || "unnamed"}-${digest}.json`;
}

function touchPath(kind: ReachTouchKind, value: string): string {
  if (kind === "t1") return reachPath("t1.json");
  return reachPath(kind, touchFileName(kind, value));
}

/**
 * Claim one reach opportunity by exclusively creating its marker file.
 *
 * `wx` collapses "has this been delivered?" and "mark it delivered" into one atomic
 * action, so of two concurrent surfaces (host session vs plain terminal) exactly one
 * wins, with no extra lock. Any write failure returns false and is treated as "not
 * delivered" — better to skip one suggestion than to repeat one.
 */
export function claimReachTouch(kind: ReachTouchKind, value: string): boolean {
  const file = touchPath(kind, value);
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(
      file,
      `${JSON.stringify({ claimed_at: new Date().toISOString(), kind, value }, null, 2)}\n`,
      { flag: "wx", mode: 0o600 },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * An install-time T1 that no surface could deliver is parked here instead of claimed, so the
 * first occasion a human can actually read still has its one chance. "Attempted" is not
 * "delivered": burning the opportunity on output npm hides destroys the information outright.
 */
const INSTALL_PENDING_VALUE = "install";

/** Park the undelivered install reach. False when a pending record already exists (reinstall). */
export function markInstallPending(): boolean {
  return claimReachTouch("pending", INSTALL_PENDING_VALUE);
}

/** Whether an install reach is parked. Read-only: this must never create the ledger directory. */
export function hasInstallPending(): boolean {
  try {
    return existsSync(touchPath("pending", INSTALL_PENDING_VALUE));
  } catch {
    return false;
  }
}

/**
 * Drop the pending record once the reach has been claimed, lost or delivered. Without this a
 * machine whose T1 marker lives elsewhere would retry on every command.
 */
export function clearInstallPending(): void {
  try {
    rmSync(touchPath("pending", INSTALL_PENDING_VALUE), { force: true });
  } catch {
    /* a leftover pending record only means one more silent retry */
  }
}

function isSnapshot(value: unknown): value is CapabilitySnapshot {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.version !== "string" || !record.version) return false;
  if (typeof record.digests !== "object" || record.digests === null) return false;
  return Object.values(record.digests).every((digest) => typeof digest === "string");
}

/** Read the last compared snapshot digest; missing or unrecognized shapes return undefined (baseline only, never fabricated history). */
export function readCapabilitySnapshot(): CapabilitySnapshot | undefined {
  let raw: string;
  try {
    raw = readFileSync(reachPath(SNAPSHOT_FILE_NAME), "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isSnapshot(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Write the snapshot digest atomically: same-volume temp file, then rename.
 *
 * A half-written snapshot fails to parse and is treated as "no history", which lets the
 * next read overwrite the baseline and erase an unclaimed delta. Rename keeps the file
 * either the old digest or the new one, never neither. Failure returns false silently.
 */
export function writeCapabilitySnapshot(snapshot: CapabilitySnapshot): boolean {
  const file = reachPath(SNAPSHOT_FILE_NAME);
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  } catch {
    return false;
  }
  const temporaryPath = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporaryPath, file);
    return true;
  } catch {
    return false;
  } finally {
    try {
      if (existsSync(temporaryPath)) rmSync(temporaryPath, { force: true });
    } catch {
      /* a leftover temp file must not change the write result */
    }
  }
}
