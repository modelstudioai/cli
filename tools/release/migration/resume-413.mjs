// Continue only npm from the verified OSS completion for #413.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { makeGithub } from "../release-automation.mjs";
import { verifiedProducerReceipt } from "./agent-authorization.mjs";
import { matrixAssetNames } from "../lib/binary-build.mjs";
import { readPublicObject } from "./oss-reconciliation.mjs";
const priorSha = "94134e3cf2969d4956f2d23f4973979ca9ae6d4e";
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
const shared = [
  "release/latest.json",
  "release/manifest.json",
  "static/CHANGELOG.md",
  "static/CHANGELOG.zh.md",
];
const files = [...matrixAssetNames("2.23.0"), "SHA256SUMS"];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function checkNpmState(state, phase) {
  assert.ok(["claim", "npm", "npm-plan", "npm-write", "npm-confirm"].includes(phase));
  assert.equal(state.id.version, "2.23.0");
  assert.equal(state.id.mode, "stable");
  assert.equal(state.id.distTag, "latest");
  assert.deepEqual(state.approval, approval);
  assert.equal(state.github, true);
  assert.equal(state.done, false);
  assert.equal(state.id.digest, digest);
  assert.equal(state.id.source, source);
  assert.equal(state.oss.execution, "49586239992/1");
  assert.equal(state.oss.workflowSha, priorSha);
  assert.equal(state.oss.complete, true);
  assert.equal(state.oss.resumedFrom, approval.runId);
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
  assert.equal(env.RELEASE_DESTINATION, "finish-npm");
  assert.equal(env.ITEM, "all");
  const run = await api.get("/actions/runs/49586239992");
  assert.equal(run.actor?.id, 92624196);
  assert.equal(
    env.GITHUB_ACTOR_ID,
    String(run.actor.id),
    "Only the original repair operator can continue",
  );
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
export async function verifyPublished(plan, read = readPublicObject) {
  for (const name of files)
    assert.equal(
      hash(await read("release/" + tag + "/" + name)),
      plan.files["native/" + name],
      name,
    );
  for (const key of shared) {
    const path = key.startsWith("static/") ? key.slice(7) : "native/latest.json";
    assert.equal(hash(await read(key)), plan.files[path], key);
  }
}
