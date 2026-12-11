import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { approved, makeGithub, originalStart, verifyMerge } from "../release-automation.mjs";

export async function authorizeAgentRun(api, env, event) {
  const repo = "modelstudioai/cli";
  assert.equal(env.GITHUB_REPOSITORY, repo);
  assert.equal(env.GITHUB_REF, "refs/heads/main");
  assert.equal(env.GITHUB_EVENT_NAME, "repository_dispatch");
  assert.equal(
    env.GITHUB_WORKFLOW_REF,
    repo + "/.github/workflows/prepare-release.yml@refs/heads/main",
  );
  assert.equal(env.AGENT_RELEASE_LIVE_ENABLED, "true");
  assert.equal(env.RELEASE_ENTRY, "prepared");
  assert.equal(event.action, "agent-release-live");
  assert.equal(event.sender?.login, "github-actions[bot]");
  assert.equal(event.sender?.type, "Bot");
  const { release_pr, release_version, merge_sha } = event.client_payload;
  assert.match(release_pr, /^[1-9]\d*$/);
  assert.match(merge_sha, /^[0-9a-f]{40}$/);
  assert.match(release_version, /^\d+\.\d+\.\d+$/);
  assert.equal(merge_sha, env.GITHUB_SHA);
  const id = Number(env.GITHUB_RUN_ID),
    attempt = Number(env.GITHUB_RUN_ATTEMPT);
  assert.ok(Number.isSafeInteger(id) && id > 0);
  assert.equal(attempt, 1, "Automatic delivery cannot rebuild a partial attempt");
  const run = await api.get("/actions/runs/" + id + "/attempts/" + attempt);
  assert.equal(run.id, id);
  assert.equal(run.run_attempt, attempt);
  assert.equal(run.repository.full_name, repo);
  assert.equal(run.head_branch, "main");
  assert.equal(run.head_sha, merge_sha);
  assert.equal(run.path, ".github/workflows/prepare-release.yml");
  assert.equal(run.event, env.GITHUB_EVENT_NAME);
  assert.equal(run.actor.login, event.sender.login);
  assert.equal(run.status, "in_progress");
  const config = {
    repository: repo,
    bot: env.RELEASE_BOT_LOGIN,
    reviewers: new Set(
      env.RELEASE_APPROVERS.split(",").map((n) => n.trim().replace(/^@/, "").toLowerCase()),
    ),
  };
  assert.equal((await originalStart(api, config, release_pr)).mode, "live");
  await verifyMerge(api, config, release_pr, merge_sha, release_version);
  const pr = await api.get("/pulls/" + release_pr);
  const reviews = await api.list("/pulls/" + release_pr + "/reviews");
  const allowed = JSON.parse(env.RELEASE_REVIEWER_IDS);
  assert.ok(Array.isArray(allowed) && allowed.every((id) => Number.isSafeInteger(id) && id > 0));
  const review = [...reviews]
    .sort((a, b) => b.id - a.id)
    .find(
      (r) =>
        allowed.includes(r.user.id) &&
        r.user.id !== pr.user.id &&
        r.state === "APPROVED" &&
        r.commit_id === pr.head.sha &&
        config.reviewers.has(r.user.login.toLowerCase()) &&
        approved(reviews, new Set([r.user.login.toLowerCase()]), pr.head.sha),
    );
  assert.ok(review, "No authorized reviewer ID on the approved head");
  return {
    source: merge_sha,
    version: release_version,
    runId: id,
    attempt,
    reviewer: review.user.id,
    reviewId: review.id,
    reviewCommit: pr.head.sha,
    decision: "approve",
  };
}
export function currentAgentReceipt(env) {
  return authorizeAgentRun(
    makeGithub({ repository: env.GITHUB_REPOSITORY, token: env.GH_TOKEN }),
    env,
    JSON.parse(readFileSync(env.GITHUB_EVENT_PATH)),
  );
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  await currentAgentReceipt(process.env);
