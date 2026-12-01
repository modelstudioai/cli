import { httpTransport } from "bailian-cli-core";
import {
  access,
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import {
  BINARY_PRODUCT_CLIENT_NAME,
  binaryAssetFileName,
  binaryInnerFileName,
  channelManifestUrl,
  detectBinaryPlatform,
  extractZipEntryToFile,
  getConfigDir,
  releaseAssetUrl,
  writeInstallMethodSync,
} from "bailian-cli-core";

export interface ChannelManifest {
  version: string;
  assets?: Record<string, { file?: string; sha256?: string; url?: string; inner?: string }>;
}

/** Product share root: versions/, current, and (on Windows) bin/. */
export function getBinaryShareRoot(): string {
  if (process.env.BAILIAN_SHARE_DIR) return process.env.BAILIAN_SHARE_DIR;
  if (process.platform === "win32") {
    return join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "bailian-cli");
  }
  return join(homedir(), ".local", "share", "bailian-cli");
}

/** PATH directory that should expose `bl` / `bailian`. */
export function getBinaryBinRoot(): string {
  if (process.env.BAILIAN_BIN_DIR) return process.env.BAILIAN_BIN_DIR;
  if (process.platform === "win32") {
    return join(getBinaryShareRoot(), "bin");
  }
  return join(homedir(), ".local", "bin");
}

export function getBinaryVersionsDir(): string {
  return join(getBinaryShareRoot(), "versions");
}

export function getBinaryCurrentPath(): string {
  return join(getBinaryShareRoot(), "current");
}

export async function fetchBinaryChannelVersion(
  channel = "latest",
  timeoutMs = 5000,
): Promise<string | null> {
  try {
    const response = await httpTransport.fetch(channelManifestUrl(channel), {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as ChannelManifest;
    return data.version ?? null;
  } catch {
    return null;
  }
}

export async function fetchBinaryChannelManifest(
  channel = "latest",
  timeoutMs = 8000,
): Promise<ChannelManifest | null> {
  try {
    const response = await httpTransport.fetch(channelManifestUrl(channel), {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    return (await response.json()) as ChannelManifest;
  } catch {
    return null;
  }
}

/** Strip a leading `v` from release-style tags (`v1.2.3` → `1.2.3`). */
export function normalizeBinaryVersion(raw: string): string {
  const trimmed = raw.trim();
  if (/^v\d/i.test(trimmed)) return trimmed.slice(1);
  return trimmed;
}

/**
 * Semver core + optional pre-release / build metadata.
 * Accepts this repo's channel betas (`0.0.0-beta-<sha7>-<YYYYMMDDHHMM>`) and
 * ordinary releases (`1.13.0`, `1.4.2-beta.1`). Optional leading `v` is allowed.
 */
const UPDATE_TARGET_VERSION_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/** True if `raw` is a usable `--to` target after trim (optional `v` prefix). */
export function isValidUpdateTargetVersion(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return UPDATE_TARGET_VERSION_RE.test(trimmed);
}

async function fetchSha256FromVersionSums(
  version: string,
  fileName: string,
  timeoutMs = 8000,
): Promise<string | undefined> {
  try {
    const response = await httpTransport.fetch(releaseAssetUrl(version, "SHA256SUMS"), {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return undefined;
    const text = await response.text();
    for (const line of text.split("\n")) {
      const match = line.trim().match(/^([a-fA-F0-9]{64})\s+(\S+)$/);
      if (match?.[2] === fileName) return match[1].toLowerCase();
    }
  } catch {
    /* optional checksum source */
  }
  return undefined;
}

export interface BinaryDownloadSpec {
  zipName: string;
  innerName: string;
  url: string;
  expectedSha?: string;
}

/**
 * Resolve download URL / names for an exact binary version.
 * Always targets `v{version}/` assets; never reuses another version's rolling
 * manifest `url` / `file`. Checksum prefers per-version SHA256SUMS, then the
 * latest rolling manifest only when it points at the same version.
 */
export async function resolveBinaryDownloadSpec(
  targetVersion: string,
): Promise<BinaryDownloadSpec> {
  const version = normalizeBinaryVersion(targetVersion);
  const { os, arch, fileSuffix } = detectBinaryPlatform();
  const exe = fileSuffix === ".exe";
  const zipName = binaryAssetFileName(version, os, arch, exe);
  const innerName = binaryInnerFileName(version, os, arch, exe);
  const url = releaseAssetUrl(version, zipName);

  let expectedSha = await fetchSha256FromVersionSums(version, zipName);
  if (!expectedSha) {
    const manifest = await fetchBinaryChannelManifest("latest");
    if (manifest?.version === version) {
      expectedSha = manifest.assets?.[`${os}-${arch}`]?.sha256;
    }
  }

  return { zipName, innerName, url, expectedSha };
}

async function downloadToFile(url: string, dest: string): Promise<Buffer> {
  const response = await httpTransport.fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed (${response.status}): ${url}`);
  }
  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, buffer);
  return buffer;
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function binaryFileName(): string {
  return process.platform === "win32" ? "bl.exe" : "bl";
}

/** Cache the matching native CLI for an npm invocation without changing the user's installation. */
export async function getNativeCliRuntime(
  targetVersion: string,
  onDownload: () => void,
): Promise<string> {
  if (!isValidUpdateTargetVersion(targetVersion)) throw new Error("Invalid native CLI version.");
  const version = normalizeBinaryVersion(targetVersion);
  const installed = join(getBinaryVersionsDir(), version, binaryFileName());
  if (
    await access(installed, constants.X_OK).then(
      () => true,
      () => false,
    )
  )
    return installed;

  const runtimeDirectory = join(getBinaryShareRoot(), "native-runtime", version);
  const executable = join(runtimeDirectory, binaryFileName());
  if (
    await access(executable, constants.X_OK).then(
      () => true,
      () => false,
    )
  )
    return executable;
  onDownload();
  const { zipName, innerName, url, expectedSha } = await resolveBinaryDownloadSpec(version);
  if (!expectedSha) throw new Error("No release checksum available for " + zipName);
  await mkdir(runtimeDirectory, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(runtimeDirectory, ".download-"));
  try {
    const archive = join(staging, zipName);
    const buffer = await downloadToFile(url, archive);
    if (sha256(buffer) !== expectedSha) throw new Error("Checksum mismatch for " + zipName);
    const binary = join(staging, binaryFileName());
    await extractZipEntryToFile(archive, binary, innerName);
    await chmod(binary, 0o700);
    await rename(binary, executable);
    return executable;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function aliasFileName(): string {
  return process.platform === "win32" ? "bailian.exe" : "bailian";
}

/** Resolve which version directory `current` points at, if any. */
export async function readCurrentVersionDir(): Promise<string | null> {
  const currentPath = getBinaryCurrentPath();
  try {
    const target = await readlink(currentPath);
    return target.startsWith("/") || /^[A-Za-z]:[\\/]/.test(target)
      ? target
      : join(dirname(currentPath), target);
  } catch {
    return null;
  }
}

function versionNameFromDir(versionDir: string): string | null {
  const versionsRoot = getBinaryVersionsDir();
  const normalizedDir = versionDir.replaceAll("\\", "/");
  const normalizedRoot = versionsRoot.replaceAll("\\", "/").replace(/\/$/, "");
  if (!normalizedDir.startsWith(`${normalizedRoot}/`) && normalizedDir !== normalizedRoot) {
    // Also accept basename match when paths differ by symlink resolution
    const base = versionDir.replaceAll("\\", "/").split("/").pop();
    return base && base !== "versions" ? base : null;
  }
  return normalizedDir.slice(normalizedRoot.length + 1).split("/")[0] ?? null;
}

/**
 * Point `shareRoot/current` at `versions/<version>/`.
 * Unix: directory symlink. Windows: directory junction.
 * Retargets in place so PATH entries that go through `current` keep working.
 */
export async function switchCurrentToVersion(version: string): Promise<string> {
  const versionDir = join(getBinaryVersionsDir(), version);
  const currentPath = getBinaryCurrentPath();
  await mkdir(getBinaryShareRoot(), { recursive: true });

  try {
    await unlink(currentPath);
  } catch {
    try {
      await rm(currentPath, { recursive: true, force: true });
    } catch {
      /* missing */
    }
  }

  const { symlink } = await import("node:fs/promises");
  if (process.platform === "win32") {
    await symlink(versionDir, currentPath, "junction");
  } else {
    await symlink(versionDir, currentPath);
  }
  return versionDir;
}

/**
 * Ensure PATH bin entries resolve through `current` (Codex-style).
 * - Unix: `~/.local/bin/{bl,bailian}` → `current/bl`
 * - Windows: `shareRoot/bin` is a junction → `current` (contains bl.exe + bailian.exe)
 */
export async function ensureBinaryPathEntries(version: string): Promise<void> {
  const versionDir = join(getBinaryVersionsDir(), version);
  const binaryName = binaryFileName();
  const currentBinary = join(getBinaryCurrentPath(), binaryName);
  const binDir = getBinaryBinRoot();

  if (process.platform === "win32") {
    await ensureWindowsBinJunction(binDir);
    // Version dir must expose both aliases for the bin junction to work.
    const primary = join(versionDir, binaryName);
    const aliasPath = join(versionDir, aliasFileName());
    try {
      await lstat(aliasPath);
    } catch {
      try {
        const { link } = await import("node:fs/promises");
        await link(primary, aliasPath);
      } catch {
        await copyFile(primary, aliasPath);
      }
    }
    return;
  }

  await mkdir(binDir, { recursive: true });
  const { symlink } = await import("node:fs/promises");
  for (const name of ["bl", "bailian"] as const) {
    const linkPath = join(binDir, name);
    try {
      await unlink(linkPath);
    } catch {
      /* missing */
    }
    await symlink(currentBinary, linkPath);
  }
}

function errnoCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    return String((error as { code?: unknown }).code ?? "");
  }
  return "";
}

/**
 * Ensure `shareRoot/bin` is a junction → `current`.
 *
 * Install scripts / older layouts may leave a real `bin/` directory with
 * `bl.exe` inside. Deleting that directory fails with EACCES while this
 * process is the running image — rename-away first (Windows allows that),
 * then create the junction. Stale `bin.migrating-*` dirs are best-effort GC.
 */
export async function ensureWindowsBinJunction(binDir: string): Promise<void> {
  const currentPath = getBinaryCurrentPath();
  const { symlink, rename } = await import("node:fs/promises");

  let migratedAside: string | null = null;

  try {
    const stats = await lstat(binDir);
    if (stats.isSymbolicLink()) {
      const target = await readlink(binDir);
      const resolved =
        target.startsWith("/") || /^[A-Za-z]:[\\/]/.test(target)
          ? target
          : join(dirname(binDir), target);
      if (
        resolved.replaceAll("\\", "/").toLowerCase() ===
        currentPath.replaceAll("\\", "/").toLowerCase()
      ) {
        return;
      }
      await unlink(binDir);
    } else if (stats.isDirectory()) {
      // Prefer rename over rm: a running bl.exe inside bin locks delete/rm,
      // but rename of the directory usually succeeds on Windows.
      migratedAside = `${binDir}.migrating.${process.pid}`;
      try {
        await rename(binDir, migratedAside);
      } catch (renameError) {
        // Fallback: empty / unlocked real dirs can still be removed.
        try {
          await rm(binDir, { recursive: true, force: true });
          migratedAside = null;
        } catch (rmError) {
          const code = errnoCode(renameError) || errnoCode(rmError) || "EACCES";
          throw new Error(
            `Failed to migrate ${binDir} to a junction pointing at current (${code}). ` +
              `Close other bl sessions and re-run update, or re-run the install script once.`,
            { cause: rmError },
          );
        }
      }
    } else {
      await unlink(binDir).catch(() => rm(binDir, { recursive: true, force: true }));
    }
  } catch (error) {
    const code = errnoCode(error);
    if (code && code !== "ENOENT") {
      if (error instanceof Error && error.message.includes("Failed to migrate")) throw error;
      throw new Error(
        `Failed to migrate ${binDir} to a junction pointing at current (${code}). ` +
          `Close other bl sessions and re-run update, or re-run the install script once.`,
        { cause: error },
      );
    }
  }

  await mkdir(dirname(binDir), { recursive: true });
  await symlink(currentPath, binDir, "junction");

  if (migratedAside) {
    // Best-effort: locked exes may keep the aside dir until process exit.
    await rm(migratedAside, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Keep only the listed version directory names under `versions/`.
 * Always preserves directories that are still the live `current` target.
 */
export async function pruneBinaryVersions(keepVersions: string[]): Promise<void> {
  const versionsDir = getBinaryVersionsDir();
  const keep = new Set(keepVersions.filter(Boolean));
  const currentDir = await readCurrentVersionDir();
  const currentName = currentDir ? versionNameFromDir(currentDir) : null;
  if (currentName) keep.add(currentName);

  let entries: string[];
  try {
    entries = await readdir(versionsDir);
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.startsWith(".")) {
      await rm(join(versionsDir, entry), { recursive: true, force: true }).catch(() => {});
      continue;
    }
    if (keep.has(entry)) continue;
    await rm(join(versionsDir, entry), { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Download and install a newer standalone binary using Codex-style layout:
 * `versions/<ver>/` + retarget `current` + path entries through `current`.
 * After a successful switch, prune so only current + previous version remain.
 *
 * Does not overwrite a running executable image: old version files stay locked
 * by the current process; the next invocation follows the updated pointer.
 */
export async function performBinaryUpdate(targetVersion: string): Promise<string> {
  const version = normalizeBinaryVersion(targetVersion);
  const { zipName, innerName, url, expectedSha } = await resolveBinaryDownloadSpec(version);

  const share = getBinaryShareRoot();
  const versionsDir = getBinaryVersionsDir();
  await mkdir(join(share, ".tmp"), { recursive: true });
  await mkdir(versionsDir, { recursive: true });

  const previousVersionDir = await readCurrentVersionDir();
  const previousVersion = previousVersionDir ? versionNameFromDir(previousVersionDir) : null;

  const tmpZip = join(share, ".tmp", zipName);
  const buffer = await downloadToFile(url, tmpZip);
  const actualSha = sha256(buffer);
  if (expectedSha && expectedSha !== actualSha) {
    await unlink(tmpZip).catch(() => {});
    throw new Error(`Checksum mismatch for ${zipName}`);
  }

  const stagingDir = join(versionsDir, `.staging.${version}.${process.pid}`);
  await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  await mkdir(stagingDir, { recursive: true });

  const binaryName = binaryFileName();
  const stagingBinary = join(stagingDir, binaryName);
  const tmpBinary = join(share, ".tmp", `${binaryName}.${process.pid}`);
  await extractZipEntryToFile(tmpZip, tmpBinary, innerName);
  await unlink(tmpZip).catch(() => {});
  await rename(tmpBinary, stagingBinary);
  if (process.platform !== "win32") {
    await chmod(stagingBinary, 0o755);
  } else {
    const aliasPath = join(stagingDir, aliasFileName());
    try {
      const { link } = await import("node:fs/promises");
      await link(stagingBinary, aliasPath);
    } catch {
      await copyFile(stagingBinary, aliasPath);
    }
  }

  const versionDir = join(versionsDir, version);
  await rm(versionDir, { recursive: true, force: true }).catch(() => {});
  await rename(stagingDir, versionDir);

  await switchCurrentToVersion(version);
  await ensureBinaryPathEntries(version);

  const keep = [version];
  if (previousVersion && previousVersion !== version) {
    keep.push(previousVersion);
  }
  await pruneBinaryVersions(keep);

  writeInstallMethodSync("binary", { clientName: BINARY_PRODUCT_CLIENT_NAME });
  await mkdir(getConfigDir(), { recursive: true });
  return version;
}
