import {
  formatCommand,
  httpTransport,
  BailianError,
  DEFAULT_INSTALL_PS1_URL,
  DEFAULT_INSTALL_SCRIPT_URL,
  DEFAULT_NPM_REGISTRY_BASE,
  npmGlobalInstallCommand,
  npmRegistryRequestUrl,
  resolveNpmRegistry,
  getConfigDir,
  getUpdateInstallMethod,
  readCaller,
  type CommandOutput,
  type InstallMethod,
} from "bailian-cli-core";

import { join } from "path";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "fs";

export { DEFAULT_NPM_REGISTRY as NPM_REGISTRY } from "bailian-cli-core";
/** Default npm package; products override per-call via the `npmPackage` argument. */
export const NPM_PACKAGE = "bailian-cli";

const STATE_DIR = () => join(getConfigDir(), "update-state");
const LEGACY_STATE_FILE = () => join(getConfigDir(), "update-state.json");
const STATE_LOCK_WAIT_MS = 2_000;
const STATE_LOCK_STALE_MS = 10_000;
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24h
/**
 * Confirm the running npm version is still published. A yanked release must
 * not sit out the 24h upgrade cache. Up-to-date commands skip the registry
 * inside this window.
 */
const RELEASE_CHECK_INTERVAL_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 3000;

/**
 * Parse a version string into a numeric [major, minor, patch] tuple.
 *
 * Pre-release (`-beta.1`) and build (`+build.42`) metadata are stripped
 * first, and any non-numeric segment is coerced to 0. This guarantees we
 * never produce `NaN` (which makes every comparison silently false) for
 * versions like `2.0.0-beta.1` where `Number("0-beta")` would otherwise be
 * `NaN`.
 */
export function parseVersion(version: string): [number, number, number] {
  const core = String(version).split("+")[0].split("-")[0].trim();
  const parts = core.split(".").map((s) => {
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
  });
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

/**
 * Extract the pre-release suffix of a version (e.g. `1.4.2-beta.1` -> `beta.1`),
 * ignoring build metadata. Returns `""` for a plain release (`1.4.2`).
 */
function prereleaseOf(version: string): string {
  const core = String(version).split("+")[0];
  const idx = core.indexOf("-");
  return idx >= 0 ? core.slice(idx + 1) : "";
}

/**
 * True if the version is a pre-release (carries a `-suffix`), e.g.
 * `1.4.2-beta.1` or `0.0.0-beta-e0a7c86`. Build metadata (`+build`) is ignored.
 */
export function isPrerelease(version: string): boolean {
  return prereleaseOf(version) !== "";
}

function isNumericIdentifier(s: string): boolean {
  return s.length > 0 && /^[0-9]+$/.test(s);
}

/**
 * Compare two pre-release suffixes per semver precedence rules.
 * Returns >0 if `a` has higher precedence, <0 if lower, 0 if equal.
 *
 * A release (empty suffix) has HIGHER precedence than any pre-release, so:
 *   comparePrerelease("", "beta.1")  ->  >0  (1.4.2 > 1.4.2-beta.1)
 *   comparePrerelease("beta.1", "")  ->  <0
 *
 * When both are pre-releases, dot-separated identifiers are compared left to
 * right: numeric identifiers numerically, alphanumeric lexically (ASCII), and
 * a numeric identifier has lower precedence than an alphanumeric one.
 */
function comparePrerelease(aPre: string, bPre: string): number {
  const aIds = aPre ? aPre.split(".") : [];
  const bIds = bPre ? bPre.split(".") : [];
  if (aIds.length === 0 && bIds.length === 0) return 0;
  // A version without a pre-release outranks one with a pre-release.
  if (aIds.length === 0) return 1;
  if (bIds.length === 0) return -1;
  const len = Math.max(aIds.length, bIds.length);
  for (let i = 0; i < len; i++) {
    const ai = aIds[i];
    const bi = bIds[i];
    if (ai === undefined) return -1; // fewer identifiers -> lower precedence
    if (bi === undefined) return 1;
    const aNum = isNumericIdentifier(ai);
    const bNum = isNumericIdentifier(bi);
    if (aNum && bNum) {
      const diff = Number(ai) - Number(bi);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (aNum !== bNum) {
      // Numeric identifier has lower precedence than a non-numeric one.
      return aNum ? -1 : 1;
    } else if (ai !== bi) {
      return ai > bi ? 1 : -1;
    }
  }
  return 0;
}

/**
 * Full semver precedence comparison.
 * Returns >0 if `a > b`, <0 if `a < b`, 0 if equal.
 * Respects pre-release precedence (release > pre-release).
 */
export function compareVersion(a: string, b: string): number {
  const [pa0, pa1, pa2] = parseVersion(a);
  const [pb0, pb1, pb2] = parseVersion(b);
  if (pa0 !== pb0) return pa0 > pb0 ? 1 : -1;
  if (pa1 !== pb1) return pa1 > pb1 ? 1 : -1;
  if (pa2 !== pb2) return pa2 > pb2 ? 1 : -1;
  return comparePrerelease(prereleaseOf(a), prereleaseOf(b));
}

/**
 * Semver comparison: returns true if a > b.
 * Handles pre-release and build metadata with correct precedence, so a stable
 * release is correctly detected as newer than its own pre-release
 * (`isNewerVersion("1.4.2", "1.4.2-beta.1")` -> true).
 */
export function isNewerVersion(a: string, b: string): boolean {
  return compareVersion(a, b) > 0;
}

export type SilentUpdateReason = "major" | "minor" | "patch";
/** `unpublished` replaces a running version the registry no longer serves. */
export type UpdateInstallReason = SilentUpdateReason | "unpublished";

/**
 * Unattended upgrade when the target is a stable release and the gap is large
 * enough: a major bump, a minor gap greater than 2, or a patch gap greater
 * than 5 on the same major and minor. A gap of exactly 2 or 5 only notifies.
 * A minor change does not also consult the patch number. A pre-release target
 * is never installed silently.
 */
export function silentUpdateReason(latest: string, current: string): SilentUpdateReason | null {
  if (isPrerelease(latest) || !isNewerVersion(latest, current)) return null;
  const [latestMajor, latestMinor, latestPatch] = parseVersion(latest);
  const [currentMajor, currentMinor, currentPatch] = parseVersion(current);
  if (latestMajor > currentMajor) return "major";
  if (latestMajor === currentMajor && latestMinor - currentMinor > 2) return "minor";
  if (
    latestMajor === currentMajor &&
    latestMinor === currentMinor &&
    latestPatch - currentPatch > 5
  ) {
    return "patch";
  }
  return null;
}

/** Policy gate for unattended auto-update. See `silentUpdateReason`. */
export function shouldAutoUpdate(latest: string, current: string): boolean {
  return silentUpdateReason(latest, current) !== null;
}

export type UpdatePlan =
  | { action: "install"; version: string; reason: UpdateInstallReason }
  | {
      action: "notify";
      version: string;
      reason?: UpdateInstallReason;
      /** True when the candidate was not confirmed for install (e.g. official unreachable). */
      unconfirmed?: boolean;
    }
  | { action: "none" };

interface PackageUpdateState {
  lastChecked: number;
  latestVersion: string;
  /** npm 版本缓存所属的源；旧记录视为来自官方源。 */
  npmRegistry?: string;
  /**
   * Channel that wrote this cache. Legacy records omit it and are treated as
   * `npm` so a binary install cannot reuse an npm mirror candidate.
   */
  installMethod?: InstallMethod;
  /**
   * Whether `latestVersion` / `unpublishedReplacement` may silent-install or
   * drive explicit update. Legacy records omit it and are treated as untrusted
   * for install plans so a second process cannot bypass confirmation.
   */
  installTrusted?: boolean;
  pinnedVersion?: string;
  autoInstallBlockedUntil?: number;
  autoInstallBlockedTarget?: string;
  /** Running version last compared with the registry's published set. */
  releaseVersion?: string;
  /** When that comparison finished, including a packument that could not be read. */
  releaseCheckedAt?: number;
  /** Stable version that replaces `releaseVersion` because it was unpublished. */
  unpublishedReplacement?: string;
}

type StatePatch = Partial<Omit<PackageUpdateState, "unpublishedReplacement">> & {
  /** `null` removes a stored replacement. Omitting the field leaves it alone. */
  unpublishedReplacement?: string | null;
};

/** Only a named `packages` entry is trusted. Top-level fields have no package name. */
interface UpdateStateFile {
  packages?: Record<string, PackageUpdateState>;
}

/** Interactive terminals only. Agents, scripts, CI, and pipes keep the installed version. */
export function canSilentlyInstall(env: NodeJS.ProcessEnv, stdoutIsTTY: boolean): boolean {
  if (!stdoutIsTTY || env.CI) return false;
  const caller = readCaller(env);
  return caller.callerType === "unknown";
}

function packageStateKey(npmPackage: string): string {
  return npmPackage.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

function packageStatePath(npmPackage: string): string {
  return join(STATE_DIR(), `${packageStateKey(npmPackage)}.json`);
}

function readLegacyFile(): UpdateStateFile | null {
  try {
    return JSON.parse(readFileSync(LEGACY_STATE_FILE(), "utf-8")) as UpdateStateFile;
  } catch {
    return null;
  }
}

/** `missing` is no pin file. `unreadable` is a file we must not treat as "no pin". */
export function pinRecordStatus(npmPackage: string): "missing" | "unreadable" | "open" {
  try {
    const stats = statSync(packageStatePath(npmPackage));
    if (!stats.isFile()) return "unreadable";
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    return code === "ENOENT" ? "missing" : "unreadable";
  }
  return readOwnFile(npmPackage) ? "open" : "unreadable";
}

function readOwnFile(npmPackage: string): PackageUpdateState | null {
  try {
    const parsed = JSON.parse(
      readFileSync(packageStatePath(npmPackage), "utf-8"),
    ) as PackageUpdateState;
    if (
      !parsed ||
      typeof parsed.latestVersion !== "string" ||
      typeof parsed.lastChecked !== "number"
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Old `update-state.json` top-level fields have no package name. `bl` and
 * `kscli` both wrote that file, so the version there is not a cache for either
 * product and must be queried again. A `packages` entry belongs only to the
 * package it names.
 */
function readLegacyRecord(npmPackage: string): PackageUpdateState | null {
  const file = readLegacyFile();
  if (!file?.packages) return null;
  const scoped = file.packages[npmPackage];
  return scoped?.latestVersion ? scoped : null;
}

/** Best-effort. A failed state write must not fail the command that triggered it. */
function writeOwnFile(npmPackage: string, record: PackageUpdateState): boolean {
  try {
    mkdirSync(STATE_DIR(), { recursive: true });
    writeFileSync(packageStatePath(npmPackage), JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

function pause(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function withStateLock(npmPackage: string, body: () => void): void {
  let directoryReady = false;
  try {
    mkdirSync(STATE_DIR(), { recursive: true });
    directoryReady = true;
  } catch {
    directoryReady = false;
  }
  if (!directoryReady) return;
  const lockDir = join(STATE_DIR(), `${packageStateKey(npmPackage)}.lock`);
  const deadline = Date.now() + STATE_LOCK_WAIT_MS;
  let held = false;
  while (!held) {
    try {
      mkdirSync(lockDir);
      held = true;
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? (error as { code?: unknown }).code
          : undefined;
      if (code !== "EEXIST") return;
      try {
        if (Date.now() - statSync(lockDir).mtimeMs > STATE_LOCK_STALE_MS) {
          rmSync(lockDir, { recursive: true, force: true });
        }
      } catch {
        /* The holder released the directory. Retry. */
      }
      if (Date.now() > deadline) return;
      pause(15);
    }
  }
  try {
    body();
  } finally {
    try {
      rmSync(lockDir, { recursive: true, force: true });
    } catch {
      /* A later waiter treats a directory older than the stale limit as abandoned. */
    }
  }
}

function adoptLegacy(npmPackage: string, record: PackageUpdateState): void {
  let wrote = false;
  withStateLock(npmPackage, () => {
    if (readOwnFile(npmPackage)) {
      wrote = true;
      return;
    }
    wrote = writeOwnFile(npmPackage, record);
  });
  if (!wrote || npmPackage !== NPM_PACKAGE) return;
  const file = readLegacyFile();
  if (!file || file.packages) return;
  try {
    rmSync(LEGACY_STATE_FILE());
  } catch {
    /* The package file is preferred on the next read. */
  }
}

function readPackageState(npmPackage: string): PackageUpdateState | null {
  const own = readOwnFile(npmPackage);
  if (own) return own;
  const legacy = readLegacyRecord(npmPackage);
  if (!legacy) return null;
  adoptLegacy(npmPackage, legacy);
  return readOwnFile(npmPackage) ?? legacy;
}

function mergePackageState(npmPackage: string, patch: StatePatch): boolean {
  let wrote = false;
  withStateLock(npmPackage, () => {
    const existing = readOwnFile(npmPackage) ?? readLegacyRecord(npmPackage);
    const { unpublishedReplacement, ...rest } = patch;
    const next: PackageUpdateState = {
      lastChecked: existing?.lastChecked ?? Date.now(),
      latestVersion: existing?.latestVersion ?? "",
      ...existing,
      ...rest,
    };
    if (typeof unpublishedReplacement === "string") {
      next.unpublishedReplacement = unpublishedReplacement;
    } else if (unpublishedReplacement === null) {
      delete next.unpublishedReplacement;
    }
    wrote = writeOwnFile(npmPackage, next);
  });
  return wrote;
}

export function readPinnedVersion(npmPackage: string = NPM_PACKAGE): string | null {
  return readPackageState(npmPackage)?.pinnedVersion ?? null;
}

export function writePinnedVersion(version: string, npmPackage: string = NPM_PACKAGE): boolean {
  return mergePackageState(npmPackage, { pinnedVersion: version });
}

export function clearPinnedVersion(npmPackage: string = NPM_PACKAGE): boolean {
  const visible = readOwnFile(npmPackage) ?? readLegacyRecord(npmPackage);
  if (!visible?.pinnedVersion) return true;
  let wrote = false;
  let entered = false;
  withStateLock(npmPackage, () => {
    entered = true;
    const current = readOwnFile(npmPackage) ?? readLegacyRecord(npmPackage);
    if (!current?.pinnedVersion) {
      wrote = true;
      return;
    }
    const next = { ...current };
    delete next.pinnedVersion;
    wrote = writeOwnFile(npmPackage, next);
  });
  return entered && wrote;
}

export async function fetchLatestVersion(
  timeoutMs: number = FETCH_TIMEOUT_MS,
  npmPackage: string = NPM_PACKAGE,
  registryBase: string = resolveNpmRegistry(),
): Promise<string | null> {
  try {
    const res = await httpTransport.fetch(
      npmRegistryRequestUrl(npmPackage, "latest", registryBase),
      {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: string };
    return data.version ?? null;
  } catch {
    return null;
  }
}

let pendingNotification: string | null = null;
let pendingPlan: UpdatePlan = { action: "none" };

export function getPendingUpdateNotification(): string | null {
  return pendingNotification;
}

export function getPendingUpdatePlan(): UpdatePlan {
  return pendingPlan;
}

function publishPlan(plan: UpdatePlan): void {
  pendingPlan = plan;
  pendingNotification = plan.action === "notify" ? plan.version : null;
}

function installBlocked(state: PackageUpdateState | null, target: string, now: number): boolean {
  if (!state?.autoInstallBlockedUntil || state.autoInstallBlockedTarget !== target) return false;
  return now < state.autoInstallBlockedUntil;
}

function planFor(
  latest: string,
  current: string,
  state: PackageUpdateState | null,
  now: number,
): UpdatePlan {
  if (state?.pinnedVersion) return { action: "none" };
  const reason = silentUpdateReason(latest, current);
  if (reason) {
    if (installBlocked(state, latest, now)) return { action: "notify", version: latest };
    return { action: "install", version: latest, reason };
  }
  if (isNewerVersion(latest, current)) return { action: "notify", version: latest };
  return { action: "none" };
}

/** A yanked release installs the highest remaining stable version without the upgrade gap. */
function planForMissingRelease(
  version: string,
  state: PackageUpdateState | null,
  now: number,
): UpdatePlan {
  if (state?.pinnedVersion) return { action: "none" };
  if (installBlocked(state, version, now)) {
    return { action: "notify", version, reason: "unpublished" };
  }
  return { action: "install", version, reason: "unpublished" };
}

function publicationIsFresh(
  state: PackageUpdateState,
  currentVersion: string,
  now: number,
): boolean {
  return (
    state.releaseVersion === currentVersion &&
    typeof state.releaseCheckedAt === "number" &&
    now - state.releaseCheckedAt < RELEASE_CHECK_INTERVAL_MS
  );
}

function publishCachedPlan(state: PackageUpdateState, currentVersion: string, now: number): void {
  const plan =
    state.unpublishedReplacement &&
    state.releaseVersion === currentVersion &&
    state.unpublishedReplacement !== currentVersion
      ? planForMissingRelease(state.unpublishedReplacement, state, now)
      : planFor(state.latestVersion, currentVersion, state, now);
  // Hot cache must not silent-install without a confirmed trust bit (legacy
  // records omit it). Explicit `installTrusted: false` also marks notifies.
  if (plan.action === "install" && state.installTrusted !== true) {
    publishPlan({
      action: "notify",
      version: plan.version,
      reason: plan.reason,
      unconfirmed: true,
    });
    return;
  }
  if (plan.action === "notify" && state.installTrusted === false) {
    publishPlan({ ...plan, unconfirmed: true });
    return;
  }
  publishPlan(plan);
}

/** Keep silent installs away from this target for 24 hours. An explicit update still runs. */
export function blockAutoInstall(target: string, npmPackage: string = NPM_PACKAGE): void {
  const state = readPackageState(npmPackage);
  const registry = resolveNpmRegistry();
  const registryMatches = (state?.npmRegistry ?? DEFAULT_NPM_REGISTRY_BASE) === registry;
  mergePackageState(npmPackage, {
    autoInstallBlockedUntil: Date.now() + CHECK_INTERVAL_MS,
    autoInstallBlockedTarget: target,
    npmRegistry: registry,
    latestVersion: (registryMatches && state?.latestVersion) || target,
    ...(!registryMatches
      ? {
          // 切源后旧缓存不能再用。把 lastChecked 置 0，让下一次检查重新打当前源。
          lastChecked: 0,
          releaseVersion: undefined,
          releaseCheckedAt: undefined,
          unpublishedReplacement: null,
          installTrusted: false,
        }
      : {}),
  });
}

/** Highest published stable version. A pre-release `latest` tag is not selected. */
export function selectLatestStable(versions: readonly string[]): string | null {
  let selected: string | null = null;
  for (const version of versions) {
    if (isPrerelease(version) || !/^\d+\.\d+\.\d+(?:[+-].*)?$/.test(version)) continue;
    if (!selected || compareVersion(version, selected) > 0) selected = version;
  }
  return selected;
}

export type StableInstallTarget =
  | { status: "stable"; version: string; unpublished?: boolean }
  | { status: "unknown" }
  | { status: "unavailable" }
  | { status: "none" };

/**
 * Explicit install target. Only a confirmed stable version is installed.
 * A failed `latest` lookup, a pre-release `latest`, or an unreadable stable
 * list leaves the installation unchanged. When `currentVersion` is set, an
 * unpublished release is replaced by the highest remaining stable version.
 * A newer install that is still published is returned as that version.
 */
export async function resolveStableInstallTarget(
  timeoutMs: number = FETCH_TIMEOUT_MS,
  npmPackage: string = NPM_PACKAGE,
  currentVersion?: string,
): Promise<StableInstallTarget> {
  const latest = await fetchLatestVersion(timeoutMs, npmPackage);
  if (!latest) return { status: "unknown" };
  let stable = latest;
  let activeVersions: string[] | null = null;
  if (isPrerelease(latest)) {
    activeVersions = await fetchPublishedVersions(timeoutMs, npmPackage);
    if (!activeVersions) return { status: "unavailable" };
    const selected = selectLatestStable(activeVersions);
    if (!selected) return { status: "none" };
    stable = selected;
  }
  if (!currentVersion) {
    if (resolveNpmRegistry() === DEFAULT_NPM_REGISTRY_BASE) {
      return { status: "stable", version: stable };
    }
    const officialVersions = await fetchUsableOfficialVersions(timeoutMs, npmPackage);
    if (!officialVersions) return { status: "unavailable" };
    // Install still runs against the active registry — never pick an official-only version.
    if (officialVersions.includes(stable)) return { status: "stable", version: stable };
    activeVersions ??= await fetchPublishedVersions(timeoutMs, npmPackage);
    if (!activeVersions) return { status: "unavailable" };
    const shared = highestSharedStable(activeVersions, officialVersions);
    return shared ? { status: "stable", version: shared } : { status: "none" };
  }
  const resolved = await resolveMissingRelease(currentVersion, stable, npmPackage, timeoutMs, {
    awaitOfficialConfirm: true,
  });
  if (resolved.replacement) {
    return { status: "stable", version: resolved.replacement, unpublished: true };
  }
  // Explicit update refuses an unconfirmed mirror target when official is unreachable.
  if (!resolved.installTrusted) return { status: "unknown" };
  return { status: "stable", version: resolved.latest };
}

export function recordInstalledVersion(version: string, npmPackage: string = NPM_PACKAGE): void {
  const method = getUpdateInstallMethod({ clientName: npmPackage, npmPackage });
  mergePackageState(npmPackage, {
    lastChecked: Date.now(),
    latestVersion: version,
    installMethod: method,
    installTrusted: true,
    npmRegistry: method === "npm" ? resolveNpmRegistry() : undefined,
    releaseCheckedAt: Date.now(),
    releaseVersion: version,
    unpublishedReplacement: null,
  });
}

/** Packument `versions` must be an object. Missing or non-object values are unreadable. */
function readPublishedVersionKeys(payload: unknown): string[] | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const versions = (payload as { versions?: unknown }).versions;
  if (!versions || typeof versions !== "object" || Array.isArray(versions)) return null;
  return Object.keys(versions);
}

/** Highest stable version published on both the active registry and the official list. */
function highestSharedStable(
  activeVersions: readonly string[],
  officialVersions: readonly string[],
): string | null {
  const officialPublished = new Set(officialVersions);
  return selectLatestStable(activeVersions.filter((version) => officialPublished.has(version)));
}

/**
 * Prefer the packument stable version when it is ahead of a stale `latest` tag.
 * The active registry must list the target. When the official table is readable,
 * drop any install target that it no longer lists.
 */
function constrainInstallableLatest(
  latest: string,
  stable: string,
  currentVersion: string,
  activeVersions: readonly string[],
  officialVersions: string[] | null,
): string {
  let installableLatest =
    stable === currentVersion || compareVersion(stable, latest) > 0 ? stable : latest;
  // `/latest` can drift ahead of a lagging packument — stay on versions the install source lists.
  if (!activeVersions.includes(installableLatest)) installableLatest = stable;
  if (!officialVersions || officialVersions.includes(installableLatest)) return installableLatest;
  return highestSharedStable(activeVersions, officialVersions) ?? currentVersion;
}

/** Version keys from the packument. `null` means the list could not be read. */
async function fetchPublishedVersions(
  timeoutMs: number,
  npmPackage: string,
  registryBase: string = resolveNpmRegistry(),
): Promise<string[] | null> {
  try {
    const res = await httpTransport.fetch(
      npmRegistryRequestUrl(npmPackage, "packument", registryBase),
      {
        headers: { Accept: "application/vnd.npm.install-v1+json" },
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!res.ok) return null;
    return readPublishedVersionKeys(await res.json());
  } catch {
    return null;
  }
}

/**
 * A usable official table needs a readable `versions` object and at least one
 * stable release. Empty or malformed official packuments fail closed.
 */
async function fetchUsableOfficialVersions(
  timeoutMs: number,
  npmPackage: string,
): Promise<string[] | null> {
  const versions = await fetchPublishedVersions(timeoutMs, npmPackage, DEFAULT_NPM_REGISTRY_BASE);
  return versions && selectLatestStable(versions) ? versions : null;
}

type MissingReleaseResolution = {
  latest: string;
  replacement: string | null;
  checked: boolean;
  /**
   * When false, callers must not silent-install or treat the target as a
   * confirmed `bl update` install. Background checks may still notify when
   * `latest` is ahead of the running version.
   */
  installTrusted: boolean;
};

/**
 * When the running stable version is gone, replace it with the highest
 * remaining stable version. A newer install that is still published stays.
 * A local pre-release is never treated as yanked, but its upgrade target still
 * goes through the same packument / official confirmation as a stable build.
 * The active registry discovers installable versions. A yank is confirmed
 * only from a usable official version table; the replacement and any
 * install target must still be published on both the active install source
 * and official. Background checks may skip official when the mirror already
 * shows the install is current; explicit update still confirms against official.
 */
async function resolveMissingRelease(
  currentVersion: string,
  latest: string,
  npmPackage: string,
  timeoutMs: number = FETCH_TIMEOUT_MS,
  options: { awaitOfficialConfirm?: boolean } = {},
): Promise<MissingReleaseResolution> {
  const awaitOfficialConfirm = options.awaitOfficialConfirm !== false;
  const currentIsPrerelease = isPrerelease(currentVersion);
  const usingOfficialRegistry = resolveNpmRegistry() === DEFAULT_NPM_REGISTRY_BASE;
  const versions = await fetchPublishedVersions(timeoutMs, npmPackage);
  const stable = versions ? selectLatestStable(versions) : null;

  // Mirror `/latest` alone is not enough. Official `/latest` may still drive
  // notify/install on the same registry; yank detection needs a packument.
  // Without an active packument we cannot prove a version is installable from
  // the configured registry, so never fall back to an official-only target.
  if (!versions || !stable) {
    if (usingOfficialRegistry) {
      return { latest, replacement: null, checked: true, installTrusted: true };
    }
    // Active packument required to prove the install source can fetch the target.
    return {
      latest: currentVersion,
      replacement: null,
      checked: true,
      installTrusted: false,
    };
  }

  if (usingOfficialRegistry) {
    if (!currentIsPrerelease && !versions.includes(currentVersion)) {
      return { latest: stable, replacement: stable, checked: true, installTrusted: true };
    }
    return {
      latest: constrainInstallableLatest(latest, stable, currentVersion, versions, null),
      replacement: null,
      checked: true,
      installTrusted: true,
    };
  }

  const mirrorLatest = constrainInstallableLatest(latest, stable, currentVersion, versions, null);
  const currentMissingOnActive = !currentIsPrerelease && !versions.includes(currentVersion);
  const needsOfficial = currentMissingOnActive || mirrorLatest !== currentVersion;

  // Background checks: mirror already current → skip official. Explicit update
  // still confirms the running version was not yanked from the official table.
  if (!needsOfficial && !awaitOfficialConfirm) {
    return {
      latest: currentVersion,
      replacement: null,
      checked: true,
      installTrusted: true,
    };
  }

  if (!awaitOfficialConfirm) {
    if (currentMissingOnActive) {
      return { latest: currentVersion, replacement: null, checked: true, installTrusted: false };
    }
    return {
      latest: mirrorLatest,
      replacement: null,
      checked: true,
      installTrusted: false,
    };
  }

  const officialVersions = await fetchUsableOfficialVersions(timeoutMs, npmPackage);
  if (!officialVersions) {
    // Official confirmation was required but unavailable — do not install from mirror alone.
    if (!needsOfficial) {
      return {
        latest: currentVersion,
        replacement: null,
        checked: true,
        installTrusted: true,
      };
    }
    if (currentMissingOnActive) {
      return { latest: currentVersion, replacement: null, checked: true, installTrusted: false };
    }
    return {
      latest: mirrorLatest,
      replacement: null,
      checked: true,
      installTrusted: false,
    };
  }

  const currentMissingOnOfficial =
    !currentIsPrerelease && !officialVersions.includes(currentVersion);
  if (currentMissingOnActive || currentMissingOnOfficial) {
    if (officialVersions.includes(currentVersion)) {
      return {
        latest: constrainInstallableLatest(
          latest,
          stable,
          currentVersion,
          versions,
          officialVersions,
        ),
        replacement: null,
        checked: true,
        installTrusted: true,
      };
    }
    const replacement = highestSharedStable(versions, officialVersions);
    if (!replacement || replacement === currentVersion) {
      return {
        latest: replacement ?? currentVersion,
        replacement: null,
        checked: true,
        installTrusted: true,
      };
    }
    return { latest: replacement, replacement, checked: true, installTrusted: true };
  }

  return {
    latest: constrainInstallableLatest(latest, stable, currentVersion, versions, officialVersions),
    replacement: null,
    checked: true,
    installTrusted: true,
  };
}

/**
 * Binary channel first. On miss or pre-release, fall back to the official npm
 * registry only — never the configured install mirror. Shared by background
 * checks and explicit `bl update` so both paths pick the same source.
 */
export async function fetchBinaryLatestStableVersion(
  timeoutMs: number = FETCH_TIMEOUT_MS,
  npmPackage: string = NPM_PACKAGE,
): Promise<string | null> {
  let latest: string | null = null;
  try {
    const { fetchBinaryChannelVersion } = await import("./binary-update.ts");
    latest = await fetchBinaryChannelVersion("latest", timeoutMs);
  } catch {
    latest = null;
  }
  if (!latest || isPrerelease(latest)) {
    latest = await fetchLatestStableVersion(timeoutMs, npmPackage, DEFAULT_NPM_REGISTRY_BASE);
  }
  return latest;
}

export async function fetchLatestStableVersion(
  timeoutMs: number = FETCH_TIMEOUT_MS,
  npmPackage: string = NPM_PACKAGE,
  registryBase: string = resolveNpmRegistry(),
): Promise<string | null> {
  const latest = await fetchLatestVersion(timeoutMs, npmPackage, registryBase);
  if (!latest) return null;
  if (!isPrerelease(latest)) return latest;
  try {
    const res = await httpTransport.fetch(
      npmRegistryRequestUrl(npmPackage, "packument", registryBase),
      {
        headers: { Accept: "application/vnd.npm.install-v1+json" },
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!res.ok) return null;
    const versions = readPublishedVersionKeys(await res.json());
    return versions ? selectLatestStable(versions) : null;
  } catch {
    return null;
  }
}

/**
 * Major bump, or a same-major minor gap greater than 2.
 * Patch-only gaps are decided by `silentUpdateReason`.
 */
export function isMajorUpgrade(latest: string, current: string): boolean {
  const [latestMajor, latestMinor] = parseVersion(latest);
  const [currentMajor, currentMinor] = parseVersion(current);

  if (latestMajor > currentMajor) return true;
  if (latestMajor === currentMajor && latestMinor - currentMinor > 2) return true;

  return false;
}

/**
 * Extract a single-line error message from an unknown thrown value,
 * so failures can be surfaced to the user instead of swallowed.
 */
function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function diagnosticTail(value: string | undefined): string {
  if (!value) return "";
  const text = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(-4)
    .join(" ");
  if (!text) return "";
  return text.length > 240 ? text.slice(text.length - 240) : text;
}

type UpdateOutput = Pick<CommandOutput, "info" | "warning"> & Partial<Pick<CommandOutput, "debug">>;

async function syncAgentSkillsAfterUpdate(output: UpdateOutput, invocation: string): Promise<void> {
  const skillUpdateArgs = "skill update --source oss";
  try {
    output.info({ "en-US": "Syncing agent skills...", "zh-CN": "正在同步 Agent 技能……" });
    const { execSync } = await import("child_process");
    execSync(`bl ${skillUpdateArgs}`, { stdio: "pipe", timeout: 30_000 });
    output.info({ "en-US": "Agent skills updated.", "zh-CN": "Agent 技能已更新。" });
  } catch (error) {
    output.warning({
      code: "SKILL_SYNC_FAILED",
      message: {
        "en-US": `Agent skill sync failed: ${errorMessage(error)}. Run ${formatCommand(invocation, skillUpdateArgs)} manually.`,
        "zh-CN": `Agent 技能同步失败：${errorMessage(error)}。请手动运行 ${formatCommand(invocation, skillUpdateArgs)}。`,
      },
    });
  }
}

function finishAutoInstall(version: string, npmPackage: string): void {
  recordInstalledVersion(version, npmPackage);
  publishPlan({ action: "none" });
}

export type AutoUpdateResult = "updated" | "skipped" | "reported";

function announceAutoUpdate(
  output: UpdateOutput,
  currentVersion: string,
  latestVersion: string,
): void {
  output.info({
    "en-US": `Auto-updating: ${currentVersion} → ${latestVersion}`,
    "zh-CN": `正在自动更新：${currentVersion} → ${latestVersion}`,
  });
}

/** Updating is independent of presentation; subprocess output never inherits CLI channels. */
export async function performAutoUpdate(
  currentVersion: string,
  latestVersion: string,
  npmPackage: string = NPM_PACKAGE,
  clientName: string = NPM_PACKAGE,
  options: {
    output: UpdateOutput;
    binName: string;
    commandPrefix?: string;
    /** Install `latestVersion` even though it is older. Set for an unpublished release. */
    allowDowngrade?: boolean;
  },
): Promise<AutoUpdateResult> {
  const { output, binName, commandPrefix } = options;
  const invocation = commandPrefix ?? binName;
  const method = getUpdateInstallMethod({ clientName, npmPackage });
  if (method === "brew" || method === "winget") return "skipped";
  if (!options.allowDowngrade && compareVersion(currentVersion, latestVersion) > 0) {
    return "reported";
  }
  const manual =
    method === "binary"
      ? process.platform === "win32"
        ? `irm ${DEFAULT_INSTALL_PS1_URL} | iex`
        : `curl -fsSL ${DEFAULT_INSTALL_SCRIPT_URL} | bash`
      : npmGlobalInstallCommand(npmPackage, latestVersion);
  try {
    let installedVersion: string | null = null;
    if (method === "binary") {
      announceAutoUpdate(output, currentVersion, latestVersion);
      const { performBinaryUpdate } = await import("./binary-update.ts");
      installedVersion = await performBinaryUpdate(latestVersion);
    } else {
      const { npmPackageRestoreCommand, performNpmPackageUpdate } =
        await import("./npm-package-update.ts");
      const outcome = await performNpmPackageUpdate({
        npmPackage,
        binName,
        targetVersion: latestVersion,
        currentVersion,
        mode: "automatic",
        runningEntry: process.argv[1],
        ...(options.allowDowngrade ? { allowDowngrade: true } : {}),
        onBeforeInstall: () => {
          announceAutoUpdate(output, currentVersion, latestVersion);
          const restoreCommand = npmPackageRestoreCommand(npmPackage);
          output.info({
            "en-US": `If the command does not start after this, restore the saved files: ${restoreCommand}`,
            "zh-CN": `如果更新后命令无法启动，恢复本次保存的文件：${restoreCommand}`,
          });
        },
      });
      if (outcome.status === "locked") return "skipped";
      if (outcome.status === "skipped") {
        if (outcome.reason !== "pinned") blockAutoInstall(latestVersion, npmPackage);
        return outcome.reason === "pinned" ? "reported" : "skipped";
      }
      if (
        outcome.currentEntryUnchanged &&
        (outcome.status === "updated" || outcome.status === "scheduled")
      ) {
        blockAutoInstall(latestVersion, npmPackage);
        return "skipped";
      }
      if (outcome.status === "scheduled") {
        blockAutoInstall(latestVersion, npmPackage);
        output.warning({
          code: "UPDATE_UNVERIFIED",
          message: {
            "en-US": `Auto-update wrote ${outcome.version ?? latestVersion}, but this process could not confirm it. Open a new terminal before relying on it.`,
            "zh-CN": `自动更新写入了 ${outcome.version ?? latestVersion}，但本次进程没能核对。请新开终端后再使用。`,
          },
        });
        return "reported";
      }
      if (outcome.status === "rolled-back") {
        blockAutoInstall(latestVersion, npmPackage);
        const restored = outcome.version ?? currentVersion;
        output.warning({
          code: "UPDATE_ROLLED_BACK",
          message: {
            "en-US": `Auto-update restored ${restored}. ${latestVersion} did not start, so it was not left installed.`,
            "zh-CN": `自动更新已恢复到 ${restored}。${latestVersion} 没有启动，因此没有留在磁盘上。`,
          },
        });
        return "reported";
      }
      if (
        outcome.status === "failed" &&
        (outcome.reason === "restore-failed" ||
          outcome.reason === "restore-unverified" ||
          outcome.reason === "restore-split" ||
          outcome.reason === "identity-changed")
      ) {
        blockAutoInstall(latestVersion, npmPackage);
        const previous = outcome.version ?? currentVersion;
        const onDisk = outcome.diskVersion ?? latestVersion;
        const recover = npmGlobalInstallCommand(npmPackage, previous);
        const detail = diagnosticTail(outcome.diagnostics);
        const savedZh = outcome.localRestore ? `可先运行：${outcome.localRestore}。` : "";
        const savedEn = outcome.localRestore
          ? `Restore the saved files: ${outcome.localRestore}. `
          : "";
        const leftover = outcome.recoveryPaths?.filter((path) => path.length > 0).join(", ");
        const leftoverEn = leftover ? `Leftover copies: ${leftover}. ` : "";
        const leftoverZh = leftover ? `残留副本：${leftover}。` : "";
        const tail = `${detail ? `\n${detail}` : ""}`;
        const message =
          outcome.reason === "restore-unverified"
            ? {
                "en-US": `Auto-update put ${onDisk} back, but that command did not start. ${savedEn}Or run: ${recover}${tail}`,
                "zh-CN": `自动更新已把文件换回 ${onDisk}，但换回后的命令没有启动。${savedZh}或运行：${recover}${tail}`,
              }
            : outcome.reason === "restore-split"
              ? {
                  "en-US": `Auto-update left mixed files. package.json is ${onDisk}. The command entry may be a different version. ${leftoverEn}${savedEn}Or run: ${recover}${tail}`,
                  "zh-CN": `自动更新留下了不一致的文件。package.json 是 ${onDisk}，命令入口可能不是这个版本。${leftoverZh}${savedZh}或运行：${recover}${tail}`,
                }
              : outcome.reason === "identity-changed"
                ? {
                    "en-US": `Auto-update left ${onDisk} installed because the package directory changed during the install. ${previous} was not restored. The command may not start. ${savedEn}Run: ${recover}${tail}`,
                    "zh-CN": `安装过程中包目录发生了变化，自动更新后磁盘上是 ${onDisk}，没有恢复到 ${previous}。当前命令可能无法启动。${savedZh}请手动运行：${recover}${tail}`,
                  }
                : {
                    "en-US": `Auto-update left ${onDisk} installed and did not restore ${previous}. The command may not start. ${savedEn}Run: ${recover}${tail}`,
                    "zh-CN": `自动更新后磁盘上是 ${onDisk}，没有恢复到 ${previous}。当前命令可能无法启动。${savedZh}请手动运行：${recover}${tail}`,
                  };
        output.warning({
          code: "AUTO_UPDATE_FAILED",
          message,
        });
        return "reported";
      }
      if (outcome.status === "failed" && outcome.reason === "no-local-backup") {
        blockAutoInstall(latestVersion, npmPackage);
        output.warning({
          code: "AUTO_UPDATE_FAILED",
          message: {
            "en-US": `Auto-update left ${currentVersion} unchanged because those files could not be saved for a local restore. Run manually: ${manual}`,
            "zh-CN": `没能把 ${currentVersion} 留在本地以便恢复，自动更新没有改动安装。请手动运行：${manual}`,
          },
        });
        return "reported";
      }
      if (outcome.status !== "updated" || !outcome.version) {
        blockAutoInstall(latestVersion, npmPackage);
        const detail = diagnosticTail(outcome.diagnostics);
        output.warning({
          code: "AUTO_UPDATE_FAILED",
          message: {
            "en-US": `Auto-update did not switch versions${outcome.reason ? `: ${outcome.reason}` : ""}${detail ? `. ${detail}` : ""}. Run manually: ${manual}`,
            "zh-CN": `自动更新未切换版本${outcome.reason ? `：${outcome.reason}` : ""}${detail ? `。${detail}` : ""}。请手动运行：${manual}`,
          },
        });
        return "reported";
      }
      installedVersion = outcome.version;
    }
    finishAutoInstall(installedVersion ?? latestVersion, npmPackage);
    output.info({
      "en-US": `Update complete: ${currentVersion} → ${installedVersion ?? latestVersion}. Run ${formatCommand(invocation, "--version")} to verify.`,
      "zh-CN": `更新完成：${currentVersion} → ${installedVersion ?? latestVersion}。运行 ${formatCommand(invocation, "--version")} 验证。`,
    });
    await syncAgentSkillsAfterUpdate(output, commandPrefix ?? "bl");
    return "updated";
  } catch (error) {
    try {
      blockAutoInstall(latestVersion, npmPackage);
    } catch {
      /* A state-file failure must not replace the update error. */
    }
    const retry =
      method === "binary" && error instanceof BailianError && error.hint
        ? error.hint.replace(/^Re-run:\s*/i, "")
        : manual;
    output.warning({
      code: "AUTO_UPDATE_FAILED",
      message: {
        "en-US": `Auto-update failed: ${errorMessage(error)}. Run manually: ${retry}`,
        "zh-CN": `自动更新失败：${errorMessage(error)}。请手动运行：${retry}`,
      },
    });
    return "reported";
  }
}

export async function checkForUpdate(
  currentVersion: string,
  npmPackage: string = NPM_PACKAGE,
  clientName: string = NPM_PACKAGE,
  options: { awaitOfficialConfirm?: boolean } = {},
): Promise<void> {
  const state = readPackageState(npmPackage);
  const now = Date.now();
  if (state?.pinnedVersion) {
    publishPlan({ action: "none" });
    return;
  }

  const method = getUpdateInstallMethod({ clientName, npmPackage });
  const registry = resolveNpmRegistry();
  // Legacy records omit installMethod. Reuse them for npm/brew/winget, but never
  // for binary — that was the cross-channel cache bug.
  const methodMatches =
    state?.installMethod === undefined ? method !== "binary" : state.installMethod === method;
  const registryMatches =
    method !== "npm" || (state?.npmRegistry ?? DEFAULT_NPM_REGISTRY_BASE) === registry;
  if (
    methodMatches &&
    registryMatches &&
    state?.latestVersion &&
    now - state.lastChecked < CHECK_INTERVAL_MS
  ) {
    const cachedIsNewer = compareVersion(state.latestVersion, currentVersion) > 0;
    if (method !== "npm" || cachedIsNewer || publicationIsFresh(state, currentVersion, now)) {
      publishCachedPlan(state, currentVersion, now);
      return;
    }
  }

  let latest: string | null = null;
  if (method === "binary") {
    latest = await fetchBinaryLatestStableVersion(FETCH_TIMEOUT_MS, npmPackage);
  } else {
    latest = await fetchLatestStableVersion(FETCH_TIMEOUT_MS, npmPackage);
  }
  if (!latest) {
    publishPlan({ action: "none" });
    return;
  }

  const resolved =
    method === "npm"
      ? await resolveMissingRelease(currentVersion, latest, npmPackage, FETCH_TIMEOUT_MS, {
          awaitOfficialConfirm: options.awaitOfficialConfirm !== false,
        })
      : { latest, replacement: null, checked: false, installTrusted: true };
  mergePackageState(npmPackage, {
    lastChecked: now,
    latestVersion: resolved.latest,
    installMethod: method,
    installTrusted: resolved.installTrusted,
    npmRegistry: method === "npm" ? registry : undefined,
    ...(resolved.checked
      ? {
          releaseCheckedAt: now,
          releaseVersion: currentVersion,
          unpublishedReplacement: resolved.installTrusted ? resolved.replacement : null,
        }
      : { unpublishedReplacement: null }),
  });
  const saved = readPackageState(npmPackage);
  if (resolved.replacement) {
    if (!resolved.installTrusted) {
      publishPlan({ action: "none" });
      return;
    }
    publishPlan(planForMissingRelease(resolved.replacement, saved, now));
    return;
  }
  const plan = planFor(resolved.latest, currentVersion, saved, now);
  if (!resolved.installTrusted) {
    if (plan.action === "none") {
      publishPlan({ action: "none" });
      return;
    }
    publishPlan({
      action: "notify",
      version: plan.version,
      reason: plan.reason,
      unconfirmed: true,
    });
    return;
  }
  publishPlan(plan);
}
