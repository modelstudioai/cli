import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { matrixAssetNames } from "../lib/binary-build.mjs";
import { verifyVersionRelease } from "../lib/gh-release.mjs";
import { previousPointers, checkPointers, publishCdn } from "./stable-pointers.mjs";

const plan = { mode: "stable", version: "2.3.0", source: "a".repeat(40), tag: "v2.3.0", files: {} };
const hash = (value) => createHash("sha256").update(value).digest("hex");
const manifest = (version) => Buffer.from(JSON.stringify({ version }));
const assets = [...matrixAssetNames(plan.version), "SHA256SUMS"].map((name) => {
  plan.files["native/" + name] = hash(name);
  return { name, digest: "sha256:" + hash(name), state: "uploaded" };
});
void test("seal only the reviewed draft with all nine archives and sums, tolerate a lost publication response", () => {
  const pristine = { id: 23, tag_name: plan.tag, draft: true, prerelease: false, assets };
  let writes = 0,
    release = structuredClone(pristine),
    source = plan.source;
  const gh = (cmd, path, ...args) => {
    if (cmd === "release") return { databaseId: 23 };
    if (path.endsWith("git/ref/tags/" + plan.tag))
      return { object: { type: "commit", sha: source } };
    assert.ok(path.endsWith("/releases/23"));
    if (args.length) {
      assert.deepEqual(args, ["--method", "PATCH", "-F", "draft=false"]);
      writes++;
      release.draft = false;
    }
    return release;
  };
  const verify = (publish = true) => verifyVersionRelease(plan, "example/cli", { publish, gh });
  assert.throws(() => verify(false));
  for (const invalid of [
    { id: 1 },
    { tag_name: "v2.0.0" },
    { prerelease: true },
    { assets: assets.slice(1) },
    { assets: [{ ...assets[0], digest: "bad" }, ...assets.slice(1)] },
    { assets: [{ ...assets[0], state: "open" }, ...assets.slice(1)] },
  ]) {
    release = { ...pristine, ...invalid };
    assert.throws(() => verify());
  }
  release = structuredClone(pristine);
  source = "b".repeat(40);
  assert.throws(() => verify());
  source = plan.source;
  assert.equal(writes, 0);
  verify();
  verify();
  verify(false);
  assert.equal(writes, 1);
});
void test("stable CDN requires both predecessor bytes before activation and both approved bytes for completion", async () => {
  const old = manifest("2.2.0"),
    next = manifest(plan.version);
  let first = old,
    second = old,
    writes = 0;
  const read = async (key) => (key === "release/latest.json" ? first : second);
  const oss = { predecessor: await previousPointers(plan, read) };
  const activate = () =>
    publishCdn("/bundle", plan, oss, read, async (opts) => {
      writes++;
      assert.deepEqual(opts, {
        strict: true,
        maxRetries: 0,
        tag: plan.tag,
        channelJsonPath: "/bundle/native/latest.json",
      });
      first = next;
    });
  second = manifest("2.1.0");
  await assert.rejects(() => previousPointers(plan, read));
  await assert.rejects(activate);
  for (const v of ["2.3.0", "2.4.0", "not-a-version"]) {
    first = second = manifest(v);
    await assert.rejects(() => previousPointers(plan, read));
    await assert.rejects(activate);
  }
  assert.equal(writes, 0);
  first = second = old;
  await activate();
  await assert.rejects(() => checkPointers(hash(next), read));
  await assert.rejects(activate);
  second = next;
  await checkPointers(hash(next), read);
  assert.equal(writes, 1);
});
