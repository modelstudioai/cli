import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  rmSync,
  readFileSync,
  openSync,
  closeSync,
  createReadStream,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { releaseSummary } from "../release-policy.mjs";
import { requireDeliveryWorkflow } from "../release-automation.mjs";
import { currentAgentReceipt, recordedAgentReceipt } from "./agent-authorization.mjs";
import { authenticatedReceipt, verifyApprovedBundle } from "./approved-bundle.mjs";
import { approvalBinding, readPublicObject, reconcileOss } from "./oss-reconciliation.mjs";
import { publishCdn, checkPointers, previousPointers } from "./stable-pointers.mjs";
import { skillObjects, skillScope, syncReleaseSkills } from "./release-skills.mjs";
import { claimRelease } from "./ownership.mjs";
import { deliverGithubAssets } from "./github-delivery.mjs";
import { getRelease, verifyVersionRelease } from "../lib/gh-release.mjs";
import { publishNpm } from "./promotion.mjs";
import { deliverLegacyOss } from "./legacy-oss.mjs";
import {
  repositoryLedger,
  requireRecovery,
  begin,
  requireOwner,
  reserveOss,
  requireOssExecution,
  grantsFor,
  requireNpmGrants,
  recordNpmSuccess,
} from "./repository-ledger.mjs";
import { validateSelection } from "./dispatch-policy.mjs";

const repo = "modelstudioai/cli";
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
const api = (path) => JSON.parse(gh("api", "repos/" + repo + "/" + path));
const [phase, selector] = process.argv.slice(2);
assert.ok(
  [
    "claim",
    "github",
    "github-pointer",
    "github-public",
    "cdn",
    "complete",
    "oss-reserve",
    "oss-once",
    "oss-confirm",
    "oss-reconcile",
    "npm-plan",
    "npm-write",
    "npm-confirm",
  ].includes(phase),
);
assert.equal(process.env.GITHUB_REPOSITORY, repo);
assert.equal(process.env.GITHUB_REF, "refs/heads/main");
assert.equal(process.env.RELEASE_ENTRY, "prepared");
const reviewers = JSON.parse(process.env.RELEASE_REVIEWER_IDS);
assert.ok(
  Array.isArray(reviewers) &&
    reviewers.length &&
    reviewers.every((n) => Number.isSafeInteger(n) && n > 0),
);
const automatic = process.env.GITHUB_EVENT_NAME === "repository_dispatch";
const recovery = process.env.GITHUB_EVENT_NAME === "workflow_dispatch";
assert.ok(automatic || recovery);
const target = process.env.RELEASE_DESTINATION;
if (automatic) assert.equal(target, "all");
// Only the ledger client may pass the App token to a child process.
const ledger = repositoryLedger(repo, process.env.LEDGER_TOKEN);
delete process.env.LEDGER_TOKEN;
const readOriginal = () => recordedAgentReceipt(process.env, ledger.read());
let receipt;
if (automatic) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  assert.equal(process.env.RECEIPT_PR, event.client_payload.release_pr);
  const authority = await currentAgentReceipt(process.env);
  receipt = {
    ...authority,
    digest: process.env.AGENT_MANIFEST_DIGEST,
    artifactId: Number(process.env.AGENT_ARTIFACT_ID),
    artifactDigest: process.env.AGENT_ARTIFACT_DIGEST,
  };
  assert.match(receipt.digest, /^sha256:[0-9a-f]{64}$/);
} else {
  const permitted = {
    github: ["claim", "github"],
    "resume-before-oss": [
      "claim",
      "github",
      "github-pointer",
      "oss-reserve",
      "oss-once",
      "oss-confirm",
      "github-public",
      "npm-plan",
      "npm-write",
      "npm-confirm",
      "cdn",
      "complete",
    ],
    "reconcile-oss": ["oss-reconcile"],
    npm: ["claim", "npm-plan", "npm-write"],
    "finish-npm": [
      "claim",
      "github-public",
      "npm-plan",
      "npm-write",
      "npm-confirm",
      "cdn",
      "complete",
    ],
    promote: ["claim", "npm-plan", "npm-write", "npm-confirm", "cdn", "complete"],
    "confirm-cdn": ["claim", "complete"],
    "sync-skills": ["claim", "complete"],
  };
  assert.ok(
    Object.hasOwn(permitted, target) && permitted[target].includes(phase),
    "Recovery cannot start a new release or retry an OSS upload",
  );
  if (!["github", "npm"].includes(target)) assert.equal(process.env.ITEM, "all");
  receipt = await readOriginal();
}
const confirmation = ["confirm-cdn", "sync-skills"].includes(target);
const { runId, attempt, artifactId, artifactDigest, source } = receipt;
for (const n of [runId, attempt, artifactId]) assert.ok(Number.isSafeInteger(n) && n > 0);
assert.match(artifactDigest, /^sha256:[0-9a-f]{64}$/);
const run = api("actions/runs/" + runId + "/attempts/" + attempt);
assert.equal(run.repository.full_name, repo);
assert.equal(run.head_branch, "main");
assert.equal(run.event, "repository_dispatch");
requireDeliveryWorkflow(run, recovery);
assert.equal(run.head_sha, source);
assert.equal(run.run_attempt, attempt);
const art = api("actions/artifacts/" + artifactId);
assert.equal(art.expired, false);
assert.equal(art.workflow_run.id, runId);
assert.equal(art.digest, artifactDigest);
assert.equal(art.name, "prepared-" + runId + "-" + attempt);

// Normal delivery reads the exact prepared files from this job. Repair restores
// once from the protected receipt. Every phase still authenticates the manifest
// and all its files independently before touching any destination.
const dir = join(process.env.RUNNER_TEMP, recovery ? "repair-" + artifactId : "bundle");
if (recovery && (phase === "claim" || phase === "oss-reconcile")) {
  mkdirSync(dir, { mode: 0o700 });
  const zip = join(dir, "artifact.zip");
  const fd = openSync(zip, "wx", 0o600);
  try {
    execFileSync("gh", ["api", "repos/" + repo + "/actions/artifacts/" + artifactId + "/zip"], {
      stdio: ["ignore", fd, "pipe"],
    });
  } finally {
    closeSync(fd);
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(zip)) hash.update(chunk);
  assert.equal("sha256:" + hash.digest("hex"), artifactDigest, "Artifact archive digest changed");
  execFileSync("unzip", ["-q", zip, "-d", dir]);
  rmSync(zip);
}

async function deliver() {
  const plan = verifyApprovedBundle(dir, receipt, source, reviewers);
  assert.equal(plan.mode, "stable");
  assert.equal(plan.distTag, "latest");
  assert.equal(plan.prerelease, false);
  assert.equal(plan.version, receipt.version);
  const destination =
    phase === "claim"
      ? confirmation || ["resume-before-oss", "finish-npm"].includes(target)
        ? "all"
        : target
      : phase;
  if (["claim", "github"].includes(phase))
    validateSelection(destination, phase === "claim" ? process.env.ITEM : selector, plan.version);
  else assert.equal(selector, "all");
  const digest = receipt.digest.slice(7);
  const id = {
    generation: run.run_number,
    source,
    digest,
    mode: plan.mode,
    version: plan.version,
    distTag: plan.distTag,
  };
  const binding = { ...approvalBinding(Number(process.env.RECEIPT_PR), receipt), runId, attempt };
  const currentTip = () => {
    const tip = api("git/ref/heads/main").object.sha;
    assert.match(tip, /^[a-f0-9]{40}$/);
    assert.equal(process.env.GITHUB_SHA, tip, "Redispatch using current main workflow code");
    return tip;
  };
  const tip = currentTip();
  function checkRecovery() {
    requireRecovery(ledger.read(), id, binding, () => api("compare/" + source + "..." + tip));
  }
  if (tip !== source) checkRecovery();
  if (phase === "claim" && tip === source && !recovery) {
    const reserve = () => {
      assert.equal(currentTip(), source, "Fresh admission requires current main");
      ledger.change((previous) => {
        const state = begin(previous, id);
        if (state === previous) assert.deepEqual(state.approval, binding);
        else state.approval = binding;
        return state;
      }, source);
    };
    claimRelease("origin", { version: plan.version, source, owner: "prepared", digest }, reserve);
  } else {
    const tag = api("git/ref/tags/release-ownership/" + plan.version).object;
    assert.equal(tag.type, "tag");
    const ownership = api("git/tags/" + tag.sha);
    assert.equal(ownership.object.sha, source);
    assert.deepEqual(JSON.parse(ownership.message), {
      version: plan.version,
      source,
      owner: "prepared",
      digest,
    });
    assert.deepEqual(requireOwner(ledger.read(), id).approval, binding);
    const execution = process.env.GITHUB_RUN_ID + "/" + process.env.GITHUB_RUN_ATTEMPT;
    assert.match(execution, /^[1-9]\d*\/[1-9]\d*$/);
    const change = (fn) => ledger.change((state) => fn(requireOwner(state, id)), source);
    const state = requireOwner(ledger.read(), id);
    assert.equal(state.done, false);
    if (phase === "claim") {
      if (target === "resume-before-oss")
        assert.equal(state.oss, null, "OSS attempt cannot be replayed");
      if (confirmation || ["npm", "finish-npm", "promote"].includes(target))
        assert.ok(state.oss?.complete);
      if (confirmation) assert.ok(state.cdnExecution, "CDN has not started");
      else assert.ok(!state.cdnExecution, "Only final confirmation remains");
    } else if (phase === "github-public") {
      assert.ok(state.oss?.complete);
      verifyVersionRelease(plan, repo, { publish: true, expectedId: state.githubReleaseId });
    } else if (phase === "cdn" || phase === "complete") {
      assert.ok(state.oss?.complete && state.cdnExecution);
      verifyVersionRelease(plan, repo, { expectedId: state.githubReleaseId });
      requireNpmGrants(state);
      currentTip();
      if (phase === "cdn") {
        assert.equal(state.cdnExecution, execution, "Do not retry an ambiguous CDN write");
        await publishCdn(dir, plan, state.oss);
      } else {
        await checkPointers(plan.files["native/latest.json"]);
        // A repair checkout may be shallow and several commits ahead of the release.
        if (tip !== source && spawnSync("git", ["cat-file", "-e", source]).status !== 0)
          execFileSync("git", ["fetch", "--no-tags", "--depth=1", "origin", source]);
        const original = skillObjects(source, plan.version);
        const currentSkills = tip === source ? original : skillObjects(tip, plan.version);
        const scope = skillScope({ source, tip, target, original, current: currentSkills });
        await syncReleaseSkills({ ...scope, canSync: () => currentTip() === tip });
        currentTip();
        change((current) => {
          assert.deepEqual(current, state);
          return { ...current, skillsSource: scope.skillsSource, done: true };
        });
        if (process.env.GITHUB_STEP_SUMMARY) {
          try {
            appendFileSync(
              process.env.GITHUB_STEP_SUMMARY,
              releaseSummary(receipt, Number(process.env.RECEIPT_PR)),
            );
          } catch {
            console.warn("::warning::发布已完成，写入运行摘要失败");
          }
        }
      }
    } else if (phase === "github-pointer") {
      assert.equal(state.oss, null);
      const githubReleaseId = verifyVersionRelease(plan, repo, {
        requireDraft: true,
        expectedId: state.githubReleaseId,
      });
      change((current) => ({ ...current, github: true, githubReleaseId }));
    } else if (phase === "oss-reserve") {
      const predecessor = await previousPointers(plan);
      change((state) => {
        reserveOss(state, id, execution);
        state.oss.predecessor = predecessor;
        state.oss.workflowSha = tip;
        state.oss.approval = approvalBinding(Number(process.env.RECEIPT_PR), receipt);
        return state;
      });
    } else if (phase === "oss-reconcile") {
      const pr = Number(process.env.RECONCILIATION_PR);
      assert.notEqual(pr, Number(process.env.RECEIPT_PR));
      const getReview = () => authenticatedReceipt(repo, pr, reviewers, undefined, true);
      const evidence = getReview();
      const approval = approvalBinding(Number(process.env.RECEIPT_PR), receipt);
      const validate = async () => {
        assert.deepEqual(getReview(), evidence);
        assert.deepEqual(await readOriginal(), receipt);
        assert.equal(currentTip(), tip);
        if (tip !== source) checkRecovery();
        assert.equal(api("actions/artifacts/" + artifactId).expired, false);
        verifyApprovedBundle(dir, receipt, source, reviewers);
        const execution = evidence.target.execution;
        assert.match(execution, /^[1-9]\d*\/[1-9]\d*$/);
        const [runId, attempt] = execution.split("/");
        const stopped = api("actions/runs/" + runId + "/attempts/" + attempt);
        assert.equal(stopped.repository.full_name, repo);
        assert.equal(stopped.id, Number(runId));
        assert.equal(stopped.run_attempt, Number(attempt));
        requireDeliveryWorkflow(stopped, true);
        assert.equal(
          stopped.event,
          execution === receipt.runId + "/" + receipt.attempt
            ? "repository_dispatch"
            : "workflow_dispatch",
        );
        assert.equal(stopped.head_branch, "main");
        assert.equal(stopped.head_sha, requireOwner(ledger.read(), id).oss.workflowSha);
        assert.equal(stopped.status, "completed");
        assert.ok(["failure", "cancelled", "timed_out"].includes(stopped.conclusion));
      };
      await validate();
      await reconcileOss({
        ledger,
        id,
        plan,
        dir,
        approval,
        read: readPublicObject,
        validate,
        review: {
          pr,
          target: evidence.target,
          commit: evidence.reviewCommit,
          reviewId: evidence.reviewId,
        },
      });
    } else if (phase === "oss-once" || phase === "oss-confirm") {
      requireOssExecution(ledger.read(), id, execution);
      if (phase === "oss-once") {
        await deliverLegacyOss(dir, plan);
      } else {
        change((state) => {
          requireOssExecution(state, id, execution);
          return { ...state, oss: { ...state.oss, complete: true } };
        });
      }
    } else if (phase.startsWith("npm-")) {
      assert.ok(state.oss?.complete && !state.cdnExecution);
      verifyVersionRelease(plan, repo, { expectedId: state.githubReleaseId });
      if (phase === "npm-confirm") {
        change((current) => recordNpmSuccess(current, execution, process.env.NPM_WRITE_EXECUTION));
      } else {
        await publishNpm(grantsFor(ledger, id, phase, execution), id, plan, dir, {
          planOnly: phase === "npm-plan",
          recovery,
          selector: target === "npm" ? process.env.ITEM : "all",
          verifyOnly: target === "promote",
        });
      }
    } else {
      if (phase === "github") {
        assert.equal(state.oss, null, "GitHub assets already sealed");
        // A tag creation race is resolved by observing the authoritative ref.
        const releaseTag = "refs/tags/" + plan.tag;
        const matches = gh("api", "repos/" + repo + "/git/matching-refs/tags/" + plan.tag);
        if (!JSON.parse(matches).some((r) => r.ref === releaseTag)) {
          try {
            gh(
              "api",
              "--method",
              "POST",
              "repos/" + repo + "/git/refs",
              "-f",
              "ref=" + releaseTag,
              "-f",
              "sha=" + source,
            );
          } catch {}
        }
        const t = api("git/ref/tags/" + plan.tag).object;
        const commit = t.type === "tag" ? api("git/tags/" + t.sha).object : t;
        assert.equal(commit.type, "commit");
        assert.equal(commit.sha, source);
        let release = getRelease(plan.tag, repo);
        if (!release) {
          assert.equal(state.githubReleaseId, undefined, "Recorded release disappeared");
          const notes = readFileSync(join(dir, "CHANGELOG.md"), "utf8")
            .split(/^## /m)
            .find((s) => s.startsWith("[" + plan.version + "]"));
          const body = notes?.split("\n").slice(1).join("\n").trim();
          assert.ok(body);
          try {
            gh(
              "release",
              "create",
              plan.tag,
              "--repo",
              repo,
              "--verify-tag",
              "--draft",
              "--title",
              plan.tag,
              "--notes",
              body,
            );
          } catch {}
          release = getRelease(plan.tag, repo);
        }
        assert.ok(release?.draft && !release.prerelease, "Expected a stable draft");
        if (state.githubReleaseId !== undefined) assert.equal(release.id, state.githubReleaseId);
      }
      await deliverGithubAssets(dir, plan, selector, repo, (result) => {
        console.log(JSON.stringify({ phase, ...result, digest, source, artifactId }));
      });
    }
  }
}
await deliver();
