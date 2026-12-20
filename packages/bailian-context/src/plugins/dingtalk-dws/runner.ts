import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export interface DwsExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface DwsEventStreamHandle {
  stop(): Promise<void>;
}

export interface DwsCommandRunner {
  exec(args: string[], timeoutMs?: number, cwd?: string): Promise<DwsExecResult>;
  spawnEventStream(
    args: string[],
    handlers: {
      onLine: (line: string) => void;
      onStderr?: (chunk: string) => void;
      onExit: (code: number | null, signal: NodeJS.Signals | null) => void;
    },
  ): DwsEventStreamHandle;
}

export class SystemDwsRunner implements DwsCommandRunner {
  async exec(args: string[], timeoutMs = 20_000, cwd?: string): Promise<DwsExecResult> {
    return new Promise<DwsExecResult>((resolve) => {
      const child = spawn("dws", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
      }, timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf-8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf-8");
      });
      child.on("error", (err: Error) => {
        clearTimeout(timer);
        resolve({ exitCode: 127, stdout, stderr: err.message });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ exitCode: code ?? 1, stdout, stderr });
      });
    });
  }

  spawnEventStream(
    args: string[],
    handlers: {
      onLine: (line: string) => void;
      onStderr?: (chunk: string) => void;
      onExit: (code: number | null, signal: NodeJS.Signals | null) => void;
    },
  ): DwsEventStreamHandle {
    const child = spawn("dws", args, { stdio: ["ignore", "pipe", "pipe"] });
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => handlers.onLine(line));

    child.stderr.on("data", (chunk: Buffer) => {
      handlers.onStderr?.(chunk.toString("utf-8"));
    });

    let exited = false;
    const exitPromise = new Promise<void>((resolve) => {
      child.on("error", () => {
        if (!exited) {
          exited = true;
          handlers.onExit(127, null);
        }
        resolve();
      });
      child.on("close", (code, signal) => {
        rl.close();
        if (!exited) {
          exited = true;
          handlers.onExit(code, signal);
        }
        resolve();
      });
    });

    return {
      async stop() {
        if (exited) return;
        // Graceful SIGTERM so dws event unsubscribes cleanly without triggering cooldown
        child.kill("SIGTERM");
        await Promise.race([exitPromise, new Promise<void>((r) => setTimeout(r, 3000))]);
      },
    };
  }
}
