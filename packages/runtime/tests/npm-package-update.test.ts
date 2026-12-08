import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { readPinnedVersion, writePinnedVersion } from "../src/utils/update-checker.ts";
import {
  acquireInstallLock,
  commandForWindowsShell,
  installLockPath,
  performNpmPackageUpdate,
  type SpawnRequest,
  type SpawnResult,
} from "../src/utils/npm-package-update.ts";

const REGISTRY = "https://registry.npmjs.org";

let configDir: string;
let rootDir: string;
let prefixDir: string;
let packageDir: string;
let previousConfigDir: string | undefined;

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "bl-npm-update-"));
  rootDir = join(configDir, "root");
  prefixDir = join(configDir, "prefix");
  packageDir = join(rootDir, "bailian-cli");
  previousConfigDir = process.env.BAILIAN_CONFIG_DIR;
  process.env.BAILIAN_CONFIG_DIR = configDir;
  mkdirSync(packageDir, { recursive: true });
  mkdirSync(join(prefixDir, "bin"), { recursive: true });
});

afterEach(() => {
  if (previousConfigDir === undefined) delete process.env.BAILIAN_CONFIG_DIR;
  else process.env.BAILIAN_CONFIG_DIR = previousConfigDir;
  rmSync(configDir, { recursive: true, force: true });
});

function writePackage(version: string): void {
  writeFileSync(join(packageDir, "package.json"), JSON.stringify({ version }));
}

function writeEntry(): void {
  writeFileSync(join(prefixDir, "bin", "bl"), "entry");
  // Windows global bins live in the npm prefix, next to npm itself.
  writeFileSync(join(prefixDir, "bl.cmd"), "entry");
}

interface InstallStep {
  status: number;
  version: string | null;
  /** Remove package.json and the entry, as a failed npm install can. */
  drop?: boolean;
}

type ProbeStep = string | { status: number | null; stdout: string; errorCode?: string };

function scripted(options: {
  calls: SpawnRequest[];
  installs: InstallStep[];
  probes: ProbeStep[];
  root?: string | null;
}): (request: SpawnRequest) => SpawnResult {
  return (request) => {
    options.calls.push(request);
    if (request.command === "/usr/bin/which" || request.command === "where.exe") {
      return { status: 0, stdout: "/usr/bin/npm\n", stderr: "" };
    }
    if (request.args[0] === "root") {
      return {
        status: 0,
        stdout: options.root === undefined ? rootDir : (options.root ?? ""),
        stderr: "",
      };
    }
    if (request.args[0] === "prefix") return { status: 0, stdout: `${prefixDir}\n`, stderr: "" };
    if (request.args[0] === "install") {
      const step = options.installs.shift() ?? { status: 0, version: "2.0.0" };
      if (step.drop) {
        rmSync(join(packageDir, "package.json"), { force: true });
        rmSync(join(prefixDir, "bin", "bl"), { force: true });
      } else if (step.version) {
        writePackage(step.version);
        writeEntry();
      }
      return {
        status: step.status,
        stdout: "",
        stderr: step.status === 0 ? "" : "npm ERR fixture\n",
      };
    }
    const probe = options.probes.shift();
    if (!probe) return { status: null, stdout: "", stderr: "entry did not start" };
    if (typeof probe === "string") return { status: 0, stdout: `bl ${probe}\n`, stderr: "" };
    return {
      status: probe.status,
      stdout: probe.stdout,
      stderr: probe.status === 0 ? "" : "exit",
      errorCode: probe.errorCode,
    };
  };
}

function installCalls(calls: SpawnRequest[]): SpawnRequest[] {
  return calls.filter((request) => request.args[0] === "install");
}

const openLock = { release() {} };

test("a verified install runs one global install and then the package entry", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "2.0.0" }], probes: ["2.0.0"] }),
  });
  expect(outcome.status).toBe("updated");
  expect(outcome.version).toBe("2.0.0");
  const installs = installCalls(calls);
  expect(installs).toHaveLength(1);
  expect(installs[0]?.command).toBe("/usr/bin/npm");
  expect(installs[0]?.args).toEqual([
    "install",
    "-g",
    "bailian-cli@2.0.0",
    `--registry=${REGISTRY}`,
  ]);
  const probe = calls.find((request) => request.args[0] === "--version");
  expect(probe?.command).toBe(join(prefixDir, "bin", "bl"));
  expect(probe?.env?.NO_UPDATE_NOTIFIER).toBe("1");
  expect(calls.some((request) => request.command === "bl")).toBe(false);
});

test("an npm failure that leaves the old version does not install again", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 1, version: "1.0.0" }], probes: ["1.0.0"] }),
  });
  expect(outcome.status).toBe("failed");
  expect(outcome.reason).toBe("npm-failed");
  expect(installCalls(calls)).toHaveLength(1);
});

test("a changed version is restored with the same npm and a verified old entry", async () => {
  writePackage("1.0.0");
  writeEntry();
  writePinnedVersion("9.9.9");
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    pin: "2.0.0",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({
      calls,
      installs: [
        { status: 1, version: "1.9.0" },
        { status: 0, version: "1.0.0" },
      ],
      probes: ["1.9.0", "1.0.0"],
    }),
  });
  expect(outcome.status).toBe("rolled-back");
  expect(outcome.version).toBe("1.0.0");
  expect(readPinnedVersion()).toBe("9.9.9");
  const installs = installCalls(calls);
  expect(installs.map((request) => request.args[2])).toEqual([
    "bailian-cli@2.0.0",
    "bailian-cli@1.0.0",
  ]);
  expect(new Set(installs.map((request) => request.command)).size).toBe(1);
});

test("a package entry that does not report the target is restored", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({
      calls,
      installs: [
        { status: 0, version: "2.0.0" },
        { status: 0, version: "1.0.0" },
      ],
      probes: ["1.0.0", "1.0.0"],
    }),
  });
  expect(outcome.status).toBe("rolled-back");
  expect(installCalls(calls)).toHaveLength(2);
});

test("an incomplete restore keeps the backup and the package directory", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({
      calls,
      installs: [
        { status: 1, version: "1.9.0" },
        { status: 1, version: "1.9.0" },
      ],
      probes: ["1.9.0", "1.9.0"],
    }),
  });
  expect(outcome).toMatchObject({ status: "failed", reason: "restore-failed" });
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("1.9.0");
  expect(
    readFileSync(join(configDir, "npm-backup", "bailian-cli", "1.0.0", "record.json"), "utf8"),
  ).toContain("1.0.0");
});

test("windows keeps a sharing violation scheduled and does not roll back", async () => {
  writePackage("1.0.0");
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    pin: "2.0.0",
    platform: "win32",
    acquireLock: async () => openLock,
    run: scripted({
      calls,
      installs: [{ status: 0, version: "2.0.0" }],
      probes: [{ status: null, stdout: "", errorCode: "EBUSY" }],
    }),
  });
  expect(outcome).toMatchObject({ status: "scheduled", reason: "entry-locked" });
  expect(readPinnedVersion()).toBe("2.0.0");
  expect(installCalls(calls)).toHaveLength(1);
});

test.each(["ENOENT", "ETIMEDOUT"])(
  "windows %s is a failed entry start and is restored without a pin",
  async (errorCode) => {
    writePackage("1.0.0");
    writeEntry();
    const calls: SpawnRequest[] = [];
    const outcome = await performNpmPackageUpdate({
      npmPackage: "bailian-cli",
      binName: "bl",
      targetVersion: "2.0.0",
      currentVersion: "1.0.0",
      mode: "explicit",
      pin: "2.0.0",
      platform: "win32",
      acquireLock: async () => openLock,
      run: scripted({
        calls,
        installs: [
          { status: 0, version: "2.0.0" },
          { status: 0, version: "1.0.0" },
        ],
        probes: [
          { status: null, stdout: "", errorCode },
          { status: 0, stdout: "bl 1.0.0\n" },
        ],
      }),
    });
    expect(outcome.status).toBe("rolled-back");
    expect(outcome.reason).not.toBe("entry-locked");
    expect(readPinnedVersion()).toBeNull();
    expect(installCalls(calls)).toHaveLength(2);
  },
);

test("windows shell quoting keeps a spaced npm path after cmd.exe /s strips the outer quotes", () => {
  const npmPath = "C:\\Program Files\\nodejs\\npm.cmd";
  const launched = commandForWindowsShell(npmPath, ["root", "-g"]);
  const joined = [launched.command, ...launched.args].join(" ");
  // Node's shell:true on win32 becomes cmd.exe /d /s /c "<joined>".
  // /s removes the first quote and the last quote on that string.
  const wrapped = `"${joined}"`;
  const stripped = wrapped.slice(1, wrapped.lastIndexOf('"'));
  expect(stripped).toBe(`"${npmPath}" root -g`);
});

test("the install lock lives in the npm prefix and ignores the temp directory", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  let lockFile = "";
  const previousTmp = process.env.TMPDIR;
  process.env.TMPDIR = join(configDir, "other-tmp");
  try {
    await performNpmPackageUpdate({
      npmPackage: "bailian-cli",
      binName: "bl",
      targetVersion: "2.0.0",
      currentVersion: "1.0.0",
      mode: "explicit",
      platform: "linux",
      acquireLock: async (request) => {
        lockFile = request.lockFile;
        return openLock;
      },
      run: scripted({ calls, installs: [{ status: 0, version: "2.0.0" }], probes: ["2.0.0"] }),
    });
  } finally {
    if (previousTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmp;
  }
  expect(lockFile).toBe(installLockPath(prefixDir, "bailian-cli"));
  expect(lockFile.startsWith(prefixDir)).toBe(true);
  expect(installLockPath(prefixDir, "knowledge-studio-cli")).not.toBe(lockFile);
});

test("explicit --to installs an older version and pins it", async () => {
  writePackage("3.1.0");
  writeEntry();
  writePinnedVersion("3.1.0");
  const calls: SpawnRequest[] = [];
  const mismatch = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "2.0.0",
    mode: "explicit",
    pin: "2.0.0",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({
      calls,
      installs: [{ status: 0, version: "2.0.0" }],
      probes: ["2.0.0"],
    }),
  });
  expect(mismatch).toMatchObject({ status: "updated", version: "2.0.0" });
  expect(readPinnedVersion()).toBe("2.0.0");
  expect(installCalls(calls)).toHaveLength(1);

  writePackage("2.0.0");
  const skippedCalls: SpawnRequest[] = [];
  const matched = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "2.0.0",
    mode: "explicit",
    pin: "2.0.0",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls: skippedCalls, installs: [], probes: [] }),
  });
  expect(matched).toMatchObject({ status: "skipped", reason: "current", version: "2.0.0" });
  expect(installCalls(skippedCalls)).toHaveLength(0);
  expect(readPinnedVersion()).toBe("2.0.0");
});

test("an existing backup for the same version is not overwritten", async () => {
  writePackage("1.0.0");
  writeEntry();
  const backupDir = join(configDir, "npm-backup", "bailian-cli", "1.0.0");
  mkdirSync(backupDir, { recursive: true });
  writeFileSync(join(backupDir, "record.json"), '{"keep":true}');
  const calls: SpawnRequest[] = [];
  await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "2.0.0" }], probes: ["2.0.0"] }),
  });
  expect(readFileSync(join(backupDir, "record.json"), "utf8")).toBe('{"keep":true}');
});

test("automatic update skips when the old version cannot be recorded", async () => {
  rmSync(packageDir, { recursive: true, force: true });
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "automatic",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "2.0.0" }], probes: ["2.0.0"] }),
  });
  expect(outcome).toMatchObject({ status: "skipped", reason: "no-baseline" });
  expect(installCalls(calls)).toHaveLength(0);
});

test("automatic update skips a busy lock and explicit update waits before reading the pin", async () => {
  writePackage("1.0.0");
  const busy = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "automatic",
    platform: "linux",
    acquireLock: async () => "busy",
    run: scripted({ calls: [], installs: [], probes: [] }),
  });
  expect(busy.status).toBe("locked");

  writePackage("1.0.0");
  writeEntry();
  let pinDuringWait: string | null = "unset";
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    pin: "2.0.0",
    platform: "linux",
    acquireLock: async () => {
      pinDuringWait = readPinnedVersion();
      return openLock;
    },
    run: scripted({ calls, installs: [{ status: 0, version: "2.0.0" }], probes: ["2.0.0"] }),
  });
  expect(pinDuringWait).toBeNull();
  expect(outcome.status).toBe("updated");
  expect(readPinnedVersion()).toBe("2.0.0");
  expect(installCalls(calls)).toHaveLength(1);
});

test("automatic update re-reads a pin taken while it waited", async () => {
  writePackage("1.0.0");
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "9.0.0",
    currentVersion: "1.0.0",
    mode: "automatic",
    platform: "linux",
    acquireLock: async () => {
      writePinnedVersion("1.0.0");
      return openLock;
    },
    run: scripted({ calls, installs: [{ status: 0, version: "9.0.0" }], probes: ["9.0.0"] }),
  });
  expect(outcome).toMatchObject({ status: "skipped", reason: "pinned" });
  expect(installCalls(calls)).toHaveLength(0);
});

test("a package directory that changes identity is not restored", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  let seen = 0;
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => openLock,
    statPackage: () => {
      seen += 1;
      return { device: 1, inode: seen };
    },
    run: scripted({
      calls,
      installs: [{ status: 1, version: "1.9.0" }],
      probes: ["1.9.0"],
    }),
  });
  expect(outcome).toMatchObject({ status: "failed", reason: "identity-changed" });
  expect(installCalls(calls)).toHaveLength(1);
});

test("an empty npm root does not guess a package directory or roll back", async () => {
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 1, version: null }], probes: [], root: null }),
  });
  expect(outcome.status).toBe("failed");
  expect(installCalls(calls)).toHaveLength(1);
});

test("a running entry outside the npm prefix is reported and still updated", async () => {
  writePackage("1.0.0");
  writeEntry();
  const outside = join(configDir, "volta-bl");
  writeFileSync(outside, "shim");
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    runningEntry: outside,
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "2.0.0" }], probes: ["2.0.0"] }),
  });
  expect(outcome.status).toBe("updated");
  expect(outcome.currentEntryUnchanged).toBe(true);
});

test("an unknown target installs @latest once and commits the version npm wrote", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: null,
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "3.1.0" }], probes: ["3.1.0"] }),
  });
  expect(outcome).toMatchObject({ status: "updated", version: "3.1.0" });
  expect(installCalls(calls).map((request) => request.args[2])).toEqual(["bailian-cli@latest"]);
});

test("explicit update clears a pin and still installs when no old version is recorded", async () => {
  rmSync(join(packageDir, "package.json"), { force: true });
  writePinnedVersion("9.9.9");
  writeEntry();
  const calls: SpawnRequest[] = [];
  let pinAtInstall: string | null = "unset";
  const script = scripted({
    calls,
    installs: [{ status: 0, version: "2.0.0" }],
    probes: ["2.0.0"],
  });
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    pin: null,
    platform: "linux",
    acquireLock: async () => openLock,
    run: (request) => {
      if (request.args[0] === "install") pinAtInstall = readPinnedVersion();
      return script(request);
    },
  });
  expect(installCalls(calls)).toHaveLength(1);
  expect(pinAtInstall).toBe("9.9.9");
  expect(outcome.status).toBe("updated");
  expect(readPinnedVersion()).toBeNull();
});

test("a failed install neither writes a requested pin nor clears an existing pin", async () => {
  writePackage("1.0.0");
  writeEntry();
  writePinnedVersion("9.9.9");
  const requested = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    pin: "2.0.0",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({
      calls: [],
      installs: [{ status: 1, version: "1.0.0" }],
      probes: ["1.0.0"],
    }),
  });
  expect(requested).toMatchObject({ status: "failed", reason: "npm-failed" });
  expect(readPinnedVersion()).toBe("9.9.9");

  writePackage("1.0.0");
  const cleared = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    pin: null,
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({
      calls: [],
      installs: [{ status: 1, version: "1.0.0" }],
      probes: ["1.0.0"],
    }),
  });
  expect(cleared).toMatchObject({ status: "failed", reason: "npm-failed" });
  expect(readPinnedVersion()).toBe("9.9.9");
});

test("a missing lock helper does not install", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => "unavailable",
    run: scripted({ calls, installs: [{ status: 0, version: "2.0.0" }], probes: ["2.0.0"] }),
  });
  expect(outcome).toMatchObject({ status: "failed", reason: "lock-unavailable" });
  expect(installCalls(calls)).toHaveLength(0);
});

test("an entry that exits non-zero is restored even when it prints the target version", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({
      calls,
      installs: [
        { status: 0, version: "2.0.0" },
        { status: 0, version: "1.0.0" },
      ],
      probes: [
        { status: 42, stdout: "bl 2.0.0\n" },
        { status: 0, stdout: "bl 1.0.0\n" },
      ],
    }),
  });
  expect(outcome.status).toBe("rolled-back");
  expect(installCalls(calls)).toHaveLength(2);
});

test("an entry that exits non-zero without output is restored", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({
      calls,
      installs: [
        { status: 0, version: "2.0.0" },
        { status: 0, version: "1.0.0" },
      ],
      probes: [
        { status: 42, stdout: "" },
        { status: 0, stdout: "bl 1.0.0\n" },
      ],
    }),
  });
  expect(outcome.status).toBe("rolled-back");
  expect(installCalls(calls)).toHaveLength(2);
});

test("a damaged install is restored when the old entry can no longer start", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({
      calls,
      installs: [
        { status: 1, version: null, drop: true },
        { status: 0, version: "1.0.0" },
      ],
      probes: ["1.0.0"],
    }),
  });
  expect(outcome.status).toBe("rolled-back");
  expect(installCalls(calls).map((request) => request.args[2])).toEqual([
    "bailian-cli@2.0.0",
    "bailian-cli@1.0.0",
  ]);
});

test("automatic update skips when the lock cannot be acquired", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "automatic",
    platform: "linux",
    acquireLock: async () => "unavailable",
    run: scripted({ calls, installs: [{ status: 0, version: "2.0.0" }], probes: ["2.0.0"] }),
  });
  expect(outcome).toMatchObject({ status: "skipped", reason: "lock-unavailable" });
  expect(installCalls(calls)).toHaveLength(0);
});

test("automatic update keeps a newer install while explicit --to replaces it", async () => {
  writePackage("3.1.0");
  writeEntry();
  writePinnedVersion("3.1.0");
  const calls: SpawnRequest[] = [];
  const automatic = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "3.0.0",
    currentVersion: "2.0.0",
    mode: "automatic",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "3.0.0" }], probes: ["3.0.0"] }),
  });
  expect(automatic).toMatchObject({ status: "skipped", reason: "ahead" });
  expect(installCalls(calls)).toHaveLength(0);
  expect(readPinnedVersion()).toBe("3.1.0");

  const explicit = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "3.0.0",
    currentVersion: "2.0.0",
    mode: "explicit",
    pin: null,
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "3.0.0" }], probes: ["3.0.0"] }),
  });
  expect(explicit).toMatchObject({ status: "updated", version: "3.0.0" });
  expect(installCalls(calls)).toHaveLength(1);
  expect(readPinnedVersion()).toBeNull();
});

test("automatic update does not install when the running entry is outside npm", async () => {
  writePackage("1.0.0");
  writeEntry();
  const outside = join(configDir, "pnpm-bl");
  writeFileSync(outside, "shim");
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "automatic",
    platform: "linux",
    runningEntry: outside,
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "2.0.0" }], probes: ["2.0.0"] }),
  });
  expect(outcome).toMatchObject({
    status: "skipped",
    reason: "different-install",
    currentEntryUnchanged: true,
  });
  expect(installCalls(calls)).toHaveLength(0);
});

test("automatic update does not reinstall a package already at the target", async () => {
  writePackage("2.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "automatic",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "2.0.0" }], probes: ["2.0.0"] }),
  });
  expect(outcome).toMatchObject({ status: "skipped", reason: "current", version: "2.0.0" });
  expect(installCalls(calls)).toHaveLength(0);
});

test("automatic update keeps a pin even when the running version has moved", async () => {
  writePackage("1.2.0");
  writeEntry();
  writePinnedVersion("1.0.0");
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.2.0",
    mode: "automatic",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "2.0.0" }], probes: ["2.0.0"] }),
  });
  expect(outcome).toMatchObject({ status: "skipped", reason: "pinned" });
  expect(installCalls(calls)).toHaveLength(0);
  expect(readPinnedVersion()).toBe("1.0.0");
});

test("a stalled unix entry is restored instead of accepted", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({
      calls,
      installs: [
        { status: 0, version: "2.0.0" },
        { status: 0, version: "1.0.0" },
      ],
      probes: [{ status: null, stdout: "" }, "1.0.0"],
    }),
  });
  expect(outcome.status).toBe("rolled-back");
  expect(installCalls(calls).map((request) => request.args[2])).toEqual([
    "bailian-cli@2.0.0",
    "bailian-cli@1.0.0",
  ]);
});

test("windows npm lookup skips an extensionless script and launches npm.cmd", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const npmCmd = "C:\\Program Files\\nodejs\\npm.cmd";
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "win32",
    acquireLock: async () => openLock,
    run: (request) => {
      calls.push(request);
      if (request.command === "where.exe") {
        return {
          status: 0,
          stdout: "C:\\Program Files\\nodejs\\npm\r\nC:\\Program Files\\nodejs\\npm.cmd\r\n",
          stderr: "",
        };
      }
      if (request.args[0] === "root") return { status: 0, stdout: `${rootDir}\n`, stderr: "" };
      if (request.args[0] === "prefix") return { status: 0, stdout: `${prefixDir}\n`, stderr: "" };
      if (request.args[0] === "install") {
        writePackage("2.0.0");
        writeEntry();
        return { status: 0, stdout: "", stderr: "" };
      }
      return { status: 0, stdout: "bl 2.0.0\n", stderr: "" };
    },
  });
  expect(outcome.status).toBe("updated");
  expect(calls.some((request) => request.command === npmCmd)).toBe(true);
  expect(calls.some((request) => request.command === "C:\\Program Files\\nodejs\\npm")).toBe(false);
});

test("windows npm lookup does not launch an extensionless-only where.exe result", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "automatic",
    platform: "win32",
    acquireLock: async () => openLock,
    run: (request) => {
      calls.push(request);
      if (request.command === "where.exe") {
        return { status: 0, stdout: "C:\\nodejs\\npm\n", stderr: "" };
      }
      if (request.args[0] === "root") return { status: 0, stdout: `${rootDir}\n`, stderr: "" };
      if (request.args[0] === "prefix") return { status: 0, stdout: `${prefixDir}\n`, stderr: "" };
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  expect(calls.some((request) => request.command === "npm.cmd")).toBe(true);
  expect(calls.some((request) => request.command === "C:\\nodejs\\npm")).toBe(false);
});

test("automatic update skips when the running entry cannot be resolved", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "automatic",
    platform: "linux",
    runningEntry: join(configDir, "missing-bl"),
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "2.0.0" }], probes: ["2.0.0"] }),
  });
  expect(outcome).toMatchObject({ status: "skipped", reason: "different-install" });
  expect(installCalls(calls)).toHaveLength(0);
});

test("automatic update does not run a second install after a failed probe", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "automatic",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({
      calls,
      installs: [
        { status: 0, version: "2.0.0" },
        { status: 0, version: "1.0.0" },
      ],
      probes: [{ status: 1, stdout: "" }],
    }),
  });
  expect(outcome).toMatchObject({ status: "failed", reason: "verify-failed" });
  expect(installCalls(calls)).toHaveLength(1);
  expect(installCalls(calls)[0]?.timeoutMs).toBe(45_000);
});

test("the install lock admits one holder and reports the next automatic attempt as busy", async () => {
  const lockFile = join(configDir, "install.lock");
  const first = await acquireInstallLock({ lockFile, mode: "automatic" });
  expect(first).not.toBe("unavailable");
  expect(first).not.toBe("busy");
  try {
    expect(await acquireInstallLock({ lockFile, mode: "automatic" })).toBe("busy");
  } finally {
    if (typeof first !== "string") first.release();
  }
  const deadline = Date.now() + 1000;
  let released = false;
  while (Date.now() < deadline) {
    const next = await acquireInstallLock({ lockFile, mode: "automatic" });
    if (next === "busy") {
      await new Promise((resolve) => setTimeout(resolve, 20));
      continue;
    }
    if (typeof next !== "string") next.release();
    released = true;
    break;
  }
  expect(released).toBe(true);
});
