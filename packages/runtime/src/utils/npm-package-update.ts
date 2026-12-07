import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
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
const ENTRY_TIMEOUT_MS = 20_000;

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

function resolveNpmExecutable(run: SpawnRunner, platform: NodeJS.Platform): string {
  if (platform === "win32") {
    const located = run({ command: "where.exe", args: ["npm"] });
    const path = firstLine(located.stdout);
    if (located.status === 0 && path) return path;
    return "npm.cmd";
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

function entryOutsideInstall(root: string, prefix: string | null, runningEntry: string): boolean {
  try {
    const entryReal = realpathSync(runningEntry);
    const bases = [root, prefix].filter((base): base is string => Boolean(base));
    return !bases.some((base) => {
      const baseReal = realpathSync(base);
      const basePrefix = baseReal.endsWith(sep) ? baseReal : `${baseReal}${sep}`;
      return entryReal === baseReal || entryReal.startsWith(basePrefix);
    });
  } catch {
    return false;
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

function commitRequestedPin(pin: string | null | undefined, npmPackage: string): void {
  if (pin) writePinnedVersion(pin, npmPackage);
  else if (pin === null) clearPinnedVersion(npmPackage);
}

function runInstall(run: SpawnRunner, npmPath: string, spec: string): SpawnResult {
  return run({
    command: npmPath,
    args: ["install", "-g", spec, `--registry=${NPM_REGISTRY}`],
    timeoutMs: NPM_TIMEOUT_MS,
  });
}

const LOCK_SCRIPT = `
use Fcntl qw(:flock);
$| = 1;
my $lock_path = $ARGV[0];
my $parent_pid = $ARGV[1];
my $attempt = $ARGV[2];
open my $lock_handle, ">>", $lock_path or die "open";
my $mode = LOCK_EX;
$mode |= LOCK_NB if $attempt eq "try";
unless (flock($lock_handle, $mode)) {
  print "BUSY\\n";
  exit 0;
}
my $inode = (stat($lock_handle))[1];
print "LOCKED $inode\\n";
while (kill(0, $parent_pid)) { sleep 1; }
`;

/** Lock file for one global install. The path depends only on that install directory and package. */
export function installLockPath(installDirectory: string, npmPackage: string): string {
  return join(installDirectory, `.bailian-npm-update-${packageKey(npmPackage)}.lock`);
}

function releaseChild(child: ChildProcess): void {
  if (child.exitCode === null && !child.killed) child.kill();
}

export function acquireInstallLock(request: {
  lockFile: string;
  mode: "explicit" | "automatic";
}): Promise<LockAcquireResult> {
  if (process.platform === "win32") return acquireWindowsLock(request);
  return acquirePerlLock(request);
}

function acquirePerlLock(request: {
  lockFile: string;
  mode: "explicit" | "automatic";
}): Promise<LockAcquireResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: LockAcquireResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const child = spawn(
      "perl",
      [
        "-e",
        LOCK_SCRIPT,
        request.lockFile,
        String(process.pid),
        request.mode === "automatic" ? "try" : "wait",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    child.once("error", () => finish("unavailable"));
    let buffer = "";
    child.stdout?.on("data", (chunk: Buffer | string) => {
      buffer += textOf(chunk);
      const line = firstLine(buffer);
      if (line === "BUSY") {
        releaseChild(child);
        finish("busy");
        return;
      }
      if (!line.startsWith("LOCKED")) return;
      const inodeText = line.split(/\s+/)[1] ?? "";
      try {
        const stats = lstatSync(request.lockFile);
        if (inodeText && String(stats.ino) !== inodeText) {
          releaseChild(child);
          finish("unavailable");
          return;
        }
      } catch {
        releaseChild(child);
        finish("unavailable");
        return;
      }
      finish({ release: () => releaseChild(child) });
    });
    child.once("exit", () => finish("unavailable"));
  });
}

function acquireWindowsLock(request: {
  lockFile: string;
  mode: "explicit" | "automatic";
}): Promise<LockAcquireResult> {
  const mutexName = `Local\\BailianNpmUpdate${createHash("sha256").update(request.lockFile).digest("hex").slice(0, 16)}`;
  const script = [
    "$mutex = New-Object System.Threading.Mutex($false, $env:BAILIAN_NPM_LOCK_NAME)",
    "$acquired = $false",
    "try {",
    "  if ($env:BAILIAN_NPM_LOCK_MODE -eq 'try') {",
    "    try { $acquired = $mutex.WaitOne(0) }",
    "    catch [System.Threading.AbandonedMutexException] { $acquired = $true }",
    "  } else {",
    "    try { [void]$mutex.WaitOne() }",
    "    catch [System.Threading.AbandonedMutexException] { }",
    "    $acquired = $true",
    "  }",
    "} catch {",
    "  Write-Output 'UNAVAILABLE'",
    "  exit 1",
    "}",
    "if (-not $acquired) { Write-Output 'BUSY'; exit 0 }",
    "Write-Output 'LOCKED 0'",
    "try {",
    "  while (Get-Process -Id ([int]$env:BAILIAN_NPM_LOCK_PARENT) -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 1 }",
    "} finally {",
    "  try { $mutex.ReleaseMutex() } catch { }",
    "}",
  ].join("\n");
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: LockAcquireResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const child = spawn("powershell.exe", ["-NoProfile", "-Command", script], {
      env: {
        ...process.env,
        BAILIAN_NPM_LOCK_NAME: mutexName,
        BAILIAN_NPM_LOCK_MODE: request.mode === "automatic" ? "try" : "wait",
        BAILIAN_NPM_LOCK_PARENT: String(process.pid),
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    child.once("error", () => finish("unavailable"));
    let buffer = "";
    child.stdout?.on("data", (chunk: Buffer | string) => {
      buffer += textOf(chunk);
      const line = firstLine(buffer);
      if (line === "BUSY") {
        releaseChild(child);
        finish("busy");
        return;
      }
      if (line.startsWith("LOCKED")) finish({ release: () => releaseChild(child) });
    });
    child.once("exit", () => finish("unavailable"));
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
 * install. A failed install is restored with the same npm binary.
 * The package directory is never deleted or copied back. `rememberBackup`
 * stores only the previous version string, so an offline restore still needs
 * that version to be available from the registry.
 */
export async function performNpmPackageUpdate(
  request: NpmPackageUpdateRequest,
): Promise<NpmPackageUpdateResult> {
  const platform = request.platform ?? process.platform;
  const run = request.run ?? defaultSpawnRunner;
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
    const runningOutside = Boolean(
      resolved.root &&
      request.runningEntry &&
      entryOutsideInstall(resolved.root, resolved.prefix, request.runningEntry),
    );
    if (request.mode === "automatic" && runningOutside) {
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
    if (diskAhead) {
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
      if (request.mode === "explicit") commitRequestedPin(request.pin, request.npmPackage);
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
        !result.currentEntryUnchanged
      ) {
        commitRequestedPin(request.pin, request.npmPackage);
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
    const currentEntryUnchanged = Boolean(
      resolved.root &&
      request.runningEntry &&
      entryOutsideInstall(resolved.root, resolved.prefix, request.runningEntry),
    );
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
