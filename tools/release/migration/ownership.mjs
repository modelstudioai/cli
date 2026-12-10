import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";

// Both entry points must acquire this claim before their first destination write.
// Retries use the identical tag object. Git refuses to update an existing tag
// without force. A transport error is resolved by reading the authoritative ref.
export function claimRelease(remote, { version, source, owner, digest }, reserve) {
  assert.match(version, /^(?:\d+\.\d+\.\d+|0\.0\.0-beta-[a-f0-9]{7}-\d{12})$/);
  assert.match(source, /^[a-f0-9]{40}$/);
  assert.ok(["manual", "prepared"].includes(owner));
  if (owner === "prepared") assert.match(digest, /^[a-f0-9]{64}$/);
  else assert.equal(digest, null);
  const name = "release-ownership/" + version;
  const ref = "refs/tags/" + name;
  const metadata = JSON.stringify({ version, source, owner, digest });
  const object = execFileSync("git", ["mktag"], {
    encoding: "utf8",
    input:
      "object " +
      source +
      "\ntype commit\ntag " +
      name +
      "\ntagger Release ownership <release@invalid.example> 1 +0000\n\n" +
      metadata +
      "\n",
  }).trim();
  if (reserve) {
    const existing = execFileSync("git", ["ls-remote", "--refs", remote, ref], {
      encoding: "utf8",
    }).trim();
    assert.ok(
      !existing || existing === object + "\t" + ref,
      "Version already owned by a different release",
    );
    reserve();
  }
  const push = spawnSync("git", ["push", "--no-follow-tags", remote, object + ":" + ref], {
    encoding: "utf8",
  });
  const found = execFileSync("git", ["ls-remote", "--refs", remote, ref], { encoding: "utf8" })
    .trim()
    .split(/\s+/);
  assert.ok(
    found[0] === object && found[1] === ref,
    push.status === 0
      ? "Ownership could not be confirmed"
      : "Release already claimed or claim failed",
  );
  return ref;
}
