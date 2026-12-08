import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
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
import { join, sep } from "node:path";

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
 * Silent installs and the restore after a bad new entry use a short timeout.
 * The restore still runs: npm can exit 0 and leave the command unable to start.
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

function rememberBackup(npmPackage: string, version: string): void {
  const backupDir = join(getConfigDir(), "npm-backup", packageKey(npmPackage), version);
  try {
    mkdirSync(join(getConfigDir(), "npm-backup", packageKey(npmPackage)), { recursive: true });
    mkdirSync(backupDir);
    writeFileSync(join(backupDir, "record.json"), JSON.stringify({ version }));
  } catch {
    /* An existing backup for this version is kept. A failed record does not block install. */
  }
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

/** A requested `--to` pin must be durable. Clearing a pin stays best-effort. */
function commitRequestedPin(pin: string | null | undefined, npmPackage: string): boolean {
  if (typeof pin === "string") return writePinnedVersion(pin, npmPackage);
  if (pin === null) clearPinnedVersion(npmPackage);
  return true;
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
 * install. A failed install, or a new entry that does not run, is restored
 * with the same npm binary. Silent updates restore too, so a bad install
 * cannot leave the current command unable to start.
 * The package directory is never deleted or copied back. `rememberBackup`
 * stores only the previous version string, so an offline restore still needs
 * that version to be available from the registry.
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
      if (request.mode === "explicit" && !commitRequestedPin(request.pin, request.npmPackage)) {
        return {
          status: "failed",
          reason: "pin-failed",
          version: previousVersion,
          diagnostics: resolved.diagnostics,
        };
      }
      return {
        status: "skipped",
        reason: "current",
        version: previousVersion,
        diagnostics: resolved.diagnostics,
      };
    }
    if (previousVersion) rememberBackup(request.npmPackage, previousVersion);
    const committed = (result: NpmPackageUpdateResult): NpmPackageUpdateResult => {
      if (
        (result.status === "updated" || result.status === "scheduled") &&
        !result.currentEntryUnchanged &&
        !commitRequestedPin(request.pin, request.npmPackage)
      ) {
        return { ...result, status: "failed", reason: "pin-failed" };
      }
      return result;
    };

    request.onBeforeInstall?.();
    const spec = installSpec(request.npmPackage, request.targetVersion);
    const installed = runInstall(run, resolved.npmPath, spec);
    const installedVersion = packageDir ? readInstalledVersion(packageDir) : null;
    const binDirectory = resolved.prefix ? globalBinDirectory(resolved.prefix, platform) : null;
    const executable = binDirectory ? entryPath(binDirectory, request.binName, platform) : null;
    const probe = executable ? probeEntry(run, executable) : probeNotStarted;
    const currentEntryUnchanged = entryLocation === "outside";
    const targetMatched =
      request.targetVersion === null
        ? Boolean(installedVersion)
        : installedVersion === request.targetVersion;
    const diagnostics = [resolved.diagnostics, installed.stderr].filter(Boolean).join("\n");
    const reportedTarget = request.targetVersion ?? installedVersion;

    if (installed.status === 0 && targetMatched && entryReports(probe, reportedTarget)) {
      return committed({
        status: "updated",
        version: installedVersion ?? undefined,
        diagnostics,
        currentEntryUnchanged,
      });
    }
    if (installed.status === 0 && targetMatched && platform === "win32" && probe.locked) {
      return committed({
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
      return committed({
        status: "failed",
        reason: "npm-failed",
        version: installedVersion ?? previousVersion ?? undefined,
        diagnostics,
        currentEntryUnchanged,
      });
    }
    if (!previousVersion || !packageDir) {
      return committed({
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
      return committed({
        status: "failed",
        reason: "identity-changed",
        diagnostics,
        currentEntryUnchanged,
      });
    }
    if (!entryReports(probe, reportedTarget) || !targetMatched || installed.status !== 0) {
      const restored = runInstall(
        run,
        resolved.npmPath,
        installSpec(request.npmPackage, previousVersion),
      );
      const restoredVersion = readInstalledVersion(packageDir);
      const restoredProbe = executable ? probeEntry(run, executable) : probeNotStarted;
      const restoreOk =
        restored.status === 0 &&
        restoredVersion === previousVersion &&
        entryReports(restoredProbe, previousVersion);
      return committed(
        restoreOk
          ? {
              status: "rolled-back",
              version: previousVersion,
              diagnostics: [diagnostics, restored.stderr].filter(Boolean).join("\n"),
              currentEntryUnchanged,
            }
          : {
              status: "failed",
              reason: "restore-failed",
              version: previousVersion,
              diagnostics: [diagnostics, restored.stderr].filter(Boolean).join("\n"),
              currentEntryUnchanged,
            },
      );
    }
    return committed({
      status: "updated",
      version: installedVersion ?? undefined,
      diagnostics,
      currentEntryUnchanged,
    });
  } finally {
    lock.release();
  }
}
