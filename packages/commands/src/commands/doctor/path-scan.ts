import { constants, access, readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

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

async function executableTarget(path: string, platform: NodeJS.Platform): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return null;
    if (platform !== "win32") await access(path, constants.X_OK);
    try {
      return await realpath(path);
    } catch {
      return path;
    }
  } catch {
    return null;
  }
}

export async function scanPathHitsInProcess(
  request: PathScanRequest,
  progress: (path: string) => void,
): Promise<PathScanResult> {
  const directories = request.path.split(request.platform === "win32" ? ";" : ":").filter(Boolean);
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
  for (const directory of directories) {
    const remaining = deadline - Date.now();
    const dirDeadline = Math.min(deadline, Date.now() + request.perDirTimeoutMs);
    if (remaining <= 0) {
      result.unexamined.push(directory);
      continue;
    }
    try {
      const entries = await readdir(directory);
      const exact = new Set(entries);
      const byName = new Map(entries.map((name) => [name.toLowerCase(), name]));
      directoryLoop: for (const bin of request.binNames) {
        for (const extension of extensions) {
          if (Date.now() >= dirDeadline) {
            result.unexamined.push(directory);
            progress(directory);
            continue directoryLoop;
          }
          const candidate = windows
            ? byName.get(`${bin}${extension}`.toLowerCase())
            : `${bin}${extension}`;
          if (candidate === undefined || !(windows || exact.has(candidate))) continue;
          try {
            const hit = join(directory, candidate);
            const target = await executableTarget(hit, request.platform);
            if (target && !seen.has(target)) {
              seen.add(target);
              result.hits.push(hit);
              result.targets[hit] = target;
            }
            break;
          } catch {
            if (!result.skipped.includes(directory)) result.skipped.push(directory);
          }
        }
      }
      progress(directory);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") {
        // Stale PATH entries are normal.
      } else {
        result.skipped.push(directory);
      }
      progress(directory);
    }
  }
  try {
    result.runningTarget = await realpath(request.entry);
  } catch {
    result.runningTarget = request.entry;
  }
  for (const hit of result.hits) {
    const version = await packageVersion(hit, request.npmPackage);
    if (version) result.versions[hit] = version;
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
