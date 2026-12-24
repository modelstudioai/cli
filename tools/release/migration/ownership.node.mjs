import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { claimRelease } from "./ownership.mjs";
test("local bare remote preserves owner across processes and rejects conflicting manifest", (t) => {
  const remote = mkdtempSync(join(tmpdir(), "release-claim-"));
  t.after(() => rmSync(remote, { recursive: true, force: true }));
  execFileSync("git", ["init", "--bare", "--quiet", remote]);
  // Use a standalone commit so the fixture works in CI shallow checkouts.
  const tree = execFileSync("git", ["mktree"], { input: "", encoding: "utf8" }).trim();
  const source = execFileSync(
    "git",
    [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=test@invalid.example",
      "commit-tree",
      tree,
      "-m",
      "release ownership fixture",
    ],
    { encoding: "utf8" },
  ).trim();
  const claim = { version: "2.21.0", source, owner: "prepared", digest: "a".repeat(64) };
  const beta = { version: "2.21.0-beta.358", source, owner: "manual", digest: null, runId: "9001" };
  assert.throws(() => claimRelease(remote, { ...beta, requireExisting: true }), /missing/i);
  const betaRef = claimRelease(remote, beta);
  assert.equal(claimRelease(remote, { ...beta, requireExisting: true }), betaRef);
  assert.throws(() => claimRelease(remote, { ...beta, runId: "9002" }));
  assert.throws(() => claimRelease(remote, { ...beta, runId: undefined }));
  assert.throws(() => claimRelease(remote, { ...beta, version: "2.21.0-beta.01" }));
  // Publish shares a single CDN pointer even between branches with different base versions.
  const publishTag = (version) =>
    execFileSync("git", ["push", "--quiet", remote, source + ":refs/tags/v" + version]);
  publishTag("3.0.0-beta.99");
  publishTag(beta.version);
  assert.equal(claimRelease(remote, { ...beta, requireExisting: true }), betaRef);
  publishTag("2.21.0-beta.359");
  assert.throws(() => claimRelease(remote, { ...beta, version: "2.21.0-beta.359" }), /missing/i);
  assert.throws(() => claimRelease(remote, { ...beta, requireExisting: true }), /newer beta/i);
  publishTag("2.20.0-beta.1000");
  assert.throws(() => claimRelease(remote, { ...beta, version: "2.21.0-beta.999" }), /newer beta/i);
  const legacy = { ...beta, version: "0.0.0-beta-abcdef0-202610190900", runId: undefined };
  assert.equal(claimRelease(remote, legacy), "refs/tags/release-ownership/" + legacy.version);
  const ref = claimRelease(remote, claim);
  assert.equal(claimRelease(remote, claim), ref);
  let reserved = false;
  assert.throws(() =>
    claimRelease(remote, { ...claim, digest: "b".repeat(64) }, () => {
      reserved = true;
    }),
  );
  assert.equal(reserved, false);
  assert.throws(() => claimRelease(remote, { ...claim, owner: "manual", digest: null }));
  assert.throws(() => claimRelease(remote, { ...claim, digest: "b".repeat(64) }));
  assert.equal(
    execFileSync("git", ["--git-dir", remote, "rev-parse", ref + "^{}"], {
      encoding: "utf8",
    }).trim(),
    source,
  );
});
