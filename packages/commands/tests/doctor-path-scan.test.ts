import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
  chmodSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  pathScanWorkerArgs,
  scanPathHits,
  supervisePathScan,
} from "../src/commands/doctor/path-scan-child.ts";
import { scanPathHitsInProcess, type PathScanRequest } from "../src/commands/doctor/path-scan.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-path-supervisor-")));
  roots.push(root);
  return root;
}

function request(path: string, overrides: Partial<PathScanRequest> = {}): PathScanRequest {
  return {
    path,
    platform: process.platform,
    binNames: ["bl"],
    entry: process.execPath,
    npmPackage: "bailian-cli",
    perDirTimeoutMs: 250,
    totalBudgetMs: 2000,
    ...overrides,
  };
}

function fakeChild() {
  const child = Object.assign(new EventEmitter(), {
    connected: true,
    exitCode: null,
    signalCode: null,
    disconnect: vi.fn(),
    kill: vi.fn(() => true),
    unref: vi.fn(),
    send: vi.fn((_message: unknown, callback?: (error: Error | null) => void) => {
      callback?.(null);
      return true;
    }),
  });
  return child;
}

function startChild(child: ReturnType<typeof fakeChild>): () => ChildProcess {
  return () => child as unknown as ChildProcess;
}

const validResult = {
  hits: ["/fixture/bl"],
  skipped: [],
  unexamined: [],
  versions: { "/fixture/bl": "2.27.0" },
  targets: { "/fixture/bl": "/real/bl" },
  versionsComplete: true,
};

describe("PATH scan worker arguments", () => {
  test.each([
    [false, ["/fixture/bailian.mjs", "--__doctor-path-scan-worker"]],
    [true, ["--__doctor-path-scan-worker"]],
  ] as const)("compiled=%s selects the correct argv", (compiled, expected) => {
    expect(pathScanWorkerArgs("/fixture/bailian.mjs", compiled)).toEqual(expected);
  });
});

describe("PATH scan supervisor", () => {
  test("a valid result disconnects IPC and kills a still-running child", async () => {
    const child = fakeChild();
    const pending = supervisePathScan(startChild(child), request("/fixture"), 1000);
    child.emit("message", { type: "directory", path: "/fixture" });
    child.emit("message", { type: "result", result: validResult });
    await expect(pending).resolves.toEqual(validResult);
    expect(child.disconnect).toHaveBeenCalledOnce();
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    expect(child.unref).toHaveBeenCalledOnce();
  });

  test("a timeout keeps completed directories distinct and kills the child", async () => {
    const child = fakeChild();
    const pending = supervisePathScan(startChild(child), request("/one:/two:/three"), 10);
    child.emit("message", { type: "directory", path: "/one" });
    await expect(pending).resolves.toEqual({
      hits: [],
      skipped: [],
      unexamined: ["/two", "/three"],
      versions: {},
      targets: {},
      versionsComplete: false,
    });
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    expect(child.unref).toHaveBeenCalledOnce();
  });

  test("child errors and exits produce conservative results", async () => {
    for (const event of ["error", "exit"] as const) {
      const child = fakeChild();
      const pending = supervisePathScan(startChild(child), request("/fixture"), 1000);
      child.emit(event, event === "error" ? new Error("spawn failed") : 1);
      await expect(pending).resolves.toMatchObject({ hits: [], unexamined: ["/fixture"] });
    }
  });

  test("invalid IPC and invalid result frames produce conservative results", async () => {
    for (const message of [
      { type: "unknown" },
      { type: "result", result: { hits: [42], skipped: [], unexamined: [] } },
      null,
    ]) {
      const child = fakeChild();
      const pending = supervisePathScan(startChild(child), request("/fixture"), 1000);
      child.emit("message", message);
      await expect(pending).resolves.toMatchObject({ hits: [], unexamined: ["/fixture"] });
    }
  });

  test("late messages cannot replace a timeout result", async () => {
    const child = fakeChild();
    const pending = supervisePathScan(startChild(child), request("/fixture"), 10);
    const result = await pending;
    child.emit("message", { type: "result", result: validResult });
    expect(result).toMatchObject({ hits: [], unexamined: ["/fixture"] });
    expect(child.disconnect).toHaveBeenCalledOnce();
  });

  test("abort immediately kills the child and clears all evidence", async () => {
    const child = fakeChild();
    const controller = new AbortController();
    const pending = supervisePathScan(
      startChild(child),
      request("/fixture"),
      1000,
      controller.signal,
    );
    controller.abort();
    await expect(pending).resolves.toMatchObject({ hits: [], unexamined: ["/fixture"] });
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  });

  test("an abort during child startup cannot leave the supervisor waiting", async () => {
    const child = fakeChild();
    const controller = new AbortController();
    await expect(
      supervisePathScan(
        () => {
          controller.abort();
          return child as unknown as ChildProcess;
        },
        request("/fixture"),
        1000,
        controller.signal,
      ),
    ).resolves.toMatchObject({ hits: [], unexamined: ["/fixture"] });
    expect(child.send).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  });

  test("a start failure does not throw", async () => {
    await expect(
      supervisePathScan(
        () => {
          throw new Error("spawn failed");
        },
        request("/fixture"),
        1000,
      ),
    ).resolves.toMatchObject({ hits: [], unexamined: ["/fixture"] });
  });

  test("a real unresponsive child cannot delay the parent", async () => {
    const child = spawn(
      process.execPath,
      ["-e", "process.channel?.ref(); setInterval(() => {}, 1000);"],
      { stdio: ["ignore", "ignore", "ignore", "ipc"] },
    );
    const started = Date.now();
    const result = await supervisePathScan(() => child, request("/fixture"), 25);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result).toMatchObject({ hits: [], unexamined: ["/fixture"], versionsComplete: false });
  });
});

describe("PATH scan worker integration", () => {
  test("the real child finds an executable without running it", async () => {
    const root = fixtureRoot();
    const executable = join(root, "bl");
    writeFileSync(executable, "#!/bin/sh\nexit 99\n");
    chmodSync(executable, 0o755);
    const savedPath = process.env.PATH;
    try {
      process.env.PATH = root;
      const result = await scanPathHits(["bl"], 250, 2000);
      expect(result).toMatchObject({
        hits: [executable],
        skipped: [],
        unexamined: [],
        targets: { [executable]: realpathSync(executable) },
      });
    } finally {
      process.env.PATH = savedPath;
    }
  });

  test.runIf(process.platform !== "win32" && process.getuid?.() !== 0)(
    "an unreadable directory is skipped by the real child",
    async () => {
      const root = fixtureRoot();
      const blocked = join(root, "blocked");
      mkdirSync(blocked, { recursive: true });
      chmodSync(blocked, 0);
      const savedPath = process.env.PATH;
      try {
        process.env.PATH = blocked;
        const result = await scanPathHits(["bl"], 250, 2000);
        expect(result.skipped).toEqual([blocked]);
      } finally {
        process.env.PATH = savedPath;
        chmodSync(blocked, 0o700);
      }
    },
  );

  test.runIf(process.platform !== "win32" && process.getuid?.() !== 0)(
    "POSIX X_OK rejects other-only execute bits and resolves executable symlinks",
    async () => {
      const root = fixtureRoot();
      const ownerDir = join(root, "owner");
      const otherDir = join(root, "other");
      const linkDir = join(root, "link");
      const brokenDir = join(root, "broken");
      for (const directory of [ownerDir, otherDir, linkDir, brokenDir]) mkdirSync(directory);
      const ownerExecutable = join(ownerDir, "bl");
      const otherExecutable = join(otherDir, "bl");
      const symlinkTarget = join(root, "target");
      writeFileSync(ownerExecutable, "#!/bin/sh\n");
      writeFileSync(otherExecutable, "#!/bin/sh\n");
      writeFileSync(symlinkTarget, "#!/bin/sh\n");
      chmodSync(ownerExecutable, 0o100);
      chmodSync(otherExecutable, 0o001);
      chmodSync(symlinkTarget, 0o700);
      const link = join(linkDir, "bl");
      symlinkSync(symlinkTarget, link);
      symlinkSync(join(root, "missing"), join(brokenDir, "bl"));
      const result = await scanPathHitsInProcess(
        request([otherDir, brokenDir, linkDir, ownerDir].join(":")),
        () => {},
      );
      expect(result.hits).toEqual([link, ownerExecutable]);
      expect(result.targets[link]).toBe(realpathSync(symlinkTarget));
      expect(result.skipped).toEqual([]);
    },
  );

  test("package ownership walks past unrelated manifests without running the hit", async () => {
    const root = fixtureRoot();
    const packageRoot = join(root, "node_modules", "fixture-cli");
    const binDir = join(packageRoot, "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(
      join(packageRoot, "package.json"),
      JSON.stringify({ name: "bailian-cli", version: "9.8.7" }),
    );
    writeFileSync(
      join(binDir, "package.json"),
      JSON.stringify({ name: "unrelated-wrapper", version: "1.0.0" }),
    );
    const executable = join(binDir, "bl");
    writeFileSync(executable, "#!/bin/sh\nexit 99\n");
    chmodSync(executable, 0o755);
    const result = await scanPathHitsInProcess(request(binDir), () => {});
    expect(result.hits).toEqual([executable]);
    expect(result.versions).toEqual({ [executable]: "9.8.7" });
    expect(result.versionsComplete).toBe(true);
  });

  test("the in-process scanner uses the requested Windows PATHEXT order", async () => {
    const root = fixtureRoot();
    const cmd = join(root, "BL.CMD");
    const exe = join(root, "bl.EXE");
    writeFileSync(cmd, "@echo off\n");
    writeFileSync(exe, "binary\n");
    const second = join(root, "second");
    mkdirSync(second);
    const result = await scanPathHitsInProcess(
      request(`${second};${root}`, { platform: "win32", pathext: ".CMD;.EXE" }),
      () => {},
    );
    expect(result.hits).toEqual([cmd]);
  });
});
