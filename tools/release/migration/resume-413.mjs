// Temporary, reviewed exception for the failed pre-claim handoff. Remove after
// completion. No source, digest or run ID comes from a dispatch input.
import assert from "node:assert/strict";
import { makeGithub } from "../release-automation.mjs";
import { verifiedProducerReceipt } from "./agent-authorization.mjs";

const source = "b4ed305ab2745019a4693c4675798c1385ae5d3a";
const approval = {
  pr: 413,
  runId: 49564278259,
  attempt: 1,
  reviewId: 6352726416,
  commit: "2301e0666f82341dd80ccfe10bf2f0368be5f7a9",
  artifactId: 16890823802,
  artifactDigest: "sha256:dbe16e5fd52275df7f545fab8dec2b460e563a6e4f15c384e7dd0212a682c337",
};
const changes = new Set([
  ".github/workflows/prepare-release.yml",
  ".github/workflows/deliver-prepared.yml",
  "tools/release/migration/agent-authorization.mjs",
  "tools/release/migration/control.mjs",
  "tools/release/migration/legacy-oss.node.mjs",
  "tools/release/migration/resume-413.mjs",
  "tools/release/migration/resume-413.node.mjs",
]);
export function checkFix(commit) {
  assert.deepEqual(
    commit.parents.map((p) => p.sha),
    [source],
    "Only the direct fix on the approved merge can resume",
  );
  assert.equal(commit.files.length, changes.size);
  for (const file of commit.files) {
    assert.ok(
      changes.has(file.filename) &&
        ["added", "modified"].includes(file.status) &&
        !file.previous_filename,
    );
  }
}
export function assertUnclaimed(state, refs) {
  assert.equal(state, null, "Initial ledger already consumed");
  assert.deepEqual(refs, [], "Version already claimed");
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
  assert.match(env.GITHUB_SHA, /^[a-f0-9]{40}$/);
  checkFix(await api.get("/commits/" + env.GITHUB_SHA));
  const jobs = await api.list("/actions/runs/49564278259/attempts/1/jobs", "jobs");
  const claim = jobs.find((job) => job.id === 152613923978);
  assert.equal(claim?.conclusion, "failure");
  assert.ok(
    claim.steps.some(
      (step) =>
        step.name === "Run node tools/release/migration/control.mjs claim all" &&
        step.conclusion === "skipped",
    ),
  );
  assert.ok(jobs.some((job) => job.id === 152612303867 && job.conclusion === "success"));
  const receipt = await verifiedProducerReceipt(
    api,
    env,
    { source, version: "2.23.0", generation: 1 },
    approval,
  );
  return { ...receipt, artifactId: approval.artifactId, artifactDigest: approval.artifactDigest };
}
