import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { isCompiledBinary } from "bailian-cli-core";
import {
  decodePathScanResult,
  type PathScanMessage,
  type PathScanRequest,
  type PathScanResult,
} from "./path-scan.ts";

function fallbackResult(
  request: PathScanRequest,
  completed: Set<string>,
  snapshot?: PathScanResult,
): PathScanResult {
  // The worker reports every directory it attempted and lists only the ones it
  // itself gave up on. Directories its loop had not reached when the snapshot was
  // taken appear in neither, so they have to be recovered here: dropping them read
  // as a complete sweep and let the report claim the shell and this run saw
  // different copies when the sweep simply never got that far.
  const unreached = request.path
    .split(request.platform === "win32" ? ";" : ":")
    .map((directory) => (request.platform === "win32" ? directory : directory || "."))
    .filter(
      (directory) =>
        (request.platform !== "win32" || directory.length > 0) && !completed.has(directory),
    );
  return {
    hits: snapshot?.hits ?? [],
    skipped: snapshot?.skipped ?? [],
    unexamined: [...new Set([...(snapshot?.unexamined ?? []), ...unreached])],
    versions: {},
    targets: snapshot?.targets ?? {},
    versionsComplete: false,
  };
}

export function supervisePathScan(
  start: () => ChildProcess,
  request: PathScanRequest,
  timeoutMs: number,
  parentSignal?: AbortSignal,
): Promise<PathScanResult> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = start();
    } catch {
      resolve(fallbackResult(request, new Set()));
      return;
    }
    let done = false;
    const completed = new Set<string>();
    let snapshot: PathScanResult | undefined;
    const incomplete = () => fallbackResult(request, completed, snapshot);
    const finish = (result: PathScanResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onAbort);
      try {
        if (child.connected) child.disconnect();
      } catch {
        // IPC already closed.
      }
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      } catch {
        // The parent must not wait for process teardown.
      }
      child.unref();
      resolve(result);
    };
    const timer = setTimeout(() => finish(incomplete()), Math.max(0, timeoutMs));
    timer.unref();
    child.on("error", () => finish(incomplete()));
    child.once("exit", () => finish(incomplete()));
    child.on("message", (value: unknown) => {
      if (done) return;
      try {
        const message = value as PathScanMessage;
        if (message?.type === "directory" && typeof message.path === "string") {
          completed.add(message.path);
          return;
        }
        if (message?.type === "enumeration") {
          snapshot = decodePathScanResult(message.result);
          return;
        }
        if (message?.type !== "result") throw new TypeError("Invalid PATH scan message");
        finish(decodePathScanResult(message.result));
      } catch {
        finish(incomplete());
      }
    });
    const onAbort = () => finish(fallbackResult(request, new Set()));
    parentSignal?.addEventListener("abort", onAbort, { once: true });
    if (parentSignal?.aborted) {
      onAbort();
      return;
    }
    child.send(request, (error) => {
      if (error) finish(incomplete());
    });
  });
}

export function pathScanWorkerArgs(entry: string, compiled: boolean): string[] {
  return compiled ? ["--__doctor-path-scan-worker"] : [entry, "--__doctor-path-scan-worker"];
}

export async function scanPathHits(
  binNames: string[],
  perDirTimeoutMs = 250,
  totalBudgetMs = 2000,
  parentSignal?: AbortSignal,
  entry = process.argv[1] ? resolve(process.argv[1]) : process.execPath,
  npmPackage = "bailian-cli",
): Promise<PathScanResult> {
  const path = process.env.PATH ?? process.env.Path ?? "";
  const request: PathScanRequest = {
    path,
    pathext: process.env.PATHEXT,
    platform: process.platform,
    binNames,
    entry,
    npmPackage,
    perDirTimeoutMs,
    totalBudgetMs,
  };
  const allUnexamined = () => fallbackResult(request, new Set());
  if (!path && process.platform === "win32")
    return {
      hits: [],
      skipped: [],
      unexamined: [],
      versions: {},
      targets: {},
      versionsComplete: true,
    };
  if (parentSignal?.aborted || totalBudgetMs <= 0) return allUnexamined();
  const source = fileURLToPath(import.meta.url).endsWith(".ts");
  const start = (): ChildProcess => {
    const env: NodeJS.ProcessEnv = {
      PATH: path,
      PATHEXT: process.env.PATHEXT,
      SystemRoot: process.env.SystemRoot,
      SYSTEMROOT: process.env.SYSTEMROOT,
    };
    let child: ChildProcess;
    if (!source) {
      const executable = process.execPath;
      const args = pathScanWorkerArgs(entry, isCompiledBinary());
      child = spawn(executable, args, {
        cwd: process.cwd(),
        env,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
    } else {
      const worker = fileURLToPath(new URL("./path-scan-worker.ts", import.meta.url));
      const tsxLoader = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
      child = spawn(process.execPath, ["--import", tsxLoader, worker], {
        cwd: process.cwd(),
        env,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
    }
    return child;
  };
  return supervisePathScan(start, request, totalBudgetMs + 1000, parentSignal);
}
