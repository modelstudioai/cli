import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { candidate, makeGithub, releaseToolEnvironment } from "../release/release-automation.mjs";

const validator = fileURLToPath(
  new URL("../release/validate-prepared-release.mjs", import.meta.url),
);

// Use only the base checkout's code. Reapply exactly one candidate commit in
// a disposable tree, using the same two checks as Publish before opening a PR.
export function validateCandidateTree(base, head) {
  const env = releaseToolEnvironment();
  const git = (...args) =>
    execFileSync("git", args, { encoding: "utf8", env, maxBuffer: 32 * 1024 * 1024 }).trimEnd();
  assert.equal(git("rev-parse", "HEAD"), base);
  assert.equal(git("show", "-s", "--format=%P", head), base);
  const trailer = git("show", "-s", "--format=%B", head).split("\n").at(-1);
  const published = /^Published-stable: (\d+\.\d+\.\d+) ([a-f0-9]{40})$/.exec(trailer);
  assert.ok(published, "No published baseline");
  const version = JSON.parse(git("show", head + ":packages/cli/package.json")).version;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const root = mkdtempSync(join(tmpdir(), "release-ci-"));
  const cwd = join(root, "candidate");
  const patch = join(root, "changes.patch");
  const validate = (...args) =>
    execFileSync(process.execPath, [validator, ...args], {
      cwd,
      env: {
        ...env,
        RELEASE_BASE: base,
        RELEASE_VERSION: version,
        RELEASE_PUBLISHED_VERSION: published[1],
        RELEASE_PUBLISHED_SHA: published[2],
        CANDIDATE_MODE: "live",
      },
    });
  try {
    git("diff", "--binary", "--no-renames", "--no-textconv", "--output=" + patch, base, head);
    git("worktree", "add", "--quiet", "--detach", cwd, base);
    try {
      validate(patch);
      git("-C", cwd, "apply", "--index", patch);
      assert.equal(git("-C", cwd, "write-tree"), git("rev-parse", head + "^{tree}"));
      validate();
    } finally {
      git("worktree", "remove", "--force", cwd);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export async function checkReleaseCandidate(
  pr,
  { bot, repository, api },
  validate = validateCandidateTree,
) {
  assert.equal(repository, "modelstudioai/cli");
  const metadata = candidate(pr, { bot, repository });
  assert.ok(
    metadata && pr.draft === false && metadata.base === pr.base.sha,
    "Not a current release candidate",
  );
  assert.match(pr.head.sha, /^[0-9a-f]{40}$/);
  const base = metadata.base;
  const query = new URLSearchParams({
    event: "push",
    branch: "main",
    head_sha: base,
    per_page: "1",
  });
  const {
    workflow_runs: [run],
  } = await api.get("/actions/workflows/ci.yml/runs?" + query);
  assert.ok(
    run &&
      run.path === ".github/workflows/ci.yml" &&
      run.head_repository?.full_name === repository &&
      run.event === "push" &&
      run.head_branch === "main" &&
      run.head_sha === base &&
      run.status === "completed" &&
      run.conclusion === "success",
    "No successful main CI",
  );
  assert.ok(Number.isSafeInteger(run.id) && Number.isSafeInteger(run.run_attempt));
  const { jobs } = await api.get(
    "/actions/runs/" + run.id + "/attempts/" + run.run_attempt + "/jobs",
  );
  for (const name of [
    "lint + typecheck + build",
    "lint + typecheck + test",
    ...[1, 2, 3, 4].map((index) => "test shard " + index + "/4"),
  ]) {
    const matched = jobs.filter((job) => job.name === name);
    assert.ok(
      matched.length === 1 &&
        matched[0].run_id === run.id &&
        matched[0].head_sha === base &&
        matched[0].conclusion === "success",
      "Missing full CI evidence for " + name,
    );
  }
  validate(base, pr.head.sha);
  return run.id;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {
    GITHUB_EVENT_NAME,
    GITHUB_EVENT_PATH,
    GITHUB_REPOSITORY: repository,
    RELEASE_BOT_LOGIN: bot,
    GH_TOKEN: token,
  } = process.env;
  try {
    assert.equal(GITHUB_EVENT_NAME, "pull_request");
    const { pull_request: pr } = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8"));
    const runId = await checkReleaseCandidate(pr, {
      bot,
      repository,
      api: makeGithub({ repository, token }),
    });
    console.log("Verified release " + pr.head.sha + " against full main CI " + runId);
    appendFileSync(process.env.GITHUB_OUTPUT, "verified=true\n");
  } catch (error) {
    // Never convert a missing/ambiguous CI result into a successful shortcut.
    console.log("Running full CI instead: " + error.message.split("\n")[0]);
  }
}
