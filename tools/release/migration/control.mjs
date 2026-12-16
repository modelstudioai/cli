import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, openSync, closeSync, createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requireDeliveryWorkflow } from "../release-automation.mjs";
import { currentAgentReceipt, recordedAgentReceipt } from "./agent-authorization.mjs";
import { authenticatedReceipt, verifyApprovedBundle } from "./approved-bundle.mjs";
import { approvalBinding, readPublicObject, reconcileOss } from "./oss-reconciliation.mjs";
import { publishCdn, checkPointers, previousPointers } from "./stable-pointers.mjs";
import { claimRelease } from "./ownership.mjs";
import { deliverGithubAsset, verifyStableRelease } from "./github-delivery.mjs";
import { deliverNpmArchive } from "./npm-delivery.mjs";
import { ALL_PACKAGES } from "../lib/packages.mjs";
import { promoteNpm } from "./promotion.mjs";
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
import { validateSelection, requireDistTagOidc } from "./dispatch-policy.mjs";
import { matrixAssetNames } from "../lib/binary-build.mjs";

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
    "npm",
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
      "npm",
      "github-public",
      "npm-plan",
      "npm-write",
      "npm-confirm",
      "cdn",
      "complete",
    ],
    "reconcile-oss": ["oss-reconcile"],
    npm: ["claim", "npm"],
    "finish-npm": [
      "claim",
      "npm",
      "github-public",
      "npm-plan",
      "npm-write",
      "npm-confirm",
      "cdn",
      "complete",
    ],
    promote: ["claim", "npm-plan", "npm-write", "npm-confirm", "cdn", "complete"],
    "confirm-cdn": ["claim", "complete"],
  };
  assert.ok(
    Object.hasOwn(permitted, target) && permitted[target].includes(phase),
    "Recovery cannot start a new release or retry an OSS upload",
  );
  if (!["github", "npm"].includes(target)) assert.equal(process.env.ITEM, "all");
  receipt = await readOriginal();
}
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

const dir = mkdtempSync(join(tmpdir(), "release-control-"));
try {
  {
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
  const plan = verifyApprovedBundle(dir, receipt, source, reviewers);
  assert.equal(plan.mode, "stable");
  assert.equal(plan.distTag, "latest");
  assert.equal(plan.prerelease, false);
  assert.equal(plan.version, receipt.version);
  // These routes require successful all-package staging in the same workflow run.
  // A standalone promote repair verifies the archives before moving tags.
  const stagedInRun = automatic || target === "resume-before-oss" || target === "finish-npm";
  const destination =
    phase === "claim"
      ? ["resume-before-oss", "finish-npm", "confirm-cdn"].includes(target)
        ? "all"
        : target
      : phase;
  if (["claim", "github", "npm"].includes(phase))
    validateSelection(destination, phase === "claim" ? process.env.ITEM : selector, plan.version);
  else assert.equal(selector, "all");
  if (
    phase === "npm-write" ||
    (phase === "claim" && target !== "confirm-cdn" && ["all", "promote"].includes(destination))
  ) {
    requireDistTagOidc(execFileSync("npm", ["--version"], { encoding: "utf8" }));
  }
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
      if (["npm", "finish-npm", "promote", "confirm-cdn"].includes(target))
        assert.ok(state.oss?.complete);
      if (target !== "confirm-cdn") assert.ok(!state.cdnExecution, "Only CDN confirmation remains");
    } else if (phase === "github-public") {
      assert.ok(state.oss?.complete);
      verifyStableRelease(plan, repo, true);
    } else if (phase === "cdn" || phase === "complete") {
      assert.ok(state.oss?.complete && state.cdnExecution);
      verifyStableRelease(plan, repo);
      requireNpmGrants(state);
      currentTip();
      if (phase === "cdn") {
        assert.equal(state.cdnExecution, execution, "Do not retry an ambiguous CDN write");
        await publishCdn(dir, plan, state.oss);
      } else {
        await checkPointers(plan.files["native/latest.json"]);
        currentTip();
        change((current) => {
          assert.deepEqual(current, state);
          return { ...current, done: true };
        });
      }
    } else if (phase === "github-pointer") {
      assert.equal(state.oss, null);
      change((state) => ({ ...state, github: true }));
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
      verifyStableRelease(plan, repo);
      if (phase === "npm-confirm") {
        change((current) => recordNpmSuccess(current, execution, process.env.NPM_WRITE_EXECUTION));
      } else {
        await promoteNpm(grantsFor(ledger, id, phase, execution), id, plan, dir, {
          planOnly: phase === "npm-plan",
          stagedInRun,
        });
      }
    } else {
      if (phase === "npm")
        assert.ok(requireOwner(ledger.read(), id).oss?.complete, "OSS outcome unresolved");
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
        let release;
        try {
          release = gh(
            "release",
            "view",
            plan.tag,
            "--repo",
            repo,
            "--json",
            "tagName,isPrerelease,isDraft",
          );
        } catch {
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
          release = gh(
            "release",
            "view",
            plan.tag,
            "--repo",
            repo,
            "--json",
            "tagName,isPrerelease,isDraft",
          );
        }
        assert.deepEqual(JSON.parse(release), {
          tagName: plan.tag,
          isPrerelease: plan.prerelease,
          isDraft: true,
        });
      }
      const names =
        phase === "npm"
          ? ALL_PACKAGES.map((p) => p.name)
          : [...matrixAssetNames(plan.version), "SHA256SUMS"];
      const selected = selector === "all" ? names : [selector];
      assert.ok(selected.every((x) => names.includes(x)));
      for (const item of selected) {
        const status =
          phase === "npm"
            ? await deliverNpmArchive(dir, plan, item, { recovery })
            : await deliverGithubAsset(dir, plan, item, repo);
        console.log(JSON.stringify({ phase, item, status, digest, source, artifactId }));
      }
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
