import { DEFAULT_NPM_REGISTRY, httpTransport } from "bailian-cli-core";
import { enterIsolatedHome, type IsolatedHomeHandle } from "e2e/isolation";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createOutputReporter } from "../src/output/reporter.ts";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

const binaryUpdateMocks = vi.hoisted(() => ({
  performBinaryUpdate: vi.fn(),
}));

const npmUpdateMocks = vi.hoisted(() => ({
  npmPackageRestoreCommand: (npmPackage: string) => `node restore-${npmPackage}.mjs`,
  performNpmPackageUpdate: vi.fn(
    async (_request?: {
      onBeforeInstall?: () => void;
    }): Promise<{
      status: string;
      version?: string;
      reason?: string;
      diskVersion?: string;
      diagnostics?: string;
      localRestore?: string;
      recoveryPaths?: string[];
    }> => ({
      status: "updated",
      version: "2.0.0",
    }),
  ),
}));

const childProcessMocks = vi.hoisted(() => ({
  execSync: vi.fn(),
}));

vi.mock("../src/utils/binary-update.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/utils/binary-update.ts")>();
  return { ...actual, performBinaryUpdate: binaryUpdateMocks.performBinaryUpdate };
});

vi.mock("../src/utils/npm-package-update.ts", () => npmUpdateMocks);

vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("child_process")>();
  return { ...actual, execSync: childProcessMocks.execSync };
});

import {
  canSilentlyInstall,
  blockAutoInstall,
  checkForUpdate,
  getPendingUpdateNotification,
  getPendingUpdatePlan,
  compareVersion,
  isMajorUpgrade,
  isNewerVersion,
  isPrerelease,
  parseVersion,
  fetchLatestStableVersion,
  fetchLatestVersion,
  performAutoUpdate,
  readPinnedVersion,
  recordInstalledVersion,
  resolveStableInstallTarget,
  writePinnedVersion,
  shouldAutoUpdate,
} from "../src/utils/update-checker.ts";

let configDir: string;
let isolation: IsolatedHomeHandle;
let previousInstallMethod: string | undefined;

beforeEach(() => {
  isolation = enterIsolatedHome();
  configDir = isolation.configDir;
  previousInstallMethod = process.env.BAILIAN_INSTALL_METHOD;
  vi.stubEnv("npm_config_registry", DEFAULT_NPM_REGISTRY);
  vi.stubEnv("NPM_CONFIG_REGISTRY", undefined);
  vi.stubEnv("npm_config_userconfig", join(isolation.home, ".npmrc"));
  vi.stubEnv("npm_config_globalconfig", join(isolation.home, "global.npmrc"));
  process.env.BAILIAN_INSTALL_METHOD = "binary";
  binaryUpdateMocks.performBinaryUpdate.mockResolvedValue("2.0.0");
  npmUpdateMocks.performNpmPackageUpdate.mockResolvedValue({ status: "updated", version: "2.0.0" });
});

afterEach(() => {
  vi.unstubAllEnvs();
  if (previousInstallMethod === undefined) delete process.env.BAILIAN_INSTALL_METHOD;
  else process.env.BAILIAN_INSTALL_METHOD = previousInstallMethod;
  isolation.restore();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

test("hosted update instructions use the prefix while skill execution uses the binary", async () => {
  const output = { info: vi.fn(), warning: vi.fn() };
  childProcessMocks.execSync.mockImplementationOnce(() => {
    throw new Error("skill sync failed");
  });
  expect(
    await performAutoUpdate("1.14.3", "2.0.0", "bailian-cli", "bailian-cli", {
      output,
      binName: "bl",
      commandPrefix: "aliyun bl",
    }),
  ).toBe("updated");
  expect(JSON.stringify(output.info.mock.calls)).toContain("Run aliyun bl --version");
  expect(JSON.stringify(output.warning.mock.calls)).toContain(
    "Run aliyun bl skill update --all manually.",
  );
  expect(childProcessMocks.execSync).toHaveBeenCalledWith("bl skill update --all", {
    stdio: "pipe",
    timeout: 30_000,
  });
});

test("latest 查询消费 env registry 并保留 3s 默认超时", async () => {
  vi.stubEnv("npm_config_registry", "https://mirror.example/repository/npm///");
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ version: "1.2.3" })));
  const timeout = vi.spyOn(AbortSignal, "timeout");
  expect(await fetchLatestVersion()).toBe("1.2.3");
  expect(network).toHaveBeenCalledWith("https://mirror.example/repository/npm/bailian-cli/latest", {
    headers: { Accept: "application/json" },
    signal: expect.any(AbortSignal),
  });
  expect(timeout).toHaveBeenCalledWith(3000);
});

test("大小写 registry env 同时存在时，查询与恢复提示跟随后写覆盖的源", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.unstubAllEnvs();
  vi.stubEnv("npm_config_userconfig", join(isolation.home, ".npmrc"));
  vi.stubEnv("npm_config_globalconfig", join(isolation.home, "global.npmrc"));
  vi.stubEnv("npm_config_registry", "https://lower.example");
  vi.stubEnv("NPM_CONFIG_REGISTRY", "https://upper.example");
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ version: "2.0.0" })));
  expect(await fetchLatestVersion()).toBe("2.0.0");
  expect(requestUrl(network.mock.calls[0]?.[0])).toBe("https://upper.example/bailian-cli/latest");

  npmUpdateMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "failed",
    reason: "npm-failed",
    version: "1.0.0",
  });
  const output = { info: vi.fn(), warning: vi.fn() };
  expect(
    await performAutoUpdate("1.0.0", "2.0.0", "bailian-cli", "bailian-cli", {
      output,
      binName: "bl",
    }),
  ).toBe("reported");
  const warning = output.warning.mock.calls[0]?.[0] as {
    message: { "en-US": string; "zh-CN": string };
  };
  for (const message of Object.values(warning.message)) {
    expect(message).toContain(
      'npm install -g bailian-cli@2.0.0 --registry="https://upper.example/"',
    );
  }
});

test("非法 env registry 时 latest 查询继续走 user npmrc", async () => {
  vi.stubEnv("npm_config_registry", "not-a-url");
  writeFileSync(join(isolation.home, ".npmrc"), "registry=https://registry.npmmirror.com\n");
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ version: "1.2.3" })));
  expect(await fetchLatestVersion()).toBe("1.2.3");
  expect(requestUrl(network.mock.calls[0]?.[0])).toBe(
    "https://registry.npmmirror.com/bailian-cli/latest",
  );
});

test("user npmrc 镜像同时用于 latest 和两个 packument 消费路径", async () => {
  vi.stubEnv("npm_config_registry", undefined);
  writeFileSync(join(isolation.home, ".npmrc"), "registry=https://registry.npmmirror.com/npm/\n");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://registry.npmmirror.com/npm/")) {
      return npmRegistry("2.0.0-beta.1", { "2.0.0-beta.1": {}, "1.2.3": {} })(url);
    }
    if (target.startsWith(`${DEFAULT_NPM_REGISTRY}/`)) {
      return new Response(JSON.stringify({ versions: { "1.2.3": {} } }), { status: 200 });
    }
    throw new Error(`unexpected ${target}`);
  });
  expect(await fetchLatestStableVersion(100, "@scope/cli")).toBe("1.2.3");
  expect(await resolveStableInstallTarget(100, "@scope/cli")).toEqual({
    status: "stable",
    version: "1.2.3",
  });
  expect(network.mock.calls.map((call) => requestUrl(call[0]))).toEqual([
    "https://registry.npmmirror.com/npm/@scope%2fcli/latest",
    "https://registry.npmmirror.com/npm/@scope%2fcli",
    "https://registry.npmmirror.com/npm/@scope%2fcli/latest",
    "https://registry.npmmirror.com/npm/@scope%2fcli",
    `${DEFAULT_NPM_REGISTRY}/@scope%2fcli`,
  ]);
  expect(network.mock.calls.map((call) => call[1]?.headers)).toEqual([
    { Accept: "application/json" },
    { Accept: "application/vnd.npm.install-v1+json" },
    { Accept: "application/json" },
    { Accept: "application/vnd.npm.install-v1+json" },
    { Accept: "application/vnd.npm.install-v1+json" },
  ]);
});

test("仅本地镜像可达时，真实 HTTP 检查成功且不请求官方源", async () => {
  const requests: { method?: string; url?: string; accept?: string }[] = [];
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method, url: request.url, accept: request.headers.accept });
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify(
        request.url?.endsWith("/latest")
          ? { version: "2.0.0-beta.1" }
          : { versions: { "1.2.3": {}, "2.0.0-beta.1": {} } },
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const registry = `http://127.0.0.1:${address.port}/npm/`;
  vi.stubEnv("npm_config_registry", registry);
  const originalFetch = httpTransport.fetch;
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation((input, init) => {
    if (!requestUrl(input).startsWith(registry)) throw new Error("镜像之外的网络不可达");
    return originalFetch(input, init);
  });
  try {
    expect(await fetchLatestStableVersion()).toBe("1.2.3");
    expect(requests).toEqual([
      { method: "GET", url: "/npm/bailian-cli/latest", accept: "application/json" },
      { method: "GET", url: "/npm/bailian-cli", accept: "application/vnd.npm.install-v1+json" },
    ]);
    expect(network).toHaveBeenCalledTimes(2);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("镜像无响应时真实 HTTP 被短超时中止", async () => {
  const server = http.createServer(() => {
    // 保持连接但不返回数据，验证真实传输层遵循 AbortSignal。
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  vi.stubEnv("npm_config_registry", `http://127.0.0.1:${address.port}`);
  try {
    expect(await fetchLatestVersion(50)).toBeNull();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("镜像失败干净返回 null，不自动切换官方源", async () => {
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("镜像不可达"));
  expect(await fetchLatestStableVersion(100)).toBeNull();
  expect(network).toHaveBeenCalledTimes(1);
  expect(requestUrl(network.mock.calls[0]?.[0])).toBe("https://mirror.example/bailian-cli/latest");
});

test.each([
  "npm-failed",
  "restore-failed",
  "restore-unverified",
  "restore-split",
  "identity-changed",
])("%s 的中英文安装提示带上当前 resolver registry", async (reason) => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://registry.npmmirror.com");
  npmUpdateMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "failed",
    reason,
    version: "1.0.0",
    diskVersion: "2.0.0",
  });
  const output = { info: vi.fn(), warning: vi.fn() };
  expect(
    await performAutoUpdate("1.0.0", "2.0.0", "bailian-cli", "bailian-cli", {
      output,
      binName: "bl",
    }),
  ).toBe("reported");
  const warning = output.warning.mock.calls[0]?.[0] as {
    message: { "en-US": string; "zh-CN": string };
  };
  const version = reason === "npm-failed" ? "2.0.0" : "1.0.0";
  for (const message of Object.values(warning.message)) {
    expect(message).toContain(
      `npm install -g bailian-cli@${version} --registry="https://registry.npmmirror.com/"`,
    );
    expect(message).not.toContain(DEFAULT_NPM_REGISTRY);
  }
});

test("切换源后的安装失败会使旧缓存失效，下一次检查重新查询新源", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  mkdirSync(join(configDir, "update-state"), { recursive: true });
  writeFileSync(
    join(configDir, "update-state", "bailian-cli.json"),
    JSON.stringify({
      latestVersion: "9.0.0",
      lastChecked: Date.now(),
      npmRegistry: "https://old-mirror.example/",
      releaseVersion: "1.0.0",
      releaseCheckedAt: Date.now(),
      unpublishedReplacement: "8.0.0",
    }),
  );
  vi.stubEnv("npm_config_registry", "https://new-mirror.example");
  blockAutoInstall("2.0.0");
  const blocked = JSON.parse(
    readFileSync(join(configDir, "update-state", "bailian-cli.json"), "utf8"),
  );
  expect(blocked.npmRegistry).toBe("https://new-mirror.example/");
  expect(blocked.lastChecked).toBe(0);
  expect(blocked.unpublishedReplacement).toBeUndefined();
  expect(blocked.releaseVersion).toBeUndefined();
  expect(blocked.releaseCheckedAt).toBeUndefined();
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(npmRegistry("1.2.3", { "1.0.0": {}, "1.2.3": {} }));
  await checkForUpdate("1.0.0");
  expect(getPendingUpdatePlan()).toEqual({ action: "notify", version: "1.2.3" });
  expect(network.mock.calls.map((call) => requestUrl(call[0]))).toEqual([
    "https://new-mirror.example/bailian-cli/latest",
    "https://new-mirror.example/bailian-cli",
    `${DEFAULT_NPM_REGISTRY}/bailian-cli`,
  ]);
});

test.each([undefined, "https://old-mirror.example/"])(
  "切换源后不复用旧源 %s 的版本缓存，并保留 pin 契约",
  async (previousRegistry) => {
    process.env.BAILIAN_INSTALL_METHOD = "npm";
    recordInstalledVersion("9.0.0");
    const stateFile = join(configDir, "update-state", "bailian-cli.json");
    const previousState = JSON.parse(readFileSync(stateFile, "utf8")) as { npmRegistry?: string };
    previousState.npmRegistry = previousRegistry;
    writeFileSync(stateFile, JSON.stringify(previousState));
    vi.stubEnv("npm_config_registry", "https://new-mirror.example");
    const network = vi
      .spyOn(httpTransport, "fetch")
      .mockImplementation(npmRegistry("1.2.3", { "1.0.0": {}, "1.2.3": {} }));
    await checkForUpdate("1.0.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "notify", version: "1.2.3" });
    expect(network.mock.calls.map((call) => requestUrl(call[0]))).toEqual([
      "https://new-mirror.example/bailian-cli/latest",
      "https://new-mirror.example/bailian-cli",
      `${DEFAULT_NPM_REGISTRY}/bailian-cli`,
    ]);
    const state = JSON.parse(
      readFileSync(join(configDir, "update-state", "bailian-cli.json"), "utf8"),
    );
    expect(state.npmRegistry).toBe("https://new-mirror.example/");
    await checkForUpdate("1.0.0");
    expect(network).toHaveBeenCalledTimes(3);
    writePinnedVersion("1.0.0");
    vi.stubEnv("npm_config_registry", "https://another-mirror.example");
    await checkForUpdate("1.0.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    expect(readPinnedVersion()).toBe("1.0.0");
    expect(network).toHaveBeenCalledTimes(3);
  },
);

test("parseVersion strips pre-release and build metadata", () => {
  expect(parseVersion("1.4.2")).toEqual([1, 4, 2]);
  expect(parseVersion("2.0.0-beta.1")).toEqual([2, 0, 0]);
  expect(parseVersion("2.0.0+build.42")).toEqual([2, 0, 0]);
  expect(parseVersion("2.0.0-beta.1+build.42")).toEqual([2, 0, 0]);
});

test("parseVersion coerces non-numeric segments to 0 instead of NaN", () => {
  const [a, b, c] = parseVersion("2.0.0-beta.1");
  expect(Number.isNaN(a)).toBe(false);
  expect(Number.isNaN(b)).toBe(false);
  expect(Number.isNaN(c)).toBe(false);
  expect([a, b, c]).toEqual([2, 0, 0]);
});

test("isNewerVersion never misjudges pre-release versions as equal", () => {
  // Pre-release of a higher version must still be detected as newer.
  expect(isNewerVersion("2.0.0-beta.1", "1.4.2")).toBe(true);
  // Pre-release target must not be considered newer than an equal release.
  expect(isNewerVersion("1.4.2", "2.0.0-beta.1")).toBe(false);
  // Patch bump still detected.
  expect(isNewerVersion("1.4.3", "1.4.2")).toBe(true);
  // Equal versions are not newer.
  expect(isNewerVersion("1.4.2", "1.4.2")).toBe(false);
  // A release outranks its own pre-release: the release IS newer.
  expect(isNewerVersion("1.4.2", "1.4.2-beta.1")).toBe(true);
  // ...and the pre-release is NOT newer than the release.
  expect(isNewerVersion("1.4.2-beta.1", "1.4.2")).toBe(false);
});

test("isMajorUpgrade handles pre-release versions without false negatives", () => {
  // Major bump through a pre-release channel must trigger.
  expect(isMajorUpgrade("2.0.0-beta.1", "1.4.2")).toBe(true);
  // A minor gap of 2 does not trigger. A gap of 3 does.
  expect(isMajorUpgrade("1.5.0", "1.4.2")).toBe(false);
  expect(isMajorUpgrade("1.6.2", "1.4.2")).toBe(false);
  expect(isMajorUpgrade("1.7.0", "1.4.2")).toBe(true);
  expect(isMajorUpgrade("1.8.0", "1.4.2")).toBe(true);
  // No upgrade.
  expect(isMajorUpgrade("1.4.2", "1.4.2")).toBe(false);
  // Pre-release of the same major/minor does not trigger.
  expect(isMajorUpgrade("1.4.2-beta.1", "1.4.2")).toBe(false);
});

// All published beta builds use the `0.0.0-<meta>` convention today. Under that
// scheme a beta collapses to [0,0,0], so a stable release is always a major
// upgrade over a beta. The robust invariants — regardless of hash ordering —
// are: beta -> stable auto-updates, canary -> canary never auto-updates, and a
// stable user is never upgraded down to a canary.
test("beta builds (0.0.0-*) auto-update to stable, never to another beta", () => {
  const beta = "0.0.0-beta-e0a7c86-20260624";
  const otherBeta = "0.0.0-beta-aaaaaaaa-20260625";
  const stable = "1.4.2";

  // beta -> stable: newer, significant, and stable -> auto-update
  expect(isNewerVersion(stable, beta)).toBe(true);
  expect(shouldAutoUpdate(stable, beta)).toBe(true);

  // canary -> canary: never auto-updates (same core, no major gap)
  expect(shouldAutoUpdate(otherBeta, beta)).toBe(false);
  expect(shouldAutoUpdate(beta, otherBeta)).toBe(false);

  // stable -> canary: never an upgrade
  expect(isNewerVersion(beta, stable)).toBe(false);
  expect(shouldAutoUpdate(beta, stable)).toBe(false);
});

test("isPrerelease detects pre-release suffixes and ignores build metadata", () => {
  expect(isPrerelease("1.4.2")).toBe(false);
  expect(isPrerelease("1.4.2-beta.1")).toBe(true);
  expect(isPrerelease("0.0.0-beta-e0a7c86-20260624")).toBe(true);
  expect(isPrerelease("2.0.0-alpha")).toBe(true);
  // Build metadata alone does not make a version a pre-release.
  expect(isPrerelease("1.4.2+build.42")).toBe(false);
  expect(isPrerelease("1.4.2-beta.1+build.42")).toBe(true);
});

test("compareVersion respects full semver pre-release precedence", () => {
  // Release outranks its own pre-release (the case the old stripper missed).
  expect(compareVersion("1.4.2", "1.4.2-beta.1")).toBeGreaterThan(0);
  expect(compareVersion("1.4.2-beta.1", "1.4.2")).toBeLessThan(0);
  // Numeric pre-release identifiers compared numerically.
  expect(compareVersion("1.4.2-beta.11", "1.4.2-beta.2")).toBeGreaterThan(0);
  // Alphanumeric identifiers compared lexically (rc > beta > alpha).
  expect(compareVersion("1.4.2-rc.1", "1.4.2-beta.5")).toBeGreaterThan(0);
  expect(compareVersion("1.4.2-beta.1", "1.4.2-alpha.1")).toBeGreaterThan(0);
  // Numeric identifier has lower precedence than a non-numeric one.
  expect(compareVersion("1.4.2-alpha.beta", "1.4.2-alpha.1")).toBeGreaterThan(0);
  // Canonical semver ordering end-to-end.
  const ordered = [
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
  ];
  for (let i = 0; i < ordered.length - 1; i++) {
    expect(compareVersion(ordered[i + 1]!, ordered[i]!)).toBeGreaterThan(0);
  }
});

test("shouldAutoUpdate only targets stable releases with a significant gap", () => {
  // Stable major bump: auto-update.
  expect(shouldAutoUpdate("2.0.0", "1.4.2")).toBe(true);
  expect(shouldAutoUpdate("1.9.4", "2.0.0")).toBe(false);
  expect(shouldAutoUpdate("2.0.0", "1.9.4")).toBe(true);
  // Minor gap greater than 2 installs. A gap of 2 only notifies.
  expect(shouldAutoUpdate("1.8.0", "1.4.2")).toBe(true);
  expect(shouldAutoUpdate("1.7.0", "1.4.2")).toBe(true);
  expect(shouldAutoUpdate("1.6.2", "1.4.2")).toBe(false);
  expect(shouldAutoUpdate("1.5.0", "1.4.2")).toBe(false);
  // Patch gap greater than 5 installs. A gap of 5 only notifies.
  // A minor change does not also consult the patch number.
  expect(shouldAutoUpdate("1.4.8", "1.4.2")).toBe(true);
  expect(shouldAutoUpdate("1.4.7", "1.4.2")).toBe(false);
  expect(shouldAutoUpdate("1.1.6", "1.0.0")).toBe(false);
  // Pre-release target is NEVER auto-installed, even on a major bump.
  expect(shouldAutoUpdate("2.0.0-beta.1", "1.4.2")).toBe(false);
  expect(shouldAutoUpdate("2.0.0-rc.1", "1.4.2")).toBe(false);
  // Same core, release over its pre-release: notify only (no major gap).
  expect(shouldAutoUpdate("1.4.2", "1.4.2-beta.1")).toBe(false);
});

test("canSilentlyInstall stays on for an interactive terminal and off for agents, scripts, CI, and pipes", () => {
  expect(canSilentlyInstall({}, true)).toBe(true);
  expect(canSilentlyInstall({}, false)).toBe(false);
  expect(canSilentlyInstall({ CI: "true" }, true)).toBe(false);
  expect(canSilentlyInstall({ BAILIAN_CALLER_TYPE: "agent" }, true)).toBe(false);
  expect(canSilentlyInstall({ BAILIAN_CALLER_TYPE: "ai_agent" }, true)).toBe(false);
  expect(canSilentlyInstall({ BAILIAN_CALLER_TYPE: "script" }, true)).toBe(false);
});

function expectSkillUpdateNotInit(): void {
  expect(childProcessMocks.execSync).toHaveBeenCalledWith("bl skill update --all", {
    stdio: "pipe",
    timeout: 30_000,
  });
  expect(
    childProcessMocks.execSync.mock.calls.some((call) => String(call[0]).includes("skill init")),
  ).toBe(false);
}

test("binary auto-update refreshes installed skills and does not run skill init", async () => {
  const updated = await performAutoUpdate("1.14.3", "2.0.0", "bailian-cli", "bailian-cli", {
    output: createOutputReporter({ settings: { output: "text", quiet: true, verbose: false } })
      .output,
    binName: "bl",
  });

  expect(updated).toBe("updated");
  expect(binaryUpdateMocks.performBinaryUpdate).toHaveBeenCalledWith("2.0.0");
  expectSkillUpdateNotInit();
});

test("npm auto-update refreshes installed skills and does not run skill init", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  childProcessMocks.execSync.mockReturnValue("");

  const updated = await performAutoUpdate("1.14.3", "2.0.0", "bailian-cli", "bailian-cli", {
    output: createOutputReporter({ settings: { output: "text", quiet: true, verbose: false } })
      .output,
    binName: "bl",
  });

  expect(updated).toBe("updated");
  expect(npmUpdateMocks.performNpmPackageUpdate).toHaveBeenCalledWith(
    expect.objectContaining({
      npmPackage: "bailian-cli",
      binName: "bl",
      targetVersion: "2.0.0",
      currentVersion: "1.14.3",
      mode: "automatic",
    }),
  );
  expectSkillUpdateNotInit();
});

test("auto-update uses the injected output and captures subprocess streams", async () => {
  let stderr = "";
  const output = createOutputReporter({
    settings: { output: "json", quiet: true, verbose: false },
    stderr: {
      write: (chunk) => {
        stderr += chunk;
      },
    },
  }).output;
  const direct = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  try {
    expect(
      await performAutoUpdate("1.14.3", "2.0.0", "bailian-cli", "bailian-cli", {
        output,
        binName: "bl",
      }),
    ).toBe("updated");
    expect(stderr).toBe("");
    expect(direct).not.toHaveBeenCalled();
    expect(childProcessMocks.execSync).toHaveBeenCalledWith("bl skill update --all", {
      stdio: "pipe",
      timeout: 30_000,
    });
  } finally {
    direct.mockRestore();
  }
});

test.each([false, true])(
  "kscli updates retain the existing bl skill sync with failure=%s",
  async (fails) => {
    const output = { info: vi.fn(), warning: vi.fn() };
    if (fails) {
      childProcessMocks.execSync.mockImplementation((command) => {
        if (command === "bl skill update --all" || command === "kscli skill update --all") {
          throw new Error("mock skill sync failure");
        }
        return "";
      });
    }
    expect(
      await performAutoUpdate("1.14.3", "2.0.0", "knowledge-studio-cli", "knowledge-studio-cli", {
        output,
        binName: "kscli",
      }),
    ).toBe("updated");
    expect(childProcessMocks.execSync).toHaveBeenCalledWith("bl skill update --all", {
      stdio: "pipe",
      timeout: 30_000,
    });
    expect(childProcessMocks.execSync).not.toHaveBeenCalledWith(
      "kscli skill update --all",
      expect.anything(),
    );
    if (fails) {
      expect(output.warning).toHaveBeenCalledWith(
        expect.objectContaining({
          code: "SKILL_SYNC_FAILED",
          message: {
            "en-US": expect.stringContaining("Run bl skill update --all manually."),
            "zh-CN": expect.stringContaining("请手动运行 bl skill update --all。"),
          },
        }),
      );
    } else {
      expect(output.warning).not.toHaveBeenCalledWith(
        expect.objectContaining({ code: "SKILL_SYNC_FAILED" }),
      );
    }
  },
);

test.each(["skipped", "failed", "rolled-back"] as const)(
  "npm auto-update status %s does not sync skills",
  async (status) => {
    process.env.BAILIAN_INSTALL_METHOD = "npm";
    npmUpdateMocks.performNpmPackageUpdate.mockResolvedValueOnce(
      status === "skipped"
        ? { status, reason: "no-baseline" }
        : { status, reason: status === "failed" ? "npm-failed" : undefined, version: "1.0.0" },
    );
    const output = { info: vi.fn(), warning: vi.fn(), debug: vi.fn() };
    expect(
      await performAutoUpdate("1.0.0", "2.0.0", "bailian-cli", "bailian-cli", {
        output,
        binName: "bl",
      }),
    ).toBe(status === "skipped" ? "skipped" : "reported");
    expect(childProcessMocks.execSync).not.toHaveBeenCalled();
    if (status === "skipped") expect(output.warning).not.toHaveBeenCalled();
    else {
      expect(output.warning).toHaveBeenCalledWith(
        expect.objectContaining({
          code: status === "rolled-back" ? "UPDATE_ROLLED_BACK" : "AUTO_UPDATE_FAILED",
        }),
      );
      const state = JSON.parse(
        readFileSync(join(configDir, "update-state", "bailian-cli.json"), "utf8"),
      ) as { autoInstallBlockedTarget?: string };
      expect(state.autoInstallBlockedTarget).toBe("2.0.0");
    }
  },
);

test("npm auto-update says how to restore the saved files before npm runs", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  npmUpdateMocks.performNpmPackageUpdate.mockImplementationOnce(async (request) => {
    request?.onBeforeInstall?.();
    return { status: "updated", version: "2.0.0" };
  });
  const output = { info: vi.fn(), warning: vi.fn(), debug: vi.fn() };
  expect(
    await performAutoUpdate("2.0.0", "3.0.0", "bailian-cli", "bailian-cli", {
      output,
      binName: "bl",
    }),
  ).toBe("updated");
  const text = JSON.stringify(output.info.mock.calls);
  expect(text).toContain("node restore-bailian-cli.mjs");
  expect(text).toContain("如果更新后命令无法启动");
  expect(text).toContain("If the command does not start after this");
});

test("a restored auto-update does not tell the user to install the version that failed", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  npmUpdateMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "rolled-back",
    version: "2.0.0",
  });
  const output = { info: vi.fn(), warning: vi.fn(), debug: vi.fn() };
  expect(
    await performAutoUpdate("2.0.0", "3.0.0", "bailian-cli", "bailian-cli", {
      output,
      binName: "bl",
    }),
  ).toBe("reported");
  const warning = output.warning.mock.calls[0]?.[0] as {
    code: string;
    message: { "en-US": string; "zh-CN": string };
  };
  expect(warning.code).toBe("UPDATE_ROLLED_BACK");
  expect(warning.message["zh-CN"]).toContain("已恢复到 2.0.0");
  expect(warning.message["zh-CN"]).not.toContain("npm install");
  expect(warning.message["zh-CN"]).not.toContain("@3.0.0");
  expect(warning.message["en-US"]).not.toContain("npm install");
  expect(warning.message["en-US"]).not.toContain("@3.0.0");
});

test("a restored command that does not start names the files already put back", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  npmUpdateMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "failed",
    reason: "restore-unverified",
    version: "2.0.0",
    diskVersion: "2.0.0",
    localRestore: "node /tmp/restore.mjs",
  });
  const output = { info: vi.fn(), warning: vi.fn(), debug: vi.fn() };
  expect(
    await performAutoUpdate("2.0.0", "3.0.0", "bailian-cli", "bailian-cli", {
      output,
      binName: "bl",
    }),
  ).toBe("reported");
  const warning = output.warning.mock.calls[0]?.[0] as {
    message: { "en-US": string; "zh-CN": string };
  };
  expect(warning.message["zh-CN"]).toContain("已把文件换回 2.0.0");
  expect(warning.message["zh-CN"]).toContain("node /tmp/restore.mjs");
  expect(warning.message["zh-CN"]).not.toContain("没有恢复到");
  expect(warning.message["zh-CN"]).not.toContain("@3.0.0");
  expect(warning.message["en-US"]).toContain("put 2.0.0 back");
  expect(warning.message["en-US"]).not.toContain("@3.0.0");
});

test("mixed restored files name the package version and the saved-file command", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  npmUpdateMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "failed",
    reason: "restore-split",
    version: "2.0.0",
    diskVersion: "2.0.0",
    localRestore: "node /tmp/restore.mjs",
    recoveryPaths: ["/tmp/package.aside"],
  });
  const output = { info: vi.fn(), warning: vi.fn(), debug: vi.fn() };
  expect(
    await performAutoUpdate("2.0.0", "3.0.0", "bailian-cli", "bailian-cli", {
      output,
      binName: "bl",
    }),
  ).toBe("reported");
  const warning = output.warning.mock.calls[0]?.[0] as {
    message: { "en-US": string; "zh-CN": string };
  };
  expect(warning.message["zh-CN"]).toContain("不一致");
  expect(warning.message["zh-CN"]).toContain("package.json 是 2.0.0");
  expect(warning.message["zh-CN"]).toContain("/tmp/package.aside");
  expect(warning.message["zh-CN"]).toContain("node /tmp/restore.mjs");
  expect(warning.message["zh-CN"]).toContain("npm install -g bailian-cli@2.0.0");
  expect(warning.message["en-US"]).toContain("mixed files");
  expect(warning.message["en-US"]).not.toContain("@3.0.0");
});

test("a failed local restore names the version left on disk and the old install command", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  npmUpdateMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "failed",
    reason: "restore-failed",
    version: "2.0.0",
    diskVersion: "3.0.0",
  });
  const output = { info: vi.fn(), warning: vi.fn(), debug: vi.fn() };
  expect(
    await performAutoUpdate("2.0.0", "3.0.0", "bailian-cli", "bailian-cli", {
      output,
      binName: "bl",
    }),
  ).toBe("reported");
  const warning = output.warning.mock.calls[0]?.[0] as {
    message: { "en-US": string; "zh-CN": string };
  };
  expect(warning.message["zh-CN"]).toContain("磁盘上是 3.0.0");
  expect(warning.message["zh-CN"]).toContain("npm install -g bailian-cli@2.0.0");
  expect(warning.message["zh-CN"]).not.toContain("未切换版本");
  expect(warning.message["zh-CN"]).not.toContain("@3.0.0");
  expect(warning.message["en-US"]).toContain("left 3.0.0 installed");
  expect(warning.message["en-US"]).toContain("npm install -g bailian-cli@2.0.0");
});

test("a scheduled npm auto-update does not claim the new version is installed", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  npmUpdateMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "scheduled",
    version: "2.0.0",
    reason: "entry-locked",
  });
  const output = { info: vi.fn(), warning: vi.fn(), debug: vi.fn() };
  expect(
    await performAutoUpdate("1.0.0", "2.0.0", "bailian-cli", "bailian-cli", {
      output,
      binName: "bl",
    }),
  ).toBe("reported");
  expect(childProcessMocks.execSync).not.toHaveBeenCalled();
  const warning = output.warning.mock.calls[0]?.[0] as {
    message: { "en-US": string; "zh-CN": string };
  };
  expect(warning.message["en-US"]).toContain("could not confirm");
  expect(warning.message["zh-CN"]).toContain("没能核对");
});

test("a failed silent target is not installed again, and the manual notice remains", async () => {
  mkdirSync(join(configDir, "update-state"), { recursive: true });
  writeFileSync(
    join(configDir, "update-state", "bailian-cli.json"),
    JSON.stringify({
      lastChecked: Date.now(),
      latestVersion: "2.0.0",
      installMethod: "binary",
      installTrusted: true,
      autoInstallBlockedUntil: Date.now() + 60_000,
      autoInstallBlockedTarget: "2.0.0",
    }),
  );
  const network = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("offline"));
  try {
    await checkForUpdate("1.0.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "notify", version: "2.0.0" });
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});

test("cached newer versions install when the gap qualifies, and a newer local build is left alone", async () => {
  mkdirSync(join(configDir, "update-state"), { recursive: true });
  writeFileSync(
    join(configDir, "update-state", "bailian-cli.json"),
    JSON.stringify({
      lastChecked: Date.now(),
      latestVersion: "2.8.0",
      installMethod: "binary",
      installTrusted: true,
    }),
  );
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockRejectedValue(new Error("Network must not be used"));
  try {
    await checkForUpdate("2.3.0");
    expect(getPendingUpdateNotification()).toBeNull();
    expect(getPendingUpdatePlan()).toEqual({
      action: "install",
      version: "2.8.0",
      reason: "minor",
    });
    await checkForUpdate("2.8.0");
    expect(getPendingUpdateNotification()).toBeNull();
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    await checkForUpdate("2.9.0");
    expect(getPendingUpdateNotification()).toBeNull();
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});

test("an explicit pin write reports failure when the state path is not a file", () => {
  mkdirSync(join(configDir, "update-state", "bailian-cli.json"), { recursive: true });
  expect(writePinnedVersion("1.14.3", "bailian-cli")).toBe(false);
  expect(readPinnedVersion("bailian-cli")).toBeNull();
});

test("a state write failure does not escape the update check", async () => {
  mkdirSync(join(configDir, "update-state", "bailian-cli.json"), { recursive: true });
  expect(() => blockAutoInstall("2.0.0")).not.toThrow();
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ version: "1.2.0" }), { status: 200 }));
  try {
    await expect(checkForUpdate("1.0.0")).resolves.toBeUndefined();
  } finally {
    network.mockRestore();
  }
});

test("an unscoped legacy state file is not a version cache for any product", async () => {
  writeFileSync(
    join(configDir, "update-state.json"),
    JSON.stringify({ lastChecked: Date.now(), latestVersion: "9.0.0", pinnedVersion: "1.0.0" }),
  );
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(
      async () => new Response(JSON.stringify({ version: "1.2.0" }), { status: 200 }),
    );
  try {
    await checkForUpdate("1.0.0", "knowledge-studio-cli", "knowledge-studio-cli");
    expect(getPendingUpdatePlan()).toEqual({ action: "notify", version: "1.2.0" });
    await checkForUpdate("1.0.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "notify", version: "1.2.0" });
    // kscli is an npm install, so the check reads latest and the packument.
    // bailian-cli follows the binary channel. The legacy file supplies neither.
    expect(network).toHaveBeenCalledTimes(3);
    expect(requestUrl(network.mock.calls[0]?.[0])).toBe(
      "https://registry.npmjs.org/knowledge-studio-cli/latest",
    );
    expect(requestUrl(network.mock.calls[1]?.[0])).toBe(
      "https://registry.npmjs.org/knowledge-studio-cli",
    );
    expect(readPinnedVersion()).toBeNull();
  } finally {
    network.mockRestore();
  }
});

test("a package pin survives another package rewriting its own state", () => {
  writePinnedVersion("2.0.0", "bailian-cli");
  writePinnedVersion("1.0.0", "knowledge-studio-cli");
  recordInstalledVersion("1.2.0", "knowledge-studio-cli");
  expect(readPinnedVersion("bailian-cli")).toBe("2.0.0");
  expect(readPinnedVersion("knowledge-studio-cli")).toBe("1.0.0");
});

test("a pin equal to the installed version suppresses a silent install", async () => {
  mkdirSync(join(configDir, "update-state"), { recursive: true });
  writeFileSync(
    join(configDir, "update-state", "bailian-cli.json"),
    JSON.stringify({
      lastChecked: Date.now(),
      latestVersion: "9.0.0",
      pinnedVersion: "2.3.0",
    }),
  );
  const network = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("offline"));
  try {
    await checkForUpdate("2.3.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    expect(network).not.toHaveBeenCalled();
    writePinnedVersion("1.0.0");
    await checkForUpdate("2.3.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
  } finally {
    network.mockRestore();
  }
});

test("resolveStableInstallTarget distinguishes a stable release, a failed lookup, and no stable release", async () => {
  const network = vi.spyOn(httpTransport, "fetch");
  try {
    network.mockResolvedValueOnce(
      new Response(JSON.stringify({ version: "1.2.3" }), { status: 200 }),
    );
    await expect(resolveStableInstallTarget()).resolves.toEqual({
      status: "stable",
      version: "1.2.3",
    });

    network.mockResolvedValueOnce(
      new Response(JSON.stringify({ version: "1.2.3-beta.1" }), { status: 200 }),
    );
    network.mockResolvedValueOnce(
      new Response(JSON.stringify({ versions: { "1.2.3-beta.1": {}, "1.2.2": {} } }), {
        status: 200,
      }),
    );
    await expect(resolveStableInstallTarget()).resolves.toEqual({
      status: "stable",
      version: "1.2.2",
    });

    network.mockResolvedValueOnce(
      new Response(JSON.stringify({ version: "1.2.3-beta.1" }), { status: 200 }),
    );
    network.mockResolvedValueOnce(
      new Response(JSON.stringify({ versions: { "1.2.3-beta.1": {} } }), { status: 200 }),
    );
    await expect(resolveStableInstallTarget()).resolves.toEqual({ status: "none" });

    network.mockResolvedValueOnce(
      new Response(JSON.stringify({ version: "3.0.0-beta.1" }), { status: 200 }),
    );
    network.mockRejectedValueOnce(new Error("offline"));
    await expect(resolveStableInstallTarget()).resolves.toEqual({ status: "unavailable" });

    network.mockRejectedValueOnce(new Error("offline"));
    await expect(resolveStableInstallTarget()).resolves.toEqual({ status: "unknown" });
  } finally {
    network.mockRestore();
  }
});

test("one package does not reuse another package's pin or cached release", async () => {
  writePinnedVersion("1.0.0", "knowledge-studio-cli");
  expect(readPinnedVersion()).toBeNull();
  expect(readPinnedVersion("knowledge-studio-cli")).toBe("1.0.0");
  writeFileSync(
    join(configDir, "update-state.json"),
    JSON.stringify({
      packages: {
        "bailian-cli": {
          lastChecked: Date.now(),
          latestVersion: "9.0.0",
          pinnedVersion: "1.0.0",
        },
      },
    }),
  );
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ version: "1.2.0" }), { status: 200 }));
  try {
    await checkForUpdate("1.0.0", "knowledge-studio-cli", "knowledge-studio-cli");
    expect(network).not.toHaveBeenCalled();
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    await checkForUpdate("1.0.0", "other-cli", "other-cli");
    expect(network).toHaveBeenCalled();
    expect(getPendingUpdatePlan()).toEqual({ action: "notify", version: "1.2.0" });
    expect(readPinnedVersion("other-cli")).toBeNull();
    expect(readPinnedVersion()).toBe("1.0.0");
  } finally {
    network.mockRestore();
  }
});

test("fetchLatestStableVersion reads the packument only after a confirmed pre-release", async () => {
  const network = vi.spyOn(httpTransport, "fetch");
  try {
    network.mockResolvedValueOnce(new Response("missing", { status: 404 }));
    await expect(fetchLatestStableVersion()).resolves.toBeNull();
    expect(network).toHaveBeenCalledTimes(1);

    network.mockRejectedValueOnce(new Error("offline"));
    await expect(fetchLatestStableVersion()).resolves.toBeNull();
    expect(network).toHaveBeenCalledTimes(2);

    network.mockResolvedValueOnce(
      new Response(JSON.stringify({ version: "1.2.3-beta.1" }), { status: 200 }),
    );
    network.mockResolvedValueOnce(
      new Response(JSON.stringify({ versions: { "1.2.3-beta.1": {}, "1.2.2": {} } }), {
        status: 200,
      }),
    );
    await expect(fetchLatestStableVersion()).resolves.toBe("1.2.2");
    expect(network).toHaveBeenCalledTimes(4);
    expect(requestUrl(network.mock.calls[3]?.[0])).not.toMatch(/\/latest$/);
  } finally {
    network.mockRestore();
  }
});

test("resolveStableInstallTarget replaces an unpublished release and keeps one that is still published", async () => {
  const network = vi.spyOn(httpTransport, "fetch");
  try {
    network.mockImplementation(npmRegistry("2.21.1", { "2.21.1": {}, "2.21.0": {} }));
    await expect(resolveStableInstallTarget(5000, "bailian-cli", "2.22.0")).resolves.toEqual({
      status: "stable",
      version: "2.21.1",
      unpublished: true,
    });
    network.mockImplementation(npmRegistry("2.21.1", { "2.22.0": {}, "2.21.1": {} }));
    await expect(resolveStableInstallTarget(5000, "bailian-cli", "2.22.0")).resolves.toEqual({
      status: "stable",
      version: "2.22.0",
    });
  } finally {
    network.mockRestore();
  }
});

test("镜像缺当前版本但官方仍有时，不按撤回降级", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.13.0" }), { status: 200 });
      }
      return new Response(JSON.stringify({ versions: { "2.13.0": {}, "2.12.0": {} } }), {
        status: 200,
      });
    }
    if (target.startsWith(`${DEFAULT_NPM_REGISTRY}/`)) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.14.0" }), { status: 200 });
      }
      return new Response(JSON.stringify({ versions: { "2.14.0": {}, "2.13.0": {} } }), {
        status: 200,
      });
    }
    throw new Error(`unexpected ${target}`);
  });
  try {
    await checkForUpdate("2.14.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    await expect(resolveStableInstallTarget(5000, "bailian-cli", "2.14.0")).resolves.toEqual({
      status: "stable",
      version: "2.13.0",
    });
    expect(
      network.mock.calls.some((call) => requestUrl(call[0]).startsWith(`${DEFAULT_NPM_REGISTRY}/`)),
    ).toBe(true);
  } finally {
    network.mockRestore();
  }
});

test("镜像缺当前版本且官方也确认撤回时，仍允许 unpublished 替换", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.endsWith("/latest")) {
      return new Response(JSON.stringify({ version: "2.13.0" }), { status: 200 });
    }
    return new Response(JSON.stringify({ versions: { "2.13.0": {}, "2.12.0": {} } }), {
      status: 200,
    });
  });
  try {
    await checkForUpdate("2.14.0");
    expect(getPendingUpdatePlan()).toEqual({
      action: "install",
      version: "2.13.0",
      reason: "unpublished",
    });
    await expect(resolveStableInstallTarget(5000, "bailian-cli", "2.14.0")).resolves.toEqual({
      status: "stable",
      version: "2.13.0",
      unpublished: true,
    });
  } finally {
    network.mockRestore();
  }
});

test("镜像缺当前版本但官方 packument 不可读时，不按撤回降级也不安装镜像 latest", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.13.0" }), { status: 200 });
      }
      return new Response(JSON.stringify({ versions: { "2.13.0": {} } }), { status: 200 });
    }
    throw new Error("official offline");
  });
  try {
    await checkForUpdate("2.14.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    await expect(resolveStableInstallTarget(5000, "bailian-cli", "2.14.0")).resolves.toEqual({
      status: "unknown",
    });
  } finally {
    network.mockRestore();
  }
});

test.each([
  ["缺少 versions", {}],
  ["versions 为空且无稳定版", { versions: {} }],
  ["versions 仅有预发布", { versions: { "2.13.0-beta.1": {} } }],
])("官方 packument %s 时不按撤回降级也不安装镜像 latest", async (_label, officialBody) => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.13.0" }), { status: 200 });
      }
      return new Response(JSON.stringify({ versions: { "2.13.0": {}, "2.12.0": {} } }), {
        status: 200,
      });
    }
    if (target.startsWith(`${DEFAULT_NPM_REGISTRY}/`)) {
      return new Response(JSON.stringify(officialBody), { status: 200 });
    }
    throw new Error(`unexpected ${target}`);
  });
  try {
    await checkForUpdate("2.14.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    await expect(resolveStableInstallTarget(5000, "bailian-cli", "2.14.0")).resolves.toEqual({
      status: "unknown",
    });
  } finally {
    network.mockRestore();
  }
});

test("镜像仍挂着官方已撤回的最新版时，不安装该目标", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.13.0" }), { status: 200 });
      }
      return new Response(JSON.stringify({ versions: { "2.13.0": {}, "2.12.0": {} } }), {
        status: 200,
      });
    }
    if (target.startsWith(`${DEFAULT_NPM_REGISTRY}/`)) {
      return new Response(JSON.stringify({ versions: { "2.12.0": {} } }), { status: 200 });
    }
    throw new Error(`unexpected ${target}`);
  });
  try {
    await checkForUpdate("2.12.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    await expect(resolveStableInstallTarget(5000, "bailian-cli", "2.12.0")).resolves.toEqual({
      status: "stable",
      version: "2.12.0",
    });
  } finally {
    network.mockRestore();
  }
});

test("官方确认撤回后，替换目标也必须仍在官方发布列表中", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.13.0" }), { status: 200 });
      }
      return new Response(JSON.stringify({ versions: { "2.13.0": {}, "2.12.0": {} } }), {
        status: 200,
      });
    }
    if (target.startsWith(`${DEFAULT_NPM_REGISTRY}/`)) {
      return new Response(JSON.stringify({ versions: { "2.12.0": {} } }), { status: 200 });
    }
    throw new Error(`unexpected ${target}`);
  });
  try {
    await checkForUpdate("2.14.0");
    expect(getPendingUpdatePlan()).toEqual({
      action: "install",
      version: "2.12.0",
      reason: "unpublished",
    });
    await expect(resolveStableInstallTarget(5000, "bailian-cli", "2.14.0")).resolves.toEqual({
      status: "stable",
      version: "2.12.0",
      unpublished: true,
    });
  } finally {
    network.mockRestore();
  }
});

test("镜像已最新时后台检查不请求官方源", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.12.0" }), { status: 200 });
      }
      return new Response(JSON.stringify({ versions: { "2.12.0": {} } }), { status: 200 });
    }
    throw new Error(`不应请求官方源: ${target}`);
  });
  try {
    await checkForUpdate("2.12.0", "bailian-cli", "bailian-cli", { awaitOfficialConfirm: false });
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    expect(
      network.mock.calls.every((call) => requestUrl(call[0]).startsWith("https://mirror.example/")),
    ).toBe(true);
  } finally {
    network.mockRestore();
  }
});

test("镜像仍挂着当前版但官方已撤回时，显式更新会降级到共享稳定版", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.14.0" }), { status: 200 });
      }
      return new Response(JSON.stringify({ versions: { "2.14.0": {}, "2.13.0": {} } }), {
        status: 200,
      });
    }
    if (target.startsWith(`${DEFAULT_NPM_REGISTRY}/`)) {
      return new Response(JSON.stringify({ versions: { "2.13.0": {} } }), { status: 200 });
    }
    throw new Error(`unexpected ${target}`);
  });
  try {
    await checkForUpdate("2.14.0", "bailian-cli", "bailian-cli", { awaitOfficialConfirm: false });
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    expect(
      network.mock.calls.every((call) => requestUrl(call[0]).startsWith("https://mirror.example/")),
    ).toBe(true);

    network.mockClear();
    rmSync(join(configDir, "update-state"), { recursive: true, force: true });
    await checkForUpdate("2.14.0");
    expect(getPendingUpdatePlan()).toEqual({
      action: "install",
      version: "2.13.0",
      reason: "unpublished",
    });
    expect(
      network.mock.calls.some((call) => requestUrl(call[0]).startsWith(`${DEFAULT_NPM_REGISTRY}/`)),
    ).toBe(true);
    await expect(resolveStableInstallTarget(5000, "bailian-cli", "2.14.0")).resolves.toEqual({
      status: "stable",
      version: "2.13.0",
      unpublished: true,
    });
  } finally {
    network.mockRestore();
  }
});

test("镜像 packument 不可读时，不把 /latest 当成可安装目标", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.12.6" }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }
    if (target.startsWith(`${DEFAULT_NPM_REGISTRY}/`)) {
      return new Response(JSON.stringify({ versions: { "2.12.0": {} } }), { status: 200 });
    }
    throw new Error(`unexpected ${target}`);
  });
  try {
    await checkForUpdate("2.12.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    await expect(resolveStableInstallTarget(5000, "bailian-cli", "2.12.0")).resolves.toEqual({
      status: "unknown",
    });
  } finally {
    network.mockRestore();
  }
});

test("后台检查在镜像 packument 不可读时不根据 /latest 通知", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.12.6" }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }
    throw new Error(`不应请求官方源: ${target}`);
  });
  try {
    await checkForUpdate("2.12.0", "bailian-cli", "bailian-cli", { awaitOfficialConfirm: false });
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    expect(
      network.mock.calls.every((call) => requestUrl(call[0]).startsWith("https://mirror.example/")),
    ).toBe(true);
  } finally {
    network.mockRestore();
  }
});

test("官方 registry 上 packument 不可读时仍可按 /latest 通知", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.endsWith("/latest")) {
      return new Response(JSON.stringify({ version: "1.2.0" }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  });
  try {
    await checkForUpdate("1.0.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "notify", version: "1.2.0" });
  } finally {
    network.mockRestore();
  }
});

test("后台检查遇到需官方确认的升级时只通知不自动安装，且不请求官方源", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "3.0.0" }), { status: 200 });
      }
      return new Response(JSON.stringify({ versions: { "3.0.0": {}, "2.12.0": {} } }), {
        status: 200,
      });
    }
    throw new Error(`不应请求官方源: ${target}`);
  });
  try {
    await checkForUpdate("2.12.0", "bailian-cli", "bailian-cli", { awaitOfficialConfirm: false });
    expect(getPendingUpdatePlan()).toEqual({
      action: "notify",
      version: "3.0.0",
      reason: "major",
      unconfirmed: true,
    });
    expect(
      network.mock.calls.every((call) => requestUrl(call[0]).startsWith("https://mirror.example/")),
    ).toBe(true);
  } finally {
    network.mockRestore();
  }
});

test("env registry 插值后的镜像同时用于查询与恢复提示", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.unstubAllEnvs();
  vi.stubEnv("npm_config_userconfig", join(isolation.home, ".npmrc"));
  vi.stubEnv("npm_config_globalconfig", join(isolation.home, "global.npmrc"));
  vi.stubEnv("MIRROR_HOST", "https://interp.example");
  vi.stubEnv("npm_config_registry", "${MIRROR_HOST}");
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ version: "2.0.0" })));
  expect(await fetchLatestVersion()).toBe("2.0.0");
  expect(requestUrl(network.mock.calls[0]?.[0])).toBe("https://interp.example/bailian-cli/latest");

  npmUpdateMocks.performNpmPackageUpdate.mockResolvedValueOnce({
    status: "failed",
    reason: "npm-failed",
    version: "1.0.0",
  });
  const output = { info: vi.fn(), warning: vi.fn() };
  expect(
    await performAutoUpdate("1.0.0", "2.0.0", "bailian-cli", "bailian-cli", {
      output,
      binName: "bl",
    }),
  ).toBe("reported");
  const warning = output.warning.mock.calls[0]?.[0] as {
    message: { "en-US": string; "zh-CN": string };
  };
  for (const message of Object.values(warning.message)) {
    expect(message).toContain(
      'npm install -g bailian-cli@2.0.0 --registry="https://interp.example/"',
    );
  }
});

function requestUrl(input: string | URL | Request | undefined): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : (input?.url ?? "");
}

function npmRegistry(latest: string, versions: Record<string, unknown> | null) {
  return async (url: string | URL | Request) => {
    const target = requestUrl(url);
    if (target.endsWith("/latest")) {
      return new Response(JSON.stringify({ version: latest }), { status: 200 });
    }
    if (versions === null) throw new Error("packument offline");
    return new Response(JSON.stringify({ versions }), { status: 200 });
  };
}

test("an unpublished npm release is replaced by the highest remaining stable version", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(npmRegistry("2.21.1", { "2.21.1": {}, "2.21.0": {} }));
  try {
    await checkForUpdate("2.22.0");
    expect(getPendingUpdatePlan()).toEqual({
      action: "install",
      version: "2.21.1",
      reason: "unpublished",
    });
    const calls = network.mock.calls.length;
    await checkForUpdate("2.22.0");
    expect(getPendingUpdatePlan()).toEqual({
      action: "install",
      version: "2.21.1",
      reason: "unpublished",
    });
    expect(network.mock.calls.length).toBe(calls);
  } finally {
    network.mockRestore();
  }
});

test("a yanked release moves to a newer stable version without waiting for the upgrade gap", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(npmRegistry("2.23.0", { "2.23.0": {}, "2.21.1": {} }));
  try {
    await checkForUpdate("2.22.0");
    expect(getPendingUpdatePlan()).toEqual({
      action: "install",
      version: "2.23.0",
      reason: "unpublished",
    });
  } finally {
    network.mockRestore();
  }
});

test("a newer install that is still published stays when the latest tag moves backward", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(npmRegistry("2.21.1", { "2.22.0": {}, "2.21.1": {} }));
  try {
    await checkForUpdate("2.22.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
  } finally {
    network.mockRestore();
  }
});

test("a packument failure does not replace a newer local install", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(npmRegistry("2.21.1", null));
  try {
    await checkForUpdate("2.22.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    const calls = network.mock.calls.length;
    await checkForUpdate("2.22.0");
    expect(network.mock.calls.length).toBe(calls);
  } finally {
    network.mockRestore();
  }
});

test("a stale publication check asks the registry again after a yank", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  mkdirSync(join(configDir, "update-state"), { recursive: true });
  writeFileSync(
    join(configDir, "update-state", "bailian-cli.json"),
    JSON.stringify({
      lastChecked: Date.now(),
      latestVersion: "2.22.0",
      releaseVersion: "2.22.0",
      releaseCheckedAt: Date.now() - 16 * 60 * 1000,
    }),
  );
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(npmRegistry("2.21.1", { "2.21.1": {} }));
  try {
    await checkForUpdate("2.22.0");
    expect(network).toHaveBeenCalled();
    expect(getPendingUpdatePlan()).toEqual({
      action: "install",
      version: "2.21.1",
      reason: "unpublished",
    });
  } finally {
    network.mockRestore();
  }
});

test("a fresh publication check leaves an up-to-date npm install without another request", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  mkdirSync(join(configDir, "update-state"), { recursive: true });
  writeFileSync(
    join(configDir, "update-state", "bailian-cli.json"),
    JSON.stringify({
      lastChecked: Date.now(),
      latestVersion: "2.22.0",
      releaseVersion: "2.22.0",
      releaseCheckedAt: Date.now(),
    }),
  );
  const network = vi.spyOn(httpTransport, "fetch").mockRejectedValue(new Error("offline"));
  try {
    await checkForUpdate("2.22.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});

test("a pin keeps an unpublished npm release in place", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  writePinnedVersion("2.22.0");
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(npmRegistry("2.21.1", { "2.21.1": {} }));
  try {
    await checkForUpdate("2.22.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});

test("a local pre-release that is ahead of stable is not replaced as a yanked release", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(npmRegistry("2.22.0", { "2.22.0": {} }));
  try {
    await checkForUpdate("2.23.0-beta.1");
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    expect(network.mock.calls.map((call) => requestUrl(call[0]))).toEqual([
      "https://registry.npmjs.org/bailian-cli/latest",
      "https://registry.npmjs.org/bailian-cli",
    ]);
  } finally {
    network.mockRestore();
  }
});

test("automatic downgrade runs only when the missing release asks for it", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  const output = { info: vi.fn(), warning: vi.fn() };
  npmUpdateMocks.performNpmPackageUpdate.mockImplementationOnce(async (request) => {
    request?.onBeforeInstall?.();
    return { status: "updated", version: "2.21.1" };
  });
  expect(
    await performAutoUpdate("2.22.0", "2.21.1", "bailian-cli", "bailian-cli", {
      output,
      binName: "bl",
      allowDowngrade: true,
    }),
  ).toBe("updated");
  expect(npmUpdateMocks.performNpmPackageUpdate).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: "automatic",
      targetVersion: "2.21.1",
      allowDowngrade: true,
    }),
  );

  npmUpdateMocks.performNpmPackageUpdate.mockClear();
  expect(
    await performAutoUpdate("2.22.0", "2.21.1", "bailian-cli", "bailian-cli", {
      output,
      binName: "bl",
    }),
  ).toBe("reported");
  expect(npmUpdateMocks.performNpmPackageUpdate).not.toHaveBeenCalled();
});

test("跨进程读回未确认缓存时不能自动安装", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.12.6" }), { status: 200 });
      }
      return new Response(JSON.stringify({ versions: { "2.12.6": {}, "2.12.0": {} } }), {
        status: 200,
      });
    }
    throw new Error(`不应请求官方源: ${target}`);
  });
  try {
    await checkForUpdate("2.12.0", "bailian-cli", "bailian-cli", { awaitOfficialConfirm: false });
    expect(getPendingUpdatePlan()).toEqual({
      action: "notify",
      version: "2.12.6",
      reason: "patch",
      unconfirmed: true,
    });

    network.mockClear();
    network.mockImplementation(async () => {
      throw new Error("second process must not hit the network");
    });
    await checkForUpdate("2.12.0", "bailian-cli", "bailian-cli", { awaitOfficialConfirm: false });
    expect(network).not.toHaveBeenCalled();
    expect(getPendingUpdatePlan()).toEqual({
      action: "notify",
      version: "2.12.6",
      reason: "patch",
      unconfirmed: true,
    });
  } finally {
    network.mockRestore();
  }
});

test("本地 beta 升级目标也要经过 packument 校验，不做撤回替换", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.12.6" }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }
    throw new Error(`不应在无 packument 时请求官方源: ${target}`);
  });
  try {
    await checkForUpdate("2.12.0-beta.1", "bailian-cli", "bailian-cli", {
      awaitOfficialConfirm: false,
    });
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    await expect(resolveStableInstallTarget(5000, "bailian-cli", "2.12.0-beta.1")).resolves.toEqual(
      { status: "unknown" },
    );
  } finally {
    network.mockRestore();
  }

  const confirmed = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.endsWith("/latest")) {
      return new Response(JSON.stringify({ version: "2.12.6" }), { status: 200 });
    }
    return new Response(
      JSON.stringify({ versions: { "2.12.6": {}, "2.12.0": {}, "2.12.0-beta.1": {} } }),
      { status: 200 },
    );
  });
  try {
    rmSync(join(configDir, "update-state"), { recursive: true, force: true });
    await checkForUpdate("2.12.0-beta.1");
    expect(getPendingUpdatePlan()).toEqual({
      action: "install",
      version: "2.12.6",
      reason: "patch",
    });
  } finally {
    confirmed.mockRestore();
  }
});

test("镜像 packument 不可读时不以官源独有版本作为安装目标", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.12.0" }), { status: 200 });
      }
      return new Response("unavailable", { status: 503 });
    }
    if (target.startsWith(`${DEFAULT_NPM_REGISTRY}/`)) {
      return new Response(JSON.stringify({ versions: { "2.13.0": {}, "2.12.0": {} } }), {
        status: 200,
      });
    }
    throw new Error(`unexpected ${target}`);
  });
  try {
    await checkForUpdate("2.12.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "none" });
    await expect(resolveStableInstallTarget(5000, "bailian-cli", "2.12.0")).resolves.toEqual({
      status: "unknown",
    });
    // `/latest` from the active registry is still an installable tag when official lists it.
    await expect(resolveStableInstallTarget(5000, "bailian-cli")).resolves.toEqual({
      status: "stable",
      version: "2.12.0",
    });
  } finally {
    network.mockRestore();
  }
});

test("镜像 /latest 落后于官源时不以官源独有版本作为无当前版本安装目标", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.12.0" }), { status: 200 });
      }
      return new Response(JSON.stringify({ versions: { "2.12.0": {} } }), { status: 200 });
    }
    if (target.startsWith(`${DEFAULT_NPM_REGISTRY}/`)) {
      return new Response(JSON.stringify({ versions: { "2.13.0": {} } }), { status: 200 });
    }
    throw new Error(`unexpected ${target}`);
  });
  try {
    await expect(resolveStableInstallTarget(5000, "bailian-cli")).resolves.toEqual({
      status: "none",
    });
  } finally {
    network.mockRestore();
  }
});

test("二进制安装不复用 npm 镜像候选，CDN 失败时回落官方 npm", async () => {
  process.env.BAILIAN_INSTALL_METHOD = "npm";
  vi.stubEnv("npm_config_registry", "https://mirror.example");
  mkdirSync(join(configDir, "update-state"), { recursive: true });
  writeFileSync(
    join(configDir, "update-state", "bailian-cli.json"),
    JSON.stringify({
      lastChecked: Date.now(),
      latestVersion: "2.12.6",
      installMethod: "npm",
      installTrusted: true,
      npmRegistry: "https://mirror.example/",
    }),
  );

  process.env.BAILIAN_INSTALL_METHOD = "binary";
  const network = vi.spyOn(httpTransport, "fetch").mockImplementation(async (url) => {
    const target = requestUrl(url);
    if (target.startsWith("https://mirror.example/")) {
      throw new Error(`二进制回落不应使用自定义镜像: ${target}`);
    }
    if (target.startsWith(`${DEFAULT_NPM_REGISTRY}/`)) {
      if (target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.12.1" }), { status: 200 });
      }
      return new Response(JSON.stringify({ versions: { "2.12.1": {}, "2.12.0": {} } }), {
        status: 200,
      });
    }
    // Binary channel / CDN miss
    return new Response("missing", { status: 404 });
  });
  try {
    await checkForUpdate("2.12.0");
    expect(getPendingUpdatePlan()).toEqual({ action: "notify", version: "2.12.1" });
    expect(
      network.mock.calls.every(
        (call) => !requestUrl(call[0]).startsWith("https://mirror.example/"),
      ),
    ).toBe(true);
  } finally {
    network.mockRestore();
  }
});

test("无 installMethod 的旧缓存可被 brew 复用，但不能被 binary 复用", async () => {
  mkdirSync(join(configDir, "update-state"), { recursive: true });
  writeFileSync(
    join(configDir, "update-state", "bailian-cli.json"),
    JSON.stringify({
      lastChecked: Date.now(),
      latestVersion: "2.8.0",
    }),
  );
  const network = vi
    .spyOn(httpTransport, "fetch")
    .mockRejectedValue(new Error("legacy cache must not hit the network"));

  try {
    // Legacy omit → brew may reuse; missing installTrusted demotes install→notify.
    process.env.BAILIAN_INSTALL_METHOD = "brew";
    await checkForUpdate("2.3.0");
    expect(getPendingUpdatePlan()).toEqual({
      action: "notify",
      version: "2.8.0",
      reason: "minor",
      unconfirmed: true,
    });
    expect(network).not.toHaveBeenCalled();

    // Same legacy record must never satisfy binary method matching.
    process.env.BAILIAN_INSTALL_METHOD = "binary";
    network.mockClear();
    network.mockImplementation(async (url) => {
      const target = requestUrl(url);
      if (target.startsWith(`${DEFAULT_NPM_REGISTRY}/`) && target.endsWith("/latest")) {
        return new Response(JSON.stringify({ version: "2.3.1" }), { status: 200 });
      }
      return new Response("missing", { status: 404 });
    });
    await checkForUpdate("2.3.0");
    expect(network).toHaveBeenCalled();
    expect(getPendingUpdatePlan()).toEqual({ action: "notify", version: "2.3.1" });
  } finally {
    network.mockRestore();
  }
});
