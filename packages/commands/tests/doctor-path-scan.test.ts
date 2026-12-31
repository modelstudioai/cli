import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  pathScanWorkerArgs,
  scanPathHits,
  supervisePathScan,
} from "../src/commands/doctor/path-scan-child.ts";
import { scanPathHitsInProcess, type PathScanRequest } from "../src/commands/doctor/path-scan.ts";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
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

  test.each([
    ["linux", ":"],
    ["win32", ";"],
  ] as const)(
    "a timeout keeps completed directories distinct on %s",
    async (platform, separator) => {
      const child = fakeChild();
      const directories = ["/one", "/two", "/three"];
      const pending = supervisePathScan(
        startChild(child),
        request(directories.join(separator), { platform }),
        10,
      );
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
    },
  );

  test.each(["exit", "timeout"] as const)(
    "%s after enumeration preserves verified hits but withholds duplicate conclusions",
    async (ending) => {
      const child = fakeChild();
      const pending = supervisePathScan(
        startChild(child),
        request("/fixture"),
        ending === "timeout" ? 10 : 1000,
      );
      // The worker reports every directory it attempted before sending the snapshot
      // built from it, so omitting this frame would model a sequence it cannot produce.
      child.emit("message", { type: "directory", path: "/fixture" });
      child.emit("message", {
        type: "enumeration",
        result: {
          hits: ["/fixture/bl"],
          skipped: [],
          unexamined: [],
          versions: {},
          targets: { "/fixture/bl": "/real/bl" },
          versionsComplete: false,
        },
      });
      if (ending === "exit") child.emit("exit", 1);
      await expect(pending).resolves.toEqual({
        hits: ["/fixture/bl"],
        skipped: [],
        unexamined: [],
        versions: {},
        targets: { "/fixture/bl": "/real/bl" },
        versionsComplete: false,
      });
    },
  );

  test("an enumeration from a partially swept PATH keeps the unreached directories unexamined", async () => {
    const child = fakeChild();
    const pending = supervisePathScan(
      startChild(child),
      request("/one:/two:/three", { platform: "linux" }),
      1000,
    );
    // A snapshot's own `unexamined` only lists directories the worker gave up on. The
    // ones its loop had not reached appear in neither list, and dropping them let the
    // report claim a complete sweep.
    child.emit("message", { type: "directory", path: "/one" });
    child.emit("message", {
      type: "enumeration",
      result: {
        hits: ["/one/bl"],
        skipped: [],
        unexamined: [],
        versions: {},
        targets: {},
        versionsComplete: false,
      },
    });
    child.emit("exit", 1);
    await expect(pending).resolves.toEqual({
      hits: ["/one/bl"],
      skipped: [],
      unexamined: ["/two", "/three"],
      versions: {},
      targets: {},
      versionsComplete: false,
    });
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

  test.runIf(process.platform !== "win32")(
    "an empty top-level PATH scans the current directory in the real child",
    async () => {
      const root = fixtureRoot();
      const executable = join(root, "bl");
      writeFileSync(executable, "#!/bin/sh\nexit 99\n");
      chmodSync(executable, 0o755);
      const savedPath = process.env.PATH;
      const previousDirectory = process.cwd();
      try {
        process.chdir(root);
        process.env.PATH = "";
        const result = await scanPathHits(["bl"], 250, 2000, undefined, executable);
        expect(result).toMatchObject({
          hits: [join(".", "bl")],
          skipped: [],
          unexamined: [],
          targets: { [join(".", "bl")]: realpathSync(executable) },
          versionsComplete: true,
        });
      } finally {
        process.chdir(previousDirectory);
        if (savedPath === undefined) delete process.env.PATH;
        else process.env.PATH = savedPath;
      }
    },
  );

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
        request([otherDir, brokenDir, linkDir, ownerDir].join(delimiter)),
        () => {},
      );
      expect(result.hits).toEqual([link, ownerExecutable]);
      expect(result.targets[link]).toBe(realpathSync(symlinkTarget));
      expect(result.skipped).toEqual([]);
    },
  );

  test("POSIX empty PATH entries scan the current directory", async () => {
    const root = fixtureRoot();
    const executable = join(root, "bl");
    writeFileSync(executable, "#!/bin/sh\n");
    chmodSync(executable, 0o755);
    const previousDirectory = process.cwd();
    try {
      process.chdir(root);
      const result = await scanPathHitsInProcess(
        request(`:${delimiter}`, { entry: executable }),
        () => {},
      );
      expect(result.hits).toEqual([join(".", "bl")]);
      expect(result.targets[join(".", "bl")]).toBe(realpathSync(executable));
    } finally {
      process.chdir(previousDirectory);
    }
  });

  test.each([
    [".CMD", '"%~dp0\\node_modules\\bailian-cli\\dist\\index.js" %*\r\n'],
    [".PS1", '& "$PSScriptRoot\\node_modules\\bailian-cli\\dist\\index.js" @args\r\n'],
  ] as const)(
    "Windows %s launchers resolve to the JS entry of the same installation",
    async (extension, source) => {
      const root = fixtureRoot();
      const packageRoot = join(root, "node_modules", "bailian-cli");
      const distDir = join(packageRoot, "dist");
      mkdirSync(distDir, { recursive: true });
      writeFileSync(
        join(packageRoot, "package.json"),
        JSON.stringify({ name: "bailian-cli", version: "9.8.7" }),
      );
      const entry = join(distDir, "index.js");
      writeFileSync(entry, "console.log('fixture');\n");
      const launcher = join(root, `bl${extension}`);
      writeFileSync(launcher, source);
      const result = await scanPathHitsInProcess(
        request(root, { platform: "win32", pathext: ".CMD;.PS1", entry }),
        () => {},
      );
      expect(result.hits).toEqual([launcher]);
      expect(result.targets[launcher]).toBe(realpathSync(entry));
      expect(result.versions[launcher]).toBe("9.8.7");
    },
  );

  test("an unreadable Windows launcher remains a hit without a resolved JS target", async () => {
    const root = fixtureRoot();
    const launcher = join(root, "BL.CMD");
    writeFileSync(launcher, '"%~dp0\\node_modules\\bailian-cli\\dist\\index.js" %*\r\n');
    let launcherOpens = 0;
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        open: vi.fn(async (path: string | URL | Buffer) => {
          if (String(path) === launcher) {
            launcherOpens += 1;
            throw Object.assign(new Error("unreadable launcher"), { code: "EACCES" });
          }
          return actual.open(path as Parameters<typeof actual.open>[0]);
        }),
      };
    });
    vi.resetModules();
    try {
      const { scanPathHitsInProcess: scanWindows } =
        await import("../src/commands/doctor/path-scan.ts");
      const result = await scanWindows(
        request(root, { platform: "win32", pathext: ".CMD" }),
        () => {},
      );
      expect(result.hits).toEqual([launcher]);
      // The target stays absent instead of falling back to the stub path: a target
      // the scan never read must not take part in duplicate detection.
      expect(result.targets).toEqual({});
      expect(result.skipped).toEqual([]);
      expect(launcherOpens).toBe(1);
    } finally {
      vi.doUnmock("node:fs/promises");
      vi.resetModules();
    }
  });

  test("an oversized Windows launcher is read only within the stub budget", async () => {
    const root = fixtureRoot();
    const launcher = join(root, "BL.CMD");
    const source = Buffer.from(
      `${"@echo rem\r\n".repeat(4000)}"%~dp0\\node_modules\\bailian-cli\\dist\\index.js" %*\r\n`,
    );
    writeFileSync(launcher, source);
    // The cap is the 8 KiB launcher-stub budget in path-scan.ts. A stub larger than
    // that is never a launcher worth following, and reading it whole would let one
    // hostile or misplaced file turn the PATH sweep into an unbounded slurp.
    const requestedBytes: number[] = [];
    let closes = 0;
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        open: vi.fn(async (path: string | URL | Buffer) => {
          if (String(path) !== launcher) {
            return actual.open(path as Parameters<typeof actual.open>[0]);
          }
          return {
            stat: async () => ({ isFile: () => true }),
            read: async (buffer: Buffer, offset: number, length: number, position: number) => {
              requestedBytes.push(length);
              const chunk = source.subarray(position, position + length);
              buffer.set(chunk, offset);
              return { bytesRead: chunk.length, buffer };
            },
            close: async () => {
              closes += 1;
            },
          };
        }),
      };
    });
    vi.resetModules();
    try {
      const { scanPathHitsInProcess: scanWindows } =
        await import("../src/commands/doctor/path-scan.ts");
      const result = await scanWindows(
        request(root, { platform: "win32", pathext: ".CMD" }),
        () => {},
      );
      expect(result.hits).toEqual([launcher]);
      expect(result.targets).toEqual({});
      // The cap is enforced by the read window itself, so no size claim from a
      // separate stat can widen it, and the descriptor is always released.
      expect(requestedBytes.reduce((total, length) => total + length, 0)).toBeLessThanOrEqual(
        8 * 1024 + 1,
      );
      expect(closes).toBe(1);
    } finally {
      vi.doUnmock("node:fs/promises");
      vi.resetModules();
    }
  });

  test("a launcher read that ignores the deadline leaves the hit without a target", async () => {
    const root = fixtureRoot();
    const launcher = join(root, "BL.CMD");
    writeFileSync(launcher, '"%~dp0\\node_modules\\bailian-cli\\dist\\index.js" %*\r\n');
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        open: vi.fn(async (path: string | URL | Buffer) => {
          if (String(path) !== launcher) {
            return actual.open(path as Parameters<typeof actual.open>[0]);
          }
          return {
            stat: async () => ({ isFile: () => true }),
            // Never settles, and never looks at the signal: the worst case a
            // network-mounted stub can present.
            read: () => new Promise<never>(() => {}),
            close: async () => {},
          };
        }),
      };
    });
    vi.resetModules();
    try {
      const { scanPathHitsInProcess: scanHung } =
        await import("../src/commands/doctor/path-scan.ts");
      const result = await scanHung(
        request(root, {
          platform: "win32",
          pathext: ".CMD",
          totalBudgetMs: 80,
          perDirTimeoutMs: 40,
        }),
        () => {},
      );
      expect(result.hits).toEqual([launcher]);
      expect(result.targets).toEqual({});
    } finally {
      vi.doUnmock("node:fs/promises");
      vi.resetModules();
    }
  });

  test("progress arrives after each directory so a later block keeps earlier hits", async () => {
    const first = fixtureRoot();
    const second = fixtureRoot();
    const hit = join(first, "bl");
    writeFileSync(hit, "#!/bin/sh\n");
    chmodSync(hit, 0o755);
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        readdir: vi.fn(async (path: string | URL | Buffer) => {
          if (String(path) === second) return new Promise<string[]>(() => {});
          return actual.readdir(path);
        }),
      };
    });
    vi.resetModules();
    const snapshots: Array<{ hits: string[]; unexamined: string[] }> = [];
    try {
      const { scanPathHitsInProcess: scanBlocked } =
        await import("../src/commands/doctor/path-scan.ts");
      const result = await scanBlocked(
        request([first, second].join(delimiter), { totalBudgetMs: 150 }),
        () => {},
        (partial) => snapshots.push({ hits: partial.hits, unexamined: partial.unexamined }),
      );
      // The parent keeps the last snapshot, so the found copy must already be in it.
      expect(snapshots.map((snapshot) => snapshot.hits)).toEqual([[hit], [hit], [hit]]);
      expect(result.unexamined).toEqual([second]);
    } finally {
      vi.doUnmock("node:fs/promises");
      vi.resetModules();
    }
  });

  test("a hung entry resolution cannot drop the PATH evidence", async () => {
    const root = fixtureRoot();
    const hit = join(root, "bl");
    writeFileSync(hit, "#!/bin/sh\n");
    chmodSync(hit, 0o755);
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        realpath: vi.fn(async (path: string | URL | Buffer) => {
          if (String(path) === process.execPath) return new Promise<string>(() => {});
          return actual.realpath(path);
        }),
      };
    });
    vi.resetModules();
    try {
      const { scanPathHitsInProcess: scanHung } =
        await import("../src/commands/doctor/path-scan.ts");
      const result = await scanHung(request(root, { totalBudgetMs: 60 }), () => {});
      expect(result.hits).toEqual([hit]);
      expect(result.runningTarget).toBeUndefined();
    } finally {
      vi.doUnmock("node:fs/promises");
      vi.resetModules();
    }
  });

  test("a hung manifest read leaves versions incomplete", async () => {
    const root = fixtureRoot();
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "bailian-cli", version: "9.8.7" }),
    );
    const hit = join(root, "bl");
    writeFileSync(hit, "#!/bin/sh\n");
    chmodSync(hit, 0o755);
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        readFile: vi.fn(async (path: string | URL | Buffer) => {
          if (String(path).endsWith("package.json")) return new Promise<string>(() => {});
          return actual.readFile(path, "utf8");
        }),
      };
    });
    vi.resetModules();
    try {
      const { scanPathHitsInProcess: scanHung } =
        await import("../src/commands/doctor/path-scan.ts");
      const result = await scanHung(request(root, { totalBudgetMs: 80 }), () => {});
      expect(result.hits).toEqual([hit]);
      expect(result.versions).toEqual({});
      expect(result.versionsComplete).toBe(false);
    } finally {
      vi.doUnmock("node:fs/promises");
      vi.resetModules();
    }
  });

  test("a manifest read is handed the deadline signal so a hung read unwinds", async () => {
    const root = fixtureRoot();
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "bailian-cli", version: "9.8.7" }),
    );
    const hit = join(root, "bl");
    writeFileSync(hit, "#!/bin/sh\n");
    chmodSync(hit, 0o755);
    const signals: AbortSignal[] = [];
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        readFile: vi.fn(async (path: string | URL | Buffer, options?: unknown) => {
          if (!String(path).endsWith("package.json")) return actual.readFile(path, "utf8");
          const signal = (options as { signal?: AbortSignal } | undefined)?.signal;
          // Waiting alone would leave the read running; the cooperative API needs
          // the deadline handed to it, or a network mount never lets go.
          if (!signal) throw new Error("manifest read was not given a cancellation signal");
          signals.push(signal);
          return new Promise<string>((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () =>
                reject(
                  Object.assign(new Error("aborted"), {
                    name: "AbortError",
                    code: "ABORT_ERR",
                  }),
                ),
              { once: true },
            );
          });
        }),
      };
    });
    vi.resetModules();
    try {
      const { scanPathHitsInProcess: scanCancelled } =
        await import("../src/commands/doctor/path-scan.ts");
      const started = Date.now();
      const result = await scanCancelled(request(root, { totalBudgetMs: 120 }), () => {});
      expect(result.hits).toEqual([hit]);
      expect(result.versionsComplete).toBe(false);
      expect(signals.length).toBeGreaterThan(0);
      expect(signals.every((signal) => signal.aborted)).toBe(true);
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      vi.doUnmock("node:fs/promises");
      vi.resetModules();
    }
  });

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

  test("an unresolved entry keeps PATH evidence without inventing a running target", async () => {
    const root = fixtureRoot();
    const executable = join(root, "bl");
    writeFileSync(executable, "#!/bin/sh\n");
    chmodSync(executable, 0o755);
    const result = await scanPathHitsInProcess(
      request(root, { entry: join(root, "missing-entry") }),
      () => {},
    );
    expect(result.hits).toEqual([executable]);
    expect(result.targets).toEqual({ [executable]: realpathSync(executable) });
    expect(result.runningTarget).toBeUndefined();
  });

  test.each([1, 2, 3])(
    "a timed-out directory is counted once for %i binary names",
    async (count) => {
      const root = fixtureRoot();
      const progress = vi.fn();
      const binNames = ["bl", "bailian", "bl-alias"].slice(0, count);
      const result = await scanPathHitsInProcess(
        request(root, { binNames, perDirTimeoutMs: 0 }),
        progress,
      );
      expect(result.unexamined).toEqual([root]);
      expect(progress).toHaveBeenCalledOnce();
    },
  );

  test.each(["directory", "missing candidate"] as const)(
    "Windows tries later PATHEXT candidates after a %s",
    async (kind) => {
      const root = fixtureRoot();
      const first = join(root, "BL.CMD");
      let missingCandidateStats = 0;
      if (kind === "directory") mkdirSync(first);
      else {
        writeFileSync(first, "@echo off\r\n");
        vi.doMock("node:fs/promises", async (importOriginal) => {
          const actual = await importOriginal<typeof import("node:fs/promises")>();
          return {
            ...actual,
            stat: vi.fn(async (path: string | URL | Buffer) => {
              if (String(path) === first) {
                missingCandidateStats += 1;
                throw Object.assign(new Error("missing candidate"), { code: "ENOENT" });
              }
              return actual.stat(path);
            }),
          };
        });
      }
      vi.resetModules();
      try {
        const { scanPathHitsInProcess: scanWindows } =
          await import("../src/commands/doctor/path-scan.ts");
        const second = join(root, "bl.EXE");
        writeFileSync(second, "binary\n");
        const result = await scanWindows(
          request(root, { platform: "win32", pathext: ".CMD;.EXE" }),
          () => {},
        );
        expect(result.hits).toEqual([second]);
        expect(result.skipped).toEqual([]);
        expect(missingCandidateStats).toBe(kind === "missing candidate" ? 1 : 0);
      } finally {
        vi.doUnmock("node:fs/promises");
        vi.resetModules();
      }
    },
  );

  const ioOperations =
    process.platform === "win32"
      ? (["stat", "realpath"] as const)
      : (["stat", "access", "realpath"] as const);

  test.each(ioOperations)(
    "an unexpected %s I/O error marks only its directory incomplete",
    async (operation) => {
      const root = fixtureRoot();
      const badDirectory = join(root, "bad");
      const goodDirectory = join(root, "good");
      mkdirSync(badDirectory);
      mkdirSync(goodDirectory);
      const badHit = join(badDirectory, "bl");
      const goodHit = join(goodDirectory, "bl");
      writeFileSync(badHit, "#!/bin/sh\n");
      writeFileSync(goodHit, "#!/bin/sh\n");
      chmodSync(badHit, 0o755);
      chmodSync(goodHit, 0o755);
      vi.doMock("node:fs/promises", async (importOriginal) => {
        const actual = await importOriginal<typeof import("node:fs/promises")>();
        return {
          ...actual,
          [operation]: vi.fn(async (path: string | URL | Buffer) => {
            if (String(path) === badHit) {
              throw Object.assign(new Error("I/O failure"), { code: "EIO" });
            }
            if (operation === "stat") return actual.stat(path);
            if (operation === "access") return actual.access(path);
            return actual.realpath(path);
          }),
        };
      });
      vi.resetModules();
      try {
        const { scanPathHitsInProcess: scanWithError } =
          await import("../src/commands/doctor/path-scan.ts");
        const result = await scanWithError(
          request([badDirectory, goodDirectory].join(delimiter)),
          () => {},
        );
        expect(result.hits).toEqual([goodHit]);
        expect(result.skipped).toEqual([badDirectory]);
        expect(result.unexamined).toEqual([]);
      } finally {
        vi.doUnmock("node:fs/promises");
        vi.resetModules();
      }
    },
  );

  test.runIf(process.platform === "darwin")(
    "macOS lets the filesystem resolve case-compatible executable names",
    async () => {
      const root = fixtureRoot();
      writeFileSync(join(root, "BL"), "#!/bin/sh\n");
      chmodSync(join(root, "BL"), 0o755);
      const result = await scanPathHitsInProcess(
        request(root, { platform: "darwin", binNames: ["bl"] }),
        () => {},
      );
      const lower = join(root, "bl");
      expect(result.hits).toEqual(existsSync(lower) ? [lower] : []);
    },
  );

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
