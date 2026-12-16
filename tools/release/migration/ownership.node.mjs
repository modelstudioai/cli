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
