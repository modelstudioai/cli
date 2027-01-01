import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync } from "node:fs";
import {
  buildEvalChildEnv,
  ContextError,
  getPctxPaths,
  isEvalMode,
  rotateDaemonLogIfOversized,
  sha256Text,
  writeFileAtomic,
} from "../shared/index.ts";

export interface DaemonHealth {
  ok: boolean;
  pid: number;
  version: string;
  homeHash?: string;
  queryCloud?: boolean;
  uptimeMs: number;
  indexVersion: number;
  docCount: number;
  queuePending: number;
}

export interface PidFileInfo {
  pid: number;
  port: number;
  host?: string;
  token?: string;
  startedAt?: string;
}

export interface BackgroundDaemonStartResult {
  running: true;
  alreadyRunning: boolean;
  pid: number;
  url: string;
  logPath: string;
  health: DaemonHealth;
}

export interface StopDaemonResult {
  stopped: boolean;
  pid?: number;
  reason: "stopped" | "force_killed" | "not_running" | "stale_pid_cleaned" | "home_mismatch";
}

export function computeHomeHash(home: string): string {
  return sha256Text(home).slice(0, 16);
}

export async function probeDaemonHealth(
  url: string,
  timeoutMs = 800,
): Promise<DaemonHealth | undefined> {
  try {
    const resp = await fetch(`${url}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) return undefined;
    return (await resp.json()) as DaemonHealth;
  } catch {
    return undefined;
  }
}

export function writePidFile(
  home: string,
  pid: number,
  port: number,
  options: { host?: string; token?: string } = {},
): void {
  const paths = getPctxPaths(home);
  writeFileAtomic(
    paths.daemonPid,
    JSON.stringify({
      pid,
      port,
      host: options.host,
      token: options.token,
      startedAt: new Date().toISOString(),
    }),
    { mode: 0o600 },
  );
}

export function removePidFile(home: string): void {
  const paths = getPctxPaths(home);
  if (existsSync(paths.daemonPid)) {
    try {
      unlinkSync(paths.daemonPid);
    } catch {
      // ignore
    }
  }
}

export function readPidFile(home: string): PidFileInfo | undefined {
  const paths = getPctxPaths(home);
  if (!existsSync(paths.daemonPid)) return undefined;
  try {
    return JSON.parse(readFileSync(paths.daemonPid, "utf-8")) as PidFileInfo;
  } catch {
    return undefined;
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

function looksLikePctxProcess(pid: number): boolean {
  if (process.platform === "win32") return true;
  try {
    const cmd = execFileSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf-8",
      timeout: 500,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return /pctx|bailian-context|main\.ts|node/i.test(cmd);
  } catch {
    return false;
  }
}

/**
 * Synchronous fallback helper kept for backwards compatibility.
 */
export function stopDaemonByPid(home: string): boolean {
  const info = readPidFile(home);
  if (!info) return false;
  try {
    process.kill(info.pid, "SIGTERM");
    removePidFile(home);
    return true;
  } catch {
    removePidFile(home);
    return false;
  }
}

/**
 * Gracefully stops the background daemon for `home`:
 * 1. Verifies identity via `/health` (`homeHash`) or process command-line check so recycled OS PIDs are never killed;
 * 2. Sends `SIGTERM` and waits for the process to drain `SequentialQueue` and release its TCP port;
 * 3. Optionally escalates to `SIGKILL` when `force=true` if unresponsive past `timeoutMs`.
 */
export async function stopDaemonGracefully(
  home: string,
  options: {
    defaultHost?: string;
    defaultPort?: number;
    timeoutMs?: number;
    force?: boolean;
  } = {},
): Promise<StopDaemonResult> {
  const expectedHash = computeHomeHash(home);
  const info = readPidFile(home);
  const host = info?.host ?? options.defaultHost ?? "127.0.0.1";
  const port = info?.port ?? options.defaultPort ?? 4321;
  const url = `http://${host}:${port}`;
  const health = await probeDaemonHealth(url, 600);

  let targetPid: number | undefined;

  if (health) {
    if (health.homeHash && health.homeHash !== expectedHash) {
      return { stopped: false, reason: "home_mismatch" };
    }
    targetPid = health.pid;
  } else if (info?.pid) {
    if (!isProcessAlive(info.pid)) {
      removePidFile(home);
      return { stopped: false, pid: info.pid, reason: "stale_pid_cleaned" };
    }
    if (!options.force && !looksLikePctxProcess(info.pid)) {
      removePidFile(home);
      return { stopped: false, pid: info.pid, reason: "stale_pid_cleaned" };
    }
    targetPid = info.pid;
  }

  if (!targetPid) {
    return { stopped: false, reason: "not_running" };
  }

  try {
    process.kill(targetPid, "SIGTERM");
  } catch {
    removePidFile(home);
    return { stopped: false, pid: targetPid, reason: "stale_pid_cleaned" };
  }

  const deadline = Date.now() + (options.timeoutMs ?? 4_000);
  while (Date.now() < deadline) {
    if (!isProcessAlive(targetPid)) {
      removePidFile(home);
      return { stopped: true, pid: targetPid, reason: "stopped" };
    }
    await new Promise((r) => setTimeout(r, 60));
  }

  if (options.force && isProcessAlive(targetPid)) {
    try {
      process.kill(targetPid, "SIGKILL");
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 80));
    removePidFile(home);
    return { stopped: true, pid: targetPid, reason: "force_killed" };
  }

  return { stopped: false, pid: targetPid, reason: "not_running" };
}

/**
 * Spawns `pctx serve --foreground` as a detached background daemon, redirects logs to
 * `~/.bailian-context/cache/daemon.log`, and waits until `/health` confirms readiness.
 * Idempotent if a matching daemon for `home` is already online.
 */
export async function startBackgroundDaemon(options: {
  home: string;
  host: string;
  port: number;
  spawnCommand: { cmd: string; args: string[] };
  blConfigPath?: string;
  timeoutMs?: number;
}): Promise<BackgroundDaemonStartResult> {
  const paths = getPctxPaths(options.home);
  const expectedHash = computeHomeHash(paths.home);

  // 1. Idempotent check: is a daemon for this exact home already running?
  const existingPid = readPidFile(paths.home);
  const probeHost = existingPid?.host ?? options.host;
  const probePort = existingPid?.port ?? options.port;
  if (probePort > 0) {
    const candidateUrl = `http://${probeHost}:${probePort}`;
    const existingHealth = await probeDaemonHealth(candidateUrl, 500);
    if (existingHealth && (!existingHealth.homeHash || existingHealth.homeHash === expectedHash)) {
      return {
        running: true,
        alreadyRunning: true,
        pid: existingHealth.pid,
        url: candidateUrl,
        logPath: paths.daemonLog,
        health: existingHealth,
      };
    }
  }

  // Clear stale daemon.pid before spawning a fresh child so dynamic `--port 0` detection is clean
  removePidFile(paths.home);
  mkdirSync(paths.cacheDir, { recursive: true });
  rotateDaemonLogIfOversized(paths.daemonLog, 5 * 1024 * 1024);
  const logFd = openSync(paths.daemonLog, "a", 0o600);

  let childPid: number | undefined;
  try {
    const childEnv = isEvalMode()
      ? buildEvalChildEnv(process.env, { PCTX_HOME: paths.home })
      : { ...process.env, PCTX_HOME: paths.home };
    const child = spawn(options.spawnCommand.cmd, options.spawnCommand.args, {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: childEnv,
    });
    childPid = child.pid;
    child.unref();
  } finally {
    closeSync(logFd);
  }

  const deadline = Date.now() + (options.timeoutMs ?? 6_000);
  while (Date.now() < deadline) {
    if (childPid && !isProcessAlive(childPid)) {
      break;
    }
    const pidInfo = readPidFile(paths.home);
    const currentHost = pidInfo?.host ?? options.host;
    const currentPort = pidInfo?.port ?? (options.port > 0 ? options.port : undefined);
    if (currentPort && currentPort > 0) {
      const url = `http://${currentHost}:${currentPort}`;
      const health = await probeDaemonHealth(url, 400);
      if (health && (!health.homeHash || health.homeHash === expectedHash)) {
        return {
          running: true,
          alreadyRunning: false,
          pid: health.pid,
          url,
          logPath: paths.daemonLog,
          health,
        };
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  throw new ContextError(
    "DAEMON_UNAVAILABLE",
    `pctx background daemon failed to become ready within ${options.timeoutMs ?? 6000}ms. Inspect logs at ${paths.daemonLog}`,
    500,
  );
}

export async function ensureDaemonRunning(options: {
  url: string;
  home: string;
  entryScript: string;
  timeoutMs?: number;
}): Promise<DaemonHealth | undefined> {
  const existing = await probeDaemonHealth(options.url);
  if (existing) return existing;

  const parsed = new URL(options.url);
  const isStandalone =
    process.env["BAILIAN_COMPILED"] === "1" ||
    !options.entryScript ||
    options.entryScript.includes("$bunfs");
  const res = await startBackgroundDaemon({
    home: options.home,
    host: parsed.hostname || "127.0.0.1",
    port: Number(parsed.port || "4321"),
    spawnCommand: {
      cmd: process.execPath,
      args: isStandalone
        ? ["serve", "--foreground", "--home", options.home]
        : [options.entryScript, "serve", "--foreground", "--home", options.home],
    },
    timeoutMs: options.timeoutMs,
  }).catch(() => undefined);
  return res?.health;
}
