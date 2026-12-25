import { constants, access, readdir, readFile, realpath, stat } from "node:fs/promises";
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

/**
 * Bound one filesystem step so a slow or hung directory (network mount, huge
 * folder) cannot consume the whole scan budget. A late settlement of the raced
 * operation is still handled here, so it never surfaces as an unhandled
 * rejection.
 */
async function withinDeadline<T>(deadline: number, operation: () => Promise<T>): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new ScanDeadlineExceeded();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<T>((settle, reject) => {
      timer = setTimeout(() => reject(new ScanDeadlineExceeded()), remaining);
      operation().then(settle, reject);
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isMissingPathError(code: string | undefined): boolean {
  return code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP";
}

async function packageVersion(hit: string, npmPackage: string): Promise<string | undefined> {
  let directory = dirname(hit);
  try {
    directory = dirname(await realpath(hit));
  } catch {
    // Keep the literal directory when the target vanished.
  }
  for (let depth = 0; depth < 6; depth++) {
    try {
      const manifest = await stat(join(directory, "package.json"));
      if (manifest.isFile() && manifest.size <= MANIFEST_LIMIT) {
        const parsed = JSON.parse(await readFile(join(directory, "package.json"), "utf8")) as {
          name?: unknown;
          version?: unknown;
        };
        if (parsed.name === npmPackage && typeof parsed.version === "string") return parsed.version;
      }
    } catch {
      // Not a readable package root; keep walking up.
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return undefined;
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
    const info = await withinDeadline(deadline, () => stat(path));
    if (!info.isFile() || info.size > LAUNCHER_SCRIPT_LIMIT) return undefined;
    const source = await withinDeadline(deadline, () => readFile(path, "utf8"));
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
    return await windowsLauncherTarget(path, deadline);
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
    const remaining = deadline - Date.now();
    const dirDeadline = Math.min(deadline, Date.now() + request.perDirTimeoutMs);
    if (remaining <= 0) {
      result.unexamined.push(directory);
      continue;
    }
    try {
      const entries = await withinDeadline(dirDeadline, () => readdir(directory));
      const exact = new Set(entries);
      const byName = new Map(entries.map((name) => [name.toLowerCase(), name]));
      bins: for (const bin of request.binNames) {
        for (const extension of extensions) {
          if (Date.now() >= dirDeadline) {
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
      const version = await withinDeadline(deadline, () =>
        packageVersion(result.targets[hit] ?? hit, request.npmPackage),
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
