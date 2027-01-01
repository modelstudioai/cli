import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { ContextError } from "./errors.ts";
import { assertEvalIsolation, assertNonDefaultHomeIsolation } from "./isolation.ts";

export function resolvePctxHome(override?: string): string {
  const raw = override?.trim() || process.env["PCTX_HOME"]?.trim();
  const resolvedHome = raw ? resolve(raw) : join(homedir(), ".bailian-context");
  assertNonDefaultHomeIsolation(resolvedHome);
  assertEvalIsolation({ targetHome: resolvedHome });
  return resolvedHome;
}

export interface PctxPaths {
  home: string;
  config: string;
  state: string;
  inbox: string;
  profile: string;
  active: string;
  interests: string;
  gitignore: string;
  daemonPid: string;
  skillsDir: string;
  dailyDir: string;
  digestDir: string;
  digestPersonalDir: string;
  digestProcedureDir: string;
  digestWikiDir: string;
  cacheDir: string;
  statsFile: string;
  daemonLog: string;
}

export function getPctxPaths(homeOverride?: string): PctxPaths {
  const home = resolvePctxHome(homeOverride);
  const digestDir = join(home, "digest");
  const cacheDir = join(home, "cache");
  return {
    home,
    config: join(home, "config.json"),
    state: join(home, "state.json"),
    inbox: join(home, "inbox.json"),
    profile: join(home, "profile.md"),
    active: join(home, "active.md"),
    interests: join(home, "interests.yaml"),
    gitignore: join(home, ".gitignore"),
    daemonPid: join(home, "daemon.pid"),
    skillsDir: join(home, "skills"),
    dailyDir: join(home, "daily"),
    digestDir,
    digestPersonalDir: join(digestDir, "personal"),
    digestProcedureDir: join(digestDir, "procedure"),
    digestWikiDir: join(digestDir, "wiki"),
    cacheDir,
    statsFile: join(cacheDir, "stats.json"),
    daemonLog: join(cacheDir, "daemon.log"),
  };
}

/**
 * Guard against path traversal: asserts `candidatePath` resolves inside `baseDir`.
 */
export function assertPathWithinDir(baseDir: string, candidatePath: string): string {
  const resolvedBase = resolve(baseDir);
  const resolvedTarget = resolve(baseDir, candidatePath);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(`${resolvedBase}${sep}`)) {
    throw new ContextError(
      "INVALID_INPUT",
      `Path "${candidatePath}" escapes base directory "${resolvedBase}".`,
      400,
    );
  }
  return resolvedTarget;
}

export function writeFileAtomic(
  filePath: string,
  content: string,
  options: { mode?: number } = {},
): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const suffix = `${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const tmpPath = `${filePath}.${suffix}`;
  try {
    writeFileSync(tmpPath, content, { encoding: "utf-8", mode: options.mode });
    if (options.mode !== undefined) {
      try {
        chmodSync(tmpPath, options.mode);
      } catch {
        // ignore chmod on unsupported filesystems
      }
    }
    renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw error;
  }
}

export function writeJsonAtomic(
  filePath: string,
  data: unknown,
  options: { mode?: number } = {},
): void {
  writeFileAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`, options);
}

export function readJsonSafe<T>(filePath: string): T | undefined {
  try {
    const raw = readFileSync(filePath, "utf-8");
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export function sha256Text(content: string): string {
  return createHash("sha256").update(content, "utf-8").digest("hex");
}

export function sha256Buffer(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

export function formatDateYmd(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Format Date as whole-second ISO 8601 without fractional milliseconds (required by `dws` CLI).
 */
export function toWholeSecondIso(dateOrIso: Date | string = new Date()): string {
  const ms = typeof dateOrIso === "string" ? Date.parse(dateOrIso) : dateOrIso.getTime();
  const safeMs = Number.isNaN(ms) ? Date.now() : ms;
  const truncated = Math.floor(safeMs / 1000) * 1000;
  return new Date(truncated).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function maskSecret(secret?: string): string | undefined {
  if (!secret) return undefined;
  if (secret.length <= 8) return "****";
  return `${secret.slice(0, 5)}***${secret.slice(-4)}`;
}

export function slugify(input: string, maxLength = 48): string {
  const cleaned = input
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\-_]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return (cleaned || "entry").slice(0, maxLength);
}
