import { constants, access, open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export interface PathScanRequest {
  path: string;
  pathext?: string;
  platform: NodeJS.Platform;
  binNames: string[];
  entry: string;
  npmPackage: string;
  perDirTimeoutMs: number;
  totalBudgetMs: number;
}

export interface PathScanResult {
  hits: string[];
  skipped: string[];
  unexamined: string[];
  versions: Record<string, string>;
  targets: Record<string, string>;
  runningTarget?: string;
  versionsComplete: boolean;
}

export type PathScanMessage =
  | { type: "directory"; path: string }
  | { type: "enumeration"; result: PathScanResult }
  | { type: "result"; result: PathScanResult };

const WINDOWS_PATHEXT = [
  ".COM",
  ".EXE",
  ".BAT",
  ".CMD",
  ".VBS",
  ".VBE",
  ".JS",
  ".JSE",
  ".WSF",
  ".WSH",
  ".MSC",
];

const MANIFEST_LIMIT = 64 * 1024;
/** A launcher stub is a few hundred bytes; anything larger is not worth reading. */
const LAUNCHER_SCRIPT_LIMIT = 8 * 1024;

/** Thrown when one filesystem step runs past the scan deadline for its directory. */
class ScanDeadlineExceeded extends Error {}

/** True once a step group has no budget left to queue further work with. */
function budgetSpent(deadline: number): boolean {
  return Date.now() >= deadline;
}

/**
 * Refuse to queue a step the budget can no longer wait for. Steps already handed
 * to the thread pool cannot be recalled, which is why the whole sweep also runs in
 * a worker the parent kills (see path-scan-child.ts).
 */
function guardDeadline(deadline: number): void {
  if (budgetSpent(deadline)) throw new ScanDeadlineExceeded();
}

/**
 * Bound one filesystem step so a slow or hung directory (network mount, huge
 * folder) cannot consume the whole scan budget. Two mechanisms, because the
 * primitives differ: a signal cancels the APIs that honour one — `readFile` today —
 * and the race releases the scan when a step ignores it, since `readdir`, `stat` and
 * `realpath` have no cancellation path at all. Dropping the race would make the
 * budget a request rather than a deadline; dropping the signal would let a hung read
 * run on after we stopped waiting for it.
 */
async function withinDeadline<T>(
  deadline: number,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  guardDeadline(deadline);
  const controller = new AbortController();
  const pending = (async () => operation(controller.signal))();
  // A step that ignores the signal settles after we stopped waiting for it. Swallow
  // that outcome here instead of leaving an unhandled rejection behind.
  pending.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => {
        controller.abort();
        reject(new ScanDeadlineExceeded());
      },
      Math.max(0, deadline - Date.now()),
    );
  });
  try {
    return await Promise.race([pending, expired]);
  } catch (error) {
    // An abort is the deadline arriving, not a fault of the file itself.
    if (controller.signal.aborted && !(error instanceof ScanDeadlineExceeded)) {
      throw new ScanDeadlineExceeded();
    }
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function isMissingPathError(code: string | undefined): boolean {
  return code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP";
}

async function packageVersion(
  hit: string,
  npmPackage: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  let directory = dirname(hit);
  try {
    directory = dirname(await realpath(hit));
  } catch {
    // Keep the literal directory when the target vanished.
  }
  for (let depth = 0; depth < 6; depth++) {
    // A cancelled walk is a budget event, not a missing package root: swallowing it
    // here would report the versions that were never read as simply absent.
    if (signal.aborted) throw new ScanDeadlineExceeded();
    const manifestPath = join(directory, "package.json");
    try {
      const manifest = await stat(manifestPath);
      if (manifest.isFile() && manifest.size <= MANIFEST_LIMIT) {
        const parsed = JSON.parse(await readFile(manifestPath, { encoding: "utf8", signal })) as {
          name?: unknown;
          version?: unknown;
        };
        if (parsed.name === npmPackage && typeof parsed.version === "string") return parsed.version;
      }
    } catch {
      if (signal.aborted) throw new ScanDeadlineExceeded();
      // Not a readable package root; keep walking up.
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return undefined;
}

/**
 * Read the head of a launcher stub, or `undefined` when there is no bounded head to
 * read. The byte cap is enforced by the read itself rather than by a size seen from a
 * separate `stat`: a stub can be replaced between the two calls, and a check that
 * describes a different file than the one being opened guards nothing.
 */
async function readLauncherPrefix(path: string, signal: AbortSignal): Promise<string | undefined> {
  if (signal.aborted) return undefined;
  const handle = await open(path, "r");
  try {
    if (!(await handle.stat()).isFile()) return undefined;
    const buffer = Buffer.alloc(LAUNCHER_SCRIPT_LIMIT + 1);
    let filled = 0;
    // Short reads are legal, so fill the window instead of trusting one call to do it.
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    if (filled > LAUNCHER_SCRIPT_LIMIT) return undefined;
    return buffer.subarray(0, filled).toString("utf8");
  } finally {
    await handle.close();
  }
}

/**
 * Resolve what a Windows launcher stub actually runs. `undefined` means the
 * target is unknown — including when the script is too large to read or runs
 * past the deadline. It must not fall back to the stub path: that would put the
 * launcher itself into the target map and let two different copies of the stub
 * look like the same install, or like a copy that is not the running one.
 */
async function windowsLauncherTarget(path: string, deadline: number): Promise<string | undefined> {
  try {
    const source = await withinDeadline(deadline, (signal) => readLauncherPrefix(path, signal));
    if (source === undefined) return undefined;
    const match = source.match(
      /(?:%dp0%|%~dp0|\$basedir|\$PSScriptRoot)[\\/]([^"'\r\n]+\.(?:js|mjs|cjs))/i,
    );
    if (!match) return undefined;
    const target = resolve(dirname(path), match[1]!.replaceAll("\\", "/"));
    if (!(await withinDeadline(deadline, () => stat(target))).isFile()) return undefined;
    return await withinDeadline(deadline, () => realpath(target));
  } catch (error) {
    if (error instanceof ScanDeadlineExceeded) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (isMissingPathError(code) || code === "EACCES" || code === "EPERM") return undefined;
    throw error;
  }
}

/**
 * `null` = not a usable copy; a string = its real target; `undefined` = present
 * and executable but with an unknown target, which still counts as a PATH hit.
 */
async function executableTarget(
  path: string,
  platform: NodeJS.Platform,
  deadline: number,
): Promise<string | null | undefined> {
  try {
    const info = await withinDeadline(deadline, () => stat(path));
    if (!info.isFile()) return null;
  } catch (error) {
    if (error instanceof ScanDeadlineExceeded) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (isMissingPathError(code)) return null;
    throw error;
  }
  if (platform !== "win32") {
    try {
      await withinDeadline(deadline, () => access(path, constants.X_OK));
    } catch (error) {
      if (error instanceof ScanDeadlineExceeded) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      if (isMissingPathError(code) || code === "EACCES" || code === "EPERM") return null;
      throw error;
    }
  }
  let resolved: string;
  try {
    resolved = await withinDeadline(deadline, () => realpath(path));
  } catch (error) {
    if (error instanceof ScanDeadlineExceeded) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (isMissingPathError(code)) return null;
    throw error;
  }
  if (platform === "win32" && /\.(?:cmd|bat|ps1)$/i.test(path)) {
    try {
      return await windowsLauncherTarget(path, deadline);
    } catch (error) {
      if (!(error instanceof ScanDeadlineExceeded)) throw error;
      // A launcher this run never finished reading keeps an unknown target — the same
      // safe answer as an unreadable one. Dropping the hit instead would lose a real
      // copy from PATH over one slow read, and a resolved target the scan never
      // confirmed cannot be invented here.
      return undefined;
    }
  }
  return resolved;
}

export async function scanPathHitsInProcess(
  request: PathScanRequest,
  progress: (path: string) => void,
  onEnumeration?: (result: PathScanResult) => void,
): Promise<PathScanResult> {
  const directories = request.path
    .split(request.platform === "win32" ? ";" : ":")
    .map((directory) => (request.platform === "win32" ? directory : directory || "."))
    .filter((directory) => request.platform !== "win32" || directory.length > 0);
  const result: PathScanResult = {
    hits: [],
    skipped: [],
    unexamined: [],
    versions: {},
    targets: {},
    versionsComplete: true,
  };
  const windows = request.platform === "win32";
  const configured = request.pathext
    ?.split(";")
    .map((part) => part.trim())
    .filter(Boolean);
  const extensions = windows ? [...(configured?.length ? configured : WINDOWS_PATHEXT), ""] : [""];
  const seen = new Set<string>();
  const deadline = Date.now() + request.totalBudgetMs;
  const snapshot = (): PathScanResult => ({
    hits: [...result.hits],
    skipped: [...result.skipped],
    unexamined: [...result.unexamined],
    versions: {},
    targets: { ...result.targets },
    versionsComplete: false,
  });
  for (const directory of directories) {
    const dirDeadline = Math.min(deadline, Date.now() + request.perDirTimeoutMs);
    if (budgetSpent(deadline)) {
      result.unexamined.push(directory);
      continue;
    }
    try {
      const entries = await withinDeadline(dirDeadline, () => readdir(directory));
      const exact = new Set(entries);
      const byName = new Map(entries.map((name) => [name.toLowerCase(), name]));
      bins: for (const bin of request.binNames) {
        for (const extension of extensions) {
          if (budgetSpent(dirDeadline)) {
            result.unexamined.push(directory);
            break bins;
          }
          const candidate = windows
            ? byName.get(`${bin}${extension}`.toLowerCase())
            : `${bin}${extension}`;
          if (candidate === undefined) continue;
          if (!windows && request.platform !== "darwin" && !exact.has(candidate)) continue;
          const hit = join(directory, candidate);
          const target = await executableTarget(hit, request.platform, dirDeadline);
          if (target === null) continue;
          // An unresolved target still counts as a copy on PATH; it just cannot
          // be compared against other copies.
          const dedupeKey = target ?? `path-hit:${hit}`;
          if (!seen.has(dedupeKey)) {
            seen.add(dedupeKey);
            result.hits.push(hit);
            if (target) result.targets[hit] = target;
          }
          break;
        }
      }
      progress(directory);
    } catch (error) {
      if (error instanceof ScanDeadlineExceeded) {
        // Partial reads are never reported as a clean directory.
        result.unexamined.push(directory);
      } else {
        const code = (error as NodeJS.ErrnoException).code;
        if (isMissingPathError(code)) {
          // Stale PATH entries are normal.
        } else {
          result.skipped.push(directory);
        }
      }
      progress(directory);
    }
    // Send progress after every directory: a parent-side timeout then keeps the
    // hits found so far instead of losing the whole scan.
    onEnumeration?.(snapshot());
  }
  onEnumeration?.(snapshot());
  try {
    result.runningTarget = await withinDeadline(deadline, () => realpath(request.entry));
  } catch {
    // Keep the target unknown when the entry cannot be resolved.
  }
  for (const hit of result.hits) {
    try {
      const version = await withinDeadline(deadline, (signal) =>
        packageVersion(result.targets[hit] ?? hit, request.npmPackage, signal),
      );
      if (version) result.versions[hit] = version;
    } catch (error) {
      if (!(error instanceof ScanDeadlineExceeded)) throw error;
      // Versions are decoration; report them as incomplete instead of failing the scan.
      result.versionsComplete = false;
      break;
    }
  }
  return result;
}

export function decodePathScanResult(value: unknown): PathScanResult {
  if (!value || typeof value !== "object") throw new TypeError("Invalid PATH scan result");
  const candidate = value as Partial<PathScanResult>;
  if (
    !Array.isArray(candidate.hits) ||
    !candidate.hits.every((hit) => typeof hit === "string") ||
    !Array.isArray(candidate.skipped) ||
    !candidate.skipped.every((path) => typeof path === "string") ||
    !Array.isArray(candidate.unexamined) ||
    !candidate.unexamined.every((path) => typeof path === "string") ||
    !candidate.versions ||
    typeof candidate.versions !== "object" ||
    !Object.entries(candidate.versions).every(
      ([path, version]) => typeof path === "string" && typeof version === "string",
    ) ||
    !candidate.targets ||
    typeof candidate.targets !== "object" ||
    !Object.entries(candidate.targets).every(
      ([path, target]) => typeof path === "string" && typeof target === "string",
    ) ||
    (candidate.runningTarget !== undefined && typeof candidate.runningTarget !== "string") ||
    typeof candidate.versionsComplete !== "boolean"
  ) {
    throw new TypeError("Invalid PATH scan result");
  }
  return candidate as PathScanResult;
}
