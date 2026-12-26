import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";

const numberedBeta = /^\d+\.\d+\.\d+-beta\.([1-9]\d*)$/;

// All branches share sync-release.json. Check published tags under the writer
// lock before resuming an older run, even when the base versions differ.
function checkBetaTags(remote, version, runNumber, ref, object, requireExisting) {
  const refs = execFileSync("git", ["ls-remote", "--refs", remote, ref, "refs/tags/v*-beta.*"], {
    encoding: "utf8",
  })
    .trim()
    .split("\n");
  let claimed = false;
  let tagged = false;
  for (const line of refs) {
    const [sha, name] = line.split("\t");
    if (name === ref) {
      assert.equal(sha, object, "Version already owned by a different release");
      claimed = true;
    } else if (name?.startsWith("refs/tags/v")) {
      const tag = name.slice("refs/tags/v".length);
      const match = numberedBeta.exec(tag);
      if (match && BigInt(match[1]) > BigInt(runNumber)) {
        throw new Error(`A newer beta (${tag}) already exists. Start a new Publish run.`);
      }
      if (tag === version) tagged = true;
    }
  }
  assert.ok(claimed || !(tagged || requireExisting), "Missing ownership for an existing beta");
}

// Both entry points must acquire this claim before their first destination write.
// Retries use the identical tag object. Git refuses to update an existing tag
// without force. A transport error is resolved by reading the authoritative ref.
export function claimRelease(
  remote,
  { version, source, owner, digest, runId, requireExisting },
  reserve,
) {
  // Keep legacy and stable tag objects byte-for-byte identical. For numbered
  // betas only the original Actions run may resume, even on the same commit.
  const beta = numberedBeta.exec(version);
  if (beta) {
    assert.equal(owner, "manual");
    assert.match(runId, /^[1-9]\d*$/, "Missing or invalid GITHUB_RUN_ID");
  } else {
    assert.match(version, /^(?:\d+\.\d+\.\d+|0\.0\.0-beta-[a-f0-9]{7}-\d{12})$/);
    assert.equal(runId, undefined);
  }
  assert.match(source, /^[a-f0-9]{40}$/);
  assert.ok(["manual", "prepared"].includes(owner));
  if (owner === "prepared") assert.match(digest, /^[a-f0-9]{64}$/);
  else assert.equal(digest, null);
  const name = "release-ownership/" + version;
  const ref = "refs/tags/" + name;
  const metadata = JSON.stringify({ version, source, owner, digest, runId });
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
  if (beta) checkBetaTags(remote, version, beta[1], ref, object, requireExisting);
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
