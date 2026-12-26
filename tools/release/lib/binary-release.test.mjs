import { afterEach, describe, expect, test } from "vite-plus/test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { matrixAssetNames } from "./binary-build.mjs";

const fixtures = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
  delete process.env.TEST_RELEASE_STATE;
  delete globalThis.__releaseCalls;
});

const VERSION = "1.2.0";
const TAG = `v${VERSION}`;
const WINDOWS_ZIP = `bl-${VERSION}-windows-x64.zip`;
const LINUX_ZIP = `bl-${VERSION}-linux-x64.zip`;

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function assetBytes(marker, name) {
  return Buffer.from(`${marker}:${name}`);
}

// The copied tree keeps the real pure helpers (matrixAssetNames,
// writeChannelManifest, …) in binary-build-real.mjs; only buildBinaryArtifacts
// and the gh / OSS side effects are stubbed. No test compiles or touches GitHub.
function writeStubModules(root) {
  cpSync(
    join(root, "tools/release/lib/binary-build.mjs"),
    join(root, "tools/release/lib/binary-build-real.mjs"),
  );
  writeFileSync(
    join(root, "tools/release/lib/test-fixture.mjs"),
    `import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  matrixAssetNames,
  writeChannelManifest,
  BINARY_TARGETS,
  binaryAssetName,
  binaryTarAssetName,
  binaryInnerName,
  unixTarTarget,
} from "./binary-build-real.mjs";
export function assetBytes(marker, name) {
  return Buffer.from(marker + ":" + name);
}
export function fixtureSums(version, marker) {
  const lines = matrixAssetNames(version).map(
    (name) => createHash("sha256").update(assetBytes(marker, name)).digest("hex") + "  " + name,
  );
  return Buffer.from(lines.join("\\n") + "\\n");
}
export function writeFixtureAssets(dir, version, marker, mode) {
  mkdirSync(dir, { recursive: true });
  for (const name of matrixAssetNames(version)) {
    writeFileSync(join(dir, name), assetBytes(marker, name));
  }
  writeFileSync(join(dir, "SHA256SUMS"), fixtureSums(version, marker));
  const artifacts = BINARY_TARGETS.map((target) => {
    const fileName = binaryAssetName(version, target);
    const artifact = {
      os: target.os,
      arch: target.arch,
      fileName,
      sha256: createHash("sha256").update(assetBytes(marker, fileName)).digest("hex"),
      innerName: binaryInnerName(version, target),
    };
    if (unixTarTarget(target)) {
      artifact.tarFileName = binaryTarAssetName(version, target);
      artifact.tarSha256 = createHash("sha256")
        .update(assetBytes(marker, artifact.tarFileName))
        .digest("hex");
    }
    return artifact;
  });
  writeChannelManifest(dir, version, artifacts, mode);
}
`,
  );
  writeFileSync(
    join(root, "tools/release/lib/binary-build.mjs"),
    `export * from "./binary-build-real.mjs";
import { writeFixtureAssets } from "./test-fixture.mjs";
export function buildBinaryArtifacts(options) {
  globalThis.__releaseCalls.push(["build", options.mode]);
  writeFixtureAssets(options.outdir, ${JSON.stringify(VERSION)}, "fresh", options.mode);
}
`,
  );
  writeFileSync(
    join(root, "tools/release/lib/gh-release.mjs"),
    `import { createHash } from "node:crypto";
import { basename } from "node:path";
import { matrixAssetNames } from "./binary-build-real.mjs";
import { assetBytes, fixtureSums, writeFixtureAssets } from "./test-fixture.mjs";
export const GITHUB_REPOSITORY = "example/lab";
export function ensureGh() {}
function remoteAssets(marker, omit) {
  const names = [...matrixAssetNames(${JSON.stringify(VERSION)}), "SHA256SUMS"].filter(
    (name) => !omit.includes(name),
  );
  return names.map((name) => {
    const bytes =
      name === "SHA256SUMS"
        ? fixtureSums(${JSON.stringify(VERSION)}, marker)
        : assetBytes(marker, name);
    return {
      name,
      size: bytes.length,
      digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
    };
  });
}
export function getRelease(tag) {
  const state = process.env.TEST_RELEASE_STATE || "none";
  globalThis.__releaseCalls.push(["getRelease", tag, state]);
  if (state === "none") return null;
  const published = {
    id: 1,
    draft: false,
    prerelease: false,
    publishedAt: "2026-12-09T07:22:02Z",
  };
  if (state === "published-complete") return { ...published, assets: remoteAssets("published", []) };
  if (state === "published-incomplete")
    return { ...published, assets: remoteAssets("published", [${JSON.stringify(WINDOWS_ZIP)}]) };
  if (state === "draft-complete")
    return { id: 1, draft: true, prerelease: false, publishedAt: null, assets: remoteAssets("published", []) };
  if (state === "draft-incomplete")
    return { id: 1, draft: true, prerelease: false, publishedAt: null, assets: remoteAssets("published", ["SHA256SUMS"]) };
  throw new Error("unknown TEST_RELEASE_STATE " + state);
}
export function downloadReleaseAssets(tag, dir) {
  globalThis.__releaseCalls.push(["download", tag]);
  writeFixtureAssets(dir, ${JSON.stringify(VERSION)}, "published", "stable");
}
export function createDraftRelease(options) {
  globalThis.__releaseCalls.push([
    "createDraft",
    options.tag,
    Boolean(options.prerelease),
    Boolean(options.verifyTag),
    options.assets.map((path) => basename(path)),
  ]);
}
export function publishDraft(tag) {
  globalThis.__releaseCalls.push(["publishDraft", tag]);
}
export function deleteDraftRelease(tag) {
  globalThis.__releaseCalls.push(["deleteDraft", tag]);
}
export function verifyReleaseAssets(tag) {
  globalThis.__releaseCalls.push(["verify", tag]);
}
`,
  );
  writeFileSync(
    join(root, "tools/release/lib/oss-direct-upload.mjs"),
    `export async function mirrorReleaseAssetsToOss({ plans, dryRun }) {
  if (dryRun) return { uploaded: 0, skipped: false };
  globalThis.__releaseCalls.push([
    "mirror",
    plans.map((plan) => ({ tag: plan.tag, names: plan.paths.map((path) => path.split("/").pop()) })),
  ]);
  return { uploaded: plans.length, skipped: false };
}
export async function syncStaticFilesToOss({ dryRun }) {
  if (dryRun) return { uploaded: 0, skipped: false };
  globalThis.__releaseCalls.push(["static"]);
  return { uploaded: 2, skipped: false };
}
export async function maintainReleaseManifest({ tag, dryRun }) {
  if (dryRun) return { updated: false, latest: null };
  globalThis.__releaseCalls.push(["manifest", tag]);
  return { updated: true, latest: ${JSON.stringify(VERSION)} };
}
`,
  );
}

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "binary-release-test-"));
  fixtures.push(root);
  cpSync(new URL("./", import.meta.url), join(root, "tools/release/lib"), { recursive: true });
  mkdirSync(join(root, "packages/cli"), { recursive: true });
  writeFileSync(
    join(root, "packages/cli/package.json"),
    JSON.stringify({ name: "bailian-cli", version: VERSION }),
  );
  writeFileSync(join(root, "CHANGELOG.md"), `## [${VERSION}]\n- fixture entry\n`);
  writeFileSync(join(root, "CHANGELOG.zh.md"), `## [${VERSION}]\n- fixture entry\n`);
  writeStubModules(root);
  globalThis.__releaseCalls = [];
  const moduleUrl = pathToFileURL(join(root, "tools/release/lib/binary-release.mjs")).href;
  const binaryRelease = await import(moduleUrl);
  return { root, binaryRelease, dir: join(root, "dist-bin") };
}

function callKinds() {
  return globalThis.__releaseCalls.map((call) => call[0]);
}

function findCall(kind) {
  return globalThis.__releaseCalls.find((call) => call[0] === kind);
}

describe("binary-release immutable contract", () => {
  test("published complete release is reused verbatim: no rebuild, no re-upload", async () => {
    const { binaryRelease, dir } = await setup();
    process.env.TEST_RELEASE_STATE = "published-complete";
    const result = await binaryRelease.releaseBinaryArtifacts({ mode: "stable" });
    expect(result.reused).toBe(true);
    const kinds = callKinds();
    expect(kinds).toContain("download");
    for (const forbidden of ["build", "createDraft", "publishDraft", "deleteDraft"]) {
      expect(kinds).not.toContain(forbidden);
    }
    expect(readFileSync(join(dir, LINUX_ZIP), "utf-8")).toBe(`published:${LINUX_ZIP}`);
    const mirror = findCall("mirror");
    expect(mirror[1][0].tag).toBe(TAG);
    const byName = (left, right) => left.localeCompare(right);
    expect([...mirror[1][0].names].sort(byName)).toEqual(
      [...matrixAssetNames(VERSION), "SHA256SUMS"].sort(byName),
    );
    const manifest = JSON.parse(readFileSync(join(dir, "latest.json"), "utf-8"));
    expect(manifest.version).toBe(VERSION);
    expect(manifest.releasedAt).toBe("2026-12-09T07:22:02Z");
    expect(manifest.assets["linux-x64"].sha256).toBe(sha256(assetBytes("published", LINUX_ZIP)));
  });

  test("complete draft is reused and flipped public only after the OSS mirror", async () => {
    const { binaryRelease } = await setup();
    process.env.TEST_RELEASE_STATE = "draft-complete";
    const result = await binaryRelease.releaseBinaryArtifacts({ mode: "stable" });
    expect(result.reused).toBe(true);
    const kinds = callKinds();
    expect(kinds).toContain("download");
    expect(kinds).toContain("publishDraft");
    for (const forbidden of ["build", "createDraft", "deleteDraft"]) {
      expect(kinds).not.toContain(forbidden);
    }
    expect(kinds.indexOf("mirror")).toBeLessThan(kinds.indexOf("publishDraft"));
  });

  test("incomplete draft is deleted and rebuilt from scratch", async () => {
    const { binaryRelease, dir } = await setup();
    process.env.TEST_RELEASE_STATE = "draft-incomplete";
    await binaryRelease.releaseBinaryArtifacts({ mode: "stable" });
    const kinds = callKinds();
    for (const expected of ["deleteDraft", "build", "createDraft", "publishDraft"]) {
      expect(kinds).toContain(expected);
    }
    expect(kinds).not.toContain("download");
    expect(kinds.indexOf("deleteDraft")).toBeLessThan(kinds.indexOf("build"));
    expect(kinds.indexOf("createDraft")).toBeLessThan(kinds.indexOf("mirror"));
    expect(kinds.indexOf("mirror")).toBeLessThan(kinds.indexOf("publishDraft"));
    expect(readFileSync(join(dir, LINUX_ZIP), "utf-8")).toBe(`fresh:${LINUX_ZIP}`);
  });

  test("incomplete published release fails loudly without touching anything", async () => {
    const { binaryRelease } = await setup();
    process.env.TEST_RELEASE_STATE = "published-incomplete";
    await expect(binaryRelease.releaseBinaryArtifacts({ mode: "stable" })).rejects.toThrow(
      /immutable/,
    );
    expect(callKinds()).toEqual(["getRelease"]);
  });

  test("fresh stable build lands in a draft and flips public after the mirror", async () => {
    const { binaryRelease } = await setup();
    process.env.TEST_RELEASE_STATE = "none";
    await binaryRelease.releaseBinaryArtifacts({ mode: "stable" });
    const kinds = callKinds();
    for (const expected of ["build", "createDraft", "verify", "mirror", "publishDraft"]) {
      expect(kinds).toContain(expected);
    }
    expect(kinds).not.toContain("download");
    expect(kinds).not.toContain("deleteDraft");
    const createDraft = findCall("createDraft");
    expect(createDraft[1]).toBe(TAG);
    expect(createDraft[2]).toBe(false);
    expect(createDraft[3]).toBe(true);
    expect(createDraft[4]).not.toContain("latest.json");
    expect(kinds.indexOf("mirror")).toBeLessThan(kinds.indexOf("publishDraft"));
  });

  test("fresh channel build creates a prerelease draft without a rolling GitHub release", async () => {
    const { binaryRelease, dir } = await setup();
    process.env.TEST_RELEASE_STATE = "none";
    const result = await binaryRelease.releaseBinaryArtifacts({ mode: "channel", channel: "mcp" });
    expect(result.channel).toBe("mcp");
    const createDraft = findCall("createDraft");
    expect(createDraft[2]).toBe(true);
    expect(createDraft[3]).toBe(false);
    expect(createDraft[4]).not.toContain("sync-release.json");
    expect(readFileSync(join(dir, "sync-release.json"), "utf-8")).toContain(VERSION);
  });

  test("skip-build uses prebuilt artifacts when no release exists", async () => {
    const { root, binaryRelease, dir } = await setup();
    process.env.TEST_RELEASE_STATE = "none";
    const fixtureUrl = pathToFileURL(join(root, "tools/release/lib/test-fixture.mjs")).href;
    const fixture = await import(fixtureUrl);
    fixture.writeFixtureAssets(dir, VERSION, "local", "stable");
    await binaryRelease.releaseBinaryArtifacts({ mode: "stable", skipBuild: true });
    const kinds = callKinds();
    expect(kinds).not.toContain("build");
    expect(kinds).toContain("createDraft");
    expect(readFileSync(join(dir, LINUX_ZIP), "utf-8")).toBe(`local:${LINUX_ZIP}`);
  });

  test("dry-run plans without gh, build, or OSS writes", async () => {
    const { binaryRelease } = await setup();
    process.env.TEST_RELEASE_STATE = "none";
    const result = await binaryRelease.releaseBinaryArtifacts({ mode: "stable", dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(globalThis.__releaseCalls).toEqual([]);
  });

  test("finalizeRollingPointers stable maintains the manifest for the version tag", async () => {
    const { binaryRelease } = await setup();
    await binaryRelease.finalizeRollingPointers({ mode: "stable", version: VERSION });
    expect(findCall("manifest")[1]).toBe(TAG);
  });

  test("finalizeRollingPointers channel mirrors sync-release.json at the OSS root", async () => {
    const { root, binaryRelease, dir } = await setup();
    const fixtureUrl = pathToFileURL(join(root, "tools/release/lib/test-fixture.mjs")).href;
    const fixture = await import(fixtureUrl);
    fixture.writeFixtureAssets(dir, VERSION, "fresh", "channel");
    await binaryRelease.finalizeRollingPointers({ mode: "channel", version: VERSION });
    expect(findCall("mirror")[1]).toEqual([{ tag: "", names: ["sync-release.json"] }]);
  });
});
