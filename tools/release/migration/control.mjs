import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, openSync, closeSync, createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentAgentReceipt, recordedAgentReceipt } from "./agent-authorization.mjs";
import { authenticatedReceipt, verifyApprovedBundle } from "./approved-bundle.mjs";
import { approvalBinding, readPublicObject, reconcileOss } from "./oss-reconciliation.mjs";
import {
  resume413,
  checkPrior,
  checkFailure,
  reserveRepair,
  checkBeforeUpload,
  verifyGithub,
  verifyPublished,
} from "./resume-413.mjs";
import { claimRelease } from "./ownership.mjs";
import { deliverGithubAsset } from "./github-delivery.mjs";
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
const resume =
  process.env.APPROVAL_SOURCE === "agent" &&
  process.env.GITHUB_WORKFLOW_REF ===
    repo + "/.github/workflows/prepare-release.yml@refs/heads/main";
const recovery = !resume && process.env.APPROVAL_SOURCE === "agent";
const agentBundle = automatic || recovery || resume;
if (process.env.RELEASE_WINDOW === "manual") {
  assert.ok(agentBundle, "Only Agent delivery or repair can coexist with Publish");
  assert.equal(process.env.AGENT_RELEASE_LIVE_ENABLED, "true");
}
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
} else if (resume) {
  receipt = await resume413(process.env);
} else if (recovery) {
  assert.ok(
    ["oss-reconcile", "claim", "github", "npm", "npm-plan", "npm-write", "npm-confirm"].includes(
      phase,
    ),
  );
  if (phase === "claim")
    assert.ok(
      ["github", "npm", "promote"].includes(process.env.RELEASE_DESTINATION),
      "Agent repair is selective",
    );
  receipt = await readOriginal();
} else {
  receipt = authenticatedReceipt(repo, Number(process.env.RECEIPT_PR), reviewers);
}
const { runId, attempt, artifactId, artifactDigest, source } = receipt;
for (const n of [runId, attempt, artifactId]) assert.ok(Number.isSafeInteger(n) && n > 0);
assert.match(artifactDigest, /^sha256:[0-9a-f]{64}$/);
const run = api("actions/runs/" + runId + "/attempts/" + attempt);
assert.equal(run.repository.full_name, repo);
assert.equal(run.head_branch, "main");
assert.equal(run.event, agentBundle ? "repository_dispatch" : "workflow_dispatch");
assert.equal(run.path, ".github/workflows/prepare-release.yml");
if (!agentBundle) assert.equal(run.conclusion, "success");
assert.equal(run.head_sha, source);
assert.equal(run.run_attempt, attempt);
const art = api("actions/artifacts/" + artifactId);
assert.equal(art.expired, false);
assert.equal(art.workflow_run.id, runId);
assert.equal(art.digest, artifactDigest);
assert.equal(art.name, "prepared-" + runId + "-" + attempt);

const dir = mkdtempSync(join(tmpdir(), "release-control-"));
try {
  if (agentBundle) {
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
  } else {
    gh("run", "download", String(runId), "--repo", repo, "--name", art.name, "--dir", dir);
  }
  const plan = verifyApprovedBundle(dir, receipt, source, reviewers);
  if (agentBundle) {
    assert.equal(plan.mode, "stable");
    assert.equal(plan.version, receipt.version);
  }
  const destination = phase === "claim" ? process.env.RELEASE_DESTINATION : phase;
  if (["claim", "github", "npm"].includes(phase))
    validateSelection(destination, phase === "claim" ? process.env.ITEM : selector, plan.version);
  else assert.equal(selector, "all");
  if (phase === "npm-write" || (phase === "claim" && ["all", "promote"].includes(destination))) {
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
  if (phase === "claim" && tip === source && !recovery && !resume) {
    const reserve = () => {
      assert.equal(currentTip(), source, "Fresh admission requires current main");
      if (destination !== "all") {
        const state = requireOwner(ledger.read(), id);
        assert.deepEqual(state.approval, binding);
        return;
      }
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
    if (resume && ["claim", "github", "github-pointer", "oss-reserve"].includes(phase)) {
      checkPrior(ledger.read());
      verifyGithub(plan, api);
      if (phase === "oss-reserve") {
        const job = api("actions/jobs/152655202287");
        assert.equal(job.run_id, 49575575928);
        assert.equal(job.run_attempt, 1);
        assert.equal(job.conclusion, "failure");
        // Never print job logs, signed URLs or redirect headers.
        let log;
        try {
          log = execFileSync("gh", ["api", "repos/" + repo + "/actions/jobs/152655202287/logs"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
          });
        } catch {
          throw Error("Cannot verify original pre-upload failure");
        }
        checkFailure(log);
        await checkBeforeUpload();
        currentTip();
        change((state) => {
          reserveRepair(state, execution, tip);
          return state;
        });
      }
    } else if (phase === "claim") {
      // Recovery already verified the existing ownership tag; no create or push.
    } else if (phase === "github-pointer") {
      // Retired: the GitHub rolling prerelease cannot coexist with immutable
      // releases. The OSS sync-release.json (oss phases) is the sole rolling
      // channel pointer; this phase only records completion.
      change((state) => ({ ...state, github: true }));
    } else if (phase === "oss-reserve") {
      change((state) => {
        reserveOss(state, id, execution);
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
        assert.deepEqual(
          recovery ? await readOriginal() : authenticatedReceipt(repo, approval.pr, reviewers),
          receipt,
        );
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
        const resumed =
          recovery &&
          receipt.runId === 49564278259 &&
          requireOwner(ledger.read(), id).oss.resumedFrom === receipt.runId;
        if (recovery && !resumed) assert.equal(execution, receipt.runId + "/" + receipt.attempt);
        assert.equal(
          stopped.path,
          recovery
            ? ".github/workflows/prepare-release.yml"
            : ".github/workflows/deliver-prepared.yml",
        );
        assert.equal(
          stopped.event,
          recovery && !resumed ? "repository_dispatch" : "workflow_dispatch",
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
        if (resume) {
          verifyGithub(plan, api);
          await checkBeforeUpload();
          currentTip();
          requireOssExecution(ledger.read(), id, execution);
        }
        await deliverLegacyOss(dir, plan);
      } else {
        if (resume) {
          await verifyPublished(plan);
          currentTip();
        }
        change((state) => {
          requireOssExecution(state, id, execution);
          return { ...state, oss: { ...state.oss, complete: true } };
        });
      }
    } else if (phase.startsWith("npm-")) {
      assert.ok(requireOwner(ledger.read(), id).oss?.complete);
      await promoteNpm(
        grantsFor(ledger, id, phase, execution),
        id,
        plan,
        dir,
        phase === "npm-plan",
      );
      if (phase === "npm-confirm") change((state) => ({ ...state, done: true }));
    } else {
      if (phase === "npm")
        assert.ok(requireOwner(ledger.read(), id).oss?.complete, "OSS outcome unresolved");
      if (phase === "github") {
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
            "tagName,isPrerelease",
          );
        } catch {
          const notes = readFileSync(join(dir, "CHANGELOG.md"), "utf8")
            .split(/^## /m)
            .find((s) => s.startsWith("[" + plan.version + "]"));
          const body = plan.prerelease
            ? "Beta build (npm dist-tag `" +
              plan.distTag +
              "`). CDN rolling pointer: sync-release.json."
            : notes?.split("\n").slice(1).join("\n").trim();
          assert.ok(body);
          try {
            gh(
              "release",
              "create",
              plan.tag,
              "--repo",
              repo,
              "--verify-tag",
              "--title",
              plan.tag,
              "--notes",
              body,
              ...(plan.prerelease ? ["--prerelease"] : []),
            );
          } catch {}
          release = gh(
            "release",
            "view",
            plan.tag,
            "--repo",
            repo,
            "--json",
            "tagName,isPrerelease",
          );
        }
        assert.deepEqual(JSON.parse(release), { tagName: plan.tag, isPrerelease: plan.prerelease });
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
            ? await deliverNpmArchive(dir, plan, item)
            : await deliverGithubAsset(dir, plan, item, repo);
        console.log(JSON.stringify({ phase, item, status, digest, source, artifactId }));
      }
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
