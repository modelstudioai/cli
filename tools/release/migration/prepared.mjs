import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { runCheck } from "../check.mjs";
import { compareVersions } from "../release-policy.mjs";
import {
  ALL_PACKAGES,
  ROOT,
  readPackageJson,
  packageJsonPath,
  writePackageJson,
  tarballFileName,
} from "../lib/packages.mjs";
import {
  normalizeModeChannel,
  rollingManifestFileName,
  rollingManifestChannelId,
} from "../lib/binary-options.mjs";
import {
  buildBinaryArtifacts,
  matrixAssetNames,
  BINARY_TARGETS,
  binaryInnerName,
  binaryAssetName,
  binaryTarAssetName,
  unixTarTarget,
} from "../lib/binary-build.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { cwd: ROOT });
export function versionFor(mode, channel, stable, source, created) {
  normalizeModeChannel(mode, channel);
  assert.match(source, /^[a-f0-9]{40}$/);
  assert.match(stable, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.ok(Number.isSafeInteger(created));
  if (mode === "stable") {
    assert.ok(!channel);
    return stable;
  }
  return (
    "0.0.0-beta-" +
    source.slice(0, 7) +
    "-" +
    new Date(created).toISOString().slice(0, 16).replace(/[-T:]/g, "")
  );
}
// Callers obtain receipts from GitHub via agent-authorization (or legacy review).
// Never infer a decision from fields inside the downloaded bundle.
export function authorize(bytes, receipt, current, reviewers, now) {
  const plan = JSON.parse(bytes);
  assert.equal(receipt.digest, "sha256:" + hash(bytes));
  assert.equal(plan.source, current);
  assert.equal(receipt.source, current);
  if (receipt.decision === "gate") {
    const auth = receipt.authorization;
    assert.equal(plan.mode, "stable");
    assert.equal(plan.version, receipt.version);
    assert.ok(Number.isSafeInteger(auth.initiator) && auth.initiator > 0);
    assert.ok(Number.isSafeInteger(auth.startId) && auth.startId > 0);
    assert.match(auth.candidate, /^[a-f0-9]{40}$/);
    assert.match(auth.published, /^[a-f0-9]{40}$/);
    compareVersions(auth.previous, plan.version, auth.policy);
    if (auth.policy === "major") {
      assert.ok(reviewers.includes(auth.reviewer));
      assert.ok(Number.isSafeInteger(auth.reviewId) && auth.reviewId > 0);
      assert.match(auth.reference, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
    } else assert.equal(auth.policy, "automatic");
  } else {
    assert.equal(receipt.decision, "approve");
    assert.ok(reviewers.includes(receipt.reviewer));
  }
  assert.ok(Number.isSafeInteger(now) && Number.isSafeInteger(plan.expires) && now < plan.expires);
  return plan;
}
export function inspectNative(dir, version, mode) {
  const pointer = rollingManifestFileName(mode);
  const read = (name) => readFileSync(join(dir, name));
  const hashes = new Map(matrixAssetNames(version).map((name) => [name, hash(read(name))]));
  const sums = [...hashes].map(([file, digest]) => digest + "  " + file).join("\n") + "\n";
  assert.equal(read("SHA256SUMS").toString(), sums);
  const p = JSON.parse(read(pointer));
  assert.equal(p.name, "bailian-cli");
  assert.equal(p.version, version);
  assert.equal(p.channel, rollingManifestChannelId(mode));
  const assets = {};
  for (const t of BINARY_TARGETS) {
    const file = binaryAssetName(version, t);
    const asset = { file, sha256: hashes.get(file), inner: binaryInnerName(version, t) };
    if (unixTarTarget(t)) {
      asset.tar = binaryTarAssetName(version, t);
      asset.tarSha256 = hashes.get(asset.tar);
    }
    assets[t.os + "-" + t.arch] = asset;
  }
  assert.deepEqual(p.assets, assets);
  return [...hashes.keys(), "SHA256SUMS", pointer];
}
async function prepare(mode, channel, source, output) {
  assert.equal(git("rev-parse", "HEAD").toString().trim(), source);
  assert.equal(git("status", "--porcelain").toString(), "", "Use a clean disposable checkout");
  assert.ok(output !== ROOT && !output.startsWith(ROOT + sep) && !existsSync(output));
  const created = Date.now(),
    stable = readPackageJson(ALL_PACKAGES[0]).version;
  const version = versionFor(mode, channel, stable, source, created);
  const originals = ALL_PACKAGES.map((pkg) => [
    packageJsonPath(pkg),
    readFileSync(packageJsonPath(pkg)),
  ]);
  const stage = mkdtempSync(join(dirname(output), ".release-"));
  try {
    for (const pkg of ALL_PACKAGES) assert.equal(readPackageJson(pkg).version, stable);
    if (mode === "channel")
      for (const pkg of ALL_PACKAGES) writePackageJson(pkg, { ...readPackageJson(pkg), version });
    await runCheck({ channel: mode === "channel", archiveDir: join(stage, "npm") });
    const temp = join(stage, "compile");
    buildBinaryArtifacts({ mode, channel, outdir: temp });
    mkdirSync(join(stage, "native"));
    const native = inspectNative(temp, version, mode);
    for (const file of native) copyFileSync(join(temp, file), join(stage, "native", file));
    rmSync(temp, { recursive: true });
    const files = native.map((n) => "native/" + n);
    for (const pkg of ALL_PACKAGES) {
      const file = "npm/" + tarballFileName(pkg.name, version);
      const packed = JSON.parse(
        execFileSync("tar", ["-xOf", join(stage, file), "package/package.json"]),
      );
      assert.equal(packed.name, pkg.name);
      assert.equal(packed.version, version);
      files.push(file);
    }
    for (const name of ["CHANGELOG.md", "CHANGELOG.zh.md"]) {
      const bytes = git("show", source + ":" + name);
      assert.equal(bytes.toString().match(/^##\s+\[([^\]]+)\]/m)?.[1], stable);
      writeFileSync(join(stage, name), bytes);
      files.push(name);
    }
    const manifest = {
      schema: 1,
      source,
      tree: git("rev-parse", "HEAD^{tree}").toString().trim(),
      mode,
      channel,
      version,
      created,
      expires: created + 7 * 86400000,
      tag: "v" + version,
      distTag: channel ?? "latest",
      prerelease: mode === "channel",
      files: Object.fromEntries(files.map((f) => [f, hash(readFileSync(join(stage, f)))])),
    };
    const bytes = JSON.stringify(manifest, null, 2) + "\n";
    writeFileSync(join(stage, "manifest.json"), bytes);
    renameSync(stage, output);
    console.log("sha256:" + hash(bytes));
  } finally {
    if (mode === "channel") for (const [path, bytes] of originals) writeFileSync(path, bytes);
    rmSync(stage, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [mode, channel, source, out] = process.argv.slice(2);
  await prepare(mode, channel === "-" ? null : channel, source, resolve(out));
}
