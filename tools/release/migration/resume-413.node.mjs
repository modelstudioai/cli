import test from "node:test";
import assert from "node:assert/strict";
import { checkFix, assertUnclaimed, resume413 } from "./resume-413.mjs";
const source = "b4ed305ab2745019a4693c4675798c1385ae5d3a";
const files = [
  ".github/workflows/prepare-release.yml",
  ".github/workflows/deliver-prepared.yml",
  ...["agent-authorization", "control", "legacy-oss.node", "resume-413", "resume-413.node"].map(
    (name) => "tools/release/migration/" + name + ".mjs",
  ),
].map((filename) => ({ filename, status: "modified" }));
const commit = { parents: [{ sha: source }], files };
test("only the reviewed workflow fix can follow the original merge", () => {
  checkFix(commit);
  for (const other of [
    { parents: [] },
    { parents: [{ sha: "a".repeat(40) }] },
    { files: files.slice(1) },
    { files: [...files.slice(1), { filename: "packages/cli/package.json", status: "modified" }] },
    { files: files.map((f) => ({ ...f, status: "renamed" })) },
  ])
    assert.throws(() => checkFix({ ...commit, ...other }));
});
test("no replacement, reclaim or duplicate even after completion", () => {
  assertUnclaimed(null, []);
  for (const state of [{ done: true }, { done: false }, undefined])
    assert.throws(() => assertUnclaimed(state, []));
  assert.throws(() => assertUnclaimed(null, [{ ref: "refs/tags/release-ownership/2.23.0" }]));
});
test("retry is pinned to the first failed producer before the write step", async () => {
  const env = {
    GITHUB_REPOSITORY: "modelstudioai/cli",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_WORKFLOW_REF: "modelstudioai/cli/.github/workflows/prepare-release.yml@refs/heads/main",
    GITHUB_RUN_ATTEMPT: "1",
    AGENT_RELEASE_LIVE_ENABLED: "true",
    RELEASE_ENTRY: "prepared",
    RECEIPT_PR: "413",
    RELEASE_DESTINATION: "all",
    ITEM: "all",
    GITHUB_SHA: "a".repeat(40),
  };
  const claim = {
    id: 152613923978,
    conclusion: "failure",
    steps: [
      { name: "Run node tools/release/migration/control.mjs claim all", conclusion: "skipped" },
    ],
  };
  const api = {
    get: async (path) => {
      if (path === "/commits/" + env.GITHUB_SHA) return commit;
      assert.equal(path, "/actions/runs/49564278259");
      throw Error("verify original producer");
    },
    list: async (path) => {
      assert.equal(path, "/actions/runs/49564278259/attempts/1/jobs");
      return [claim, { id: 152612303867, conclusion: "success" }];
    },
  };
  await assert.rejects(resume413(env, api), /verify original producer/);
  for (const bad of [
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_REF: "refs/heads/dev" },
    { AGENT_RELEASE_LIVE_ENABLED: "false" },
    { GITHUB_WORKFLOW_REF: "other" },
    { RECEIPT_PR: "414" },
    { RELEASE_DESTINATION: "npm" },
  ])
    await assert.rejects(resume413({ ...env, ...bad }, api), assert.AssertionError);
  claim.steps[0].conclusion = "failure";
  await assert.rejects(resume413(env, api), assert.AssertionError);
});
