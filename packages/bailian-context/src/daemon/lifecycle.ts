import { spawn } from "node:child_process";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { getPctxPaths, sha256Text, writeFileAtomic } from "../shared/index.ts";

export interface DaemonHealth {
  ok: boolean;
  pid: number;
  version: string;
  homeHash?: string;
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

export async function ensureDaemonRunning(options: {
  url: string;
  home: string;
  entryScript: string;
  timeoutMs?: number;
}): Promise<DaemonHealth | undefined> {
  const existing = await probeDaemonHealth(options.url);
  if (existing) return existing;

  const child = spawn(process.execPath, [options.entryScript, "serve", "--home", options.home], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, PCTX_HOME: options.home },
  });
  child.unref();

  const deadline = Date.now() + (options.timeoutMs ?? 5000);
  while (Date.now() < deadline) {
    const health = await probeDaemonHealth(options.url, 500);
    if (health) return health;
    await new Promise((r) => setTimeout(r, 150));
  }
  return undefined;
}
