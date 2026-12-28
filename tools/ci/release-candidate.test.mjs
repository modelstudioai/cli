import { test, expect } from "vite-plus/test";
import { checkReleaseCandidate } from "./release-candidate.mjs";

const base = "a".repeat(40);
const head = "b".repeat(40);
const repository = "modelstudioai/cli";
const bot = "fixture[bot]";
function fixture() {
  const repo = { full_name: repository };
  const pr = {
    user: { type: "Bot", login: bot },
    draft: false,
    head: { sha: head, ref: "release/agent-test/" + base + "-s10", repo },
    base: { sha: base, ref: "main", repo },
  };
  const run = {
    id: 123,
    head_sha: base,
    head_branch: "main",
    head_repository: repo,
    event: "push",
    status: "completed",
    conclusion: "success",
    path: ".github/workflows/ci.yml",
    run_attempt: 1,
  };
  const jobs = [
    "lint + typecheck + build",
    "lint + typecheck + test",
    ...[1, 2, 3, 4].map((index) => "test shard " + index + "/4"),
  ].map((name) => ({ name, conclusion: "success", head_sha: base, run_id: run.id }));
  const requests = [];
  const api = {
    async get(path) {
      requests.push(path);
      if (path.startsWith("/actions/workflows/ci.yml/runs?")) return { workflow_runs: [run] };
      if (path === "/actions/runs/123/attempts/1/jobs") return { jobs };
      throw Error(path);
    },
  };
  const checked = [];
  return {
    pr,
    run,
    jobs,
    requests,
    checked,
    check: () =>
      checkReleaseCandidate(pr, { bot, repository, api }, (from, to) => checked.push([from, to])),
  };
}
test("reuses only the successful main push at the release parent", async () => {
  const sample = fixture();
  await sample.check();
  expect(sample.checked).toEqual([[base, head]]);
  expect(sample.requests[0]).toContain("head_sha=" + base);
});
test("ordinary, stale, spoofed, fork and draft PRs cannot reuse the release path", async () => {
  for (const edit of [
    (pr) => (pr.user.type = "User"),
    (pr) => (pr.user.login = "other[bot]"),
    (pr) => (pr.draft = true),
    (pr) => (pr.base.sha = head),
    (pr) => (pr.base.ref = "dev"),
    (pr) => (pr.head.repo = { full_name: "fork/cli" }),
    (pr) => (pr.head.ref = "feature/changes"),
    (pr) => (pr.head.ref += "x"),
    (pr) => (pr.head.sha = "invalid"),
  ]) {
    const sample = fixture();
    edit(sample.pr);
    await expect(sample.check()).rejects.toThrow();
    expect(sample.requests).toHaveLength(0);
  }
});
test("never uses an older green result, failed, skipped, incomplete or unrelated evidence", async () => {
  for (const edit of [
    (sample) => (sample.run.conclusion = "failure"),
    (sample) => (sample.run.status = "queued"),
    (sample) => (sample.run.head_sha = head),
    (sample) => (sample.run.event = "pull_request"),
    (sample) => (sample.run.head_branch = "dev"),
    (sample) => (sample.run.path = "other.yml"),
    (sample) => sample.jobs.pop(),
    (sample) => (sample.jobs[1].conclusion = "skipped"),
    (sample) => (sample.jobs[3].head_sha = head),
    (sample) => (sample.jobs[1].run_id = 122),
  ]) {
    const sample = fixture();
    edit(sample);
    await expect(sample.check()).rejects.toThrow();
    expect(sample.checked).toHaveLength(0);
  }
});
