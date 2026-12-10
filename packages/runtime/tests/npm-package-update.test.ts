import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { readPinnedVersion, writePinnedVersion } from "../src/utils/update-checker.ts";
import {
  acquireInstallLock,
  commandForWindowsShell,
  installLockPath,
  npmUpdateBackupRoot,
  performNpmPackageUpdate,
  type SpawnRequest,
  type SpawnResult,
} from "../src/utils/npm-package-update.ts";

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

function writePackage(version: string, bins?: Record<string, string>): void {
  const manifest: { name: string; version: string; bin?: Record<string, string> } = {
    name: "bailian-cli",
    version,
  };
  if (bins) manifest.bin = bins;
  writeFileSync(join(packageDir, "package.json"), JSON.stringify(manifest));
}

function entryTarget(): string {
  return join(packageDir, "entry.js");
}

/** Unix global bins are symlinks, which is what npm replaces and what verification follows. */
function writeEntry(body = "entry"): void {
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(entryTarget(), body);
  linkBin("bl");
  writeFileSync(join(prefixDir, "bl.cmd"), body);
}

function linkBin(name: string): void {
  const bin = join(prefixDir, "bin", name);
  mkdirSync(dirname(bin), { recursive: true });
  rmSync(bin, { force: true });
  symlinkSync(entryTarget(), bin);
}

function savedBackup(...segments: string[]): string {
  return join(npmUpdateBackupRoot(prefixDir, "bailian-cli"), ...segments);
}

interface InstallStep {
  status: number;
  version: string | null;
  /** Remove package.json and the entry, as a failed npm install can. */
  drop?: boolean;
  /** Extra bin names removed together with `bl` when `drop` is set. */
  dropNames?: string[];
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
        for (const name of ["bl", ...(step.dropNames ?? [])]) {
          rmSync(join(prefixDir, "bin", name), { force: true });
        }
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
  expect(installs[0]?.args).toEqual(["install", "-g", "bailian-cli@2.0.0"]);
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
  expect(installs.map((request) => request.args[2])).toEqual(["bailian-cli@2.0.0"]);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("1.0.0");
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
  expect(installCalls(calls)).toHaveLength(1);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("1.0.0");
});

test("a deleted snapshot still restores from the copy made before npm", async () => {
  writePackage("2.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const script = scripted({
    calls,
    installs: [{ status: 0, version: "3.0.0" }],
    probes: [{ status: 42, stdout: "" }, "2.0.0"],
  });
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "3.0.0",
    currentVersion: "2.0.0",
    mode: "automatic",
    platform: "linux",
    acquireLock: async () => openLock,
    run: (request) => {
      const result = script(request);
      if (request.args[0] === "install") {
        rmSync(savedBackup("2.0.0"), {
          recursive: true,
          force: true,
        });
      }
      return result;
    },
  });
  expect(outcome).toMatchObject({ status: "rolled-back", version: "2.0.0" });
  expect(installCalls(calls).map((request) => request.args[2])).toEqual(["bailian-cli@3.0.0"]);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("2.0.0");
});

test("an unreadable snapshot still restores from the copy made before npm", async () => {
  writePackage("2.0.0");
  writeFileSync(join(prefixDir, "bin", "bl"), "old-entry");
  const calls: SpawnRequest[] = [];
  const script = scripted({
    calls,
    installs: [{ status: 0, version: "3.0.0" }],
    probes: [{ status: 42, stdout: "" }, "2.0.0"],
  });
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "3.0.0",
    currentVersion: "2.0.0",
    mode: "automatic",
    platform: "linux",
    acquireLock: async () => openLock,
    run: (request) => {
      const result = script(request);
      if (request.args[0] === "install") {
        chmodSync(savedBackup("2.0.0", "entries", "bl"), 0);
      }
      return result;
    },
  });
  expect(outcome).toMatchObject({ status: "rolled-back", version: "2.0.0" });
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("2.0.0");
  expect(readFileSync(join(prefixDir, "bin", "bl"), "utf8")).toBe("old-entry");
  expect(installCalls(calls)).toHaveLength(1);
});

test("a saved copy that cannot be read leaves the new package and entry together", async () => {
  writePackage("2.0.0");
  writeFileSync(join(prefixDir, "bin", "bl"), "old-entry");
  const calls: SpawnRequest[] = [];
  const script = scripted({
    calls,
    installs: [{ status: 0, version: "3.0.0" }],
    probes: [{ status: 42, stdout: "" }],
  });
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "3.0.0",
    currentVersion: "2.0.0",
    mode: "automatic",
    platform: "linux",
    acquireLock: async () => openLock,
    run: (request) => {
      const result = script(request);
      if (request.args[0] !== "install") return result;
      const pending = JSON.parse(readFileSync(savedBackup("pending.json"), "utf8")) as {
        packageStaging: string;
        entries: { staging: string }[];
      };
      rmSync(pending.packageStaging, { recursive: true, force: true });
      for (const plan of pending.entries) rmSync(plan.staging, { recursive: true, force: true });
      chmodSync(savedBackup("2.0.0"), 0);
      return result;
    },
  });
  try {
    expect(outcome).toMatchObject({
      status: "failed",
      reason: "restore-failed",
      version: "2.0.0",
      diskVersion: "3.0.0",
    });
    expect(outcome.localRestore).toContain("restore.mjs");
    expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("3.0.0");
    expect(readFileSync(join(prefixDir, "bin", "bl"), "utf8")).toBe("entry");
  } finally {
    chmodSync(savedBackup("2.0.0"), 0o755);
  }
});

test("files put back that do not start are not described as unrestored", async () => {
  writePackage("2.0.0");
  writeFileSync(join(prefixDir, "bin", "bl"), "old-entry");
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "3.0.0",
    currentVersion: "2.0.0",
    mode: "automatic",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({
      calls: [],
      installs: [{ status: 0, version: "3.0.0" }],
      probes: [
        { status: 42, stdout: "" },
        { status: 42, stdout: "" },
      ],
    }),
  });
  expect(outcome).toMatchObject({
    status: "failed",
    reason: "restore-unverified",
    version: "2.0.0",
    diskVersion: "2.0.0",
  });
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("2.0.0");
  expect(readFileSync(join(prefixDir, "bin", "bl"), "utf8")).toBe("old-entry");
  expect(outcome.localRestore).toContain("restore.mjs");
});

test("a failed undo reports a split package and command entry", async () => {
  writePackage("2.0.0");
  writeFileSync(join(prefixDir, "bin", "bl"), "old-entry");
  const rootMode = join(configDir, "root");
  const binMode = join(prefixDir, "bin");
  try {
    const outcome = await performNpmPackageUpdate({
      npmPackage: "bailian-cli",
      binName: "bl",
      targetVersion: "3.0.0",
      currentVersion: "2.0.0",
      mode: "automatic",
      platform: "linux",
      acquireLock: async () => openLock,
      onBeforeEntryRestore: () => {
        chmodSync(rootMode, 0o555);
        chmodSync(binMode, 0o555);
      },
      run: scripted({
        calls: [],
        installs: [{ status: 0, version: "3.0.0" }],
        probes: [{ status: 42, stdout: "" }],
      }),
    });
    expect(outcome).toMatchObject({
      status: "failed",
      reason: "restore-split",
      version: "2.0.0",
      diskVersion: "2.0.0",
    });
    expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("2.0.0");
    expect(readFileSync(join(prefixDir, "bin", "bl"), "utf8")).toBe("entry");
    expect(outcome.localRestore).toContain("restore.mjs");
  } finally {
    chmodSync(rootMode, 0o755);
    chmodSync(binMode, 0o755);
  }
});

test("a symlinked package restores the bytes the link pointed at", async () => {
  const store = join(configDir, "store");
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, "package.json"), JSON.stringify({ version: "2.0.0" }));
  writeFileSync(join(store, "marker.txt"), "old-bytes");
  const linkedDep = join(configDir, "linked-dep");
  mkdirSync(linkedDep, { recursive: true });
  writeFileSync(join(linkedDep, "payload.txt"), "old-payload");
  symlinkSync(linkedDep, join(store, "node_modules"));
  rmSync(packageDir, { recursive: true, force: true });
  symlinkSync(store, packageDir);
  writeFileSync(join(prefixDir, "bin", "bl"), "old-entry");
  const calls: SpawnRequest[] = [];
  const script = scripted({
    calls,
    installs: [{ status: 0, version: "3.0.0" }],
    probes: [{ status: 42, stdout: "" }, "2.0.0"],
  });
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "3.0.0",
    currentVersion: "2.0.0",
    mode: "automatic",
    platform: "linux",
    acquireLock: async () => openLock,
    run: (request) => {
      const result = script(request);
      if (request.args[0] === "install") {
        writeFileSync(join(store, "marker.txt"), "new-bytes");
        writeFileSync(join(linkedDep, "payload.txt"), "new-payload");
      }
      return result;
    },
  });
  expect(outcome).toMatchObject({ status: "rolled-back", version: "2.0.0" });
  expect(lstatSync(packageDir).isSymbolicLink()).toBe(true);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("2.0.0");
  expect(readFileSync(join(packageDir, "marker.txt"), "utf8")).toBe("new-bytes");
  expect(readFileSync(join(packageDir, "node_modules", "payload.txt"), "utf8")).toBe("new-payload");
  expect(readFileSync(join(store, "package.json"), "utf8")).toContain("2.0.0");
  expect(readFileSync(join(prefixDir, "bin", "bl"), "utf8")).toBe("old-entry");
});

test("a crash after npm can restore the saved files in another process", async () => {
  writePackage("2.0.0");
  writeFileSync(join(prefixDir, "bin", "bl"), "old-entry");
  const calls: SpawnRequest[] = [];
  const script = scripted({
    calls,
    installs: [{ status: 0, version: "3.0.0" }],
    probes: [],
  });
  await expect(
    performNpmPackageUpdate({
      npmPackage: "bailian-cli",
      binName: "bl",
      targetVersion: "3.0.0",
      currentVersion: "2.0.0",
      mode: "automatic",
      platform: "linux",
      acquireLock: async () => openLock,
      run: (request) => {
        const result = script(request);
        if (request.args[0] === "install") throw new Error("crash after npm");
        return result;
      },
    }),
  ).rejects.toThrow("crash after npm");
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("3.0.0");
  const scriptPath = savedBackup("restore.mjs");
  const restored = spawnSync(process.execPath, [scriptPath], { encoding: "utf8" });
  expect(restored.status).toBe(0);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("2.0.0");
  expect(readFileSync(join(prefixDir, "bin", "bl"), "utf8")).toBe("old-entry");
});

test("an unreadable published file stops the automatic update before npm", async () => {
  writeFileSync(
    join(packageDir, "package.json"),
    JSON.stringify({ version: "2.0.0", files: ["secret.txt"] }),
  );
  writeEntry();
  const secret = join(packageDir, "secret.txt");
  writeFileSync(secret, "hidden");
  chmodSync(secret, 0);
  const calls: SpawnRequest[] = [];
  try {
    const outcome = await performNpmPackageUpdate({
      npmPackage: "bailian-cli",
      binName: "bl",
      targetVersion: "3.0.0",
      currentVersion: "2.0.0",
      mode: "automatic",
      platform: "linux",
      acquireLock: async () => openLock,
      run: scripted({ calls, installs: [{ status: 0, version: "3.0.0" }], probes: ["3.0.0"] }),
    });
    expect(outcome).toMatchObject({
      status: "skipped",
      reason: "no-local-backup",
      version: "2.0.0",
    });
    expect(installCalls(calls)).toHaveLength(0);
  } finally {
    chmodSync(secret, 0o644);
  }
});

test("automatic update does not install when the current files cannot be saved locally", async () => {
  writePackage("2.0.0");
  writeEntry();
  writeFileSync(join(configDir, "npm-backup"), "not-a-directory");
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "3.0.0",
    currentVersion: "2.0.0",
    mode: "automatic",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "3.0.0" }], probes: ["3.0.0"] }),
  });
  expect(outcome).toMatchObject({ status: "skipped", reason: "no-local-backup", version: "2.0.0" });
  expect(installCalls(calls)).toHaveLength(0);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("2.0.0");
});

test("windows keeps a sharing violation failed and does not roll back or pin", async () => {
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
  expect(outcome).toMatchObject({ status: "failed", reason: "entry-locked" });
  expect(readPinnedVersion()).toBeNull();
  expect(outcome.localRestore).toContain("restore.mjs");
  expect(installCalls(calls)).toHaveLength(1);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("2.0.0");
});

test.each(["ENOENT"])(
  "windows %s is a missing entry and is restored without a pin",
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
    expect(installCalls(calls)).toHaveLength(1);
    expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("1.0.0");
  },
);

test("windows ETIMEDOUT leaves the new package in place and does not pin it", async () => {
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
      installs: [{ status: 0, version: "2.0.0" }],
      probes: [{ status: null, stdout: "", errorCode: "ETIMEDOUT" }],
    }),
  });
  expect(outcome).toMatchObject({ status: "failed", reason: "unverified" });
  expect(readPinnedVersion()).toBeNull();
  expect(installCalls(calls)).toHaveLength(1);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("2.0.0");
  expect(outcome.localRestore).toContain("restore.mjs");
});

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
  expect(lockFile).toBe(installLockPath(rootDir, "bailian-cli"));
  expect(lockFile.startsWith(rootDir)).toBe(true);
  expect(lockFile.includes(join(configDir, "other-tmp"))).toBe(false);
  expect(installLockPath(rootDir, "knowledge-studio-cli")).not.toBe(lockFile);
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

test("a version-only backup is replaced with the installed files before npm runs", async () => {
  writePackage("1.0.0");
  writeEntry();
  const backupDir = savedBackup("1.0.0");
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
  expect(readFileSync(join(backupDir, "package", "package.json"), "utf8")).toContain("1.0.0");
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("2.0.0");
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

test("a package whose name changed is not restored", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const script = scripted({
    calls,
    installs: [{ status: 1, version: "1.9.0" }],
    probes: ["1.9.0"],
  });
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => openLock,
    run: (request) => {
      const result = script(request);
      if (request.args[0] === "install") {
        writeFileSync(
          join(packageDir, "package.json"),
          JSON.stringify({ name: "other-pkg", version: "1.9.0" }),
        );
      }
      return result;
    },
  });
  expect(outcome).toMatchObject({ status: "failed", reason: "identity-changed" });
  expect(installCalls(calls)).toHaveLength(1);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("other-pkg");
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

test("an entry that prints the target version and exits non-zero is restored", async () => {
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
      installs: [{ status: 0, version: "2.0.0" }],
      probes: [
        { status: 42, stdout: "bl 2.0.0\n" },
        { status: 0, stdout: "bl 1.0.0\n" },
      ],
    }),
  });
  expect(outcome.status).toBe("rolled-back");
  expect(outcome.version).toBe("1.0.0");
  expect(installCalls(calls)).toHaveLength(1);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("1.0.0");
});

test("a fresh npm root creates the lock parent and installs", async () => {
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
    run: scripted({ calls, installs: [{ status: 0, version: "2.0.0" }], probes: ["2.0.0"] }),
  });
  expect(outcome).toMatchObject({ status: "updated", version: "2.0.0" });
  expect(installCalls(calls)).toHaveLength(1);
  expect(installLockPath(rootDir, "bailian-cli").includes(".bailian-update-lock")).toBe(true);
});

test("a failed install restores every bin declared by the package", async () => {
  writePackage("1.0.0", { bl: "entry.js", bailian: "entry.js" });
  writeEntry();
  linkBin("bailian");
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
      installs: [{ status: 1, version: null, drop: true, dropNames: ["bailian"] }],
      probes: ["1.0.0", "1.0.0"],
    }),
  });
  expect(outcome).toMatchObject({ status: "rolled-back", version: "1.0.0" });
  expect(lstatSync(join(prefixDir, "bin", "bl")).isSymbolicLink()).toBe(true);
  expect(lstatSync(join(prefixDir, "bin", "bailian")).isSymbolicLink()).toBe(true);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("1.0.0");
});

test("a declared alias that exits non-zero rolls the install back", async () => {
  writePackage("1.0.0", { bl: "entry.js", bailian: "entry.js" });
  writeEntry();
  linkBin("bailian");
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
      installs: [{ status: 0, version: "2.0.0" }],
      probes: [
        { status: 0, stdout: "bl 2.0.0\n" },
        { status: 42, stdout: "bailian 2.0.0\n" },
        { status: 0, stdout: "bl 1.0.0\n" },
        { status: 0, stdout: "bailian 1.0.0\n" },
      ],
    }),
  });
  expect(outcome).toMatchObject({ status: "rolled-back", version: "1.0.0" });
  expect(lstatSync(join(prefixDir, "bin", "bailian")).isSymbolicLink()).toBe(true);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("1.0.0");
});

test("a regular-file entry does not roll back when package.json is already the target", async () => {
  writePackage("1.0.0");
  writeFileSync(join(prefixDir, "bin", "bl"), "old-entry");
  const calls: SpawnRequest[] = [];
  const script = scripted({
    calls,
    installs: [{ status: 0, version: "2.0.0" }],
    probes: [{ status: 42, stdout: "" }],
  });
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    platform: "linux",
    acquireLock: async () => openLock,
    run: (request) => {
      const result = script(request);
      if (request.args[0] === "install") {
        const bin = join(prefixDir, "bin", "bl");
        rmSync(bin, { force: true });
        writeFileSync(bin, "new-entry");
      }
      return result;
    },
  });
  expect(outcome.status).toBe("updated");
  expect(installCalls(calls)).toHaveLength(1);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("2.0.0");
  expect(readFileSync(join(prefixDir, "bin", "bl"), "utf8")).toBe("new-entry");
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
  expect(installCalls(calls)).toHaveLength(1);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("1.0.0");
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
  expect(installCalls(calls).map((request) => request.args[2])).toEqual(["bailian-cli@2.0.0"]);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("1.0.0");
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

test("a downgrade does not replace a different version that arrived before the lock", async () => {
  writePackage("2.23.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const automatic = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.21.1",
    currentVersion: "2.22.0",
    mode: "automatic",
    allowDowngrade: true,
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "2.21.1" }], probes: ["2.21.1"] }),
  });
  expect(automatic).toMatchObject({ status: "skipped", reason: "ahead", version: "2.23.0" });
  expect(installCalls(calls)).toHaveLength(0);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("2.23.0");

  const explicit = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.21.1",
    currentVersion: "2.22.0",
    mode: "explicit",
    pin: null,
    allowDowngrade: true,
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "2.21.1" }], probes: ["2.21.1"] }),
  });
  expect(explicit).toMatchObject({ status: "skipped", reason: "ahead", version: "2.23.0" });
  expect(installCalls(calls)).toHaveLength(0);
});

test("an explicit --to still replaces a newer install", async () => {
  writePackage("2.23.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.21.1",
    currentVersion: "2.22.0",
    mode: "explicit",
    pin: "2.21.1",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "2.21.1" }], probes: ["2.21.1"] }),
  });
  expect(outcome).toMatchObject({ status: "updated", version: "2.21.1" });
  expect(installCalls(calls)).toHaveLength(1);
});

test("automatic update installs an older version when that release was unpublished", async () => {
  writePackage("2.22.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.21.1",
    currentVersion: "2.22.0",
    mode: "automatic",
    allowDowngrade: true,
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [{ status: 0, version: "2.21.1" }], probes: ["2.21.1"] }),
  });
  expect(outcome).toMatchObject({ status: "updated", version: "2.21.1" });
  expect(installCalls(calls).map((request) => request.args[2])).toEqual(["bailian-cli@2.21.1"]);
});

test("windows launches a PowerShell shim with powershell.exe and keeps a running update", async () => {
  writePackage("1.0.0");
  writeEntry();
  const ps1 = join(prefixDir, "bl.ps1");
  writeFileSync(ps1, "shim");
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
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
        return { status: 0, stdout: "/usr/bin/npm\n", stderr: "" };
      }
      if (request.args[0] === "root") return { status: 0, stdout: `${rootDir}\n`, stderr: "" };
      if (request.args[0] === "prefix") return { status: 0, stdout: `${prefixDir}\n`, stderr: "" };
      if (request.args[0] === "install") {
        writePackage("2.0.0");
        writeEntry();
        writeFileSync(ps1, "shim");
        return { status: 0, stdout: "", stderr: "" };
      }
      if (request.command === "powershell.exe") {
        return { status: 0, stdout: "bl 2.0.0\n", stderr: "" };
      }
      if (request.command === ps1) {
        return { status: null, stdout: "", stderr: "spawn ENOENT", errorCode: "ENOENT" };
      }
      return { status: 0, stdout: "bl 2.0.0\n", stderr: "" };
    },
  });
  expect(outcome).toMatchObject({ status: "updated", version: "2.0.0" });
  expect(calls.some((request) => request.command === ps1)).toBe(false);
  const powershell = calls.find((request) => request.command === "powershell.exe");
  expect(powershell?.args).toEqual([
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    ps1,
    "--version",
  ]);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("2.0.0");
});

test("windows still rolls back when the PowerShell shim exits after a correct launch", async () => {
  writePackage("1.0.0");
  writeEntry();
  const ps1 = join(prefixDir, "bl.ps1");
  writeFileSync(ps1, "shim");
  const calls: SpawnRequest[] = [];
  let powershellCalls = 0;
  const outcome = await performNpmPackageUpdate({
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
        return { status: 0, stdout: "/usr/bin/npm\n", stderr: "" };
      }
      if (request.args[0] === "root") return { status: 0, stdout: `${rootDir}\n`, stderr: "" };
      if (request.args[0] === "prefix") return { status: 0, stdout: `${prefixDir}\n`, stderr: "" };
      if (request.args[0] === "install") {
        writePackage("2.0.0");
        writeEntry();
        writeFileSync(ps1, "shim");
        return { status: 0, stdout: "", stderr: "" };
      }
      if (request.command === "powershell.exe") {
        powershellCalls += 1;
        if (powershellCalls === 1) return { status: 42, stdout: "", stderr: "exit" };
        return { status: 0, stdout: "bl 1.0.0\n", stderr: "" };
      }
      if (powershellCalls === 0) return { status: 0, stdout: "bl 2.0.0\n", stderr: "" };
      return { status: 0, stdout: "bl 1.0.0\n", stderr: "" };
    },
  });
  expect(outcome).toMatchObject({ status: "rolled-back", version: "1.0.0" });
  expect(calls.some((request) => request.command === ps1)).toBe(false);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("1.0.0");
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

test("a stalled unix entry stays at the new version and is not written back", async () => {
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
  expect(outcome).toMatchObject({ status: "failed", reason: "unverified" });
  expect(installCalls(calls).map((request) => request.args[2])).toEqual(["bailian-cli@2.0.0"]);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("2.0.0");
  expect(outcome.localRestore).toContain("restore.mjs");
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

test("windows npm lookup keeps where.exe order and uses an earlier npm.exe", async () => {
  writePackage("1.0.0");
  writeEntry();
  const calls: SpawnRequest[] = [];
  const npmExe = "C:\\Users\\me\\AppData\\Local\\Volta\\bin\\npm.exe";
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
        return { status: 0, stdout: `${npmExe}\r\n${npmCmd}\r\n`, stderr: "" };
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
  expect(calls.some((request) => request.command === npmExe)).toBe(true);
  expect(calls.some((request) => request.command === npmCmd)).toBe(false);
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

test("automatic update restores the previous version when the new entry exits", async () => {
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
      probes: [
        { status: 42, stdout: "" },
        { status: 0, stdout: "bl 1.0.0\n" },
      ],
    }),
  });
  expect(outcome).toMatchObject({ status: "rolled-back", version: "1.0.0" });
  expect(installCalls(calls).map((request) => request.args[2])).toEqual(["bailian-cli@2.0.0"]);
  expect(installCalls(calls).map((request) => request.timeoutMs)).toEqual([600_000]);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("1.0.0");
  expect(readFileSync(join(prefixDir, "bin", "bl"), "utf8")).toBe("entry");
});

test("automatic update restores the previous version when a partial install drops the entry", async () => {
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
        { status: 1, version: null, drop: true },
        { status: 0, version: "1.0.0" },
      ],
      probes: ["1.0.0"],
    }),
  });
  expect(outcome).toMatchObject({ status: "rolled-back", version: "1.0.0" });
  expect(installCalls(calls).map((request) => request.args[2])).toEqual(["bailian-cli@2.0.0"]);
  expect(installCalls(calls).every((request) => request.timeoutMs === 600_000)).toBe(true);
  expect(readFileSync(join(packageDir, "package.json"), "utf8")).toContain("1.0.0");
});

test("explicit update reports a pin clear failure instead of up to date", async () => {
  writePackage("1.14.3");
  writeEntry();
  writePinnedVersion("9.9.9");
  mkdirSync(join(configDir, "update-state", "bailian-cli.lock"));
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "1.14.3",
    currentVersion: "1.14.3",
    mode: "explicit",
    pin: null,
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls: [], installs: [], probes: [] }),
  });
  expect(outcome).toMatchObject({
    status: "failed",
    reason: "pin-clear-failed",
    version: "1.14.3",
  });
  expect(readPinnedVersion("bailian-cli")).toBe("9.9.9");
});

test("an unreadable pin record fails before a current package is treated as up to date", async () => {
  writePackage("1.14.3");
  writeEntry();
  mkdirSync(join(configDir, "update-state", "bailian-cli.json"), { recursive: true });
  const calls: SpawnRequest[] = [];
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "1.14.3",
    currentVersion: "1.14.3",
    mode: "explicit",
    pin: "1.14.3",
    platform: "linux",
    acquireLock: async () => openLock,
    run: scripted({ calls, installs: [], probes: [] }),
  });
  expect(outcome).toMatchObject({ status: "failed", reason: "pin-unreadable" });
  expect(installCalls(calls)).toHaveLength(0);
  expect(readPinnedVersion("bailian-cli")).toBeNull();
});

test("explicit --to does not report a completed update when the pin cannot be saved", async () => {
  writePackage("1.0.0");
  writeEntry();
  const outcome = await performNpmPackageUpdate({
    npmPackage: "bailian-cli",
    binName: "bl",
    targetVersion: "2.0.0",
    currentVersion: "1.0.0",
    mode: "explicit",
    pin: "2.0.0",
    platform: "linux",
    acquireLock: async () => openLock,
    onBeforeInstall: () => {
      mkdirSync(join(configDir, "update-state", "bailian-cli.json"), { recursive: true });
    },
    run: scripted({
      calls: [],
      installs: [{ status: 0, version: "2.0.0" }],
      probes: ["2.0.0"],
    }),
  });
  expect(outcome).toMatchObject({ status: "failed", reason: "pin-failed", version: "2.0.0" });
  expect(readPinnedVersion("bailian-cli")).toBeNull();
});

test("the install lock admits one holder and reports the next automatic attempt as busy", async () => {
  const lockFile = join(configDir, "install.lock");
  const first = await acquireInstallLock({ lockFile, mode: "automatic" });
  expect(first).not.toBe("unavailable");
  expect(first).not.toBe("busy");
  const published = readdirSync(lockFile);
  expect(published).toHaveLength(1);
  expect(published[0]).toMatch(/^owner-\d+-/);
  try {
    expect(await acquireInstallLock({ lockFile, mode: "automatic" })).toBe("busy");
    expect(readdirSync(lockFile)).toEqual(published);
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

test("a dead install lock can be replaced, and an empty legacy lock file cannot be held twice", async () => {
  const exited = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
  const deadPid = exited.pid;
  if (typeof deadPid !== "number" || deadPid <= 0) {
    throw new Error("could not record a dead process id");
  }
  const deadLock = join(configDir, "dead.lock");
  mkdirSync(deadLock);
  writeFileSync(join(deadLock, `owner-${deadPid}-00000000-0000-0000-0000-000000000000`), "");
  const reclaimed = await acquireInstallLock({ lockFile: deadLock, mode: "automatic" });
  expect(typeof reclaimed).not.toBe("string");
  if (typeof reclaimed !== "string") reclaimed.release();

  const emptyLock = join(configDir, "empty.lock");
  writeFileSync(emptyLock, "");
  const first = await acquireInstallLock({ lockFile: emptyLock, mode: "automatic" });
  expect(typeof first).not.toBe("string");
  try {
    expect(await acquireInstallLock({ lockFile: emptyLock, mode: "automatic" })).toBe("busy");
    expect(readdirSync(emptyLock).some((name) => name.startsWith("owner-"))).toBe(true);
  } finally {
    if (typeof first !== "string") first.release();
  }
});

test("two processes cannot both hold an install lock that starts as an empty file", async () => {
  // The empty-file race only shows up across processes. One thread never observes
  // the lock between create and the owner write.
  const lockFile = join(configDir, "race.lock");
  writeFileSync(lockFile, "");
  const moduleUrl = new URL("../src/utils/npm-package-update.ts", import.meta.url).href;
  const script = `
    import { acquireInstallLock } from ${JSON.stringify(moduleUrl)};
    process.stdout.write("ready\\n");
    await new Promise((resolve) => process.stdin.once("data", resolve));
    const outcome = await acquireInstallLock({
      lockFile: process.env.LOCK_FILE,
      mode: "automatic",
    });
    if (outcome === "busy" || outcome === "unavailable") {
      process.stdout.write(outcome + "\\n");
      process.exit(0);
    }
    process.stdout.write("acquired\\n");
    await new Promise((resolve) => process.stdin.once("data", resolve));
    outcome.release();
    process.stdout.write("released\\n");
  `;
  const tsxLoader = import.meta.resolve("tsx");
  const children = [0, 1].map(() => {
    const child = listenToChild(
      spawn(process.execPath, ["--import", tsxLoader, "--input-type=module", "-e", script], {
        env: { ...process.env, LOCK_FILE: lockFile },
        stdio: ["pipe", "pipe", "pipe"],
      }),
    );
    let output = "";
    let errorOutput = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      errorOutput += chunk.toString();
    });
    child.stdin.on("error", () => {
      /* The busy child exits before the parent releases the holder. */
    });
    const ready = new Promise<void>((resolve, reject) => {
      const watchReady = () => {
        if (output.startsWith("ready\n")) resolve();
      };
      child.stdout.on("data", watchReady);
      child.on("error", reject);
      child.on("close", (code) => {
        if (!output.startsWith("ready\n")) {
          reject(new Error(`child exited ${code}: ${errorOutput || output}`));
        }
      });
    });
    const verdict = new Promise<string>((resolve, reject) => {
      const watchVerdict = () => {
        const line = output
          .split(/\r?\n/)
          .find((entry) => entry === "acquired" || entry === "busy" || entry === "unavailable");
        if (line) resolve(line);
      };
      child.stdout.on("data", watchVerdict);
      child.on("close", (code) => {
        watchVerdict();
        if (
          !output.includes("acquired") &&
          !output.includes("busy") &&
          !output.includes("unavailable")
        ) {
          reject(new Error(`child exited ${code}: ${errorOutput || output}`));
        }
      });
    });
    const finished = new Promise<{ code: number | null; output: string; errorOutput: string }>(
      (resolve) => {
        child.on("close", (code) => resolve({ code, output, errorOutput }));
      },
    );
    return { child, ready, verdict, finished };
  });
  try {
    await Promise.all(children.map((entry) => entry.ready));
    for (const entry of children) entry.child.stdin.write("\n");
    const verdicts = await Promise.all(children.map((entry) => entry.verdict));
    expect(verdicts.filter((line) => line === "acquired")).toHaveLength(1);
    expect(verdicts.filter((line) => line === "busy")).toHaveLength(1);
    for (const entry of children) {
      if (entry.child.exitCode === null) entry.child.stdin.end("\n");
    }
    const finished = await Promise.all(children.map((entry) => entry.finished));
    expect(finished.map((result) => result.code)).toEqual([0, 0]);
  } finally {
    for (const entry of children) {
      if (entry.child.exitCode === null && !entry.child.killed) entry.child.kill();
    }
  }
});

interface LockProbeChild {
  stdout: { on(event: "data", listener: (chunk: Buffer) => void): void };
  stderr: { on(event: "data", listener: (chunk: Buffer) => void): void };
  stdin: {
    on(event: "error", listener: () => void): void;
    write(chunk: string): void;
    end(chunk: string): void;
  };
  on(event: "error", listener: (error: Error) => void): void;
  on(event: "close", listener: (code: number | null) => void): void;
  exitCode: number | null;
  killed: boolean;
  kill(): boolean;
}

/** This checker does not inherit EventEmitter methods onto Node's ChildProcess type. */
function listenToChild(child: ChildProcess): LockProbeChild {
  return child as unknown as LockProbeChild;
}
