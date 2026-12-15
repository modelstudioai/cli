import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { matrixAssetNames } from "../lib/binary-build.mjs";
import { checkNpmState, resume413, verifyPublished, verifyGithub } from "./resume-413.mjs";
const source = "b4ed305ab2745019a4693c4675798c1385ae5d3a";
const priorSha = "94134e3cf2969d4956f2d23f4973979ca9ae6d4e";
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
  id: {
    source,
    version: "2.23.0",
    mode: "stable",
    distTag: "latest",
    digest: "57bc93e76430990eafd082765a9b969ccc000cede72aa1a0a7de11be0f257e34",
  },
  oss: {
    execution: "49586239992/1",
    complete: true,
    workflowSha: priorSha,
    resumedFrom: 49564278259,
  },
  grants: {},
};
test("npm continuation requires the completed OSS attempt and never permits another writer", () => {
  for (const phase of ["claim", "npm", "npm-plan", "npm-write", "npm-confirm"])
    checkNpmState(prior, phase);
  for (const phase of ["github", "oss-reserve", "oss-confirm", "oss-once", "oss-reconcile"])
    assert.throws(() => checkNpmState(prior, phase));
  for (const patch of [
    { done: true },
    { github: false },
    { id: { ...prior.id, digest: "other" } },
    { approval: { ...approval, runId: 1 } },
    { oss: { ...prior.oss, complete: false } },
    { oss: { ...prior.oss, execution: "49586239992/2" } },
  ])
    assert.throws(() => checkNpmState({ ...prior, ...patch }, "claim"));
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
    AGENT_RELEASE_LIVE_ENABLED: "true",
    RELEASE_ENTRY: "prepared",
    RECEIPT_PR: "413",
    RELEASE_DESTINATION: "finish-npm",
    ITEM: "all",
  };
  const api = {
    get: async (path) => {
      if (path === "/actions/runs/49586239992")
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
    { RELEASE_DESTINATION: "all" },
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
