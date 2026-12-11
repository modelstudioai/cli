import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, sep } from "node:path";

import { getConfigDir } from "bailian-cli-core";

import {
  clearPinnedVersion,
  compareVersion,
  pinRecordStatus,
  readPinnedVersion,
  writePinnedVersion,
} from "./update-checker.ts";

const TEN_MINUTES_MS = 10 * 60 * 1000;
/** Explicit and silent installs share one limit. Past it, the npm process group is stopped. */
const NPM_TIMEOUT_MS = TEN_MINUTES_MS;
const AUTOMATIC_NPM_TIMEOUT_MS = TEN_MINUTES_MS;
const ENTRY_TIMEOUT_MS = 15_000;
const LOCK_WAIT_MS = TEN_MINUTES_MS;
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
   * Set only when the installed version is no longer published. A downgrade
   * then replaces that version, and skips if a different version is on disk
   * when the lock is acquired. A newer install that is still published stays.
   */
  allowDowngrade?: boolean;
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

/** Bin names from the published package. The running command is kept when the manifest omits it. */
function declaredBinNames(packageDir: string | null, fallback: string): string[] {
  const names: string[] = [];
  if (packageDir) {
    try {
      const parsed = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf-8")) as {
        name?: unknown;
        bin?: unknown;
      };
      const binField = parsed.bin;
      if (typeof binField === "string") {
        const packageName =
          typeof parsed.name === "string" ? (parsed.name.split("/").pop() ?? "") : "";
        if (packageName) names.push(packageName);
      } else if (binField && typeof binField === "object") {
        for (const [name, target] of Object.entries(binField as Record<string, unknown>)) {
          if (name && typeof target === "string") names.push(name);
        }
      }
    } catch {
      /* A missing manifest still backs up the running command. */
    }
  }
  if (!names.includes(fallback)) names.unshift(fallback);
  return names;
}

function uniquePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const entry of paths) {
    if (seen.has(entry)) continue;
    seen.add(entry);
    ordered.push(entry);
  }
  return ordered;
}

/** Primary shims plus a Windows PowerShell shim when that file is already installed. */
function trackedCommandPaths(
  binDirectory: string,
  names: string[],
  platform: NodeJS.Platform,
): string[] {
  const paths: string[] = [];
  for (const name of names) {
    paths.push(entryPath(binDirectory, name, platform));
    if (platform !== "win32") continue;
    const powershell = join(binDirectory, `${name}.ps1`);
    if (pathExists(powershell)) paths.push(powershell);
  }
  return uniquePaths(paths);
}

function versionToken(output: string): string | null {
  const token = output.trim().split(/\s+/).pop()?.replace(/^v/, "");
  return token && token.length > 0 ? token : null;
}

function prefixDigest(prefix: string): string {
  let resolved = prefix;
  try {
    resolved = realpathSync(prefix);
  } catch {
    resolved = prefix;
  }
  return createHash("sha256").update(resolved).digest("hex").slice(0, 16);
}

/** Per-prefix backup directory. Two npm prefixes do not share one snapshot. */
export function npmUpdateBackupRoot(prefix: string, npmPackage: string): string {
  return join(getConfigDir(), "npm-backup", prefixDigest(prefix), packageKey(npmPackage));
}

function backupRoot(prefix: string, npmPackage: string): string {
  return npmUpdateBackupRoot(prefix, npmPackage);
}

function snapshotDirectory(prefix: string, npmPackage: string, version: string): string {
  return join(backupRoot(prefix, npmPackage), version);
}

function snapshotIsComplete(destination: string): boolean {
  try {
    const record = JSON.parse(readFileSync(join(destination, "record.json"), "utf-8")) as {
      complete?: unknown;
    };
    return record.complete === true && pathExists(join(destination, "package", "package.json"));
  } catch {
    return false;
  }
}

function manifestRelativePaths(packageDir: string): string[] {
  const relativePaths = new Set<string>(["package.json"]);
  let manifest: { files?: unknown; bin?: unknown } = {};
  try {
    manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf-8")) as {
      files?: unknown;
      bin?: unknown;
    };
  } catch {
    return ["package.json"];
  }
  if (Array.isArray(manifest.files)) {
    for (const entry of manifest.files) {
      if (typeof entry !== "string") continue;
      if (
        entry === "node_modules" ||
        entry.startsWith("node_modules/") ||
        entry.startsWith("node_modules\\")
      ) {
        continue;
      }
      relativePaths.add(entry);
    }
  }
  const binField = manifest.bin;
  if (typeof binField === "string") relativePaths.add(binField);
  else if (binField && typeof binField === "object") {
    for (const target of Object.values(binField as Record<string, unknown>)) {
      if (typeof target === "string") relativePaths.add(target);
    }
  }
  return [...relativePaths];
}

function copySavedTree(source: string, destination: string): void {
  const stats = lstatSync(source);
  if (stats.isSymbolicLink()) {
    mkdirSync(dirname(destination), { recursive: true });
    symlinkSync(readlinkSync(source), destination);
    return;
  }
  if (stats.isDirectory()) {
    mkdirSync(destination, { recursive: true });
    for (const name of readdirSync(source)) {
      if (name === "node_modules") continue;
      copySavedTree(join(source, name), join(destination, name));
    }
    return;
  }
  if (!stats.isFile()) return;
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
}

function placeFileOver(source: string, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  const temporary = join(dirname(destination), `.bailian-restore-${process.pid}-${randomUUID()}`);
  copyFileSync(source, temporary);
  renameSync(temporary, destination);
}

function placeLinkOver(target: string, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  const temporary = join(dirname(destination), `.bailian-restore-${process.pid}-${randomUUID()}`);
  symlinkSync(target, temporary);
  renameSync(temporary, destination);
}

/** Write saved files into the existing directory. The directory itself is not renamed. */
function overlaySavedTree(source: string, destination: string): void {
  const stats = lstatSync(source);
  if (stats.isSymbolicLink()) {
    placeLinkOver(readlinkSync(source), destination);
    return;
  }
  if (stats.isDirectory()) {
    mkdirSync(destination, { recursive: true });
    for (const name of readdirSync(source)) {
      overlaySavedTree(join(source, name), join(destination, name));
    }
    return;
  }
  if (stats.isFile()) placeFileOver(source, destination);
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
  prefix: string;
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

const RESTORE_SCRIPT = `import { cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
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

function overlay(source, destination) {
  const stats = lstatSync(source);
  if (stats.isDirectory()) {
    mkdirSync(destination, { recursive: true });
    for (const name of readdirSync(source)) overlay(join(source, name), join(destination, name));
    return;
  }
  mkdirSync(dirname(destination), { recursive: true });
  const temporary = join(dirname(destination), ".bailian-restore-" + process.pid + "-" + randomUUID());
  if (stats.isSymbolicLink()) symlinkSync(readlinkSync(source), temporary);
  else cpSync(source, temporary);
  renameSync(temporary, destination);
}

const committed = [];
try {
  const packageStaging = materialize(pending.packageStaging, join(pending.snapshotDir, "package"));
  overlay(packageStaging, pending.packageDir);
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
    \`Saved files: \${pending.snapshotDir}. Or run: npm install -g \${pending.npmPackage}@\${pending.version}\`,
  );
  process.exit(1);
}
`;

function localRestoreCommand(scriptPath: string): string {
  const quoted = /[\s"]/.test(scriptPath) ? `"${scriptPath.replaceAll('"', '\\"')}"` : scriptPath;
  return `node ${quoted}`;
}

function restorePointerPath(npmPackage: string): string {
  return join(getConfigDir(), "npm-backup", packageKey(npmPackage), "restore-command.txt");
}

/** Command that puts the pre-update files back if this process stops after npm. */
export function npmPackageRestoreCommand(npmPackage: string): string {
  try {
    const scriptPath = readFileSync(restorePointerPath(npmPackage), "utf-8").trim();
    if (scriptPath) return localRestoreCommand(scriptPath);
  } catch {
    /* Prepare has not written a command for this package yet. */
  }
  return localRestoreCommand(
    join(getConfigDir(), "npm-backup", packageKey(npmPackage), "restore.mjs"),
  );
}

function writePending(prepared: PreparedRestore): void {
  const root = backupRoot(prepared.prefix, prepared.npmPackage);
  mkdirSync(root, { recursive: true });
  writeFileSync(prepared.scriptPath, RESTORE_SCRIPT);
  mkdirSync(dirname(restorePointerPath(prepared.npmPackage)), { recursive: true });
  writeFileSync(restorePointerPath(prepared.npmPackage), prepared.scriptPath);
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

function savePackageSelection(packageDir: string, destinationPackage: string): void {
  mkdirSync(destinationPackage, { recursive: true });
  for (const relative of manifestRelativePaths(packageDir)) {
    const source = join(packageDir, relative);
    if (!pathExists(source)) continue;
    copySavedTree(source, join(destinationPackage, relative));
  }
}

/**
 * Save this package's manifest, published files, bin targets, and command
 * entries. `node_modules` is not copied. A complete snapshot for the same
 * prefix and version is left in place.
 */
function takeLocalSnapshot(
  prefix: string,
  npmPackage: string,
  version: string,
  packageDir: string,
  entries: string[],
): string | null {
  const destination = snapshotDirectory(prefix, npmPackage, version);
  if (snapshotIsComplete(destination)) return destination;
  const staging = `${destination}.staging-${process.pid}-${randomUUID()}`;
  try {
    mkdirSync(join(staging, "entries"), { recursive: true });
    savePackageSelection(packageDir, join(staging, "package"));
    if (!pathExists(join(staging, "package", "package.json"))) {
      throw new Error("package.json was not saved");
    }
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
      const saved = join(staging, "entries", name);
      if (stats.isSymbolicLink()) symlinkSync(readlinkSync(entry), saved);
      else copyFileSync(entry, saved);
      savedEntries.push(name);
    }
    writeFileSync(
      join(staging, "record.json"),
      JSON.stringify({ version, entries: savedEntries, complete: true }),
    );
    rmSync(destination, { recursive: true, force: true });
    renameSync(staging, destination);
    return destination;
  } catch {
    removeQuietly(staging);
    return null;
  }
}

function prepareLocalRestore(
  prefix: string,
  npmPackage: string,
  version: string,
  packageDir: string,
  entries: string[],
): PreparedRestore | null {
  const snapshotDir = takeLocalSnapshot(prefix, npmPackage, version, packageDir, entries);
  if (!snapshotDir) return null;
  const root = backupRoot(prefix, npmPackage);
  const packageStaging = join(root, `staging-${process.pid}-${randomUUID()}`);
  const entryPlans: EntryRestorePlan[] = [];
  try {
    copySavedTree(join(snapshotDir, "package"), packageStaging);
    for (const entry of entries) {
      const savedName = basename(entry);
      const saved = join(snapshotDir, "entries", savedName);
      if (!pathExists(saved)) continue;
      mkdirSync(dirname(entry), { recursive: true });
      const staging = `${entry}.restore-${process.pid}-${randomUUID()}`;
      copySavedTree(saved, staging);
      entryPlans.push({ entry, staging, savedName });
    }
    const prepared: PreparedRestore = {
      version,
      npmPackage,
      prefix,
      packageDir,
      snapshotDir,
      packageStaging,
      entryPlans,
      scriptPath: join(root, "restore.mjs"),
    };
    writePending(prepared);
    return prepared;
  } catch {
    removeQuietly(packageStaging);
    for (const plan of entryPlans) removeQuietly(plan.staging);
    removeQuietly(snapshotDir);
    removeQuietly(join(root, "pending.json"));
    return null;
  }
}

function releasePrepared(prepared: PreparedRestore): void {
  rmSync(prepared.packageStaging, { recursive: true, force: true });
  for (const plan of prepared.entryPlans) rmSync(plan.staging, { recursive: true, force: true });
  rmSync(join(backupRoot(prepared.prefix, prepared.npmPackage), "pending.json"), { force: true });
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
    overlaySavedTree(packageStaging, prepared.packageDir);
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
  if (!pathExists(saved)) return null;
  if (!pathExists(entry)) return false;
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
    args: ["install", "-g", spec],
  });
}

/** Lock directory beside the package, under `npm root -g`, not the prefix or the temp dir. */
export function installLockPath(npmRoot: string, npmPackage: string): string {
  return join(npmRoot, ".bailian-update-lock", packageKey(npmPackage));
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
    // The staging directory is a sibling of the lock. A fresh npm root has no
    // `.bailian-update-lock` parent, and mkdir does not create that parent.
    mkdirSync(dirname(lockDirectory), { recursive: true });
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
  /** The command file is gone. */
  missing: boolean;
  /** The probe ended without a version and without a definite start failure. */
  timedOut: boolean;
}

const probeNotStarted: EntryProbe = {
  ran: false,
  ok: false,
  version: null,
  locked: false,
  missing: false,
  timedOut: false,
};

function probeLaunch(
  executable: string,
  platform: NodeJS.Platform,
): { command: string; args: string[] } {
  if (platform === "win32" && /\.ps1$/i.test(executable)) {
    // CreateProcess cannot run a .ps1, and cmd.exe does not either. A failed
    // probe here used to roll back an update whose .cmd shim already ran.
    return {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        executable,
        "--version",
      ],
    };
  }
  return { command: executable, args: ["--version"] };
}

function probeEntry(run: SpawnRunner, executable: string, platform: NodeJS.Platform): EntryProbe {
  try {
    const stats = lstatSync(executable);
    if (!stats.isFile() && !stats.isSymbolicLink()) return probeNotStarted;
  } catch {
    return probeNotStarted;
  }
  const launched = probeLaunch(executable, platform);
  const result = run({
    command: launched.command,
    args: launched.args,
    env: { ...process.env, NO_UPDATE_NOTIFIER: "1" },
    timeoutMs: ENTRY_TIMEOUT_MS,
  });
  if (result.status === null) {
    const version = versionToken(result.stdout);
    return {
      ran: false,
      ok: false,
      version,
      locked: result.errorCode === "EBUSY",
      missing: result.errorCode === "ENOENT",
      timedOut: !version && result.errorCode !== "ENOENT" && result.errorCode !== "EBUSY",
    };
  }
  return {
    ran: true,
    ok: result.status === 0,
    version: versionToken(result.stdout),
    locked: false,
    missing: false,
    timedOut: false,
  };
}

/** Exit 0 and this version. A crash after the version line is not a successful start. */
function entryReports(probe: EntryProbe, version: string | null): boolean {
  return Boolean(version) && probe.ok && probe.version === version;
}

interface EntryCheck {
  drives: boolean;
  probe: EntryProbe;
}

function inspectEntries(
  run: SpawnRunner,
  entries: string[],
  platform: NodeJS.Platform,
): EntryCheck[] {
  return entries.map((executable) => ({
    drives: entryDrivesVerification(executable, platform),
    probe: probeEntry(run, executable, platform),
  }));
}

function drivingReport(checks: EntryCheck[], version: string | null): boolean {
  const driving = checks.filter((check) => check.drives);
  return driving.length > 0 && driving.every((check) => entryReports(check.probe, version));
}

/** Every npm-managed entry must exit 0 on the restored version. A regular file still has to start. */
function rollbackReports(checks: EntryCheck[], version: string): boolean {
  if (checks.length === 0) return false;
  const driving = checks.filter((check) => check.drives);
  const required = driving.length > 0 ? driving : checks.slice(0, 1);
  return required.every((check) => entryReports(check.probe, version));
}

/**
 * A regular file in the prefix is not replaced by npm, so its `--version` must
 * not decide a write-back. Symlinks and Windows shims are the entries npm replaces.
 * A missing path is one npm would create.
 */
function entryDrivesVerification(executable: string, platform: NodeJS.Platform): boolean {
  try {
    const stats = lstatSync(executable);
    if (stats.isSymbolicLink()) return true;
    if (platform === "win32" && /\.(?:cmd|ps1)$/i.test(executable)) return true;
    return false;
  } catch {
    return true;
  }
}

function packageNameAllowsRestore(packageDir: string, npmPackage: string): boolean {
  try {
    lstatSync(packageDir);
  } catch {
    return true;
  }
  try {
    const parsed = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf-8")) as {
      name?: unknown;
    };
    return typeof parsed.name !== "string" || parsed.name === npmPackage;
  } catch {
    return true;
  }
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
  const acquireLock = request.acquireLock ?? acquireInstallLock;
  const resolved = resolveNpm(run, platform);
  if (!resolved.root) {
    if (request.mode === "automatic") {
      return { status: "skipped", reason: "lock-unavailable", diagnostics: resolved.diagnostics };
    }
    request.onBeforeInstall?.();
    const installed = runInstall(
      run,
      resolved.npmPath,
      installSpec(request.npmPackage, request.targetVersion),
    );
    const diagnostics = [resolved.diagnostics, installed.stderr].filter(Boolean).join("\n");
    if (installed.status === 0) return { status: "updated", diagnostics };
    return { status: "failed", reason: "npm-failed", diagnostics };
  }
  const lock = await acquireLock({
    lockFile: installLockPath(resolved.root, request.npmPackage),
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
    // A downgrade may replace only the release that was judged unpublished.
    // A newer install that landed before the lock is left alone.
    const yankedReleaseStillInstalled =
      previousVersion !== null && previousVersion === request.currentVersion;
    const downgradeStillOnDisk = request.allowDowngrade === true && yankedReleaseStillInstalled;
    if (request.mode === "automatic" && diskAhead && !downgradeStillOnDisk) {
      return {
        status: "skipped",
        reason: "ahead",
        version: previousVersion ?? undefined,
        diagnostics: resolved.diagnostics,
      };
    }
    if (
      request.mode === "explicit" &&
      request.allowDowngrade &&
      diskAhead &&
      !downgradeStillOnDisk
    ) {
      return {
        status: "skipped",
        reason: "ahead",
        version: previousVersion ?? undefined,
        diagnostics: resolved.diagnostics,
      };
    }
    if (request.mode === "automatic" && pinRecordStatus(request.npmPackage) === "unreadable") {
      return { status: "skipped", reason: "pin-unreadable", diagnostics: resolved.diagnostics };
    }
    if (pinRecordStatus(request.npmPackage) === "unreadable") {
      return {
        status: "failed",
        reason: "pin-unreadable",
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
    const savedNames = declaredBinNames(packageDir, request.binName);
    const entries = binDirectory ? trackedCommandPaths(binDirectory, savedNames, platform) : [];
    const installPrefix = resolved.prefix ?? resolved.root;
    const prepared =
      previousVersion && packageDir
        ? prepareLocalRestore(
            installPrefix,
            request.npmPackage,
            previousVersion,
            packageDir,
            entries,
          )
        : null;
    if (previousVersion && packageDir && !prepared && request.mode === "automatic") {
      return {
        status: "skipped",
        reason: "no-local-backup",
        version: previousVersion,
        diagnostics: resolved.diagnostics,
      };
    }
    const finish = (result: NpmPackageUpdateResult): NpmPackageUpdateResult => {
      const done =
        result.status === "updated" ||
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
      if (next.status === "updated" && !next.currentEntryUnchanged) {
        return rejectedPin(request, next);
      }
      return next;
    };

    request.onBeforeInstall?.();
    const spec = installSpec(request.npmPackage, request.targetVersion);
    const installed = runInstall(run, resolved.npmPath, spec);
    const installedVersion = packageDir ? readInstalledVersion(packageDir) : null;
    const installedNames = declaredBinNames(packageDir, request.binName);
    const verifyEntries = binDirectory
      ? uniquePaths([...entries, ...trackedCommandPaths(binDirectory, installedNames, platform)])
      : [];
    const checks = inspectEntries(run, verifyEntries, platform);
    const anyDriving = checks.some((check) => check.drives);
    const currentEntryUnchanged = entryLocation === "outside";
    const targetMatched =
      request.targetVersion === null
        ? Boolean(installedVersion)
        : installedVersion === request.targetVersion;
    const diagnostics = [resolved.diagnostics, installed.stderr].filter(Boolean).join("\n");
    const reportedTarget = request.targetVersion ?? installedVersion;
    const reported = anyDriving ? drivingReport(checks, reportedTarget) : installed.status === 0;
    const verified = targetMatched && reported;

    if (verified) {
      return finish({
        status: "updated",
        version: installedVersion ?? undefined,
        diagnostics,
        currentEntryUnchanged,
      });
    }
    if (targetMatched && checks.some((check) => check.drives && check.probe.locked)) {
      return finish({
        status: "failed",
        version: installedVersion ?? undefined,
        reason: "entry-locked",
        diagnostics,
        currentEntryUnchanged,
        ...(prepared
          ? {
              localRestore: localRestoreCommand(prepared.scriptPath),
              recoveryPaths: [prepared.snapshotDir, prepared.scriptPath],
            }
          : {}),
      });
    }
    if (targetMatched && checks.some((check) => check.drives && check.probe.timedOut)) {
      return finish({
        status: "failed",
        version: installedVersion ?? undefined,
        reason: "unverified",
        diagnostics,
        currentEntryUnchanged,
        ...(prepared
          ? {
              localRestore: localRestoreCommand(prepared.scriptPath),
              recoveryPaths: [prepared.snapshotDir, prepared.scriptPath],
            }
          : {}),
      });
    }
    const previousEntryHealthy =
      previousVersion !== null &&
      installedVersion === previousVersion &&
      (anyDriving ? drivingReport(checks, previousVersion) : true) &&
      checks.every((check) => !check.probe.missing);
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
    if (!packageNameAllowsRestore(packageDir, request.npmPackage)) {
      return finish({
        status: "failed",
        reason: "identity-changed",
        version: previousVersion,
        diskVersion: installedVersion ?? undefined,
        diagnostics,
        currentEntryUnchanged,
      });
    }
    if (!reported || !targetMatched || installed.status !== 0) {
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
        const restoredChecks = inspectEntries(run, entries, platform);
        if (rollbackReports(restoredChecks, previousVersion)) {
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
