import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { maintainReleaseManifest } from "../lib/oss-direct-upload.mjs";
import { readPublicObject } from "./oss-reconciliation.mjs";
import { compareVersion } from "./promotion.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const keys = ["release/latest.json", "release/manifest.json"];
export async function checkPointers(expected, read = readPublicObject) {
  assert.match(expected, /^[a-f0-9]{64}$/);
  for (const key of keys)
    assert.equal(digest(await read(key)), expected, "Unexpected CDN pointer: " + key);
}
export async function previousPointers(plan, read = readPublicObject) {
  const current = await read(keys[0]);
  const version = JSON.parse(current).version;
  assert.equal(typeof version, "string");
  assert.notEqual(version, plan.version);
  compareVersion("stable", version, plan.version);
  const previous = digest(current);
  assert.equal(digest(await read(keys[1])), previous, "CDN pointers disagree");
  return previous;
}
export async function publishCdn(
  dir,
  plan,
  oss,
  read = readPublicObject,
  finalize = maintainReleaseManifest,
) {
  assert.equal(plan.mode, "stable");
  await checkPointers(oss.predecessor, read);
  await finalize({
    strict: true,
    maxRetries: 0,
    tag: plan.tag,
    channelJsonPath: join(dir, "native", "latest.json"),
  });
}
