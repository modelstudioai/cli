/**
 * Thin wrappers around `gh release` for draft-first publishing and reuse.
 *
 * Immutable-release contract: once a release is public its assets are never
 * replaced. All asset uploads happen while the release is a DRAFT;
 * verifyVersionRelease publishes by verified ID. Re-runs reuse published bytes via
 * downloadReleaseAssets instead of rebuilding (see binary-release.mjs).
 */
import assert from "node:assert/strict";
import { matrixAssetNames } from "./binary-build.mjs";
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
  let lookupId;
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
    lookupId = Number(id);
    if (!/^[1-9]\d*$/.test(id)) throw new Error(`release ${tag} returned an invalid database ID`);
    resource = `${releases}/${id}`;
    result = tryRun("gh", ["api", resource]);
  }
  if (result.status !== 0) {
    throw new Error(`gh api ${resource} failed\n${result.stderr}`);
  }
  const release = JSON.parse(result.stdout);
  assert.equal(release.tag_name, tag);
  assert.ok(Number.isSafeInteger(release.id) && release.id > 0);
  if (lookupId !== undefined) assert.equal(release.id, lookupId);
  assert.equal(typeof release.draft, "boolean");
  assert.equal(typeof release.prerelease, "boolean");
  assert.ok(Array.isArray(release.assets));
  return {
    id: release.id,
    draft: release.draft,
    target: release.target_commitish,
    prerelease: release.prerelease,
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

/**
 * Create a DRAFT release with assets. Drafts are invisible to the public, so
 * an interrupted upload can be deleted and rebuilt without ever exposing a
 * partial asset set. The public flip happens in verifyVersionRelease.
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

// Anchor the draft before the OSS mirror. Never use a second tag lookup to
// choose which release to publish. A channel draft can predate its git tag.
export function verifyVersionRelease(
  plan,
  repo,
  {
    publish = false,
    requireDraft = false,
    expectedId,
    gh = (...args) => JSON.parse(runCapture("gh", args)),
  } = {},
) {
  assert.equal(plan.tag, "v" + plan.version);
  assert.match(plan.source, /^[a-f0-9]{40}$/);
  assert.ok(["stable", "channel"].includes(plan.mode));
  const channel = plan.mode === "channel";
  const api = (path, ...args) => gh("api", "repos/" + repo + "/" + path, ...args);
  const { databaseId } = gh("release", "view", plan.tag, "--repo", repo, "--json", "databaseId");
  assert.ok(Number.isSafeInteger(databaseId) && databaseId > 0);
  if (expectedId !== undefined) assert.equal(databaseId, expectedId, "Release identity changed");
  const path = "releases/" + databaseId;
  function checkSource(ref) {
    const commit = ref.type === "tag" ? api("git/tags/" + ref.sha).object : ref;
    assert.equal(commit.type, "commit");
    assert.equal(commit.sha, plan.source);
  }
  function read() {
    const release = api(path);
    assert.equal(release.id, databaseId);
    assert.equal(release.tag_name, plan.tag);
    assert.equal(release.prerelease, channel);
    assert.equal(typeof release.draft, "boolean");
    if (channel && release.draft) {
      assert.equal(release.target_commitish, plan.source);
      // A retry can encounter a tag created after the draft. Ignore prefix matches.
      const refs = api("git/matching-refs/tags/" + plan.tag);
      const existing = refs.find((entry) => entry.ref === "refs/tags/" + plan.tag);
      if (existing) checkSource(existing.object);
    } else checkSource(api("git/ref/tags/" + plan.tag).object);
    const names = [...matrixAssetNames(plan.version), "SHA256SUMS"];
    assert.equal(release.assets.length, names.length);
    for (const name of names) {
      const asset = release.assets.find((entry) => entry.name === name);
      assert.equal(asset?.state, "uploaded", name);
      assert.match(plan.files["native/" + name], /^[a-f0-9]{64}$/);
      assert.equal(asset.digest, "sha256:" + plan.files["native/" + name], name);
    }
    return release;
  }
  let release = read();
  if (publish && release.draft) {
    api(path, "--method", "PATCH", "-F", "draft=false");
    release = read();
  }
  assert.equal(release.draft, requireDraft, "Unexpected release visibility");
  return databaseId;
}

export function deleteDraftRelease(tag, expectedId, repo = GITHUB_REPOSITORY) {
  const release = getRelease(tag, repo);
  assert.ok(
    release?.draft && release.id === expectedId,
    "Refusing to replace a changed or public release",
  );
  run("gh", ["api", "--method", "DELETE", "repos/" + repo + "/releases/" + expectedId]);
}
