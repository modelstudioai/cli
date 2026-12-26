import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { repositoryLedger } from "./repository-ledger.mjs";
import {
  approved,
  makeGithub,
  matchesDeliveryTitle,
  originalStart,
  requireDeliveryWorkflow,
  verifyRelease,
} from "../release-automation.mjs";

export async function authorizeAgentRun(api, env, event) {
  const repo = "modelstudioai/cli";
  assert.equal(env.GITHUB_REPOSITORY, repo);
  assert.equal(env.GITHUB_REF, "refs/heads/main");
  assert.equal(env.GITHUB_EVENT_NAME, "repository_dispatch");
  assert.equal(env.GITHUB_WORKFLOW_REF, repo + "/.github/workflows/publish.yml@refs/heads/main");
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
  requireDeliveryWorkflow(run);
  assert.equal(run.event, env.GITHUB_EVENT_NAME);
  assert.equal(run.actor.login, event.sender.login);
  assert.equal(run.status, "in_progress");
  return approvedMergeReceipt(api, env, { release_pr, release_version, merge_sha, id, attempt });
}

async function approvedMergeReceipt(
  api,
  env,
  { release_pr, release_version, merge_sha, id, attempt },
) {
  const repo = "modelstudioai/cli";
  const config = {
    repository: repo,
    bot: env.RELEASE_BOT_LOGIN,
    reviewerIds: JSON.parse(env.RELEASE_REVIEWER_IDS),
    reviewers: new Set(
      env.RELEASE_APPROVERS.split(",").map((n) => n.trim().replace(/^@/, "").toLowerCase()),
    ),
  };
  const allowed = config.reviewerIds;
  assert.ok(
    Array.isArray(allowed) && allowed.every((userId) => Number.isSafeInteger(userId) && userId > 0),
  );
  const start = await originalStart(api, config, release_pr);
  assert.equal(start.mode, "live");
  const { decision } = await verifyRelease(
    api,
    { ...config, resolveStart: async () => start },
    release_pr,
    merge_sha,
    release_version,
  );
  if (start.policy) {
    assert.equal(decision?.policy, start.policy);
    return {
      source: merge_sha,
      version: release_version,
      runId: id,
      attempt,
      decision: "gate",
      authorization: decision,
    };
  }
  // Before automatic Start, live releases always required a named approval.
  const pr = await api.get("/pulls/" + release_pr);
  const reviews = await api.list("/pulls/" + release_pr + "/reviews");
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
// Select the artifact exclusively from the protected, unfinished admission.
export async function recoverAgentReceipt(api, env, state) {
  const repo = "modelstudioai/cli";
  assert.equal(env.GITHUB_REPOSITORY, repo);
  assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(env.GITHUB_REF, "refs/heads/main");
  assert.equal(env.AGENT_RELEASE_LIVE_ENABLED, "true");
  assert.equal(env.RELEASE_ENTRY, "prepared");
  assert.equal(env.GITHUB_WORKFLOW_REF, repo + "/.github/workflows/publish.yml@refs/heads/main");
  assert.equal(env.GITHUB_RUN_ATTEMPT, "1", "Use a fresh repair dispatch");
  assert.equal(state?.done, false, "No active admission");
  const { id, approval } = state;
  assert.equal(id.mode, "stable");
  assert.equal(String(approval.pr), env.RECEIPT_PR, "Wrong Release PR");
  assert.equal(approval.attempt, 1);
  for (const n of [approval.runId, approval.artifactId, approval.pr])
    assert.ok(Number.isSafeInteger(n) && n > 0);
  const receipt = await verifiedProducerReceipt(api, env, id, approval);
  return {
    ...receipt,
    digest: "sha256:" + id.digest,
    artifactId: approval.artifactId,
    artifactDigest: approval.artifactDigest,
  };
}

export async function verifiedProducerReceipt(api, env, id, approval) {
  const repo = "modelstudioai/cli";
  const path = "/actions/runs/" + approval.runId;
  for (const suffix of ["", "/attempts/" + approval.attempt]) {
    const run = await api.get(path + suffix);
    assert.equal(run.id, approval.runId);
    assert.equal(run.run_attempt, approval.attempt);
    assert.equal(run.run_number, id.generation);
    assert.equal(run.repository.full_name, repo);
    assert.equal(run.event, "repository_dispatch");
    requireDeliveryWorkflow(run, true);
    assert.equal(run.actor.login, "github-actions[bot]");
    assert.equal(run.head_branch, "main");
    assert.equal(run.head_sha, id.source);
    assert.ok(
      matchesDeliveryTitle(run.display_title, approval.pr, id.source),
      "Wrong delivery title",
    );
    assert.equal(run.status, "completed");
    assert.ok(
      ["failure", "cancelled", "timed_out"].includes(run.conclusion),
      "Producer must be terminal and unsuccessful",
    );
  }
  const receipt = await approvedMergeReceipt(api, env, {
    release_pr: String(approval.pr),
    release_version: id.version,
    merge_sha: id.source,
    id: approval.runId,
    attempt: approval.attempt,
  });
  assert.deepEqual(receipt.authorization, approval.authorization, "Release authorization changed");
  assert.equal(receipt.reviewId, approval.reviewId);
  assert.equal(receipt.authorization?.candidate ?? receipt.reviewCommit, approval.commit);
  return receipt;
}
export function recordedAgentReceipt(env, state) {
  return recoverAgentReceipt(
    makeGithub({ repository: env.GITHUB_REPOSITORY, token: env.GH_TOKEN }),
    env,
    state,
  );
}
export function currentAgentReceipt(env) {
  return authorizeAgentRun(
    makeGithub({ repository: env.GITHUB_REPOSITORY, token: env.GH_TOKEN }),
    env,
    JSON.parse(readFileSync(env.GITHUB_EVENT_PATH)),
  );
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.env.GITHUB_EVENT_NAME === "workflow_dispatch") {
    await recordedAgentReceipt(process.env, repositoryLedger(process.env.GITHUB_REPOSITORY).read());
  } else {
    await currentAgentReceipt(process.env);
  }
}
