/**
 * Thin wrappers around `gh release` for draft-first publishing and reuse.
 *
 * Immutable-release contract: once a release is public its assets are never
 * replaced. All asset uploads happen while the release is a DRAFT;
 * publishDraft is the single public flip. Re-runs reuse published bytes via
 * downloadReleaseAssets instead of rebuilding (see binary-release.mjs).
 */
import { basename } from "node:path";
import { run, runCapture, tryRun } from "./proc.mjs";

export const GITHUB_REPOSITORY = process.env.GITHUB_REPOSITORY || "modelstudioai/cli";

export function ensureGh() {
  if (tryRun("gh", ["--version"]).status !== 0) {
    throw new Error("gh CLI not found on PATH. Install from https://cli.github.com");
  }
}

export function releaseExists(tag, repo = GITHUB_REPOSITORY) {
  return tryRun("gh", ["release", "view", tag, "--repo", repo]).status === 0;
}

/**
 * Fetch release metadata via REST (includes draft state and sha256 asset
 * digests). Returns null only for a genuinely absent release; other failures
 * throw so permission/transport problems are never mistaken for "missing".
 */
export function getRelease(tag, repo = GITHUB_REPOSITORY) {
  const releases = `repos/${repo}/releases`;
  let resource = `${releases}/tags/${tag}`;
  let result = tryRun("gh", ["api", resource]);
  if (result.status !== 0 && /404|Not Found/i.test(result.stderr)) {
    // The REST tag endpoint can miss drafts whose git tag is not created yet.
    // Resolve the draft by tag with gh, then fetch its byte digests by ID.
    const lookup = tryRun("gh", [
      "release",
      "view",
      tag,
      "--repo",
      repo,
      "--json",
      "databaseId",
      "--jq",
      ".databaseId",
    ]);
    if (lookup.status !== 0) {
      if (/^release not found\s*$/im.test(lookup.stderr)) return null;
      throw new Error(`gh release view ${tag} failed\n${lookup.stderr}`);
    }
    const id = lookup.stdout.trim();
    if (!/^[1-9]\d*$/.test(id)) throw new Error(`release ${tag} returned an invalid database ID`);
    resource = `${releases}/${id}`;
    result = tryRun("gh", ["api", resource]);
  }
  if (result.status !== 0) {
    throw new Error(`gh api ${resource} failed\n${result.stderr}`);
  }
  const release = JSON.parse(result.stdout);
  return {
    id: release.id,
    draft: Boolean(release.draft),
    prerelease: Boolean(release.prerelease),
    publishedAt: release.published_at ?? null,
    assets: (release.assets ?? []).map((asset) => ({
      name: asset.name,
      size: asset.size,
      digest: asset.digest ?? null,
    })),
  };
}

/** Download every asset of a release (draft or published) into dir. */
export function downloadReleaseAssets(tag, dir, repo = GITHUB_REPOSITORY) {
  run("gh", [
    "release",
    "download",
    tag,
    "--repo",
    repo,
    "--dir",
    dir,
    "--pattern",
    "*",
    "--clobber",
  ]);
}

export function verifyReleaseAssets(tag, assetPaths, repo = GITHUB_REPOSITORY) {
  const output = runCapture("gh", [
    "release",
    "view",
    tag,
    "--repo",
    repo,
    "--json",
    "assets",
    "--jq",
    ".assets[].name",
  ]);
  const uploaded = new Set(output.split("\n").filter(Boolean));
  const missing = assetPaths.map((path) => basename(path)).filter((name) => !uploaded.has(name));
  if (missing.length > 0) {
    throw new Error(`release ${tag} is missing assets after upload: ${missing.join(", ")}`);
  }
}

/**
 * Create a DRAFT release with assets. Drafts are invisible to the public, so
 * an interrupted upload can be deleted and rebuilt without ever exposing a
 * partial asset set. The public flip happens in publishDraft.
 */
export function createDraftRelease({
  tag,
  title,
  prerelease,
  verifyTag,
  notes,
  notesFile,
  assets,
  repo = GITHUB_REPOSITORY,
}) {
  const args = ["release", "create", tag, "--repo", repo, "--draft", "--title", title];
  if (prerelease) {
    args.push("--prerelease");
    // Point the tag at the commit that produced the assets (workflow HEAD),
    // not a hard-coded main tip that may diverge from a feature-branch build.
    const target = process.env.GITHUB_SHA || "HEAD";
    args.push("--target", target);
  }
  if (verifyTag) args.push("--verify-tag");
  if (notesFile) args.push("--notes-file", notesFile);
  else if (notes) args.push("--notes", notes);
  else args.push("--generate-notes");
  run("gh", [...args, ...assets]);
}

/** Flip a draft release to public. No-op when already published. */
export function publishDraft(tag, repo = GITHUB_REPOSITORY) {
  const release = getRelease(tag, repo);
  if (!release) throw new Error(`release ${tag} does not exist; cannot publish`);
  if (!release.draft) {
    process.stdout.write(`release ${tag} already published; skipping draft flip\n`);
    return;
  }
  run("gh", ["release", "edit", tag, "--repo", repo, "--draft=false"]);
}

/**
 * Delete an INCOMPLETE draft so a fresh build can replace it. Refuses to
 * touch published releases; the git tag is preserved (no --cleanup-tag).
 */
export function deleteDraftRelease(tag, repo = GITHUB_REPOSITORY) {
  const release = getRelease(tag, repo);
  if (!release) return;
  if (!release.draft) {
    throw new Error(`refusing to delete published release ${tag}; published assets are immutable`);
  }
  run("gh", ["release", "delete", tag, "--repo", repo, "--yes"]);
}
