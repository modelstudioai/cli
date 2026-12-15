import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { matrixAssetNames } from "../lib/binary-build.mjs";
import {
  checkPrior,
  checkFailure,
  attestLog,
  checkJob,
  reserveRepair,
  resume413,
  verifyPublished,
  verifyGithub,
  checkBeforeUpload,
} from "./resume-413.mjs";
const source = "b4ed305ab2745019a4693c4675798c1385ae5d3a";
const priorSha = "7966caa7157a5a74d0297b05218a48b9224569ba";
const approval = {
  pr: 413,
  runId: 49564278259,
  attempt: 1,
  reviewId: 6352726416,
  commit: "2301e0666f82341dd80ccfe10bf2f0368be5f7a9",
  artifactId: 16890823802,
  artifactDigest: "sha256:dbe16e5fd52275df7f545fab8dec2b460e563a6e4f15c384e7dd0212a682c337",
};
const prior = {
  github: true,
  done: false,
  approval,
  id: { source, digest: "57bc93e76430990eafd082765a9b969ccc000cede72aa1a0a7de11be0f257e34" },
  oss: {
    execution: "49575575928/1",
    complete: false,
    workflowSha: priorSha,
    resumedFrom: 49564278259,
  },
  grants: {},
};
test("only the exact pending attempt can be replaced once; retain original execution", () => {
  checkPrior(prior);
  for (const patch of [
    { done: true },
    { github: false },
    { approval: { ...approval, runId: 1 } },
    { oss: { ...prior.oss, complete: true } },
    { oss: { ...prior.oss, execution: "49575575928/2" } },
    { grants: { some: {} } },
  ])
    assert.throws(() => checkPrior({ ...prior, ...patch }));
  const state = structuredClone(prior);
  assert.throws(() => reserveRepair(state, "123/2", "c".repeat(40)));
  reserveRepair(state, "123/1", "c".repeat(40));
  assert.equal(state.oss.previousExecution, prior.oss.execution);
  assert.throws(() => reserveRepair(state, "124/1", "c".repeat(40)));
});
test("reject absent, ambiguous and partial upload evidence", () => {
  const log =
    "OSS static-files sync via FC: 2 file(s)\nError: Ambiguous release-prepare tickets\nat async syncStaticFilesToOss";
  checkFailure(log);
  assert.throws(() => attestLog(Buffer.from(log)), /digest mismatch/);
  for (const bad of [
    "",
    log + "\n[oss] ok",
    log + " reconcile ok",
    log.replace("static-files", "unknown"),
  ])
    assert.throws(() => checkFailure(bad));
});
test("no repair if any rolling object changed", async () => {
  await assert.rejects(
    checkBeforeUpload(async () => Buffer.from("changed")),
    /Shared OSS object changed/,
  );
});
test("match GitHub and verify all fourteen OSS objects before npm", async () => {
  const digest = createHash("sha256").update("fixture").digest("hex");
  const names = [...matrixAssetNames("2.23.0"), "SHA256SUMS"];
  const plan = {
    files: Object.fromEntries(
      [
        ...names.map((n) => "native/" + n),
        "native/latest.json",
        "CHANGELOG.md",
        "CHANGELOG.zh.md",
      ].map((n) => [n, digest]),
    ),
  };
  const release = {
    draft: false,
    prerelease: false,
    assets: names.map((name) => ({ name, state: "uploaded", digest: "sha256:" + digest })),
  };
  const api = (p) => (p.startsWith("git/") ? { object: { sha: source } } : release);
  verifyGithub(plan, api);
  release.assets[2].digest = "different";
  assert.throws(() => verifyGithub(plan, api));
  const read = new Set();
  await verifyPublished(plan, async (key) => {
    read.add(key);
    return Buffer.from("fixture");
  });
  assert.equal(read.size, 14);
  for (const file of read)
    await assert.rejects(
      verifyPublished(plan, async (key) => Buffer.from(key === file ? "wrong" : "fixture")),
    );
});
test("reject unexpected repair dispatch or retry of failed producer", async () => {
  const env = {
    GITHUB_REPOSITORY: "modelstudioai/cli",
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_WORKFLOW_REF: "modelstudioai/cli/.github/workflows/prepare-release.yml@refs/heads/main",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_ACTOR_ID: "92624196",
    REPAIR_LOG_SHA256: "83b48c9576927e5b02b8798766d86ac9cd598aec03977d9d38380209386bdece",
    AGENT_RELEASE_LIVE_ENABLED: "true",
    RELEASE_ENTRY: "prepared",
    RECEIPT_PR: "413",
    RELEASE_DESTINATION: "all",
    ITEM: "all",
  };
  const api = {
    get: async (path) => {
      if (path === "/actions/runs/49575575928")
        return {
          actor: { id: 92624196 },
          run_attempt: 1,
          head_sha: priorSha,
          path: ".github/workflows/prepare-release.yml",
          event: "workflow_dispatch",
          status: "completed",
          conclusion: "failure",
        };
      throw Error("verify original producer");
    },
  };
  await assert.rejects(resume413(env, api), /verify original producer/);
  for (const patch of [
    { GITHUB_ACTOR_ID: "1" },
    { REPAIR_LOG_SHA256: "wrong" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_WORKFLOW_REF: "other" },
    { RECEIPT_PR: "412" },
    { AGENT_RELEASE_LIVE_ENABLED: "false" },
    { GITHUB_REF: "refs/heads/dev" },
  ])
    await assert.rejects(resume413({ ...env, ...patch }, api), assert.AssertionError);
  await assert.rejects(
    resume413(env, { get: async () => ({ run_attempt: 2 }) }),
    assert.AssertionError,
  );
});

test("the exact failed OSS job still needs verification in Actions", () => {
  const job = {
    id: 152655202287,
    run_id: 49575575928,
    run_attempt: 1,
    head_sha: priorSha,
    name: "deliver / oss-once",
    conclusion: "failure",
    steps: [
      { name: "Run node tools/release/migration/control.mjs oss-once all", conclusion: "failure" },
    ],
  };
  checkJob(job);
  for (const change of [
    { id: 1 },
    { run_attempt: 2 },
    { steps: [] },
    { head_sha: "other" },
    { conclusion: "success" },
  ])
    assert.throws(() => checkJob({ ...job, ...change }));
});
