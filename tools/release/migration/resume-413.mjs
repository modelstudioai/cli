// Single-use continuation of the reviewed #413 producer. The original OSS
// job stopped while checking its first static ticket batch, before any PUT.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { makeGithub } from "../release-automation.mjs";
import { verifiedProducerReceipt } from "./agent-authorization.mjs";
import { matrixAssetNames } from "../lib/binary-build.mjs";
import { readPublicObject } from "./oss-reconciliation.mjs";
const prior = "49575575928/1";
const priorSha = "7966caa7157a5a74d0297b05218a48b9224569ba";
const source = "b4ed305ab2745019a4693c4675798c1385ae5d3a";
const tag = "v2.23.0";
const approval = {
  pr: 413,
  runId: 49564278259,
  attempt: 1,
  reviewId: 6352726416,
  commit: "2301e0666f82341dd80ccfe10bf2f0368be5f7a9",
  artifactId: 16890823802,
  artifactDigest: "sha256:dbe16e5fd52275df7f545fab8dec2b460e563a6e4f15c384e7dd0212a682c337",
};
const digest = "57bc93e76430990eafd082765a9b969ccc000cede72aa1a0a7de11be0f257e34";
const previousPointer = "fc1e811d457f95b0c02cb97b02ec502bb1e333153bef792f188f9b9b05d8e1bd";
const baseline = {
  "release/latest.json": previousPointer,
  "release/manifest.json": previousPointer,
  "static/CHANGELOG.md": "0d7642ff3a161b48b02207bac56acaaef376720e18efe97bfe5733cf5b4ea411",
  "static/CHANGELOG.zh.md": "6563b1cc4d1d6af9dec9b75f80537e25ce2e26f2bdfb5ddf011e4cd9ca5d9380",
};
const files = [...matrixAssetNames("2.23.0"), "SHA256SUMS"];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function checkPrior(state) {
  assert.deepEqual(state.approval, approval);
  assert.equal(state.github, true);
  assert.equal(state.done, false);
  assert.equal(state.id.digest, digest);
  assert.equal(state.id.source, source);
  assert.equal(state.oss.execution, prior);
  assert.equal(state.oss.workflowSha, priorSha);
  assert.equal(state.oss.complete, false);
  assert.equal(state.oss.resumedFrom, approval.runId);
  assert.deepEqual(state.grants, {});
}
export function checkFailure(log) {
  assert.ok(
    log.includes("OSS static-files sync via FC: 2 file(s)") &&
      log.includes("Error: Ambiguous release-prepare tickets") &&
      log.includes("at async syncStaticFilesToOss") &&
      !/\[oss\]|reconcile ok|OSS upload via FC/.test(log),
    "Cannot prove failure before the first upload",
  );
}
// Both the GitHub job log and the attempt archive contain these exact bytes.
// This public digest records the original operator's attestation, not a credential.
const logDigest = "83b48c9576927e5b02b8798766d86ac9cd598aec03977d9d38380209386bdece";
export function attestLog(bytes) {
  checkFailure(bytes.toString("utf8"));
  assert.ok(hash(bytes) === logDigest, "Original job log digest mismatch");
  return logDigest;
}
export function checkJob(job) {
  assert.equal(job.id, 152655202287);
  assert.equal(job.run_id, 49575575928);
  assert.equal(job.run_attempt, 1);
  assert.equal(job.head_sha, priorSha);
  assert.equal(job.name, "deliver / oss-once");
  assert.equal(job.conclusion, "failure");
  assert.deepEqual(
    job.steps.filter((step) => step.conclusion === "failure").map((step) => step.name),
    ["Run node tools/release/migration/control.mjs oss-once all"],
  );
}
export function reserveRepair(state, execution, tip) {
  checkPrior(state);
  assert.match(execution, /^[1-9]\d*\/1$/);
  assert.notEqual(execution, prior);
  state.oss = { ...state.oss, previousExecution: prior, logDigest, execution, workflowSha: tip };
}
export async function resume413(
  env,
  api = makeGithub({ repository: env.GITHUB_REPOSITORY, token: env.GH_TOKEN }),
) {
  assert.equal(env.GITHUB_REPOSITORY, "modelstudioai/cli");
  assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(env.GITHUB_REF, "refs/heads/main");
  assert.equal(
    env.GITHUB_WORKFLOW_REF,
    "modelstudioai/cli/.github/workflows/prepare-release.yml@refs/heads/main",
  );
  assert.equal(env.GITHUB_RUN_ATTEMPT, "1");
  assert.equal(env.AGENT_RELEASE_LIVE_ENABLED, "true");
  assert.equal(env.RELEASE_ENTRY, "prepared");
  assert.equal(env.RECEIPT_PR, "413");
  assert.equal(env.RELEASE_DESTINATION, "all");
  assert.equal(env.ITEM, "all");
  const run = await api.get("/actions/runs/49575575928");
  assert.equal(run.actor?.id, 92624196);
  assert.equal(
    env.GITHUB_ACTOR_ID,
    String(run.actor.id),
    "Only the original repair operator can attest",
  );
  assert.ok(env.REPAIR_LOG_SHA256 === logDigest, "Verify the original log before dispatch");
  assert.equal(run.run_attempt, 1);
  assert.equal(run.head_sha, priorSha);
  assert.equal(run.path, ".github/workflows/prepare-release.yml");
  assert.equal(run.event, "workflow_dispatch");
  assert.equal(run.status, "completed");
  assert.equal(run.conclusion, "failure");
  const receipt = await verifiedProducerReceipt(
    api,
    env,
    { source, version: "2.23.0", generation: 1 },
    approval,
  );
  return {
    ...receipt,
    artifactId: approval.artifactId,
    artifactDigest: approval.artifactDigest,
    digest: "sha256:" + digest,
  };
}
export function verifyGithub(plan, api) {
  assert.equal(api("git/ref/tags/" + tag).object.sha, source);
  const release = api("releases/tags/" + tag);
  assert.equal(release.draft, false);
  assert.equal(release.prerelease, false);
  assert.equal(release.assets.length, files.length);
  for (const file of files) {
    const asset = release.assets.find((a) => a.name === file);
    assert.equal(asset?.state, "uploaded");
    assert.equal(asset.digest, "sha256:" + plan.files["native/" + file]);
  }
}
export async function checkBeforeUpload(read = readPublicObject) {
  for (const [key, expected] of Object.entries(baseline))
    assert.equal(hash(await read(key)), expected, "Shared OSS object changed: " + key);
  for (const name of files) {
    const response = await fetch(
      "https://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/release/" + tag + "/" + name,
      {
        method: "GET",
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(30000),
      },
    );
    assert.equal(response.status, 404, "Versioned OSS destination is not empty: " + name);
    assert.match(await response.text(), /<Code>NoSuchKey<\/Code>/);
  }
}

export async function verifyPublished(plan, read = readPublicObject) {
  for (const name of files)
    assert.equal(
      hash(await read("release/" + tag + "/" + name)),
      plan.files["native/" + name],
      name,
    );
  for (const key of Object.keys(baseline)) {
    const path = key.startsWith("static/") ? key.slice(7) : "native/latest.json";
    assert.equal(hash(await read(key)), plan.files[path], key);
  }
}
