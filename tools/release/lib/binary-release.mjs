/**
 * Publish bailian-cli binary assets to GitHub Releases (draft-first) and OSS.
 *
 * stable:  release `v<version>` (tag must already be on origin; --verify-tag)
 *          assets: bl-*.zip, unix bl-*.tar.gz, SHA256SUMS  (no latest.json on the GH release)
 * channel: versioned prerelease `v<betaVersion>` (same asset matrix)
 *
 * Immutable-release contract (issue #382):
 *   - A PUBLISHED release is never rebuilt or re-uploaded. Re-runs download
 *     its assets verbatim, verify them against SHA256SUMS + GitHub digests,
 *     and reuse those exact bytes for the remaining channels (OSS / npm).
 *   - Fresh builds upload into a DRAFT release; the draft flips public only
 *     after the OSS mirror succeeds. An incomplete draft is deleted and
 *     rebuilt, so no partial asset set is ever public.
 *   - Rolling CDN pointers move AFTER npm via finalizeRollingPointers (the
 *     orchestrators call it). The GitHub rolling prerelease
 *     `channel-sync-release` is retired: OSS sync-release.json is the sole
 *     rolling channel pointer.
 *
 * OSS mirrors the exact release bytes through the FC release channel:
 * FC-presigned PUT URLs + FC-side HEAD reconcile; expired signatures are
 * re-issued for the remaining files (see oss-direct-upload.mjs).
 *
 * The workflow uses `--channel` for the npm dist-tag and release notes.
 * Each Publish run gets its own `v<betaVersion>` Release. Re-running that
 * same workflow run reuses the version and any verified, complete assets.
 *
 * Called by publish-stable.mjs / publish-channel.mjs.
 * Debug:
 *   node tools/release/lib/binary-release.mjs --mode stable --dry-run
 *   node tools/release/lib/binary-release.mjs --mode channel --channel test --dry-run
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs as parseCliArgs } from "node:util";
import { ROOT, readPackageJson, PACKAGES } from "./packages.mjs";
import {
  buildBinaryArtifacts,
  matrixAssetNames,
  writeChannelManifest,
  BINARY_TARGETS,
  binaryInnerName,
  binaryAssetName,
  binaryTarAssetName,
  unixTarTarget,
} from "./binary-build.mjs";
import {
  normalizeModeChannel,
  rollingManifestFileName,
  SYNC_RELEASE_CHANNEL,
} from "./binary-options.mjs";
import {
  ensureGh,
  GITHUB_REPOSITORY,
  getRelease,
  downloadReleaseAssets,
  createDraftRelease,
  verifyVersionRelease,
  deleteDraftRelease,
} from "./gh-release.mjs";
import {
  maintainReleaseManifest,
  mirrorReleaseAssetsToOss,
  syncStaticFilesToOss,
} from "./oss-direct-upload.mjs";

const DEFAULT_DIR = join(ROOT, "dist-bin");

/** Extract the `## [<version>]` section from CHANGELOG.md, or null when absent. */
function extractChangelogSection(version) {
  const lines = readFileSync(join(ROOT, "CHANGELOG.md"), "utf-8").split("\n");
  const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## ["));
  const section = (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
  return section ? `${section}\n` : null;
}

function assertFullMatrix(files, version) {
  const missing = matrixAssetNames(version).filter((name) => !files.includes(name));
  if (missing.length > 0) {
    throw new Error(
      `Incomplete binary matrix in dist-bin (missing: ${missing.join(", ")}). ` +
        `Rebuild the full matrix before upload (do not use --host / partial --target for release).`,
    );
  }
}

function versionBinaryAssets(dir, version, files) {
  assertFullMatrix(files, version);
  const matrixNames = new Set(matrixAssetNames(version));
  return files
    .filter((name) => matrixNames.has(name) || name === "SHA256SUMS")
    .map((name) => join(dir, name));
}

function requiredAssetNames(version) {
  return [...matrixAssetNames(version), "SHA256SUMS"];
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function parseSha256Sums(text) {
  const sums = new Map();
  for (const line of text.split("\n")) {
    const match = /^([a-f0-9]{64})\s+(.+)$/.exec(line.trim());
    if (match) sums.set(match[2], match[1]);
  }
  return sums;
}

/** Verify reused assets against both SHA256SUMS and the GitHub API digests. */
function verifyReusedAssets(dir, version, remoteAssets) {
  const sums = parseSha256Sums(readFileSync(join(dir, "SHA256SUMS"), "utf-8"));
  for (const name of requiredAssetNames(version)) {
    const local = sha256File(join(dir, name));
    // SHA256SUMS does not list itself; it is anchored by the GitHub digest.
    if (name !== "SHA256SUMS" && sums.get(name) !== local) {
      throw new Error(`reused asset ${name} does not match SHA256SUMS; refusing to continue`);
    }
    const remote = remoteAssets.find((asset) => asset.name === name);
    if (remote?.digest && remote.digest !== `sha256:${local}`) {
      throw new Error(
        `reused asset ${name} does not match the GitHub asset digest; refusing to continue`,
      );
    }
  }
}

/**
 * Rebuild the rolling manifest (latest.json / sync-release.json) from verified
 * assets on disk. Reuse paths download only release assets, so the build-local
 * manifest is reconstructed with the same schema binary-build writes.
 */
function reconstructRollingManifest({ dir, version, mode, releasedAt }) {
  const artifacts = BINARY_TARGETS.map((target) => {
    const fileName = binaryAssetName(version, target);
    const artifact = {
      os: target.os,
      arch: target.arch,
      fileName,
      sha256: sha256File(join(dir, fileName)),
      innerName: binaryInnerName(version, target),
    };
    if (unixTarTarget(target)) {
      artifact.tarFileName = binaryTarAssetName(version, target);
      artifact.tarSha256 = sha256File(join(dir, artifact.tarFileName));
    }
    return artifact;
  });
  writeChannelManifest(dir, version, artifacts, mode, releasedAt);
}

/**
 * Decide where the release bytes come from. Published releases are immutable:
 * complete → download & reuse; incomplete → hard error (publish a new version).
 * Complete draft → download & reuse; incomplete draft → delete & rebuild.
 */
function resolveAssetSource({ tag, version, dir, mode }) {
  const release = getRelease(tag);
  if (!release) return { kind: "build" };
  if (
    release.prerelease !== (mode === "channel") ||
    (release.draft && mode === "channel" && release.target !== process.env.GITHUB_SHA)
  )
    throw new Error("Release type or source mismatch for " + tag);
  const names = new Set(release.assets.map((asset) => asset.name));
  const missing = requiredAssetNames(version).filter((name) => !names.has(name));
  if (!release.draft) {
    if (missing.length > 0) {
      throw new Error(
        `published release ${tag} is missing assets (${missing.join(", ")}). ` +
          `Published releases are immutable; investigate and publish a new version instead of re-running.`,
      );
    }
    process.stdout.write(
      `release ${tag} already published with complete assets; reusing published bytes (no rebuild, no re-upload)\n`,
    );
    downloadReleaseAssets(tag, dir);
    verifyReusedAssets(dir, version, release.assets);
    reconstructRollingManifest({
      dir,
      version,
      mode,
      releasedAt: release.publishedAt ?? new Date().toISOString(),
    });
    return { kind: "published", id: release.id };
  }
  if (missing.length === 0) {
    process.stdout.write(`draft release ${tag} holds complete assets; reusing draft bytes\n`);
    downloadReleaseAssets(tag, dir);
    verifyReusedAssets(dir, version, release.assets);
    reconstructRollingManifest({ dir, version, mode, releasedAt: new Date().toISOString() });
    return { kind: "draft", id: release.id };
  }
  process.stdout.write(
    `draft release ${tag} is incomplete (${missing.join(", ")}); deleting draft and rebuilding\n`,
  );
  deleteDraftRelease(tag, release.id);
  return { kind: "build" };
}

function releaseNotes({ mode, version, channel }) {
  if (mode === "stable") return extractChangelogSection(version) || undefined;
  return `Beta build (npm dist-tag \`${channel}\`). CDN rolling pointer: ${SYNC_RELEASE_CHANNEL}.json.`;
}

/** Offline dry-run plan: draft-first upload, OSS mirror, public flip, pointers after npm. */
function planDryRunRelease({ version, mode }) {
  const tag = `v${version}`;
  const flags = mode === "stable" ? "--draft --verify-tag" : "--draft --prerelease";
  process.stdout.write(`[dry-run] gh release create ${tag} ${flags} <assets>\n`);
  for (const name of requiredAssetNames(version)) {
    process.stdout.write(`[dry-run]   asset: ${name}\n`);
  }
  process.stdout.write(`[dry-run] OSS mirror ${tag} assets (FC presigned PUT + HEAD reconcile)\n`);
  process.stdout.write(`[dry-run] publish verified release by ID (after OSS mirror)\n`);
  process.stdout.write(
    `[dry-run] rolling pointer moves after npm: ${mode === "stable" ? "manifest.json + latest.json" : `${SYNC_RELEASE_CHANNEL}.json`}\n`,
  );
}

/**
 * Build the OSS mirror plan — the same tag/asset pairs as the GitHub Release
 * upload. `files == null` means dry-run planning without artifacts on disk,
 * so bare basenames stand in for real paths.
 */
export function ossMirrorPlans({ dir, version, mode, files }) {
  const paths = files
    ? versionBinaryAssets(dir, version, files)
    : [...matrixAssetNames(version), "SHA256SUMS"];
  const plans = [{ tag: `v${version}`, paths }];
  if (mode === "channel") {
    const manifest = rollingManifestFileName("channel");
    // Always sync-release.json at the OSS prefix root (next to manifest.json).
    plans.push({ tag: "", paths: [files ? join(dir, manifest) : manifest] });
  }
  return plans;
}

/**
 * Build (or reuse) and upload binary artifacts to a GitHub Release, then
 * mirror the exact bytes to OSS. Called by publish-stable / publish-channel.
 *
 * Published releases are never rebuilt or re-uploaded: their assets are
 * downloaded and reused verbatim (immutable-release contract, issue #382).
 * Fresh builds land in a DRAFT release that flips public only after the OSS
 * mirror succeeds. Rolling CDN pointers are NOT moved here — orchestrators
 * call finalizeRollingPointers after npm.
 *
 * `--dry-run` never compiles or touches the network; it prints the plan.
 * `--skip-build` uses a prebuilt `dist-bin` when a fresh upload is needed.
 */
export async function releaseBinaryArtifacts(rawOptions = {}) {
  const { mode, channel } = normalizeModeChannel(rawOptions.mode, rawOptions.channel);
  const dir = rawOptions.dir ? resolve(rawOptions.dir) : DEFAULT_DIR;
  const dryRun = Boolean(rawOptions.dryRun);
  const skipBuild = Boolean(rawOptions.skipBuild);
  const cliPkg = readPackageJson(PACKAGES.find((pkg) => pkg.key === "cli"));
  const version = cliPkg.version;
  const tag = `v${version}`;

  process.stdout.write(`repo ${GITHUB_REPOSITORY}\n`);
  process.stdout.write(`version ${version}\n`);
  process.stdout.write(`mode ${mode}${channel ? ` channel=${channel}` : ""}\n`);

  if (dryRun) {
    process.stdout.write(
      `\n[dry-run] skipping binary build (mode=${mode}${channel ? ` channel=${channel}` : ""})\n`,
    );
    planDryRunRelease({ version, mode });
    await syncStaticFilesToOss({
      filePaths: [join(ROOT, "CHANGELOG.md"), join(ROOT, "CHANGELOG.zh.md")],
      dryRun: true,
    });
    await mirrorReleaseAssetsToOss({
      plans: [{ tag, paths: requiredAssetNames(version) }],
      dryRun: true,
    });
    await finalizeRollingPointers({ mode, version, dir, dryRun: true });
    return { version, mode, channel, dryRun };
  }

  const source = resolveAssetSource({ tag, version, dir, mode });
  if (source.kind === "build") {
    if (skipBuild) {
      process.stdout.write(`\n[skip-build] using prebuilt artifacts in ${dir}\n`);
    } else {
      process.stdout.write(
        `\n==> build binary (mode=${mode}${channel ? ` channel=${channel}` : ""})\n`,
      );
      buildBinaryArtifacts({ mode, channel, outdir: dir });
    }
  }

  if (!existsSync(dir)) {
    throw new Error(
      `Missing ${dir}. Run binary-build or omit --skip-build (mode=${mode}${channel ? ` channel=${channel}` : ""}).`,
    );
  }

  const files = readdirSync(dir).filter((name) => !name.startsWith("."));
  if (!files.includes("SHA256SUMS")) {
    throw new Error(`Missing SHA256SUMS in ${dir}`);
  }
  const rollingManifest = rollingManifestFileName(mode);
  if (!files.includes(rollingManifest)) {
    throw new Error(
      `Missing ${rollingManifest} in ${dir}. Rebuild with matching --mode (found: ${files.join(", ") || "(empty)"}).`,
    );
  }

  process.stdout.write(`artifacts in ${dir}:\n`);
  for (const name of files) process.stdout.write(`  ${name}\n`);

  // Validate matrix before touching gh, so --skip-build mistakes fail without network/CLI.
  assertFullMatrix(files, version);
  ensureGh();

  const assets = versionBinaryAssets(dir, version, files);
  if (source.kind === "build") {
    process.stdout.write(`==> create draft GitHub Release ${tag} (mode=${mode})\n`);
    createDraftRelease({
      tag,
      title: tag,
      verifyTag: mode === "stable",
      prerelease: mode === "channel",
      notes: releaseNotes({ mode, version, channel }),
      assets,
    });
  }
  const plan = {
    mode,
    tag,
    version,
    source: process.env.GITHUB_SHA,
    files: Object.fromEntries(
      requiredAssetNames(version).map((name) => ["native/" + name, sha256File(join(dir, name))]),
    ),
  };
  const expectedId = verifyVersionRelease(plan, GITHUB_REPOSITORY, {
    requireDraft: source.kind !== "published",
    expectedId: source.id,
  });

  // Sync changelogs (and other static files) to OSS before the binary mirror.
  await syncStaticFilesToOss({
    filePaths: [join(ROOT, "CHANGELOG.md"), join(ROOT, "CHANGELOG.zh.md")],
    dryRun,
  });
  // Mirror the exact release bytes to OSS through the FC channel (presigned
  // upload + FC-side HEAD reconcile). Rolling pointers stay untouched here;
  // they move after npm via finalizeRollingPointers. Throws on failure.
  const mirror = await mirrorReleaseAssetsToOss({ plans: [{ tag, paths: assets }], dryRun });

  if (source.kind !== "published") {
    process.stdout.write(`==> publish GitHub Release ${tag} (draft → public)\n`);
    verifyVersionRelease(plan, GITHUB_REPOSITORY, { publish: true, expectedId });
  }

  return {
    version,
    mode,
    channel,
    dryRun,
    reused: source.kind !== "build",
    mirrorSkipped: Boolean(mirror.skipped),
  };
}

/**
 * Move the rolling CDN pointers AFTER npm succeeded (called by orchestrators).
 * stable  → FC maintains manifest.json + latest.json (newer-version guard).
 * channel → overwrite sync-release.json at the OSS prefix root.
 * The GitHub rolling prerelease is retired; OSS is the sole pointer surface.
 */
export async function finalizeRollingPointers({
  mode,
  version,
  dir = DEFAULT_DIR,
  dryRun = false,
}) {
  const manifestPath = join(dir, rollingManifestFileName(mode));
  if (mode === "stable") {
    return maintainReleaseManifest({ tag: `v${version}`, channelJsonPath: manifestPath, dryRun });
  }
  return mirrorReleaseAssetsToOss({ plans: [{ tag: "", paths: [manifestPath] }], dryRun });
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const USAGE =
    "Usage: node tools/release/lib/binary-release.mjs --mode stable|channel [--channel <name>] [--dir dist-bin] [--skip-build] [--dry-run]\n";
  try {
    const { values } = parseCliArgs({
      args: process.argv.slice(2),
      options: {
        dir: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        mode: { type: "string", default: "stable" },
        channel: { type: "string" },
        "skip-build": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: false,
    });
    if (values.help) {
      process.stdout.write(USAGE);
      process.exit(0);
    }
    await releaseBinaryArtifacts({
      dir: values.dir ? resolve(values.dir) : undefined,
      dryRun: values["dry-run"],
      mode: values.mode,
      channel: values.channel ?? null,
      skipBuild: values["skip-build"],
    });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
