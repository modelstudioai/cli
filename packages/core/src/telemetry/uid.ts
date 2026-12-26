import { randomBytes, randomUUID } from "crypto";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { getConfigDir } from "../config/paths.ts";

/** Keep the historical file name for the install UUID reported as AEM `device_id`. */
export const UID_FILE_NAME = "telemetry-uid";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type ReadResult =
  | { kind: "ok"; id: string }
  | { kind: "missing" }
  | { kind: "invalid" }
  | { kind: "unreadable" };

export function getUidPath(): string {
  return join(getConfigDir(), UID_FILE_NAME);
}

function readUidFile(path: string): ReadResult {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { kind: "missing" }
      : { kind: "unreadable" };
  }
  const id = raw.trim().toLowerCase();
  return UUID_V4.test(id) ? { kind: "ok", id } : { kind: "invalid" };
}

/** Read-only: returns undefined when missing or invalid; never creates the file. */
export function loadUid(): string | undefined {
  const result = readUidFile(getUidPath());
  return result.kind === "ok" ? result.id : undefined;
}

/** Same-directory temp + rename publish (atomic content swap; may overwrite). */
function publishUid(path: string, id: string): void {
  const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try {
      // writeFileSync(fd) loops until the full buffer is written; writeSync can short-write.
      writeFileSync(fd, `${id}\n`);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      /* rename removed tmp; ignore ENOENT */
    }
  }
}

function selectPendingUid(pending: string): string | undefined {
  const candidate = mkdtempSync(`${pending}.`);
  const id = randomUUID();
  try {
    writeFileSync(join(candidate, id), "", { flag: "wx", mode: 0o600 });
    try {
      // A nonempty directory cannot replace another process's published candidate.
      renameSync(candidate, pending);
      return id;
    } catch {
      let entries = readdirSync(pending);
      if (entries.length === 0) {
        // Recover an empty directory left by a process interrupted during cleanup.
        try {
          rmdirSync(pending);
        } catch {
          // Another process may already have taken ownership.
        }
        try {
          renameSync(candidate, pending);
          return id;
        } catch {
          entries = readdirSync(pending);
        }
      }
      const selected = entries[0];
      return entries.length === 1 && selected && UUID_V4.test(selected) ? selected : undefined;
    }
  } finally {
    try {
      rmSync(candidate, { recursive: true, force: true });
    } catch {
      // Cleanup must not discard the chosen ID.
    }
  }
}

function clearPendingUid(pending: string, id: string): void {
  try {
    // Remove only the selected marker. A new nonempty directory is left intact.
    unlinkSync(join(pending, id));
    rmdirSync(pending);
  } catch {
    // The canonical UUID is already available, even if cleanup races or fails.
  }
}

/**
 * Read or create the persistent anonymous install id (AEM `device_id`).
 *
 * Must stay synchronous: remoteSink relies on no await between the call and
 * event enqueue, otherwise flushTelemetry may return before the event is queued.
 *
 * An existing valid ID is read directly. On the slow path, one atomic directory
 * publish selects the candidate. Any contender can commit that same ID, even if
 * the process that selected it exited before writing the canonical file.
 */
export function ensureUid(): string | undefined {
  const path = getUidPath();
  const current = readUidFile(path);
  if (current.kind === "ok") return current.id;
  // Do not overwrite unreadable paths (permission errors, a directory in the way).
  if (current.kind === "unreadable") return undefined;

  try {
    mkdirSync(getConfigDir(), { recursive: true, mode: 0o700 });
    const pending = `${path}.pending`;
    const id = selectPendingUid(pending);
    if (!id) return loadUid();

    // A previous contender may have completed the write and cleared its marker
    // after our initial read, but before we published our own candidate.
    const latest = readUidFile(path);
    if (latest.kind === "unreadable") return undefined;
    if (latest.kind !== "ok") publishUid(path, id);
    clearPendingUid(pending, id);
    return latest.kind === "ok" ? latest.id : id;
  } catch {
    // Read-only FS, disk full, etc.: stay silent and try reading once more.
    return loadUid();
  }
}
