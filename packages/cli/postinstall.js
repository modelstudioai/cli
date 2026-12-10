/**
 * postinstall.js — Wiki data sync (layer 1: triggered by npm install)
 *
 * Runs automatically after npm/pnpm installs bailian-cli: unconditionally downloads the full Wiki data
 * package and overwrites the local directory, ensuring data is in place the first time the user runs
 * `bl advisor recommend`.
 *
 * Flow (unified skill publishing protocol: skills/index.json + one content-addressed object per skill):
 *   1. Download skills/index.json from public-read OSS, get the bailian-docs-llm-wiki entry
 *   2. Download skills/bailian-docs-llm-wiki/<entry.object> (sha256-<hex>.tar.br, brotli q6, ~2.3MB);
 *      legacy fallback to skill.tar.br when the entry has no valid object field
 *   3. Node built-in brotli decompress + tar-stream extract (per-entry path safety check) to same-volume temp dir,
 *      then recompute contentHash over the extracted files and reject on mismatch (symmetric with core installer)
 *   4. renameSync atomic swap into ~/.bailian/skills/bailian-docs-llm-wiki/
 *   5. Write ~/.bailian/wiki-sync-state.json
 *   6. Write ~/.bailian/skills/skill-lock.json record (same ledger as bl skill)
 *
 * Before any of that, a global npm install records ~/.bailian/install.json once.
 * A new user's file is followed by one first_install report. Wiki download failure
 * must not remove the file, and a failure to write or report it must not fail npm install.
 *
 * Design constraints:
 *   - Unconditional overwrite: every install fully replaces, no version comparison
 *   - Silent failure: any step failure → console.warn → process.exit(0), never blocks install
 *   - Standalone implementation: does not import bailian-cli-core, avoiding ESM path issues after bundling
 *   - Depends on Node built-in modules + tar-stream (consistent with sync.ts / publisher skills-publish.mjs)
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createBrotliDecompress } from "node:zlib";
import tar from "tar-stream";

const REGISTRY_BASE_URL = "https://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/skills";
const WIKI_SKILL_NAME = "bailian-docs-llm-wiki";
const CONFIG_DIR_NAME = ".bailian";
const SKILL_DIR_NAME = "skills/bailian-docs-llm-wiki";
const STATE_FILE_NAME = "wiki-sync-state.json";
const INDEX_KEY = "index.json";
/** Legacy fixed asset key (entries without a valid content-addressed object field) */
const LEGACY_ASSET_NAME = "skill.tar.br";
/** Same strict shape check as core registry.ts: only a valid object name may enter the URL */
const OBJECT_FILE_RE = /^sha256-[0-9a-f]{64}\.tar\.br$/;

const INSTALL_RECORD_FILE = "install.json";
const INSTALL_CHANNEL = "npm";
/**
 * Files that prove this machine was used *before* this install, and that this package's own
 * postinstall never writes. The reach decision uses this stricter set so a first attempt that
 * failed to start `bl` (missing bundle, killed child, no network) can retry on the next install
 * instead of being locked out by the records that very install left behind.
 */
const PRIOR_USE_MARKERS = [
  "config.json",
  "credentials.json",
  "install-method",
  "install-method.bailian-cli",
];

/** Same prior-use files the binary installer treats as an existing machine. */
const EXISTING_INSTALL_MARKERS = [
  "config.json",
  "credentials.json",
  "telemetry-uid",
  "telemetry.jsonl",
  "wiki-sync-state.json",
  "install-method",
  "install-method.bailian-cli",
];

const INDEX_TIMEOUT_MS = 3000;
const DOWNLOAD_TIMEOUT_MS = 30000;
const WINDOWS_LEGACY_MAX_PATH = 259;

function getConfigDir() {
  if (process.env.BAILIAN_CONFIG_DIR) return process.env.BAILIAN_CONFIG_DIR;
  return join(homedir(), CONFIG_DIR_NAME);
}

function isGlobalNpmInstall() {
  return process.env.npm_config_global === "true";
}

function readOwnPackageVersion() {
  try {
    const packagePath = join(dirname(fileURLToPath(import.meta.url)), "package.json");
    const parsed = JSON.parse(readFileSync(packagePath, "utf8"));
    return typeof parsed.version === "string" ? parsed.version.trim() : "";
  } catch {
    return "";
  }
}

function machineAlreadyUsed(configDir) {
  return EXISTING_INSTALL_MARKERS.some((name) => existsSync(join(configDir, name)));
}

function machineUsedBefore(configDir) {
  return PRIOR_USE_MARKERS.some((name) => existsSync(join(configDir, name)));
}

function launchFirstInstallReport() {
  try {
    const entry = join(dirname(fileURLToPath(import.meta.url)), "dist", "bailian.mjs");
    if (!existsSync(entry)) return;
    spawnSync(process.execPath, [entry, "--bailian-first-install-report"], {
      env: { ...process.env, BAILIAN_FIRST_INSTALL_REPORT: "1" },
      timeout: 8000,
      stdio: "ignore",
      windowsHide: true,
    });
  } catch {
    /* reporting must not fail npm install */
  }
}

/**
 * Write install.json once, before wiki state exists, and return whether this call just
 * recorded a brand-new install. Global installs only; an existing or unreadable file is
 * left untouched so an upgrade cannot become today's install.
 */
function writeInstallRecord(configDir, recordPath, existing) {
  const observedAt = new Date().toISOString();
  const firstVersion = readOwnPackageVersion();
  if (!existing && !firstVersion) return false;

  const record = existing
    ? {
        version: 1,
        observed_at: observedAt,
        install_channel: INSTALL_CHANNEL,
      }
    : {
        version: 1,
        first_installed_at: observedAt,
        observed_at: observedAt,
        first_version: firstVersion,
        install_channel: INSTALL_CHANNEL,
      };

  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  if (existsSync(recordPath)) return false;

  const temporaryPath = `${recordPath}.${process.pid}.tmp`;
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    if (existsSync(recordPath)) return false;
    renameSync(temporaryPath, recordPath);
    return !existing;
  } finally {
    try {
      if (existsSync(temporaryPath)) rmSync(temporaryPath, { force: true });
    } catch {
      /* a leftover temp file is not an install failure */
    }
  }
}

/**
 * Records the npm install and, for a genuinely new machine, launches the one-shot
 * side effects: the first_install telemetry report and the first-install capability reach.
 *
 * The new-install decision is deliberately decoupled from the telemetry switch:
 * DO_NOT_TRACK=1 turns off the record and the report only, never reach — reach is product
 * behavior, not telemetry. "Once per machine" is enforced by the CLI's local reach ledger
 * (exclusive marker creation); this function only fires the attempt at install time.
 */
export function recordNpmInstall(options = {}) {
  const launch = options.launchFirstInstallReport ?? launchFirstInstallReport;
  const launchReach = options.launchCapabilityReach ?? launchCapabilityReach;
  let reportNewInstall = false;
  let reachNewInstall = false;
  try {
    if (isGlobalNpmInstall()) {
      const configDir = getConfigDir();
      const recordPath = join(configDir, INSTALL_RECORD_FILE);
      // The reach decision is independent of install.json: that record may itself have been written by a
      // previous install whose `bl` never started. "Once per machine" is enforced by the CLI's T1 marker,
      // so firing one extra time here is the safer mistake (extra fires are silent).
      reachNewInstall = !machineUsedBefore(configDir);
      // An existing record (even a broken one) is left alone, so an upgrade never looks like today's install.
      if (!existsSync(recordPath)) {
        const existing = machineAlreadyUsed(configDir);
        if (process.env.DO_NOT_TRACK !== "1")
          reportNewInstall = writeInstallRecord(configDir, recordPath, existing);
      }
    }
  } catch {
    /* permission and disk errors must not fail npm install */
  }
  if (process.env.npm_lifecycle_event !== "postinstall") return;
  if (reachNewInstall) {
    try {
      launchReach();
    } catch {
      /* reach failure never changes the install result */
    }
  }
  if (!reportNewInstall) return;
  try {
    launch();
  } catch {
    /* reporting must not fail npm install */
  }
}

/**
 * First-install reach: let the freshly installed CLI render and record it itself.
 *
 * It goes through the hidden entry (no middleware, no telemetry, no credentials) and
 * inherits the install session's stdio so a real terminal sees it in place. When the
 * install-time surface cannot deliver (npm hides lifecycle-script output; no agent
 * attribution), the CLI parks T1 as pending and the first successful real command
 * delivers it. The exclusive-creation ledger keeps reinstalls from repeating a delivered T1.
 */
function launchCapabilityReach() {
  try {
    const entry = join(dirname(fileURLToPath(import.meta.url)), "dist", "bailian.mjs");
    if (!existsSync(entry)) return;
    spawnSync(process.execPath, [entry, "--bailian-capability-reach=t1"], {
      env: { ...process.env, BAILIAN_CAPABILITY_REACH: "1" },
      timeout: 8000,
      stdio: "inherit",
      windowsHide: true,
    });
  } catch {
    /* reach must never fail npm install */
  }
}

function getCatalogDir() {
  return join(getConfigDir(), SKILL_DIR_NAME);
}

function getStatePath() {
  return join(getConfigDir(), STATE_FILE_NAME);
}

function getSkillLockPath() {
  return join(getConfigDir(), "skills", "skill-lock.json");
}

/**
 * Record this sync in skill-lock.json (same ledger as bl skill; list shows installed).
 * Semantics aligned with upsertSkillLockEntry in core/src/skills/lock.ts: shallow-merge with the existing
 * entry, preserving fields like links written by bl skill add; rebuild as empty table if lock is corrupted/unrecognized.
 * best-effort: failure does not affect data sync results.
 */
function upsertSkillLock(name, entry) {
  try {
    let lock = { version: 1, skills: {} };
    try {
      const parsed = JSON.parse(readFileSync(getSkillLockPath(), "utf-8"));
      if (parsed?.version === 1 && parsed.skills && typeof parsed.skills === "object") {
        lock = parsed;
      }
    } catch {
      /* absent/corrupted → empty table */
    }
    lock.skills[name] = { ...lock.skills[name], ...entry };
    mkdirSync(dirname(getSkillLockPath()), { recursive: true });
    writeFileSync(getSkillLockPath(), JSON.stringify(lock, null, 2) + "\n");
  } catch {
    /* Bookkeeping failure does not block install; advisor-side sync will backfill */
  }
}

async function fetchJson(url, timeoutMs) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function downloadBuffer(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** tar 条目路径必须是相对路径且不含 ..，防止 tar-slip 逃逸解包目录 */
function isSafeEntryName(name) {
  // Symmetric with core skills/extract.ts: backslashes can escape the extraction
  // dir on Windows (path.join expands "\.." segments, leading "\" hits drive root)
  if (name.includes("\\") || name.includes("\0")) return false;
  if (name.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(name)) return false;
  return !name.split("/").includes("..");
}

/** Brotli decompress + tar-stream extract into destDir (symmetric with publisher tar.pack()). */
async function extractTarBr(tarBrBuffer, destDir) {
  const extract = tar.extract();

  extract.on("entry", (header, stream, next) => {
    if (!isSafeEntryName(header.name)) {
      // Same semantics as core skills/extract.ts: destroy so the pipeline rejects with this
      // error; silence the entry stream to avoid its companion error becoming unhandled
      stream.on("error", () => {});
      stream.resume();
      extract.destroy(new Error(`unsafe tar entry: ${header.name}`));
      return;
    }
    const filePath = join(destDir, header.name);
    if (header.type === "directory") {
      mkdirSync(filePath, { recursive: true });
      stream.resume();
      stream.on("end", next);
      return;
    }
    mkdirSync(dirname(filePath), { recursive: true });
    const ws = createWriteStream(filePath);
    stream.pipe(ws);
    ws.on("finish", next);
    ws.on("error", next);
  });

  await pipeline(Readable.from(tarBrBuffer), createBrotliDecompress(), extract);
}

/**
 * Recompute the publisher's deterministic content hash over an extracted directory
 * (same accumulation as core skills/extract.ts computeDirContentHash): regular files
 * sorted by "/"-separated relative path, sha256 over relPath + bytes.
 */
function computeDirContentHash(dir) {
  const relPaths = [];
  const walk = (sub) => {
    for (const dirent of readdirSync(sub ? join(dir, sub) : dir, { withFileTypes: true })) {
      const rel = sub ? `${sub}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) walk(rel);
      else if (dirent.isFile()) relPaths.push(rel);
    }
  };
  walk("");
  relPaths.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  const hash = createHash("sha256");
  for (const rel of relPaths) {
    hash.update(rel);
    hash.update(readFileSync(join(dir, rel)));
  }
  return `sha256:${hash.digest("hex")}`;
}

function listTreeEntries(rootDir) {
  const entries = [];
  const visit = (currentDir) => {
    for (const entry of readdirSync(currentDir, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const path = join(currentDir, entry.name);
      const relativePath = relative(rootDir, path);
      if (entry.isDirectory()) {
        entries.push({ relativePath, type: "directory" });
        visit(path);
      } else if (entry.isFile()) {
        entries.push({ relativePath, type: "file" });
      }
    }
  };
  visit(rootDir);
  return entries;
}

function assertWindowsCompatiblePaths(sourceDir, projectedRoot) {
  if (process.platform !== "win32") return;
  for (const entry of listTreeEntries(sourceDir)) {
    const pathLength = join(projectedRoot, entry.relativePath).length;
    if (pathLength > WINDOWS_LEGACY_MAX_PATH) {
      throw new Error(
        `Windows-incompatible skill path (${pathLength} characters): ${entry.relativePath}. ` +
          "The skill package must shorten this path before it can be installed safely.",
      );
    }
  }
}

/** Replace children without renaming a root directory held open by a Windows agent. */
function reconcileDirectoryContents(sourceDir, destDir) {
  const sourceEntries = listTreeEntries(sourceDir);
  const expectedPaths = new Set(sourceEntries.map((entry) => entry.relativePath));
  mkdirSync(destDir, { recursive: true });

  for (const entry of sourceEntries) {
    const sourcePath = join(sourceDir, entry.relativePath);
    const destPath = join(destDir, entry.relativePath);
    if (existsSync(destPath)) {
      const destStat = lstatSync(destPath);
      const typeMatches = entry.type === "directory" ? destStat.isDirectory() : destStat.isFile();
      if (!typeMatches || destStat.isSymbolicLink()) {
        rmSync(destPath, { recursive: true, force: true });
      }
    }
    if (entry.type === "directory") {
      mkdirSync(destPath, { recursive: true });
    } else {
      mkdirSync(dirname(destPath), { recursive: true });
      copyFileSync(sourcePath, destPath);
    }
  }

  const staleEntries = listTreeEntries(destDir)
    .filter((entry) => !expectedPaths.has(entry.relativePath))
    .sort((left, right) => right.relativePath.length - left.relativePath.length);
  for (const entry of staleEntries) {
    rmSync(join(destDir, entry.relativePath), { recursive: true, force: true });
  }
}

function cleanupBackup(backup) {
  try {
    if (existsSync(backup)) rmSync(backup, { recursive: true, force: true });
  } catch {
    /* keep the backup on disk rather than report a completed swap as failed */
  }
}

/** Atomic swap: tmpDir (same volume) → catalogDir. */
function atomicSwap(tmpDir, catalogDir) {
  mkdirSync(dirname(catalogDir), { recursive: true });
  const backup = `${catalogDir}.old-${Date.now()}`;
  if (existsSync(catalogDir)) {
    try {
      renameSync(catalogDir, backup);
    } catch (error) {
      if (process.platform !== "win32" || (error?.code !== "EPERM" && error?.code !== "EBUSY")) {
        throw error;
      }
      try {
        reconcileDirectoryContents(catalogDir, backup);
        reconcileDirectoryContents(tmpDir, catalogDir);
        cleanupBackup(backup);
        return;
      } catch (fallbackError) {
        try {
          if (existsSync(backup)) reconcileDirectoryContents(backup, catalogDir);
        } catch {
          /* retain backup for manual recovery if an open file also blocks rollback */
        }
        throw new Error(
          `Skill directory is in use and could not be updated in place. Close running agent hosts and retry. ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`,
          { cause: fallbackError },
        );
      }
    }
  }
  try {
    renameSync(tmpDir, catalogDir);
  } catch (err) {
    if (existsSync(backup) && !existsSync(catalogDir)) renameSync(backup, catalogDir);
    throw err;
  }
  cleanupBackup(backup);
}

async function main() {
  recordNpmInstall();

  // 1. Download skills/index.json and get the wiki entry
  const index = await fetchJson(`${REGISTRY_BASE_URL}/${INDEX_KEY}`, INDEX_TIMEOUT_MS);
  const entry = index?.skills?.[WIKI_SKILL_NAME];
  if (!entry?.contentHash)
    throw new Error("no bailian-docs-llm-wiki entry (or contentHash) in index.json");

  // 2. Download the skill archive: content-addressed object first, legacy fixed key as fallback
  const assetName =
    entry.object && OBJECT_FILE_RE.test(entry.object) ? entry.object : LEGACY_ASSET_NAME;
  const tarBuf = await downloadBuffer(`${REGISTRY_BASE_URL}/${WIKI_SKILL_NAME}/${assetName}`);

  // 3. Extract to same-volume temp dir + integrity check + atomic swap
  const catalogDir = getCatalogDir();
  const tmpDir = `${catalogDir}.tmp-${process.pid}-${Date.now()}`;
  try {
    mkdirSync(tmpDir, { recursive: true });
    await extractTarBr(tarBuf, tmpDir);
    assertWindowsCompatiblePaths(tmpDir, catalogDir);
    // Symmetric with layer 2 (core installer): reject archive/index fingerprint mismatch
    // before touching the canonical dir
    if (entry.contentHash.startsWith("sha256:")) {
      const actualContentHash = computeDirContentHash(tmpDir);
      if (actualContentHash !== entry.contentHash) {
        throw new Error(
          `content hash mismatch: index says ${entry.contentHash}, archive is ${actualContentHash}`,
        );
      }
    }
    atomicSwap(tmpDir, catalogDir);
  } catch (err) {
    try {
      if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* cleanup must not mask the original error */
    }
    throw err;
  }

  // 4. Write state
  try {
    writeFileSync(
      getStatePath(),
      JSON.stringify({ lastChecked: Date.now(), contentHash: entry.contentHash }),
    );
  } catch {
    /* state write failure has no impact: first recommend will re-check */
  }

  // 5. skill-lock.json record: wiki shares the same ledger as bl skill
  upsertSkillLock(WIKI_SKILL_NAME, {
    contentHash: entry.contentHash,
    remoteId: entry.remoteId,
    installedVersion: entry.version,
    ...(entry.publishedAt ? { publishedAt: entry.publishedAt } : {}),
    installedAt: new Date().toISOString(),
    sourceType: "oss",
    ...(entry.description ? { description: entry.description } : {}),
  });

  process.stdout.write(`bailian-cli: wiki data ready (${entry.publishedAt ?? "latest"})\n`);
}

function isDirectExecution() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return pathToFileURL(entry).href === import.meta.url;
  }
}

if (isDirectExecution()) {
  main().catch((err) => {
    // Unconditional pass-through: install-time network/permission issues should not block npm install;
    // sync.ts will fall back to syncing on the first `bl advisor recommend`.
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `bailian-cli: wiki data pre-download skipped (${msg}); will sync automatically on first use.\n`,
    );
    // Force a success exit code so a download failure never fails `npm install`.
    // eslint-disable-next-line unicorn/no-process-exit
    process.exit(0);
  });
}
