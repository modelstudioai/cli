import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, sep } from "node:path";

import { getConfigDir } from "bailian-cli-core";

import {
  clearPinnedVersion,
  compareVersion,
  readPinnedVersion,
  writePinnedVersion,
} from "./update-checker.ts";

const NPM_REGISTRY = "https://registry.npmjs.org";
const NPM_TIMEOUT_MS = 180_000;
/**
 * Silent installs use a short timeout. A bad new entry is restored from the
 * files saved before npm, so that restore does not call npm again.
 */
const AUTOMATIC_NPM_TIMEOUT_MS = 45_000;
const ENTRY_TIMEOUT_MS = 20_000;
const LOCK_WAIT_MS = 180_000;
const LOCK_POLL_MS = 50;

export interface SpawnRequest {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export interface SpawnResult {
  status: number | null;
  stdout: string;
  stderr: string;
  /** Present when the child produced no exit code. `EBUSY` is a sharing violation. */
  errorCode?: string;
}

export type SpawnRunner = (request: SpawnRequest) => SpawnResult;

export interface InstallLock {
  release: () => void;
}

export type LockAcquireResult = InstallLock | "busy" | "unavailable";

export interface NpmPackageUpdateRequest {
  npmPackage: string;
  binName: string;
  /** Null installs `@latest` and commits whatever version npm wrote. */
  targetVersion: string | null;
  currentVersion: string;
  /** Explicit `bl update` waits for the lock. Automatic updates skip when it is busy. */
  mode: "explicit" | "automatic";
  /** Written after a committed install, before the lock is released. Null clears a previous pin. */
  pin?: string | null;
  /** Called only after the preflight checks have decided to run npm. */
  onBeforeInstall?: () => void;
  run?: SpawnRunner;
  acquireLock?: (request: {
    lockFile: string;
    mode: "explicit" | "automatic";
  }) => Promise<LockAcquireResult>;
  statPackage?: (packageDir: string) => { device: number; inode: number } | null;
  runningEntry?: string;
  platform?: NodeJS.Platform;
  /**
   * Runs after the saved package is in place and before the command entry is
   * replaced. Tests use it to fail the later swap.
   */
  onBeforeEntryRestore?: () => void;
}

export type NpmPackageUpdateStatus =
  | "updated"
  | "scheduled"
  | "rolled-back"
  | "failed"
  | "locked"
  | "skipped";

export interface NpmPackageUpdateResult {
  status: NpmPackageUpdateStatus;
  version?: string;
  reason?: string;
  diagnostics?: string;
  /** Version left on disk when a restore does not finish. */
  diskVersion?: string;
  /** `node <script>` that copies the pre-update files back without downloading them. */
  localRestore?: string;
  /** Snapshot, restore script, and leftover copies that are still on disk. */
  recoveryPaths?: string[];
  /** The running executable is not inside the npm global root that was updated. */
  currentEntryUnchanged?: boolean;
}

interface ResolvedNpm {
  npmPath: string;
  root: string | null;
  prefix: string | null;
  diagnostics: string;
}

function packageKey(npmPackage: string): string {
  return npmPackage.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

function textOf(value: string | Buffer | null | undefined): string {
  if (value == null) return "";
  return typeof value === "string" ? value : value.toString("utf-8");
}

function commandNeedsWindowsShell(command: string, platform: NodeJS.Platform): boolean {
  return platform === "win32" && /\.(?:cmd|bat)$/i.test(command);
}

/**
 * Quote one cmd.exe argument. Node launches `shell: true` as
 * `cmd.exe /d /s /c "<command> <args>"`, and `/s` strips that outer pair.
 * A path such as `C:\Program Files\nodejs\npm.cmd` must carry its own quotes
 * or cmd.exe splits it on the space.
 */
function quoteCmdArg(value: string): string {
  if (value.length === 0) return '""';
  if (!/[\s"&<>()@^|]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

export function commandForWindowsShell(
  command: string,
  args: string[],
): { command: string; args: string[] } {
  return { command: quoteCmdArg(command), args: args.map((arg) => quoteCmdArg(arg)) };
}

function spawnErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export function defaultSpawnRunner(request: SpawnRequest): SpawnResult {
  const useShell = commandNeedsWindowsShell(request.command, process.platform);
  const launched = useShell
    ? commandForWindowsShell(request.command, request.args)
    : { command: request.command, args: request.args };
  const child = spawnSync(launched.command, launched.args, {
    encoding: "utf-8",
    env: request.env ?? process.env,
    timeout: request.timeoutMs ?? NPM_TIMEOUT_MS,
    // Node cannot CreateProcess a .cmd/.bat unless a shell launches it.
    shell: useShell,
    windowsHide: true,
  });
  return {
    status: child.status,
    stdout: textOf(child.stdout),
    stderr: `${textOf(child.stderr)}${child.error ? child.error.message : ""}`,
    errorCode: spawnErrorCode(child.error),
  };
}

function firstLine(value: string): string {
  return (
    value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ""
  );
}

/**
 * `where.exe npm` keeps PATH order. Skip an extensionless script, but keep the
 * first real command after that. An earlier `npm.exe` must beat a later `npm.cmd`.
 */
function windowsNpmCandidate(output: string): string | null {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.find((line) => /\.(?:cmd|exe|bat)$/i.test(line)) ?? null;
}

function resolveNpmExecutable(run: SpawnRunner, platform: NodeJS.Platform): string {
  if (platform === "win32") {
    const located = run({ command: "where.exe", args: ["npm"] });
    const path = located.status === 0 ? windowsNpmCandidate(located.stdout) : null;
    return path ?? "npm.cmd";
  }
  const located = run({ command: "/usr/bin/which", args: ["npm"] });
  const path = firstLine(located.stdout);
  if (located.status === 0 && path) return path;
  return "npm";
}

function resolveNpm(run: SpawnRunner, platform: NodeJS.Platform): ResolvedNpm {
  const npmPath = resolveNpmExecutable(run, platform);
  const rootResult = run({ command: npmPath, args: ["root", "-g"] });
  const prefixResult = run({ command: npmPath, args: ["prefix", "-g"] });
  const root = rootResult.status === 0 ? firstLine(rootResult.stdout) : "";
  const prefix = prefixResult.status === 0 ? firstLine(prefixResult.stdout) : "";
  return {
    npmPath,
    root: root || null,
    prefix: prefix || null,
    diagnostics: [rootResult.stderr, prefixResult.stderr].filter(Boolean).join("\n"),
  };
}

function packageDirectory(root: string, npmPackage: string): string {
  return join(root, ...npmPackage.split("/"));
}

function readInstalledVersion(packageDir: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf-8")) as {
      version?: unknown;
      bin?: unknown;
    };
    return typeof parsed.version === "string" ? parsed.version : null;
  } catch {
    return null;
  }
}

function globalBinDirectory(prefix: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? prefix : join(prefix, "bin");
}

function entryPath(binDirectory: string, binName: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? join(binDirectory, `${binName}.cmd`) : join(binDirectory, binName);
}

function versionToken(output: string): string | null {
  const token = output.trim().split(/\s+/).pop()?.replace(/^v/, "");
  return token && token.length > 0 ? token : null;
}

function defaultStat(packageDir: string): { device: number; inode: number } | null {
  try {
    const stats = lstatSync(packageDir);
    return { device: stats.dev, inode: stats.ino };
  } catch {
    return null;
  }
}

function backupRoot(npmPackage: string): string {
  return join(getConfigDir(), "npm-backup", packageKey(npmPackage));
}

function snapshotDirectory(npmPackage: string, version: string): string {
  return join(backupRoot(npmPackage), version);
}

function pathExists(target: string): boolean {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Copy file bytes. Every symlink is stored as the target's contents, including
 * links nested inside a directory. A cycle fails the copy instead of dropping files.
 */
function copyBytes(source: string, destination: string, ancestors: string[] = []): void {
  const real = realpathSync(source);
  if (ancestors.includes(real)) throw new Error(`symlink cycle at ${source}`);
  if (lstatSync(real).isDirectory()) {
    mkdirSync(destination, { recursive: true });
    const nextAncestors = [...ancestors, real];
    for (const name of readdirSync(real)) {
      copyBytes(join(real, name), join(destination, name), nextAncestors);
    }
    return;
  }
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(real, destination);
}

interface EntryRestorePlan {
  entry: string;
  staging: string;
  savedName: string;
}

interface PreparedRestore {
  version: string;
  npmPackage: string;
  packageDir: string;
  snapshotDir: string;
  packageStaging: string;
  entryPlans: EntryRestorePlan[];
  scriptPath: string;
}

interface PendingRestore {
  version: string;
  npmPackage: string;
  packageDir: string;
  snapshotDir: string;
  packageStaging: string;
  entries: EntryRestorePlan[];
}

const RESTORE_SCRIPT = `import { cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pendingPath = fileURLToPath(new URL("./pending.json", import.meta.url));

function readPending() {
  try {
    return JSON.parse(readFileSync(pendingPath, "utf8"));
  } catch {
    return null;
  }
}

function pathExists(target) {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

function copyBytes(source, destination, ancestors = []) {
  const real = realpathSync(source);
  if (ancestors.includes(real)) throw new Error(\`symlink cycle at \${source}\`);
  if (lstatSync(real).isDirectory()) {
    mkdirSync(destination, { recursive: true });
    const nextAncestors = ancestors.concat(real);
    for (const name of readdirSync(real)) {
      copyBytes(join(real, name), join(destination, name), nextAncestors);
    }
    return;
  }
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(real, destination);
}

function commitStaged(staging, destination) {
  const aside = \`\${destination}.aside-\${process.pid}-\${randomUUID()}\`;
  let movedAside = false;
  try {
    renameSync(destination, aside);
    movedAside = true;
  } catch (error) {
    if (!error || error.code !== "ENOENT") {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
  }
  try {
    renameSync(staging, destination);
    return movedAside ? aside : null;
  } catch (error) {
    if (movedAside) {
      try {
        renameSync(aside, destination);
      } catch {
        console.error(\`Previous files remain at \${aside}\`);
      }
    }
    throw error;
  }
}

function undoStaged(destination, aside) {
  if (!aside) {
    rmSync(destination, { recursive: true, force: true });
    return;
  }
  const failed = \`\${destination}.failed-\${process.pid}-\${randomUUID()}\`;
  renameSync(destination, failed);
  try {
    renameSync(aside, destination);
  } catch (error) {
    try {
      renameSync(failed, destination);
    } catch {
      console.error(\`Both copies remain: \${destination} and \${aside}\`);
    }
    throw error;
  }
  rmSync(failed, { recursive: true, force: true });
}

function materialize(staging, source) {
  if (pathExists(staging)) return staging;
  const fresh = \`\${staging}.retry-\${process.pid}-\${randomUUID()}\`;
  mkdirSync(dirname(fresh), { recursive: true });
  copyBytes(source, fresh);
  return fresh;
}

const pending = readPending();
if (!pending) {
  console.log("Nothing to restore.");
  process.exit(0);
}

const committed = [];
try {
  const packageStaging = materialize(pending.packageStaging, join(pending.snapshotDir, "package"));
  committed.push({
    destination: pending.packageDir,
    aside: commitStaged(packageStaging, pending.packageDir),
  });
  for (const plan of pending.entries ?? []) {
    const saved = join(pending.snapshotDir, "entries", plan.savedName);
    if (!pathExists(plan.staging) && !pathExists(saved)) continue;
    mkdirSync(dirname(plan.entry), { recursive: true });
    const staging = materialize(plan.staging, saved);
    committed.push({ destination: plan.entry, aside: commitStaged(staging, plan.entry) });
  }
  for (const item of committed) {
    if (item.aside) rmSync(item.aside, { recursive: true, force: true });
  }
  rmSync(pendingPath, { force: true });
  console.log(\`Restored \${pending.npmPackage}@\${pending.version}\`);
} catch (error) {
  for (const item of committed.reverse()) {
    try {
      undoStaged(item.destination, item.aside);
    } catch {
      console.error(\`Leftover copy: \${item.aside ?? item.destination}\`);
    }
  }
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  console.error(
    \`Saved files: \${pending.snapshotDir}. Or run: npm install -g \${pending.npmPackage}@\${pending.version} --registry=https://registry.npmjs.org\`,
  );
  process.exit(1);
}
`;

function localRestoreCommand(scriptPath: string): string {
  const quoted = /[\s"]/.test(scriptPath) ? `"${scriptPath.replaceAll('"', '\\"')}"` : scriptPath;
  return `node ${quoted}`;
}

/** Command that puts the pre-update files back if this process stops after npm. */
export function npmPackageRestoreCommand(npmPackage: string): string {
  return localRestoreCommand(join(backupRoot(npmPackage), "restore.mjs"));
}

function writePending(prepared: PreparedRestore): void {
  const root = backupRoot(prepared.npmPackage);
  mkdirSync(root, { recursive: true });
  writeFileSync(prepared.scriptPath, RESTORE_SCRIPT);
  const pending: PendingRestore = {
    version: prepared.version,
    npmPackage: prepared.npmPackage,
    packageDir: prepared.packageDir,
    snapshotDir: prepared.snapshotDir,
    packageStaging: prepared.packageStaging,
    entries: prepared.entryPlans,
  };
  const target = join(root, "pending.json");
  const temporary = `${target}.tmp-${process.pid}-${randomUUID()}`;
  writeFileSync(temporary, JSON.stringify(pending));
  renameSync(temporary, target);
}

/**
 * Node 22 `rmSync({ force: true })` still throws ENOTDIR when a parent path is a
 * file. Node 24 ignores that. Failed-copy cleanup must not replace the original
 * failure, or the update throws instead of refusing to install.
 */
function removeQuietly(target: string): void {
  try {
    rmSync(target, { recursive: true, force: true });
  } catch {
    /* A parent that is not a directory cannot be removed. Nothing was created there. */
  }
}

/**
 * Copy the installed package and its command entry before npm replaces them.
 * Symlinks are stored as the files they pointed at, so a later edit of the
 * link target does not change this copy. Returns null when the copy is incomplete.
 */
function takeLocalSnapshot(
  npmPackage: string,
  version: string,
  packageDir: string,
  entries: string[],
): string | null {
  const destination = snapshotDirectory(npmPackage, version);
  const staging = `${destination}.staging-${process.pid}-${randomUUID()}`;
  try {
    mkdirSync(join(staging, "entries"), { recursive: true });
    copyBytes(packageDir, join(staging, "package"));
    const savedEntries: string[] = [];
    for (const entry of entries) {
      let stats: ReturnType<typeof lstatSync>;
      try {
        stats = lstatSync(entry);
      } catch {
        continue;
      }
      if (!stats.isFile() && !stats.isSymbolicLink()) continue;
      const name = basename(entry);
      copyBytes(entry, join(staging, "entries", name));
      savedEntries.push(name);
    }
    writeFileSync(join(staging, "record.json"), JSON.stringify({ version, entries: savedEntries }));
    rmSync(destination, { recursive: true, force: true });
    renameSync(staging, destination);
    return destination;
  } catch {
    removeQuietly(staging);
    return null;
  }
}

function prepareLocalRestore(
  npmPackage: string,
  version: string,
  packageDir: string,
  entries: string[],
): PreparedRestore | null {
  const snapshotDir = takeLocalSnapshot(npmPackage, version, packageDir, entries);
  if (!snapshotDir) return null;
  const packageStaging = `${packageDir}.restore-${process.pid}-${randomUUID()}`;
  const entryPlans: EntryRestorePlan[] = [];
  try {
    copyBytes(join(snapshotDir, "package"), packageStaging);
    for (const entry of entries) {
      const savedName = basename(entry);
      const saved = join(snapshotDir, "entries", savedName);
      if (!pathExists(saved)) continue;
      mkdirSync(dirname(entry), { recursive: true });
      const staging = `${entry}.restore-${process.pid}-${randomUUID()}`;
      copyBytes(saved, staging);
      entryPlans.push({ entry, staging, savedName });
    }
    const prepared: PreparedRestore = {
      version,
      npmPackage,
      packageDir,
      snapshotDir,
      packageStaging,
      entryPlans,
      scriptPath: join(backupRoot(npmPackage), "restore.mjs"),
    };
    writePending(prepared);
    return prepared;
  } catch {
    removeQuietly(packageStaging);
    for (const plan of entryPlans) removeQuietly(plan.staging);
    removeQuietly(snapshotDir);
    removeQuietly(join(backupRoot(npmPackage), "pending.json"));
    return null;
  }
}

function releasePrepared(prepared: PreparedRestore): void {
  rmSync(prepared.packageStaging, { recursive: true, force: true });
  for (const plan of prepared.entryPlans) rmSync(plan.staging, { recursive: true, force: true });
  rmSync(join(backupRoot(prepared.npmPackage), "pending.json"), { force: true });
}

class SwapLeftAsideError extends Error {
  constructor(
    readonly asidePath: string,
    readonly stagingPath: string,
  ) {
    super("restore swap left the previous tree beside the destination");
  }
}

/** Swap a staged copy into place. Returns the previous tree so the caller can undo. */
function commitStaged(staging: string, destination: string): string | null {
  const aside = `${destination}.aside-${process.pid}-${randomUUID()}`;
  let movedAside = false;
  try {
    renameSync(destination, aside);
    movedAside = true;
  } catch (error) {
    if (spawnErrorCode(error) !== "ENOENT") throw error;
  }
  try {
    renameSync(staging, destination);
    return movedAside ? aside : null;
  } catch (error) {
    if (movedAside) {
      try {
        renameSync(aside, destination);
      } catch {
        throw new SwapLeftAsideError(aside, staging);
      }
    }
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

function undoStaged(destination: string, aside: string | null): void {
  if (!aside) {
    rmSync(destination, { recursive: true, force: true });
    return;
  }
  const failed = `${destination}.failed-${process.pid}-${randomUUID()}`;
  renameSync(destination, failed);
  try {
    renameSync(aside, destination);
  } catch (error) {
    try {
      renameSync(failed, destination);
    } catch {
      /* The failed copy and the previous tree both remain on disk. */
    }
    throw error;
  }
  rmSync(failed, { recursive: true, force: true });
}

function materializeStaging(staging: string, source: string): string {
  if (pathExists(staging)) return staging;
  const fresh = `${staging}.retry-${process.pid}-${randomUUID()}`;
  mkdirSync(dirname(fresh), { recursive: true });
  copyBytes(source, fresh);
  return fresh;
}

interface RestoreAttempt {
  /** Every swap landed and was not undone. */
  committed: boolean;
  /** An undo failed, or the package and command entry are not one version. */
  split: boolean;
  recoveryPaths: string[];
  asides: string[];
}

/**
 * Put the copies made before npm back. A missing pre-staged copy is rebuilt
 * from the snapshot. Nothing is swapped until every copy is ready.
 */
function restorePrepared(
  prepared: PreparedRestore,
  onBeforeEntryRestore?: () => void,
): RestoreAttempt {
  const recoveryPaths = [prepared.snapshotDir, prepared.scriptPath];
  const packageSource = join(prepared.snapshotDir, "package");
  let packageStaging = prepared.packageStaging;
  const entryStaging: { entry: string; staging: string }[] = [];
  try {
    packageStaging = materializeStaging(prepared.packageStaging, packageSource);
    for (const plan of prepared.entryPlans) {
      const saved = join(prepared.snapshotDir, "entries", plan.savedName);
      if (!pathExists(plan.staging) && !pathExists(saved)) continue;
      entryStaging.push({
        entry: plan.entry,
        staging: materializeStaging(plan.staging, saved),
      });
    }
  } catch {
    return { committed: false, split: false, recoveryPaths, asides: [] };
  }

  const committed: { destination: string; aside: string | null }[] = [];
  const asides: string[] = [];
  try {
    const packageAside = commitStaged(packageStaging, prepared.packageDir);
    committed.push({ destination: prepared.packageDir, aside: packageAside });
    if (packageAside) asides.push(packageAside);
    onBeforeEntryRestore?.();
    for (const plan of entryStaging) {
      mkdirSync(dirname(plan.entry), { recursive: true });
      const aside = commitStaged(plan.staging, plan.entry);
      committed.push({ destination: plan.entry, aside });
      if (aside) asides.push(aside);
    }
    return { committed: true, split: false, recoveryPaths, asides };
  } catch (error) {
    const splitPaths = [...recoveryPaths];
    if (error instanceof SwapLeftAsideError) {
      splitPaths.push(error.asidePath, error.stagingPath);
    }
    let split = error instanceof SwapLeftAsideError;
    for (const item of committed.reverse()) {
      try {
        undoStaged(item.destination, item.aside);
      } catch {
        split = true;
        if (item.aside) splitPaths.push(item.aside);
      }
    }
    return { committed: false, split, recoveryPaths: splitPaths, asides };
  }
}

type RestoreLayout = "previous" | "other" | "split";

function entryBytesMatch(entry: string, snapshotDir: string): boolean | null {
  const saved = join(snapshotDir, "entries", basename(entry));
  try {
    return readFileSync(entry).equals(readFileSync(saved));
  } catch {
    return null;
  }
}

/** Compare the live package and command entry with the saved version. */
function classifyRestore(
  packageDir: string,
  entries: string[],
  snapshotDir: string,
  previousVersion: string,
): RestoreLayout {
  const diskVersion = readInstalledVersion(packageDir);
  const compared = entries
    .map((entry) => entryBytesMatch(entry, snapshotDir))
    .filter((matched): matched is boolean => matched !== null);
  const entryDiffers = compared.some((matched) => !matched);
  const entryMatches = compared.length > 0 && compared.every((matched) => matched);
  if (diskVersion === previousVersion && entryDiffers) return "split";
  if (diskVersion !== previousVersion && entryMatches) return "split";
  if (diskVersion === previousVersion) return "previous";
  return "other";
}

type EntryLocation = "inside" | "outside" | "unknown";

/** Unknown means the entry could not be resolved. Automatic installs must not treat that as inside. */
function locateEntry(root: string, prefix: string | null, runningEntry: string): EntryLocation {
  try {
    const entryReal = realpathSync(runningEntry);
    const bases = [root, prefix].filter((base): base is string => Boolean(base));
    const inside = bases.some((base) => {
      const baseReal = realpathSync(base);
      const basePrefix = baseReal.endsWith(sep) ? baseReal : `${baseReal}${sep}`;
      return entryReal === baseReal || entryReal.startsWith(basePrefix);
    });
    return inside ? "inside" : "outside";
  } catch {
    return "unknown";
  }
}

function identitiesDiffer(
  before: { device: number; inode: number } | null,
  after: { device: number; inode: number } | null,
): boolean {
  if (!before || !after) return false;
  return before.device !== after.device || before.inode !== after.inode;
}

function installSpec(npmPackage: string, version: string | null): string {
  return version ? `${npmPackage}@${version}` : `${npmPackage}@latest`;
}

/** A requested pin write, including clearing one, must report whether it landed. */
function commitRequestedPin(pin: string | null | undefined, npmPackage: string): boolean {
  if (typeof pin === "string") return writePinnedVersion(pin, npmPackage);
  if (pin === null) return clearPinnedVersion(npmPackage);
  return true;
}

function rejectedPin(
  request: NpmPackageUpdateRequest,
  result: NpmPackageUpdateResult,
): NpmPackageUpdateResult {
  if (request.mode !== "explicit" || request.pin === undefined) return result;
  if (commitRequestedPin(request.pin, request.npmPackage)) return result;
  return {
    ...result,
    status: "failed",
    reason: request.pin === null ? "pin-clear-failed" : "pin-failed",
  };
}

function runInstall(run: SpawnRunner, npmPath: string, spec: string): SpawnResult {
  return run({
    command: npmPath,
    args: ["install", "-g", spec, `--registry=${NPM_REGISTRY}`],
  });
}

/** Lock directory for one global install. The path depends only on that install directory and package. */
export function installLockPath(installDirectory: string, npmPackage: string): string {
  return join(installDirectory, `.bailian-npm-update-${packageKey(npmPackage)}.lock`);
}

type LockCreateResult =
  | { status: "acquired"; marker: string }
  | { status: "busy" }
  | { status: "unavailable" };

function lockOwnerAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return spawnErrorCode(error) !== "ESRCH";
  }
}

function ownerPid(markerName: string): number | null {
  const match = /^owner-(\d+)-[0-9a-f-]+$/i.exec(markerName);
  if (!match?.[1]) return null;
  const pid = Number(match[1]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function lockLooksBusy(lockDirectory: string): boolean {
  try {
    const names = readdirSync(lockDirectory);
    if (names.length !== 1) return false;
    const pid = ownerPid(names[0] ?? "");
    return pid !== null && lockOwnerAlive(pid);
  } catch {
    return false;
  }
}

/**
 * Drop a lock nobody live owns. Unlink only the dead marker, then remove the
 * directory. `rmdir` fails if another process published a new marker, so that
 * lock is left alone.
 */
function reclaimAbandonedLock(lockDirectory: string): boolean {
  let names: string[];
  try {
    const stats = lstatSync(lockDirectory);
    if (!stats.isDirectory()) {
      rmSync(lockDirectory, { force: true });
      return true;
    }
    names = readdirSync(lockDirectory);
  } catch (error) {
    return spawnErrorCode(error) === "ENOENT";
  }
  if (names.length === 0) {
    try {
      rmdirSync(lockDirectory);
      return true;
    } catch (error) {
      return spawnErrorCode(error) === "ENOENT";
    }
  }
  if (names.length !== 1) return false;
  const markerName = names[0] ?? "";
  const pid = ownerPid(markerName);
  if (pid === null || lockOwnerAlive(pid)) return false;
  try {
    rmSync(join(lockDirectory, markerName));
    rmdirSync(lockDirectory);
    return true;
  } catch (error) {
    return spawnErrorCode(error) === "ENOENT";
  }
}

function releaseLockDirectory(lockDirectory: string, marker: string): void {
  try {
    rmSync(marker);
    rmdirSync(lockDirectory);
  } catch {
    /* A missing marker or a directory that gained a new owner stays for the next acquire. */
  }
}

/**
 * The owner marker is written inside a private directory, then that directory
 * is renamed onto the lock path. The published lock is never an empty file
 * another process can delete and replace.
 */
function publishLock(lockDirectory: string): LockCreateResult | "exists" {
  const markerName = `owner-${process.pid}-${randomUUID()}`;
  const staging = `${lockDirectory}.${process.pid}.${randomUUID()}`;
  try {
    try {
      lstatSync(lockDirectory);
      return "exists";
    } catch (error) {
      if (spawnErrorCode(error) !== "ENOENT") return { status: "unavailable" };
    }
    mkdirSync(staging);
    writeFileSync(join(staging, markerName), "");
    renameSync(staging, lockDirectory);
    return { status: "acquired", marker: join(lockDirectory, markerName) };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    const code = spawnErrorCode(error);
    let destinationPresent = false;
    try {
      lstatSync(lockDirectory);
      destinationPresent = true;
    } catch {
      destinationPresent = false;
    }
    if (
      destinationPresent &&
      (code === "EEXIST" || code === "ENOTEMPTY" || code === "ENOTDIR" || code === "EPERM")
    ) {
      return "exists";
    }
    return { status: "unavailable" };
  }
}

function tryCreateLock(lockDirectory: string, allowReclaim = true): LockCreateResult {
  const published = publishLock(lockDirectory);
  if (published !== "exists") return published;
  if (!allowReclaim || !reclaimAbandonedLock(lockDirectory)) {
    return { status: lockLooksBusy(lockDirectory) ? "busy" : "unavailable" };
  }
  return tryCreateLock(lockDirectory, false);
}

/**
 * One Node process holds the install lock. No perl or PowerShell.
 * Automatic attempts do not wait. Explicit attempts wait until the holder exits.
 */
export function acquireInstallLock(request: {
  lockFile: string;
  mode: "explicit" | "automatic";
}): Promise<LockAcquireResult> {
  const deadline = Date.now() + (request.mode === "automatic" ? 0 : LOCK_WAIT_MS);
  return new Promise((resolve) => {
    const attempt = () => {
      const result = tryCreateLock(request.lockFile);
      if (result.status === "acquired") {
        resolve({ release: () => releaseLockDirectory(request.lockFile, result.marker) });
        return;
      }
      if (
        request.mode === "automatic" ||
        result.status === "unavailable" ||
        Date.now() >= deadline
      ) {
        resolve(result.status === "busy" ? "busy" : "unavailable");
        return;
      }
      setTimeout(attempt, LOCK_POLL_MS);
    };
    attempt();
  });
}

interface EntryProbe {
  /** The process started and produced an exit code. */
  ran: boolean;
  /** Exit code was 0. */
  ok: boolean;
  version: string | null;
  /**
   * The executable exists, but Windows reported a sharing violation (EBUSY).
   * A missing command (ENOENT) and a timeout (ETIMEDOUT) are not locks.
   */
  locked: boolean;
}

const probeNotStarted: EntryProbe = { ran: false, ok: false, version: null, locked: false };

function probeEntry(run: SpawnRunner, executable: string): EntryProbe {
  try {
    const stats = lstatSync(executable);
    if (!stats.isFile() && !stats.isSymbolicLink()) return probeNotStarted;
  } catch {
    return probeNotStarted;
  }
  const result = run({
    command: executable,
    args: ["--version"],
    env: { ...process.env, NO_UPDATE_NOTIFIER: "1" },
    timeoutMs: ENTRY_TIMEOUT_MS,
  });
  if (result.status === null) {
    return { ran: false, ok: false, version: null, locked: result.errorCode === "EBUSY" };
  }
  return {
    ran: true,
    ok: result.status === 0,
    version: versionToken(result.stdout),
    locked: false,
  };
}

function entryReports(probe: EntryProbe, version: string | null): boolean {
  return probe.ok && probe.version === version;
}

/**
 * One global npm install for this package, guarded by a lock held for the
 * install. The installed files are copied locally before npm replaces them.
 * A failed install, or a new entry that does not run, is put back from that
 * copy, including silent updates. The old version is not downloaded again.
 */
export async function performNpmPackageUpdate(
  request: NpmPackageUpdateRequest,
): Promise<NpmPackageUpdateResult> {
  const platform = request.platform ?? process.platform;
  const commandTimeoutMs = request.mode === "automatic" ? AUTOMATIC_NPM_TIMEOUT_MS : NPM_TIMEOUT_MS;
  const spawn = request.run ?? defaultSpawnRunner;
  const run: SpawnRunner = (spawnRequest) =>
    spawn({ ...spawnRequest, timeoutMs: spawnRequest.timeoutMs ?? commandTimeoutMs });
  const statPackage = request.statPackage ?? defaultStat;
  const acquireLock = request.acquireLock ?? acquireInstallLock;
  const resolved = resolveNpm(run, platform);
  const installDirectory = resolved.prefix ?? resolved.root;
  if (!installDirectory) {
    return request.mode === "automatic"
      ? { status: "skipped", reason: "lock-unavailable", diagnostics: resolved.diagnostics }
      : { status: "failed", reason: "lock-unavailable", diagnostics: resolved.diagnostics };
  }
  const lock = await acquireLock({
    lockFile: installLockPath(installDirectory, request.npmPackage),
    mode: request.mode,
  });
  if (lock === "busy") {
    return request.mode === "automatic"
      ? { status: "locked", diagnostics: resolved.diagnostics }
      : { status: "locked", reason: "busy", diagnostics: resolved.diagnostics };
  }
  if (lock === "unavailable") {
    return request.mode === "automatic"
      ? { status: "skipped", reason: "lock-unavailable", diagnostics: resolved.diagnostics }
      : { status: "failed", reason: "lock-unavailable", diagnostics: resolved.diagnostics };
  }
  try {
    const packageDir = resolved.root ? packageDirectory(resolved.root, request.npmPackage) : null;
    const previousVersion = packageDir ? readInstalledVersion(packageDir) : null;
    const entryLocation =
      resolved.root && request.runningEntry
        ? locateEntry(resolved.root, resolved.prefix, request.runningEntry)
        : "inside";
    if (
      request.mode === "automatic" &&
      (entryLocation === "outside" || entryLocation === "unknown")
    ) {
      return {
        status: "skipped",
        reason: "different-install",
        diagnostics: resolved.diagnostics,
        currentEntryUnchanged: true,
      };
    }
    if (request.mode === "automatic" && !previousVersion) {
      return { status: "skipped", reason: "no-baseline", diagnostics: resolved.diagnostics };
    }
    const pinned = readPinnedVersion(request.npmPackage);
    const diskAhead =
      previousVersion !== null &&
      request.targetVersion !== null &&
      compareVersion(previousVersion, request.targetVersion) > 0;
    if (request.mode === "automatic" && diskAhead) {
      return {
        status: "skipped",
        reason: "ahead",
        version: previousVersion ?? undefined,
        diagnostics: resolved.diagnostics,
      };
    }
    if (request.mode === "automatic" && pinned !== null) {
      return { status: "skipped", reason: "pinned", diagnostics: resolved.diagnostics };
    }
    if (
      previousVersion !== null &&
      request.targetVersion !== null &&
      previousVersion === request.targetVersion
    ) {
      return rejectedPin(request, {
        status: "skipped",
        reason: "current",
        version: previousVersion,
        diagnostics: resolved.diagnostics,
      });
    }
    const binDirectory = resolved.prefix ? globalBinDirectory(resolved.prefix, platform) : null;
    const executable = binDirectory ? entryPath(binDirectory, request.binName, platform) : null;
    const entries = executable ? [executable] : [];
    const prepared =
      previousVersion && packageDir
        ? prepareLocalRestore(request.npmPackage, previousVersion, packageDir, entries)
        : null;
    if (previousVersion && packageDir && !prepared) {
      return {
        status: "failed",
        reason: "no-local-backup",
        version: previousVersion,
        diagnostics: resolved.diagnostics,
      };
    }
    const finish = (result: NpmPackageUpdateResult): NpmPackageUpdateResult => {
      const done =
        result.status === "updated" ||
        result.status === "scheduled" ||
        result.status === "rolled-back" ||
        (result.status === "failed" && result.reason === "npm-failed");
      let next = result;
      if (done && prepared) releasePrepared(prepared);
      if (!done && prepared) {
        const paths = [...(result.recoveryPaths ?? []), prepared.snapshotDir, prepared.scriptPath];
        next = {
          ...result,
          localRestore: localRestoreCommand(prepared.scriptPath),
          recoveryPaths: [...new Set(paths)],
        };
      }
      if (
        (next.status === "updated" || next.status === "scheduled") &&
        !next.currentEntryUnchanged
      ) {
        return rejectedPin(request, next);
      }
      return next;
    };

    request.onBeforeInstall?.();
    const spec = installSpec(request.npmPackage, request.targetVersion);
    const installed = runInstall(run, resolved.npmPath, spec);
    const installedVersion = packageDir ? readInstalledVersion(packageDir) : null;
    const probe = executable ? probeEntry(run, executable) : probeNotStarted;
    const currentEntryUnchanged = entryLocation === "outside";
    const targetMatched =
      request.targetVersion === null
        ? Boolean(installedVersion)
        : installedVersion === request.targetVersion;
    const diagnostics = [resolved.diagnostics, installed.stderr].filter(Boolean).join("\n");
    const reportedTarget = request.targetVersion ?? installedVersion;

    if (installed.status === 0 && targetMatched && entryReports(probe, reportedTarget)) {
      return finish({
        status: "updated",
        version: installedVersion ?? undefined,
        diagnostics,
        currentEntryUnchanged,
      });
    }
    if (installed.status === 0 && targetMatched && platform === "win32" && probe.locked) {
      return finish({
        status: "scheduled",
        version: installedVersion ?? undefined,
        reason: "entry-locked",
        diagnostics,
        currentEntryUnchanged,
      });
    }
    const previousEntryHealthy =
      previousVersion !== null &&
      installedVersion === previousVersion &&
      entryReports(probe, previousVersion);
    if (installed.status !== 0 && previousEntryHealthy) {
      return finish({
        status: "failed",
        reason: "npm-failed",
        version: installedVersion ?? previousVersion ?? undefined,
        diagnostics,
        currentEntryUnchanged,
      });
    }
    if (!previousVersion || !packageDir || !prepared) {
      return finish({
        status: "failed",
        version: installedVersion ?? undefined,
        reason: "npm-failed",
        diagnostics,
        currentEntryUnchanged,
      });
    }
    const observed = statPackage(packageDir);
    const again = statPackage(packageDir);
    if (identitiesDiffer(observed, again)) {
      return finish({
        status: "failed",
        reason: "identity-changed",
        version: previousVersion,
        diskVersion: installedVersion ?? undefined,
        diagnostics,
        currentEntryUnchanged,
      });
    }
    if (!entryReports(probe, reportedTarget) || !targetMatched || installed.status !== 0) {
      const attempt = restorePrepared(prepared, request.onBeforeEntryRestore);
      const layout = classifyRestore(packageDir, entries, prepared.snapshotDir, previousVersion);
      const diskVersion = readInstalledVersion(packageDir) ?? installedVersion ?? undefined;
      const recoveryPaths = [...new Set([...attempt.recoveryPaths, ...attempt.asides])];
      if (attempt.split || layout === "split") {
        return finish({
          status: "failed",
          reason: "restore-split",
          version: previousVersion,
          diskVersion,
          recoveryPaths,
          diagnostics,
          currentEntryUnchanged,
        });
      }
      if (layout === "previous" && attempt.committed) {
        const restoredProbe = executable ? probeEntry(run, executable) : probeNotStarted;
        if (entryReports(restoredProbe, previousVersion)) {
          for (const aside of attempt.asides) rmSync(aside, { recursive: true, force: true });
          return finish({
            status: "rolled-back",
            version: previousVersion,
            diagnostics,
            currentEntryUnchanged,
          });
        }
        return finish({
          status: "failed",
          reason: "restore-unverified",
          version: previousVersion,
          diskVersion: diskVersion ?? previousVersion,
          recoveryPaths,
          diagnostics,
          currentEntryUnchanged,
        });
      }
      return finish({
        status: "failed",
        reason: "restore-failed",
        version: previousVersion,
        diskVersion,
        recoveryPaths,
        diagnostics,
        currentEntryUnchanged,
      });
    }
    return finish({
      status: "updated",
      version: installedVersion ?? undefined,
      diagnostics,
      currentEntryUnchanged,
    });
  } finally {
    lock.release();
  }
}
