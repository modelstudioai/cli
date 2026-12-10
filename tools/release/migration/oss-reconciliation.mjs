import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { matrixAssetNames } from "../lib/binary-build.mjs";
import { requireOwner } from "./repository-ledger.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
// The release origin is documented in packages/core/src/install/cdn.ts.
// OSS_STATIC_PREFIX is independently configured at FC and has no attested
// public origin/path in this repository. Never infer it from a prepare ticket.
export async function readPublicObject(key) {
  assert.ok(
    !key.startsWith("static/"),
    "Trusted public OSS_STATIC_PREFIX read mapping is unavailable",
  );
  assert.match(key, /^release\/(?:[a-zA-Z0-9.-]+\/)?[a-zA-Z0-9.-]+$/);
  assert.ok(key.split("/").every((s) => s !== "." && s !== ".."));
  const response = await fetch("https://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/" + key, {
    method: "GET",
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    signal: AbortSignal.timeout(120000),
  });
  assert.equal(response.status, 200);
  return Buffer.from(await response.arrayBuffer());
}
export function approvalBinding(pr, receipt) {
  return {
    pr,
    commit: receipt.reviewCommit,
    reviewId: receipt.reviewId,
    artifactId: receipt.artifactId,
    artifactDigest: receipt.artifactDigest,
  };
}
export async function reconcileOss({ ledger, id, plan, dir, approval, review, read, validate }) {
  const previous = requireOwner(ledger.read(), id);
  assert.ok(previous.github && !previous.done && previous.oss?.complete === false);
  assert.deepEqual(previous.oss.approval, approval);
  assert.deepEqual(review.target, {
    id,
    approval,
    execution: previous.oss.execution,
    status: "pending",
  });
  const proofs = {};
  const pointer = plan.mode === "channel" ? "sync-release.json" : "latest.json";
  assert.equal(JSON.parse(readFileSync(join(dir, "native", pointer))).version, plan.version);
  const files = [
    ...matrixAssetNames(plan.version)
      .concat("SHA256SUMS")
      .map((name) => ["release/" + plan.tag + "/" + name, "native/" + name]),
    ...["CHANGELOG.md", "CHANGELOG.zh.md"].map((name) => ["static/" + name, name]),
    ...[pointer, ...(plan.mode === "stable" ? ["manifest.json"] : [])].map((name) => [
      "release/" + name,
      "native/" + pointer,
    ]),
  ];
  for (const [key, file] of files) {
    const bytes = await read(key);
    const expected = plan.files[file];
    assert.match(expected, /^[a-f0-9]{64}$/);
    assert.equal(sha(bytes), expected, "Remote bytes differ: " + key);
    proofs[key] = expected;
  }
  await validate(); // Recheck both reviews, run and source immediately before CAS.
  ledger.change((current) => {
    assert.deepEqual(current, previous, "Release changed during reconciliation");
    return {
      ...current,
      oss: {
        ...current.oss,
        complete: true,
        reconciliation: { pr: review.pr, commit: review.commit, reviewId: review.reviewId, proofs },
      },
    };
  }, id.source);
}
