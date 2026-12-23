import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

const runtimeMocks = vi.hoisted(() => ({
  performBinaryUpdate: vi.fn(),
  performNpmPackageUpdate: vi.fn(
    async (_request?: {
      onBeforeInstall?: () => void;
    }): Promise<{
      status: string;
      version?: string;
      reason?: string;
      diagnostics?: string;
      diskVersion?: string;
      localRestore?: string;
      recoveryPaths?: string[];
      currentEntryUnchanged?: boolean;
    }> => ({
      status: "updated",
      version: "1.15.0",
    }),
  ),
  resolveStableInstallTarget: vi.fn(
    async (): Promise<
      | { status: "stable"; version: string; unpublished?: boolean }
      | { status: "unknown" }
      | { status: "unavailable" }
      | { status: "none" }
    > => ({ status: "stable", version: "9.9.9" }),
  ),
}));

const childProcessMocks = vi.hoisted(() => ({
  execSync: vi.fn(),
  spawnSync: vi.fn(),
}));

vi.mock("bailian-cli-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("bailian-cli-runtime")>();
  return {
    ...actual,
    performBinaryUpdate: runtimeMocks.performBinaryUpdate,
    performNpmPackageUpdate: runtimeMocks.performNpmPackageUpdate,
    resolveStableInstallTarget: runtimeMocks.resolveStableInstallTarget,
  };
});

vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("child_process")>();
  return {
    ...actual,
    execSync: childProcessMocks.execSync,
    spawnSync: childProcessMocks.spawnSync,
  };
});

import { buildSettings, DEFAULT_NPM_REGISTRY, httpTransport } from "bailian-cli-core";
import {
  checkForUpdate,
  getPendingUpdatePlan,
  readPinnedVersion,
  writePinnedVersion,
} from "bailian-cli-runtime";
import { enterIsolatedHome, type IsolatedHomeHandle } from "e2e/isolation";
import { withCommandOutput } from "./output/command-context.ts";

import updateCommand from "../src/commands/update.ts";

function requestUrl(input: string | URL | Request | undefined): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : (input?.url ?? "");
}

let configDir: string;
let isolation: IsolatedHomeHandle;
let previousConfigDir: string | undefined;
let previousInstallMethod: string | undefined;

beforeEach(() => {
  isolation = enterIsolatedHome();
  configDir = mkdtempSync(join(tmpdir(), "bl-update-binary-"));
  previousConfigDir = process.env.BAILIAN_CONFIG_DIR;
  previousInstallMethod = process.env.BAILIAN_INSTALL_METHOD;
  process.env.BAILIAN_CONFIG_DIR = configDir;
  process.env.BAILIAN_INSTALL_METHOD = "binary";
  runtimeMocks.performBinaryUpdate.mockResolvedValue("1.15.0");
  runtimeMocks.performNpmPackageUpdate.mockResolvedValue({ status: "updated", version: "1.15.0" });
  runtimeMocks.resolveStableInstallTarget.mockResolvedValue({
    status: "stable",
    version: "9.9.9",
  });
  childProcessMocks.spawnSync.mockReturnValue({
    stdout: Buffer.from('{"skills":[]}'),
    stderr: Buffer.alloc(0),
    status: 0,
    signal: null,
  });
});

afterEach(() => {
  if (previousConfigDir === undefined) delete process.env.BAILIAN_CONFIG_DIR;
  else process.env.BAILIAN_CONFIG_DIR = previousConfigDir;
  if (previousInstallMethod === undefined) delete process.env.BAILIAN_INSTALL_METHOD;
  else process.env.BAILIAN_INSTALL_METHOD = previousInstallMethod;
  rmSync(configDir, { recursive: true, force: true });
  isolation.restore();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function savedPackageState(): {
  latestVersion?: string;
  pinnedVersion?: string;
  autoInstallBlockedTarget?: string;
} {
  const file = join(configDir, "update-state", "bailian-cli.json");
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, "utf8")) as {
    latestVersion?: string;
    pinnedVersion?: string;
    autoInstallBlockedTarget?: string;
  };
}

const identity = {
  binName: "bl",
  clientName: "bailian-cli",
  npmPackage: "bailian-cli",
  version: "1.14.3",
};

test.each([undefined, "aliyun bl"])(
  "manual skill recovery uses its real entrypoint or host override %j",
  async (commandPrefix) => {
    childProcessMocks.spawnSync.mockReturnValueOnce({
      status: 1,
      signal: null,
      stdout: Buffer.alloc(0),
      stderr: Buffer.from('{"error":{"message":"fixture failure"}}\n'),
    });
    const context = withCommandOutput({
      identity: {
        ...identity,
        binName: "kscli",
        ...(commandPrefix ? { commandInvocation: { bin: "aliyun", path: ["bl"] } } : {}),
      },
      flags: { to: "1.15.0" },
      settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
    });
    vi.spyOn(context.output, "result").mockImplementation(() => {});
    const warnings = vi.spyOn(context.output, "warning").mockImplementation(() => {});
    await updateCommand.run(context as never);
    const skipped = warnings.mock.calls
      .map(([warning]) => warning)
      .find(
        (warning) =>
          typeof warning === "object" &&
          "code" in warning &&
          warning.code === "SKILL_UPDATE_SKIPPED",
      );
    const recovery = `${commandPrefix ?? "bl"} skill update --source oss`;
    expect(skipped).toMatchObject({
      message: {
        "en-US": expect.stringContaining(`Run manually: ${recovery}`),
        "zh-CN": expect.stringContaining(`请手动运行：${recovery}`),
      },
    });
    expectOssSkillUpdateOnly();
  },
);

test.each([
  [{ status: "updated" as const, version: "1.15.0" }, "1.15.0"],
  [{ status: "updated" as const }, undefined],
])("npm update reports the verified version %j", async (outcome, expected) => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.performNpmPackageUpdate.mockResolvedValueOnce(outcome);
  const context = withCommandOutput({
    identity: { ...identity, commandInvocation: { bin: "aliyun", path: ["bl"] } },
    flags: { to: "1.15.0" },
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const result = vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(runtimeMocks.performNpmPackageUpdate).toHaveBeenCalledWith(
    expect.objectContaining({
      targetVersion: "1.15.0",
      mode: "explicit",
      pin: "1.15.0",
    }),
  );
  expect(childProcessMocks.execSync).not.toHaveBeenCalled();
  expect(result.mock.calls[0]?.[0]).toHaveProperty("status", "updated");
  const payload = result.mock.calls[0]?.[0] as { version?: string } | undefined;
  expect(payload?.version).toBe(expected);
  if (expected) expect(savedPackageState().latestVersion).toBe(expected);
  else expect(existsSync(join(configDir, "update-state.json"))).toBe(false);
});

test("explicit npm update says how to restore the saved files before npm runs", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.performNpmPackageUpdate.mockImplementationOnce(async (request) => {
    request?.onBeforeInstall?.();
    return { status: "updated", version: "1.15.0" };
  });
  const context = withCommandOutput({
    identity,
    flags: { to: "1.15.0" },
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const info = vi.spyOn(context.output, "info").mockImplementation(() => {});
  await updateCommand.run(context as never);
  const text = JSON.stringify(info.mock.calls);
  expect(text).toContain("restore.mjs");
  expect(text).toContain("如果更新后命令无法启动");
  expect(text).toContain("If the command does not start after this");
});

function expectOssSkillUpdateOnly(): void {
  expect(childProcessMocks.spawnSync).toHaveBeenCalledExactlyOnceWith(
    "bl skill update --source oss --output json",
    { shell: true, stdio: ["inherit", "pipe", "pipe"] },
  );
}

test("binary bl update refreshes installed skills and does not run skill init", async () => {
  await updateCommand.run(
    withCommandOutput({
      identity,
      flags: { to: "1.15.0" },
      settings: buildSettings({ flags: {}, file: {}, env: {} }),
    }) as never,
  );

  expect(runtimeMocks.performBinaryUpdate).toHaveBeenCalledWith("1.15.0");
  expectOssSkillUpdateOnly();
});

test("binary bl update CDN miss falls back to official npm, not the install mirror", async () => {
  const previousRegistry = process.env.npm_config_registry;
  process.env.npm_config_registry = "https://mirror.example/";
  runtimeMocks.performBinaryUpdate.mockResolvedValueOnce("2.12.0");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      throw new Error(`binary explicit update must not use the install mirror: ${target}`);
    }
    if (target.startsWith(`${DEFAULT_NPM_REGISTRY}/`) && target.endsWith("/latest")) {
      return new Response(JSON.stringify({ version: "2.12.0" }), { status: 200 });
    }
    // CDN channel miss
    return new Response("missing", { status: 404 });
  });
  try {
    await updateCommand.run(
      withCommandOutput({
        identity: { ...identity, version: "2.11.0" },
        flags: {},
        settings: buildSettings({ flags: {}, file: {}, env: {} }),
      }) as never,
    );
    expect(runtimeMocks.performBinaryUpdate).toHaveBeenCalledWith("2.12.0");
    expect(
      network.mock.calls.every(
        (call) => !requestUrl(call[0]).startsWith("https://mirror.example/"),
      ),
    ).toBe(true);
    expect(
      network.mock.calls.some((call) => requestUrl(call[0]).startsWith(`${DEFAULT_NPM_REGISTRY}/`)),
    ).toBe(true);
  } finally {
    network.mockRestore();
    if (previousRegistry === undefined) delete process.env.npm_config_registry;
    else process.env.npm_config_registry = previousRegistry;
  }
});

test("npm bl update refreshes installed skills and does not run skill init", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";

  await updateCommand.run(
    withCommandOutput({
      identity,
      flags: { to: "1.15.0" },
      settings: buildSettings({ flags: {}, file: {}, env: {} }),
    }) as never,
  );

  expect(runtimeMocks.performNpmPackageUpdate).toHaveBeenCalledWith(
    expect.objectContaining({
      npmPackage: "bailian-cli",
      binName: "bl",
      targetVersion: "1.15.0",
      mode: "explicit",
      pin: "1.15.0",
    }),
  );
  expect(
    childProcessMocks.spawnSync.mock.calls.some((call) => String(call[0]).includes("npm install")),
  ).toBe(false);
  expectOssSkillUpdateOnly();
});

test("npm scheduled exits non-zero and does not sync skills", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "scheduled",
    version: "1.0.0",
  });
  const context = withCommandOutput({
    identity,
    flags: { to: "1.15.0" },
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  await expect(updateCommand.run(context as never)).rejects.toMatchObject({
    message: expect.stringMatching(/could not confirm|没能核对/),
  });
  expect(childProcessMocks.spawnSync).not.toHaveBeenCalled();
  expect(savedPackageState().latestVersion).toBeUndefined();
  expect(savedPackageState().autoInstallBlockedTarget).toBeUndefined();
});

test("npm rolled-back exits zero, reports restored, and does not sync skills", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "rolled-back",
    version: "1.0.0",
  });
  const context = withCommandOutput({
    identity,
    flags: { to: "1.15.0" },
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const result = vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(result.mock.calls[0]?.[0]).toMatchObject({ status: "restored", version: "1.0.0" });
  expect(childProcessMocks.spawnSync).not.toHaveBeenCalled();
  expect(savedPackageState().autoInstallBlockedTarget).toBe("1.15.0");
  expect(savedPackageState().latestVersion).not.toBe("1.0.0");
});

test("a rolled-back update does not claim this command's install was replaced", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "rolled-back",
    version: "1.0.0",
    currentEntryUnchanged: true,
  });
  const context = withCommandOutput({
    identity,
    flags: { to: "1.15.0" },
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const info = vi.spyOn(context.output, "info").mockImplementation(() => {});
  const result = vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(result.mock.calls[0]?.[0]).toMatchObject({ status: "restored", version: "1.0.0" });
  const text = JSON.stringify(info.mock.calls);
  expect(text).not.toContain("global package was updated");
  expect(text).not.toContain("全局包已更新");
  expect(savedPackageState().autoInstallBlockedTarget).toBe("1.15.0");
  expect(savedPackageState().latestVersion).not.toBe("1.0.0");
});

test("a restore that put the files back but did not start names that version", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "failed",
    reason: "restore-unverified",
    version: "1.0.0",
    diskVersion: "1.0.0",
    localRestore: "node /tmp/restore.mjs",
  });
  const context = withCommandOutput({
    identity,
    flags: { to: "1.15.0" },
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  await expect(updateCommand.run(context as never)).rejects.toMatchObject({
    message: expect.stringMatching(/put 1\.0\.0 back|已把文件换回 1\.0\.0/),
    hint: expect.stringMatching(/node \/tmp\/restore\.mjs/),
  });
});

test("npm failure stays non-zero and does not sync skills", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "failed",
    reason: "npm-failed",
    diagnostics: "npm ERR! code EACCES\nnpm ERR! path /usr/local/lib",
  });
  const context = withCommandOutput({
    identity,
    flags: { to: "1.15.0" },
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  await expect(updateCommand.run(context as never)).rejects.toMatchObject({
    message: expect.stringMatching(/Update failed|更新失败/),
    hint: expect.stringMatching(/EACCES/),
  });
  expect(childProcessMocks.spawnSync).not.toHaveBeenCalled();
  expect(savedPackageState().autoInstallBlockedTarget).toBe("1.15.0");
});

test("a rolled-back explicit update does not silently install that target again", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.resolveStableInstallTarget.mockResolvedValueOnce({
    status: "stable",
    version: "2.0.0",
  });
  runtimeMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "rolled-back",
    version: "1.0.0",
  });
  const context = withCommandOutput({
    identity: { ...identity, version: "1.0.0" },
    flags: {},
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const result = vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(result.mock.calls[0]?.[0]).toMatchObject({ status: "restored", version: "1.0.0" });
  const network = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("offline"));
  try {
    await checkForUpdate("1.0.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "notify", version: "2.0.0" });
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});

test("a busy explicit update fails without a silent block", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "locked",
    reason: "busy",
  });
  const context = withCommandOutput({
    identity,
    flags: { to: "1.15.0" },
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const result = vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(result.mock.calls[0]?.[0]).toMatchObject({ status: "unchanged", reason: "locked" });
  expect(existsSync(join(configDir, "update-state.json"))).toBe(false);
  expect(savedPackageState().autoInstallBlockedTarget).toBeUndefined();
});

test("an explicit update still installs a target that silent updates are skipping", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  mkdirSync(join(configDir, "update-state"), { recursive: true });
  writeFileSync(
    join(configDir, "update-state", "bailian-cli.json"),
    JSON.stringify({
      lastChecked: Date.now(),
      latestVersion: "1.15.0",
      autoInstallBlockedUntil: Date.now() + 60_000,
      autoInstallBlockedTarget: "1.15.0",
    }),
  );
  const context = withCommandOutput({
    identity,
    flags: { to: "1.15.0" },
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(runtimeMocks.performNpmPackageUpdate).toHaveBeenCalledWith(
    expect.objectContaining({ targetVersion: "1.15.0", mode: "explicit" }),
  );
});

test("a failed binary update suppresses the same silent target", async () => {
  runtimeMocks.performBinaryUpdate.mockRejectedValueOnce(new Error("fixture"));
  const context = withCommandOutput({
    identity: { ...identity, version: "1.0.0" },
    flags: { to: "2.0.0" },
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  await expect(updateCommand.run(context as never)).rejects.toMatchObject({
    message: expect.stringMatching(/Automatic binary update failed|自动二进制更新失败/),
  });
  expect(savedPackageState().autoInstallBlockedTarget).toBe("2.0.0");
});

test("an unreadable latest release installs nothing", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.resolveStableInstallTarget.mockResolvedValueOnce({ status: "unknown" });
  const context = withCommandOutput({
    identity,
    flags: {},
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const result = vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(result.mock.calls[0]?.[0]).toMatchObject({ status: "unchanged", reason: "unknown" });
  expect(runtimeMocks.performNpmPackageUpdate).not.toHaveBeenCalled();
});

test("a confirmed absence of stable releases does not install a pre-release", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.resolveStableInstallTarget.mockResolvedValueOnce({ status: "none" });
  const context = withCommandOutput({
    identity,
    flags: {},
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const result = vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(result.mock.calls[0]?.[0]).toMatchObject({ status: "unchanged", reason: "none" });
  expect(runtimeMocks.performNpmPackageUpdate).not.toHaveBeenCalled();
});

test("a pre-release latest with an unreadable stable list is not installed", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.resolveStableInstallTarget.mockResolvedValueOnce({ status: "unavailable" });
  const context = withCommandOutput({
    identity,
    flags: {},
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const result = vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(result.mock.calls[0]?.[0]).toMatchObject({ status: "unchanged", reason: "unavailable" });
  expect(runtimeMocks.performNpmPackageUpdate).not.toHaveBeenCalled();
});

test("an explicit update without --to installs the stable release and asks to clear a pin", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  writePinnedVersion("2.0.0", "bailian-cli");
  runtimeMocks.resolveStableInstallTarget.mockResolvedValueOnce({
    status: "stable",
    version: "5.0.0",
  });
  runtimeMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "updated",
    version: "5.0.0",
  });
  const context = withCommandOutput({
    identity: { ...identity, version: "2.0.0" },
    flags: {},
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const result = vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(runtimeMocks.performNpmPackageUpdate).toHaveBeenCalledWith(
    expect.objectContaining({
      targetVersion: "5.0.0",
      currentVersion: "2.0.0",
      mode: "explicit",
      pin: null,
    }),
  );
  expect(result.mock.calls[0]?.[0]).toMatchObject({ status: "updated", version: "5.0.0" });
});

test("an explicit update without --to releases a pin when the local install is newer", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  writePinnedVersion("2.0.0", "bailian-cli");
  runtimeMocks.resolveStableInstallTarget.mockResolvedValueOnce({
    status: "stable",
    version: "1.0.0",
  });
  const context = withCommandOutput({
    identity: { ...identity, version: "3.0.0" },
    flags: {},
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const result = vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(runtimeMocks.performNpmPackageUpdate).not.toHaveBeenCalled();
  expect(result.mock.calls[0]?.[0]).toMatchObject({
    status: "unchanged",
    reason: "ahead",
    current_version: "3.0.0",
    target_version: "1.0.0",
  });
  expect(readPinnedVersion("bailian-cli")).toBeNull();
});

test("an explicit update without --to installs the replacement for an unpublished release", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.resolveStableInstallTarget.mockResolvedValueOnce({
    status: "stable",
    version: "2.21.1",
    unpublished: true,
  });
  runtimeMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "updated",
    version: "2.21.1",
  });
  const context = withCommandOutput({
    identity: { ...identity, version: "2.22.0" },
    flags: {},
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const result = vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(runtimeMocks.performNpmPackageUpdate).toHaveBeenCalledWith(
    expect.objectContaining({
      targetVersion: "2.21.1",
      currentVersion: "2.22.0",
      mode: "explicit",
      pin: null,
      allowDowngrade: true,
    }),
  );
  expect(result.mock.calls[0]?.[0]).toMatchObject({ status: "updated", version: "2.21.1" });
});

test("an explicit update without --to leaves a newer local install unchanged", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.resolveStableInstallTarget.mockResolvedValueOnce({
    status: "stable",
    version: "1.0.0",
  });
  const context = withCommandOutput({
    identity: { ...identity, version: "3.0.0" },
    flags: {},
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const result = vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(runtimeMocks.performNpmPackageUpdate).not.toHaveBeenCalled();
  expect(result.mock.calls[0]?.[0]).toMatchObject({
    status: "unchanged",
    reason: "ahead",
    current_version: "3.0.0",
    target_version: "1.0.0",
  });
});

test("clearing a pin is not reported as up to date when the pin stays", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "failed",
    reason: "pin-clear-failed",
    version: "1.14.3",
  });
  const context = withCommandOutput({
    identity,
    flags: {},
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  await expect(updateCommand.run(context as never)).rejects.toMatchObject({
    message: expect.stringMatching(/pin is still active|固定版本仍在生效/),
    hint: expect.stringMatching(/stay skipped|继续跳过/),
  });
});

test("an explicit --to pin failure is not reported as up to date", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "failed",
    reason: "pin-failed",
    version: "1.14.3",
  });
  const context = withCommandOutput({
    identity,
    flags: { to: "1.14.3" },
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  await expect(updateCommand.run(context as never)).rejects.toMatchObject({
    message: expect.stringMatching(/pin was not saved|固定版本没有写入/),
    hint: expect.stringMatching(/writable|可写/),
  });
});

test("already being on the requested version checks the installed package before reporting up to date", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  runtimeMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "skipped",
    reason: "current",
    version: "1.14.3",
  });
  const context = withCommandOutput({
    identity,
    flags: { to: "1.14.3" },
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const result = vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(runtimeMocks.performNpmPackageUpdate).toHaveBeenCalledWith(
    expect.objectContaining({
      currentVersion: "1.14.3",
      targetVersion: "1.14.3",
      pin: "1.14.3",
      mode: "explicit",
    }),
  );
  expect(childProcessMocks.spawnSync).toHaveBeenCalled();
  expect(result.mock.calls[0]?.[0]).toMatchObject({
    status: "up-to-date",
    target_version: "1.14.3",
    skill_update: { status: "updated" },
  });
});

test("brew only prints its upgrade command", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "brew";
  const context = withCommandOutput({
    identity,
    flags: { to: "1.15.0" },
    settings: buildSettings({ flags: { output: "json" }, file: {}, env: {} }),
  });
  const result = vi.spyOn(context.output, "result").mockImplementation(() => {});
  await updateCommand.run(context as never);
  expect(result.mock.calls[0]?.[0]).toMatchObject({
    status: "manual",
    upgrade_command: "brew upgrade bailian-cli",
  });
  expect(runtimeMocks.performNpmPackageUpdate).not.toHaveBeenCalled();
  expect(runtimeMocks.performBinaryUpdate).not.toHaveBeenCalled();
});

test.each([false, true])(
  "binary JSON update retains nested skill result in quiet=%s",
  async (quiet) => {
    let stdout = "",
      stderr = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
    childProcessMocks.spawnSync.mockReturnValue({
      stdout: Buffer.from(
        JSON.stringify({
          registry: "https://fixture.invalid",
          skills: [
            { name: "bailian-fixture", status: "up-to-date", retained: [false, 0, null, []] },
          ],
        }),
      ),
      stderr: Buffer.alloc(0),
      status: 0,
      signal: null,
    });
    await updateCommand.run(
      withCommandOutput({
        identity,
        flags: { to: "1.15.0" },
        settings: buildSettings({ flags: { output: "json", quiet }, file: {}, env: {} }),
      }) as never,
    );
    expect(JSON.parse(stdout)).toMatchObject({
      status: "updated",
      current_version: "1.14.3",
      version: "1.15.0",
      skill_update: {
        status: "updated",
        result: { skills: [{ name: "bailian-fixture", retained: [false, 0, null, []] }] },
      },
    });
    expect(stderr).toBe("");
    expectOssSkillUpdateOnly();
  },
);
test("failed nested skill update preserves its partial report and JSONL warning in quiet", async () => {
  let stdout = "",
    stderr = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  childProcessMocks.spawnSync.mockReturnValue({
    status: 1,
    signal: null,
    stderr: Buffer.from(
      JSON.stringify({
        error: {
          code: 1,
          message: "original child failure",
          request_id: "child-request",
          raw_response: "RAW_BODY_CANARY",
        },
      }) + "\n",
    ),
    stdout: Buffer.from(
      JSON.stringify({
        skills: [{ name: "bailian-fixture", status: "failed", reason: "fixture failure" }],
      }),
    ),
  });
  await updateCommand.run(
    withCommandOutput({
      identity,
      flags: { to: "1.15.0" },
      settings: buildSettings({ flags: { output: "json", quiet: true }, file: {}, env: {} }),
    }) as never,
  );
  expect(JSON.parse(stdout)).toMatchObject({
    status: "updated",
    skill_update: {
      status: "skipped",
      result: { skills: [{ status: "failed", reason: "fixture failure" }] },
    },
  });
  expect(JSON.parse(stderr)).toMatchObject({
    warning: {
      code: "SKILL_UPDATE_SKIPPED",
      details: {
        exit_code: 1,
        error: { code: 1, message: "original child failure", request_id: "child-request" },
      },
    },
  });
  expect(stderr).not.toContain("RAW_BODY_CANARY");
});
test("nested JSON warnings are re-emitted without raw stderr even in quiet", async () => {
  let stdout = "",
    stderr = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  childProcessMocks.spawnSync.mockReturnValue({
    status: 0,
    signal: null,
    stdout: Buffer.from('{"skills":[]}'),
    stderr: Buffer.from(
      JSON.stringify({
        warning: {
          code: "CHILD_WARNING",
          message: "fixture warning",
          details: { api_key: "child-secret" },
        },
      }) + "\n",
    ),
  });
  await updateCommand.run(
    withCommandOutput({
      identity,
      flags: { to: "1.15.0" },
      settings: buildSettings({ flags: { output: "json", quiet: true }, file: {}, env: {} }),
    }) as never,
  );
  expect(JSON.parse(stdout)).toMatchObject({ status: "updated" });
  expect(JSON.parse(stderr)).toMatchObject({ warning: { code: "CHILD_WARNING" } });
  expect(stderr).not.toContain("child-secret");
});
