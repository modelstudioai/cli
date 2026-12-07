import { spawn } from "node:child_process";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { getPctxPaths, writeFileAtomic } from "../shared/index.ts";

export interface DaemonHealth {
  ok: boolean;
  pid: number;
  version: string;
  uptimeMs: number;
  indexVersion: number;
  docCount: number;
  queuePending: number;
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

export function writePidFile(home: string, pid: number, port: number): void {
  const paths = getPctxPaths(home);
  writeFileAtomic(
    paths.daemonPid,
    JSON.stringify({ pid, port, startedAt: new Date().toISOString() }),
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

export function readPidFile(home: string): { pid: number; port: number } | undefined {
  const paths = getPctxPaths(home);
  if (!existsSync(paths.daemonPid)) return undefined;
  try {
    return JSON.parse(readFileSync(paths.daemonPid, "utf-8")) as { pid: number; port: number };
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
