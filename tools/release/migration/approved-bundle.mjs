import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ALL_PACKAGES, tarballFileName } from "../lib/packages.mjs";
import { matrixAssetNames } from "../lib/binary-build.mjs";
import { rollingManifestFileName } from "../lib/binary-options.mjs";
import { authorize, inspectNative } from "./prepared.mjs";

// Only an active approved review on the current head of a dedicated receipt PR
// attests the approval file. Reviewer IDs and repo come from deployment policy.
export function authenticatedReceipt(
  repo,
  pr,
  allowedIds,
  api = (path) => JSON.parse(execFileSync("gh", ["api", path])),
  reconciliation = false,
) {
  assert.match(repo, /^[\w.-]+\/[\w.-]+$/);
  assert.ok(Number.isSafeInteger(pr) && pr > 0);
  const base = "repos/" + repo,
    pull = api(base + "/pulls/" + pr);
  assert.equal(pull.state, "open");
  assert.equal(pull.base.ref, "main");
  assert.equal(pull.head.repo.full_name, repo);
  assert.match(pull.head.sha, /^[a-f0-9]{40}$/);
  const prefix = base + "/pulls/" + pr + "/reviews?per_page=100&page=";
  const decisions = new Map();
  for (let page = 1; ; page++) {
    const rows = api(prefix + page);
    for (const review of rows) {
      if (review.user.id === pull.user.id || !allowedIds.includes(review.user.id)) continue;
      if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state))
        decisions.set(review.user.id, review);
    }
    if (rows.length < 100) break;
  }
  assert.ok(![...decisions.values()].some((r) => r.state === "CHANGES_REQUESTED"));
  const review = [...decisions.values()].find(
    (r) => r.state === "APPROVED" && r.commit_id === pull.head.sha,
  );
  assert.ok(review, "Missing independent approval of this receipt commit");
  const file = api(
    base +
      (reconciliation
        ? "/contents/oss-reconciliation.json?ref="
        : "/contents/release-approval.json?ref=") +
      pull.head.sha,
  );
  assert.equal(file.type, "file");
  const binding = JSON.parse(Buffer.from(file.content, "base64"));
  assert.equal(binding.repository, repo);
  assert.equal(binding.decision, reconciliation ? "reconcile-oss" : "approve");
  return {
    ...binding,
    reviewer: review.user.id,
    reviewId: review.id,
    reviewCommit: review.commit_id,
  };
}
export function verifyApprovedBundle(dir, receipt, source, allowedIds, now = Date.now()) {
  const bytes = readFileSync(join(dir, "manifest.json"));
  const plan = authorize(bytes, receipt, source, allowedIds, now);
  assert.equal(plan.schema, 1);
  assert.equal(plan.tag, "v" + plan.version);
  const native = [
    ...matrixAssetNames(plan.version),
    "SHA256SUMS",
    rollingManifestFileName(plan.mode),
  ];
  const npm = ALL_PACKAGES.map((p) => tarballFileName(p.name, plan.version));
  assert.deepEqual(readdirSync(dir).sort(), [
    "CHANGELOG.md",
    "CHANGELOG.zh.md",
    "manifest.json",
    "native",
    "npm",
  ]);
  for (const [sub, expected] of Object.entries({ native, npm })) {
    assert.ok(lstatSync(join(dir, sub)).isDirectory());
    assert.deepEqual(readdirSync(join(dir, sub)).sort(), [...expected].sort());
  }
  const paths = [
    ...npm.map((f) => "npm/" + f),
    ...native.map((f) => "native/" + f),
    "CHANGELOG.md",
    "CHANGELOG.zh.md",
  ];
  assert.deepEqual(Object.keys(plan.files).sort(), paths.sort());
  for (const f of paths) {
    assert.ok(lstatSync(join(dir, f)).isFile());
    assert.equal(
      createHash("sha256")
        .update(readFileSync(join(dir, f)))
        .digest("hex"),
      plan.files[f],
      f,
    );
  }
  inspectNative(join(dir, "native"), plan.version, plan.mode);
  return plan;
}
