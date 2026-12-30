import { expect, test } from "vite-plus/test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { authorizeAgentRun, recoverAgentReceipt } from "./migration/agent-authorization.mjs";
import { approvalBinding } from "./migration/oss-reconciliation.mjs";
import { authorize } from "./migration/prepared.mjs";
import { ALL_PACKAGES } from "./lib/packages.mjs";
import {
  approved,
  authorizeSignal,
  openPreparedRelease,
  originalTestStart,
  originalStart,
  compareVersions,
  validateReleaseDecision,
  prepare,
  recoverStablePublish,
  refreshCandidate,
  releaseToolEnvironment,
  requestReleaseReview,
  runGate,
  verifyMerge,
} from "./release-automation.mjs";

const base = "a".repeat(40);
const nextBase = "b".repeat(40);
const initialHead = "c".repeat(40);
const editedHead = "d".repeat(40);
const squashHead = "e".repeat(40);
const config = {
  repository: "example/release-lab",
  publication: async () => ({ version: "2.0.0", sha: base }),
  bot: "release-app[bot]",
  reviewers: new Set(["reviewer"]),
};
const manifests = ALL_PACKAGES.map(({ dir }) => dir + "/package.json");
const changedFiles = [...manifests, "CHANGELOG.md", "CHANGELOG.zh.md"].map((filename) => ({
  filename,
  status: "modified",
}));

function review(commit_id, state = "APPROVED", id = 1) {
  return { commit_id, state, id, user: { login: "reviewer", type: "User" } };
}

function gateCheck(overrides = {}) {
  return {
    app: { slug: "release-app" },
    name: "Stable release Gate",
    head_sha: initialHead,
    external_id: "stable-release:8:" + base,
    status: "completed",
    conclusion: "success",
    ...overrides,
  };
}

function fixture() {
  const repo = { full_name: config.repository };
  const prs = [];
  const comments = new Map();
  const checks = [];
  const reviews = new Map();
  const reviewEvents = new Map();
  const calls = [];
  const dispatchedRuns = [];
  const state = {
    main: base,
    ciHead: initialHead,
    ci: "success",
    strict: true,
    proofApp: "release-app",
    tag: null,
    receipt: null,
  };
  const noTag = Object.assign(new Error("tag not found"), { status: 404 });

  function addPull(number, options = {}) {
    const pr = {
      number,
      state: "open",
      merged: false,
      draft: false,
      requested_reviewers: [],
      user: { login: config.bot, type: "Bot" },
      base: { ref: "main", repo },
      head: { ref: "release/agent-test/" + state.main + "-s100", repo, sha: state.ciHead },
      html_url: "https://github.com/" + config.repository + "/pull/" + number,
      ...options,
    };
    prs.unshift(pr);
    comments.set(number, []);
    reviews.set(number, []);
    reviewEvents.set(number, []);
    return pr;
  }

  const api = {
    async list(path, key) {
      if (path.startsWith("/pulls?base=main&state=")) {
        const status = new URLSearchParams(path.split("?")[1]).get("state");
        return prs.filter((pr) => status === "all" || pr.state === status);
      }
      if (key === "jobs" && path === "/actions/runs/123/jobs?filter=latest")
        return state.publishJobs;
      if (key === "workflow_runs") return (await api.get(path)).workflow_runs;
      if (key === "check_runs") {
        const head = path.split("/")[2];
        return checks.filter(({ head_sha }) => head_sha === head);
      }
      const number = Number(path.match(/\/(\d+)\/(?:reviews|comments|events)$/)?.[1]);
      if (path.endsWith("/events")) {
        if (state.advanceMainDuringNotification) state.main = nextBase;
        return reviewEvents.get(number);
      }
      if (path.endsWith("/reviews")) return reviews.get(number);
      if (path.endsWith("/comments")) return comments.get(number);
      throw new Error("Unexpected listing: " + path);
    },
    async get(path) {
      if (path === "/actions/runs/41") return { ...dispatchedRuns.find((run) => run.id === 41) };
      if (path === "/git/ref/heads/main") return { object: { sha: state.main } };
      if (path === "/rules/branches/main") {
        return [
          {
            type: "required_status_checks",
            parameters: {
              strict_required_status_checks_policy: state.strict,
              required_status_checks: [{ context: "lint + typecheck + test" }],
            },
          },
        ];
      }
      if (path.startsWith("/pulls?base=main&state=closed"))
        return prs.filter((pr) => pr.state === "closed");
      if (/^\/pulls\/\d+$/.test(path))
        return prs.find((pr) => pr.number === Number(path.split("/").at(-1)));
      if (path.startsWith("/actions/workflows/ci.yml/runs?")) {
        const query = new URLSearchParams(path.split("?")[1]);
        return {
          workflow_runs: [
            {
              event: "pull_request",
              head_sha: state.ciHead,
              conclusion: state.ci,
              head_branch: query.get("branch"),
              head_repository: repo,
            },
          ],
        };
      }
      if (path.startsWith("/actions/runs?")) {
        const query = new URLSearchParams(path.split("?")[1]);
        expect(query.get("branch")).toBe("main");
        return {
          workflow_runs: dispatchedRuns
            .filter((run) => (run.event ?? "workflow_dispatch") === query.get("event"))
            .filter((run) => !query.has("head_sha") || run.head_sha === query.get("head_sha"))
            .map((run) => ({ ...run, workflow_id: run.workflow_id || Number(run.workflow) || 1 })),
        };
      }
      if (/^\/actions\/workflows\/\d+\//.test(path))
        throw Object.assign(new Error("Retired workflow"), { status: 404 });
      if (path.startsWith("/actions/workflows/")) {
        const workflow = path.split("/")[3];
        const event = new URLSearchParams(path.split("?")[1]).get("event");
        return {
          workflow_runs: dispatchedRuns.filter(
            (run) => run.workflow === workflow && (run.event ?? "workflow_dispatch") === event,
          ),
        };
      }
      if (path.startsWith("/compare/"))
        return {
          status: "ahead",
          files: changedFiles,
          commits: [
            {
              parents: [{ sha: state.main }],
              commit: { message: "Published-stable: 2.0.0 " + base },
            },
          ],
        };
      if (path === "/git/commits/" + squashHead)
        return {
          parents: [{ sha: state.mergeParent ?? state.main }],
          tree: { sha: state.mergeTree ?? initialHead },
        };
      if (path.startsWith("/git/commits/"))
        return {
          tree: { sha: initialHead },
          message: state.candidateMessage ?? "Published-stable: 2.0.0 " + base,
        };
      if (path.startsWith("/git/ref/tags/v")) {
        if (!state.tag) throw noTag;
        return { object: { type: "commit", sha: state.tag } };
      }
      if (path.startsWith("/contents/")) {
        const version = state.version ?? "2.0.1";
        const itsBase = [base, nextBase].includes(path.split("?ref=")[1]);
        if (path.includes("capability-list.md") || path.includes("related-domains.md")) {
          if (state.noCapabilityAssets)
            throw Object.assign(new Error("Not Found"), { status: 404 });
          const name = path.includes("related-domains.md")
            ? "related-domains.md"
            : "capability-list.md";
          const defaults = {
            "capability-list.md": `# Capability list

Capability list (1 entries).

## Full-pull section titles (hard)

| 能力域 | 展示名（固定） |
| --- | --- |
| bailian-cli | 平台与通用能力 |

## Capability rows

| id | name (zh) | 能力域 | purpose (zh) | entry | changelog |
| --- | --- | --- | --- | --- | --- |
| text-chat | 文本对话 | [bailian-cli](../../../bailian-cli/SKILL.md) | chat | bl text chat --message <q> | 1.0.0 |
`,
            "related-domains.md": `# Related capability domains

| domain skill | prefer (ordered list \`id\`s) | notes |
| --- | --- | --- |
| bailian-cli | text-chat | notes |
`,
          };
          const head = !itsBase ? state.capabilityHead?.[name] : undefined;
          const base = state.capabilityBase?.[name];
          const text = head !== undefined ? head : base !== undefined ? base : defaults[name];
          return { encoding: "base64", content: Buffer.from(text).toString("base64") };
        }
        if (path.includes("SKILL.md")) {
          const skill = '---\nversion: "' + (itsBase ? "2.0.0" : version) + '"\n---\n';
          return { encoding: "base64", content: Buffer.from(skill).toString("base64") };
        }
        const changelog = "## [2.0.0] - 2026-01-01\n\n- Previously published content.\n";
        const text = path.includes("CHANGELOG")
          ? (itsBase ? "" : "## [" + version + "] - 2026-01-02\n\n- Updated behaviour.\n\n") +
            changelog
          : JSON.stringify({ name: "fixture", version: itsBase ? "2.0.0" : version });
        return { encoding: "base64", content: Buffer.from(text).toString("base64") };
      }
      throw new Error("Unexpected read: " + path);
    },
    async write(path, method, body, actor = "github-actions[bot]") {
      calls.push({ path, method, body });
      if (path === "/actions/runs/41/rerun-failed-jobs" && method === "POST") {
        const run = dispatchedRuns.find((item) => item.id === 41);
        if (run.status !== "completed") throw new Error("run already active");
        Object.assign(run, {
          status: "queued",
          conclusion: null,
          run_attempt: run.run_attempt + 1,
        });
        return null;
      }
      if (path === "/pulls" && method === "POST") {
        const number = Math.max(0, ...prs.map((pr) => pr.number)) + 1;
        return addPull(number, {
          head: { ref: body.head, repo, sha: state.openHead ?? editedHead },
        });
      }
      if (path.endsWith("/requested_reviewers") && method === "POST") {
        const number = Number(path.split("/")[2]);
        const pr = prs.find((pull) => pull.number === number);
        for (const login of body.reviewers) {
          pr.requested_reviewers.push({ login });
          reviewEvents
            .get(number)
            .push({ event: "review_requested", requested_reviewer: { login } });
        }
        return pr;
      }
      if (path === "/check-runs") {
        const check = { ...body, app: { slug: actor } };
        checks.push(check);
        if (state.dismissOnProof) reviews.set(Number(body.external_id.split(":")[1]), []);
        return check;
      }
      if (path.endsWith("/comments")) {
        const comment = { user: { login: actor, type: "Bot" }, body: body.body };
        comments.get(Number(path.split("/")[2])).push(comment);
        return comment;
      }
      if (method === "PATCH") {
        const pr = prs.find((pull) => pull.number === Number(path.split("/")[2]));
        pr.state = "closed";
        return pr;
      }
      if (path.endsWith("/merge")) {
        const pr = prs.find((pull) => pull.number === Number(path.split("/")[2]));
        expect(body).toEqual({ sha: pr.head.sha, merge_method: "squash" });
        Object.assign(pr, {
          merged: true,
          state: "closed",
          merge_commit_sha: squashHead,
          merged_by: { login: "github-actions[bot]" },
        });
        return { merged: true, sha: squashHead };
      }
      if (path.endsWith("/dispatches")) {
        if (state.failDispatch) {
          state.failDispatch = false;
          throw new Error("simulated dispatch failure");
        }
        if (path === "/dispatches") {
          const payload = body.client_payload;
          if (body.event_type === "agent-release-test-restart") {
            dispatchedRuns.push({
              workflow: "publish.yml",
              event: "repository_dispatch",
              actor: { login: "github-actions[bot]" },
              display_title: "重建稳定版发布 PR（替代 #" + payload.supersedes + "）",
              head_branch: "main",
            });
            return null;
          }
          if (body.event_type === "agent-release-live") {
            dispatchedRuns.push({
              workflow: "publish.yml",
              workflow_id: 289580512,
              path: ".github/workflows/publish.yml",
              head_sha: payload.merge_sha,
              event: "repository_dispatch",
              actor: { login: "github-actions[bot]" },
              display_title: "发布正式版 · PR #" + payload.release_pr + " · " + payload.merge_sha,
              head_branch: "main",
            });
            return null;
          }
          if (body.event_type === "stable-release-preview") {
            dispatchedRuns.push({
              workflow: "publish.yml",
              event: "repository_dispatch",
              actor: { login: "github-actions[bot]" },
              display_title:
                "Preview stable release PR #" + payload.release_pr + " at " + payload.head_sha,
              head_branch: "main",
            });
            return null;
          }
          expect(body.event_type).toBe("agent-release-test-receipt");
          dispatchedRuns.push({
            workflow: "publish.yml",
            event: "repository_dispatch",
            actor: { login: "github-actions[bot]" },
            display_title: "记录试跑结果 · PR #" + payload.release_pr + " · " + payload.merge_sha,
            head_branch: "main",
          });
          state.receipt = { simulated: true, mode: "stable", ...payload };
        } else {
          dispatchedRuns.push({
            workflow: path.split("/")[3],
            display_title: "Prepare stable release [replace #" + body.inputs.supersedes + "]",
            head_branch: "main",
          });
        }
        return null;
      }
      throw new Error("Unexpected write: " + path);
    },
  };
  const gate = (settings = config) =>
    runGate(api, settings, {
      write: (path, method, body) => api.write(path, method, body, state.proofApp),
    });
  return { api, gate, addPull, calls, checks, reviews, state, dispatchedRuns };
}

test("manual Start selects the exact stale candidate and delegates only retirement to Gate", async () => {
  const { api, addPull, calls, state } = fixture();
  const original = addPull(8);
  const settings = { ...config, resolveMode: async () => "test" };
  const plan = (mode = "test") => prepare(api, settings, { runId: "42", mode });
  expect(await plan()).toEqual({ existing: original.html_url });
  state.main = nextBase;
  await expect(plan("live")).rejects.toThrow("another mode");
  expect(await plan()).toEqual({ refresh: "8" });
  expect(calls).toHaveLength(0);
  expect(await refreshCandidate(api, settings, "8", "test")).toBe("restart-dispatched");
  expect(await plan()).toEqual({ refresh: "8" });
  expect(await refreshCandidate(api, settings, "8", "test")).toBe("restart-already-dispatched");
  expect(calls.filter(({ path }) => path === "/dispatches")).toHaveLength(1);
  expect(original.state).toBe("closed");
  original.merged = true;
  expect(await refreshCandidate(api, settings, "8", "test")).toBe("already-merged");
});
test.each(["failure", "cancelled"])(
  "an explicit Start recovers a %s replacement with a fresh plan only once",
  async (conclusion) => {
    const { api, addPull, state, calls, dispatchedRuns } = fixture();
    addPull(8);
    state.main = nextBase;
    const settings = { ...config, resolveMode: async () => "test" };
    const refresh = () => refreshCandidate(api, settings, "8", "test", true);
    expect(await refresh()).toBe("restart-dispatched");
    Object.assign(dispatchedRuns[0], { id: 41, status: "completed", conclusion, run_attempt: 2 });
    expect(await refresh()).toBe("restart-dispatched");
    expect(await refresh()).toBe("restart-already-dispatched");
    expect(calls.filter(({ path }) => path === "/dispatches")).toHaveLength(2);
  },
);
test("serialized refresh refuses current, draft, mode mismatch and ordinary pull requests", async () => {
  const { api, addPull, calls, state } = fixture();
  const pr = addPull(8);
  const settings = { ...config, resolveMode: async () => "test" };
  const refresh = (mode = "test") => refreshCandidate(api, settings, "8", mode);
  await expect(refresh()).rejects.toThrow("current");
  state.main = nextBase;
  await expect(refresh("live")).rejects.toThrow("mode");
  pr.draft = true;
  await expect(refresh()).rejects.toThrow("changed");
  pr.draft = false;
  pr.user.login = "ordinary";
  await expect(refresh()).rejects.toThrow("identity");
  expect(calls).toHaveLength(0);
});

test("an eligible stale Release PR is closed and Start is called automatically; a newly approved successor alone is published", async () => {
  const { api, gate, addPull, calls, reviews, state, dispatchedRuns } = fixture();
  const original = addPull(8);
  expect(await prepare(api, config, { runId: "40" })).toEqual({ existing: original.html_url });
  reviews.set(8, [review(initialHead)]);
  state.main = nextBase;
  expect(await gate()).toBe("stale-restarted");
  expect(original).toMatchObject({ state: "closed", merged: false });
  expect(calls.map(({ path, method }) => [method, path])).toEqual([
    ["POST", "/issues/8/comments"],
    ["PATCH", "/pulls/8"],
    ["POST", "/dispatches"],
  ]);
  expect(calls.at(-1).body).toEqual({
    event_type: "agent-release-test-restart",
    client_payload: { supersedes: "8" },
  });
  expect(await gate()).toBe("restart-already-dispatched");

  const replacement = await prepare(api, config, { runId: "41", supersedes: "8" });
  expect(replacement).toEqual({ base: nextBase, branch: "release/agent-test/" + nextBase + "-r8" });
  await expect(
    openPreparedRelease(api, config, {
      ...replacement,
      version: "2.0.1",
      supersedes: "8",
      body: "Generated changelog and evidence",
    }),
  ).resolves.toMatch(/\/pull\/9$/);
  expect(calls.at(-1).body.body).toContain("#8");
  reviews.set(9, [review(initialHead)]);
  expect(await gate()).toBe("waiting-for-ci");
  state.ciHead = editedHead;
  expect(await gate()).toBe("waiting-for-approval");
  reviews.set(9, [review(initialHead), review(editedHead, "APPROVED", 2)]);
  expect(await gate()).toBe("publish-dispatched");
  expect(calls.at(-1).body).toEqual({
    event_type: "agent-release-test-receipt",
    client_payload: { release_pr: "9", release_version: "2.0.1", merge_sha: squashHead },
  });
  expect(await gate()).toBe("publish-already-dispatched");
  expect(dispatchedRuns.map((run) => run.workflow)).toEqual(["publish.yml", "publish.yml"]);
  expect(state.receipt).toMatchObject({ simulated: true, release_pr: "9", merge_sha: squashHead });
  await expect(prepare(api, config, { runId: "42" })).rejects.toThrow("needs to finish publishing");
});

test("a new publication between review and merge stops the Gate", async () => {
  const { gate, addPull, reviews, calls } = fixture();
  addPull(8);
  reviews.set(8, [review(initialHead)]);
  let lookups = 0;
  await expect(
    gate({
      ...config,
      publication: async () =>
        ++lookups === 1 ? { version: "2.0.0", sha: base } : { version: "2.0.1", sha: nextBase },
    }),
  ).rejects.toThrow("Published baseline changed");
  expect(calls.some((c) => c.path.endsWith("/merge"))).toBe(false);
});

test("a completed test receipt permits a fresh 2.23.0 review against published 2.22.0", async () => {
  const { api, gate, addPull, calls, reviews, state, dispatchedRuns } = fixture();
  const publishedSha = "f".repeat(40);
  addPull(7, {
    state: "closed",
    merged: true,
    merged_by: { login: "github-actions[bot]" },
    merge_commit_sha: base,
  });
  await api.write("/dispatches", "POST", {
    event_type: "agent-release-test-receipt",
    client_payload: { release_pr: "7", release_version: "2.23.0", merge_sha: base },
  });
  Object.assign(dispatchedRuns.at(-1), { id: 123, conclusion: "success" });
  state.publishJobs = [
    { conclusion: "success", steps: [{ name: "Record tested source", conclusion: "skipped" }] },
  ];
  await expect(prepare(api, config, { runId: "200" })).rejects.toThrow(
    "needs to finish publishing",
  );
  state.publishJobs[0].steps[0].conclusion = "success";
  await expect(prepare(api, config, { runId: "200" })).resolves.toMatchObject({ base });
  addPull(8);
  const releaseConfig = {
    ...config,
    publication: async () => ({ version: "2.22.0", sha: publishedSha }),
  };
  expect(await gate(releaseConfig)).toBe("waiting-for-approval");
  reviews.set(8, [review(initialHead)]);
  const original = api.get.bind(api);
  const history = "## [2.22.0] - 2026-12-10\n\n- Published.\n";
  api.get = async (path) => {
    if (path === "/compare/" + base + "..." + initialHead)
      return {
        status: "ahead",
        files: changedFiles.filter((f) => f.filename.startsWith("CHANGELOG")),
        commits: [
          {
            parents: [{ sha: base }],
            commit: { message: "Published-stable: 2.22.0 " + publishedSha },
          },
        ],
      };
    if (path.startsWith("/contents/")) {
      const ref = path.split("?ref=")[1];
      const text = path.includes("CHANGELOG")
        ? (ref === publishedSha
            ? ""
            : "## [2.23.0] - 2026-12-12\n\n- " +
              (ref === base ? "Draft" : "Revised") +
              " change.\n\n") + history
        : JSON.stringify({ version: ref === publishedSha ? "2.22.0" : "2.23.0" });
      return { encoding: "base64", content: Buffer.from(text).toString("base64") };
    }
    return original(path);
  };
  expect(await gate(releaseConfig)).toBe("publish-dispatched");
  expect(calls.at(-1).body.client_payload.release_version).toBe("2.23.0");
});

test("a stale stable Release PR restarts before CI or approval", async () => {
  const { gate, addPull, state, dispatchedRuns } = fixture();
  const original = addPull(8);
  Object.assign(state, { main: nextBase, ci: null });

  expect(await gate()).toBe("stale-restarted");
  expect(original).toMatchObject({ state: "closed", merged: false });
  expect(await gate()).toBe("restart-already-dispatched");
  expect(dispatchedRuns).toMatchObject([
    {
      workflow: "publish.yml",
      event: "repository_dispatch",
      display_title: "重建稳定版发布 PR（替代 #8）",
    },
  ]);
});

test("a failed dispatch is recovered from the closed PR without repeating the close or publish", async () => {
  const { gate, addPull, calls, reviews, state } = fixture();
  const pr = addPull(8);
  reviews.set(8, [review(initialHead)]);
  Object.assign(state, { main: nextBase, failDispatch: true });
  await expect(gate()).rejects.toThrow("simulated dispatch failure");
  expect(pr.state).toBe("closed");
  expect(await gate()).toBe("restart-dispatched");
  expect(await gate()).toBe("restart-already-dispatched");
  expect(calls.filter(({ method }) => method === "PATCH")).toHaveLength(1);
  expect(calls.some(({ path }) => path.includes("449307194"))).toBe(false);
});

test("a matching title from an unrelated workflow cannot suppress a stale candidate restart", async () => {
  const { gate, addPull, state, dispatchedRuns } = fixture();
  addPull(8, { created_at: "2026-12-01T00:00:00Z" });
  state.main = nextBase;
  dispatchedRuns.push({
    workflow: "1234",
    event: "workflow_dispatch",
    display_title: "Prepare stable release [replace #8]",
    head_branch: "main",
  });
  expect(await gate()).toBe("stale-restarted");
  expect(dispatchedRuns).toHaveLength(2);
});

test("incomplete retired workflow history never authorizes a replacement dispatch", async () => {
  for (const rows of [[{}], Array(1000).fill({ workflow_id: 42 })]) {
    const { api, gate, addPull, state, dispatchedRuns } = fixture();
    addPull(8, { created_at: "2026-12-01T00:00:00Z" });
    state.main = nextBase;
    const list = api.list.bind(api);
    api.list = async (path, key) => {
      if (!path.startsWith("/actions/runs?")) return list(path, key);
      expect(new URLSearchParams(path.split("?")[1]).get("created")).toBe(">=2026-12-01T00:00:00Z");
      return rows;
    };
    await expect(gate()).rejects.toThrow("Incomplete historical workflow listing");
    expect(dispatchedRuns).toHaveLength(0);
  }
});

test("an earlier automatic restart dispatched through the old Start form remains recognized", async () => {
  const { gate, addPull, state, dispatchedRuns } = fixture();
  addPull(8);
  state.main = nextBase;
  dispatchedRuns.push({
    workflow: "449307191",
    event: "workflow_dispatch",
    display_title: "Prepare stable release [replace #8]",
    head_branch: "main",
  });

  expect(await gate()).toBe("stale-restarted");
  expect(dispatchedRuns).toHaveLength(1);
});

test("the Gate ignores feature PRs and refuses replacement of an unrelated closed PR", async () => {
  const { api, gate, addPull, calls } = fixture();
  addPull(1, { user: { type: "User", login: "developer" } });
  addPull(2, { state: "closed" });
  expect(await gate()).toBe("no-release");
  await expect(prepare(api, config, { runId: "51", supersedes: "2" })).rejects.toThrow("stale PR");
  expect(calls).toEqual([]);
});

test("a current changes request blocks approval; comments and approvals on older heads cannot satisfy it", () => {
  expect(approved([review(initialHead)], config.reviewers, editedHead)).toBe(false);
  expect(
    approved(
      [review(editedHead), review(editedHead, "COMMENTED", 2)],
      config.reviewers,
      editedHead,
    ),
  ).toBe(true);
  expect(
    approved(
      [review(editedHead), review(editedHead, "CHANGES_REQUESTED", 2)],
      config.reviewers,
      editedHead,
    ),
  ).toBe(false);
});

test("automatic merge requires the protected up-to-date CI rule", async () => {
  const { gate, addPull, calls, reviews, state } = fixture();
  addPull(8);
  reviews.set(8, [review(initialHead)]);
  state.strict = false;
  await expect(gate()).rejects.toThrow("up-to-date branch policy");
  expect(calls).toEqual([]);
});

test("publish rejects a raced merge base, a different version, or an existing tag on another SHA", async () => {
  const { api, addPull, checks, reviews, state } = fixture();
  addPull(8, {
    merged: true,
    state: "closed",
    merge_commit_sha: squashHead,
    merged_by: { login: "github-actions[bot]" },
  });
  reviews.set(8, [review(initialHead)]);
  checks.push(gateCheck());
  state.mergeParent = nextBase;
  await expect(verifyMerge(api, config, 8, squashHead, "2.0.1")).rejects.toThrow(
    "main changed before merge",
  );
  state.mergeParent = base;
  state.mergeTree = editedHead;
  await expect(verifyMerge(api, config, 8, squashHead, "2.0.1")).rejects.toThrow(
    "differs from the reviewed release head",
  );
  delete state.mergeTree;
  await expect(verifyMerge(api, config, 8, squashHead, "2.0.2")).rejects.toThrow(
    "version does not match",
  );
  state.tag = initialHead;
  await expect(verifyMerge(api, config, 8, squashHead, "2.0.1")).rejects.toThrow(
    "different commit",
  );
  state.tag = squashHead;
  await expect(verifyMerge(api, config, 8, squashHead, "2.0.1")).resolves.toBe("2.0.1");
});

test("requests an approval from the allowlist and reuses the request on workflow retry", async () => {
  const { api, addPull, calls } = fixture();
  const pr = addPull(8);
  const start = { runId: "100" };

  expect(await requestReleaseReview(api, config, start)).toMatchObject({ requested: ["reviewer"] });
  expect(await requestReleaseReview(api, config, start)).toMatchObject({ requested: [] });
  // Removing the pending request does not erase its notification history.
  pr.requested_reviewers = [];
  expect(await requestReleaseReview(api, config, start)).toMatchObject({ requested: [] });
  expect(calls).toEqual([
    { path: "/pulls/8/requested_reviewers", method: "POST", body: { reviewers: ["reviewer"] } },
  ]);
});

test("requests review on a replacement but does not re-notify a reviewer who submitted a review", async () => {
  const { api, addPull, calls, reviews } = fixture();
  const old = addPull(8, { state: "closed" });
  const replacement = addPull(9, {
    head: { ...old.head, ref: "release/agent-test/" + base + "-r8" },
  });
  reviews.set(9, [review(initialHead, "APPROVED")]);
  expect(await requestReleaseReview(api, config, { runId: "101", supersedes: "8" })).toMatchObject({
    url: replacement.html_url,
    requested: [],
  });
  expect(calls).toEqual([]);

  reviews.set(9, []);
  expect(await requestReleaseReview(api, config, { runId: "101", supersedes: "8" })).toMatchObject({
    requested: ["reviewer"],
  });
  expect(calls).toHaveLength(1);
  expect(calls[0].path).toBe("/pulls/9/requested_reviewers");
});

test("ignores old retries, stale release PRs, and ordinary PRs", async () => {
  const { api, addPull, calls, state } = fixture();
  const old = addPull(8, { state: "closed" });
  addPull(9, { head: { ...old.head, ref: "release/agent-test/" + base + "-s200" } });
  addPull(10, { user: { type: "User", login: "developer" } });

  expect(await requestReleaseReview(api, config, { runId: "100" })).toBeNull();
  state.main = nextBase;
  expect(await requestReleaseReview(api, config, { runId: "200" })).toBeNull();
  expect(calls).toEqual([]);
});

test("skips a review request if main advances while reading prior notifications", async () => {
  const { api, addPull, calls, state } = fixture();
  addPull(8);
  state.advanceMainDuringNotification = true;
  expect(await requestReleaseReview(api, config, { runId: "100" })).toBeNull();
  expect(calls).toEqual([]);
});

test("a closed PR merged by the shared Actions bot needs both current checks and an App Gate record", async () => {
  const { gate, addPull, calls, checks, reviews, state } = fixture();
  addPull(8, {
    state: "closed",
    merged: true,
    merge_commit_sha: squashHead,
    merged_by: { login: "github-actions[bot]" },
  });
  state.ci = "failure";
  await expect(gate()).rejects.toThrow("passing CI");
  state.ci = "success";
  reviews.set(8, [review(editedHead)]);
  await expect(gate()).rejects.toThrow("approval");
  reviews.set(8, [review(initialHead)]);
  await expect(gate()).rejects.toThrow("Gate record");
  checks.push(
    gateCheck({ app: { slug: "github-actions" } }),
    gateCheck({ external_id: "stable-release:9:" + base }),
    gateCheck({ external_id: "stable-release:8:" + nextBase }),
    gateCheck({ head_sha: editedHead }),
    gateCheck({ conclusion: "failure" }),
  );
  await expect(gate()).rejects.toThrow("Gate record");
  expect(calls).toEqual([]);
});

test("recovery dispatches the merged candidate exactly once even with a newer open PR", async () => {
  const { api, gate, addPull, calls, reviews, state, dispatchedRuns } = fixture();
  const merged = addPull(8);
  reviews.set(8, [review(initialHead)]);
  state.failDispatch = true;
  await expect(gate()).rejects.toThrow("simulated dispatch failure");
  expect(merged.merged).toBe(true);
  const waiting = addPull(9);
  reviews.set(9, [review(initialHead)]);

  expect(await recoverStablePublish(api, config)).toBe("publish-dispatched");
  expect(await recoverStablePublish(api, config)).toBe("publish-already-dispatched");
  expect(dispatchedRuns).toHaveLength(1);
  expect(state.receipt).toMatchObject({ release_pr: "8", merge_sha: squashHead });
  expect(calls.filter(({ method }) => method === "PUT")).toHaveLength(1);
  expect(waiting).toMatchObject({ state: "open", merged: false });
});

test("recovery leaves an approved open candidate and a manually merged candidate alone", async () => {
  const { api, addPull, calls, reviews } = fixture();
  addPull(8, {
    state: "closed",
    merged: true,
    merge_commit_sha: squashHead,
    merged_by: { login: "release-manager" },
  });
  addPull(9);
  reviews.set(9, [review(initialHead)]);

  expect(await recoverStablePublish(api, config)).toBe("no-merged-release");
  expect(calls).toEqual([]);
});

test("approval dismissed while the Gate records the check prevents merge", async () => {
  const { gate, addPull, calls, reviews, state } = fixture();
  const pr = addPull(8);
  reviews.set(8, [review(initialHead)]);
  state.dismissOnProof = true;
  expect(await gate()).toBe("candidate-changed");
  expect(pr.merged).toBe(false);
  expect(calls.map(({ path }) => path)).toEqual(["/check-runs"]);
});

test("restart and manual Start replays return the original result even after that PR was closed", async () => {
  const { api, gate, addPull, calls, reviews, state, dispatchedRuns } = fixture();
  const original = addPull(8);
  reviews.set(8, [review(initialHead)]);
  state.main = nextBase;
  expect(await gate()).toBe("stale-restarted");
  const plan = await prepare(api, config, { runId: "41", supersedes: "8" });
  const request = { ...plan, version: "2.0.1", supersedes: "8", body: "Generated release" };
  const replacementUrl = await openPreparedRelease(api, config, request);
  await api.write("/pulls/9", "PATCH", { state: "closed" });
  calls.length = 0;
  dispatchedRuns.length = 0;
  state.main = "f".repeat(40);
  expect(await gate()).toBe("restart-already-replaced");
  expect(await prepare(api, config, { runId: "41", supersedes: "8" })).toEqual({
    existing: replacementUrl,
  });
  expect(await openPreparedRelease(api, config, request)).toBe(replacementUrl);
  expect(await prepare(api, config, { runId: "100" })).toEqual({ existing: original.html_url });
  expect(calls).toEqual([]);
});

test("a Gate record produced by the shared token cannot authorize a merge", async () => {
  const { gate, addPull, calls, reviews, state } = fixture();
  const pr = addPull(8);
  reviews.set(8, [review(initialHead)]);
  state.proofApp = "github-actions";
  await expect(gate()).rejects.toThrow("must be written by the release App");
  expect(pr.merged).toBe(false);
  expect(calls.map(({ path }) => path)).toEqual(["/check-runs"]);
});

test("a forged repository event cannot suppress a real stable dispatch", async () => {
  const { gate, addPull, reviews, dispatchedRuns } = fixture();
  addPull(8);
  reviews.set(8, [review(initialHead)]);
  dispatchedRuns.push({
    workflow: "publish.yml",
    event: "repository_dispatch",
    actor: { login: "developer" },
    display_title: "Agent release test PR #8 at " + squashHead,
    head_branch: "main",
    conclusion: "success",
  });
  expect(await gate()).toBe("publish-dispatched");
  expect(await gate()).toBe("publish-already-dispatched");
});

test("the previous successful manual-dispatch receipt remains recognized after cutover", async () => {
  const { api, gate, addPull, reviews, dispatchedRuns, state } = fixture();
  addPull(8);
  reviews.set(8, [review(initialHead)]);
  expect(await gate()).toBe("publish-dispatched");
  dispatchedRuns[0].conclusion = "failure";
  dispatchedRuns.push({
    ...dispatchedRuns[0],
    id: 123,
    workflow: "449307194",
    display_title: "Agent release test PR #8 at " + squashHead,
    event: "workflow_dispatch",
    conclusion: "success",
  });
  state.publishJobs = [{ conclusion: "skipped" }];
  await expect(recoverStablePublish(api, config)).rejects.toThrow("Inspect the original run");
  expect(dispatchedRuns).toHaveLength(2);
  await expect(prepare(api, config, { runId: "42" })).rejects.toThrow("needs to finish publishing");
  state.publishJobs = [
    { conclusion: "success", steps: [{ name: "Record tested source", conclusion: "skipped" }] },
  ];
  await expect(prepare(api, config, { runId: "42" })).rejects.toThrow("needs to finish publishing");
  state.publishJobs[0].steps[0].conclusion = "success";
  await expect(prepare(api, config, { runId: "42" })).resolves.toMatchObject({ base });
});

test("a failed replacement Start before PR creation is retried on the original run", async () => {
  const { api, gate, state, calls, addPull, dispatchedRuns } = fixture();
  addPull(8);
  state.main = nextBase;
  await gate();
  Object.assign(dispatchedRuns[0], {
    id: 41,
    status: "completed",
    conclusion: "failure",
    run_attempt: 1,
  });
  expect(await gate()).toBe("restart-rerun-requested");
  expect(await gate()).toBe("restart-already-dispatched");
  const plan = await prepare(api, config, { runId: "41", supersedes: "8" });
  const successor = await openPreparedRelease(api, config, {
    ...plan,
    supersedes: "8",
    version: "2.0.1",
    body: "Replacement",
  });
  Object.assign(dispatchedRuns[0], { status: "completed", conclusion: "success" });
  expect(await prepare(api, config, { runId: "41", supersedes: "8" })).toEqual({
    existing: successor,
  });
  expect(await gate()).toBe("waiting-for-ci");
  expect(calls.filter(({ path }) => path === "/pulls")).toHaveLength(1);
  expect(calls.filter(({ path }) => path === "/dispatches")).toHaveLength(1);
  expect(calls.filter(({ path }) => path === "/actions/runs/41/rerun-failed-jobs")).toHaveLength(1);
});

test("two concurrent reconciliations of a failed Start accept one queued retry", async () => {
  const { gate, state, addPull, dispatchedRuns, calls } = fixture();
  addPull(8);
  state.main = nextBase;
  await gate();
  Object.assign(dispatchedRuns[0], {
    id: 41,
    status: "completed",
    conclusion: "failure",
    run_attempt: 1,
  });
  expect((await Promise.all([gate(), gate()])).sort()).toEqual([
    "restart-already-dispatched",
    "restart-rerun-requested",
  ]);
  expect(dispatchedRuns[0].run_attempt).toBe(2);
  expect(calls.filter(({ path }) => path === "/dispatches")).toHaveLength(1);
});

test.each([
  ["success", 1],
  ["failure", 2],
  ["cancelled", 1],
])(
  "a completed %s on attempt %i without a successor calls for inspection",
  async (conclusion, run_attempt) => {
    const { gate, state, addPull, dispatchedRuns, calls } = fixture();
    addPull(8);
    state.main = nextBase;
    await gate();
    Object.assign(dispatchedRuns[0], { id: 41, status: "completed", conclusion, run_attempt });
    const writes = calls.length;
    await expect(gate()).rejects.toThrow("Replacement Start run 41 ended with " + conclusion);
    expect(calls).toHaveLength(writes);
  },
);

test.each(["pull_request", "pull_request_review"])(
  "stable Gate dispatches once when %s finishes first",
  async (first) => {
    const { api, addPull, gate, state, reviews, calls, dispatchedRuns } = fixture();
    const pr = addPull(8);
    pr.user.id = 17;
    const decision = review(initialHead);
    decision.user.id = 19;
    const live = { ...config, resolveMode: async () => "live", allowLive: true, reviewerIds: [19] };
    const signal = async (event) => {
      if (event === "pull_request") state.ci = "success";
      else reviews.set(8, [decision]);
      expect(
        await authorizeSignal(api, config, {
          event,
          conclusion: "success",
          head_repository: pr.head.repo,
          head_branch: pr.head.ref,
          head_sha: pr.head.sha,
        }),
      ).toBe(true);
      return gate(live);
    };
    state.ci = "in_progress";
    const ciFirst = first === "pull_request";
    expect(await signal(first)).toBe(ciFirst ? "waiting-for-approval" : "waiting-for-ci");
    expect(calls).toEqual([]);
    expect(await signal(ciFirst ? "pull_request_review" : "pull_request")).toBe(
      "publish-dispatched",
    );
    expect(await recoverStablePublish(api, live)).toBe("publish-already-dispatched");
    expect(dispatchedRuns).toHaveLength(1);
    expect(dispatchedRuns[0]).toMatchObject({ workflow: "publish.yml", head_sha: squashHead });
  },
);

test("live Gate keeps the nine-file path when capability assets are absent", async () => {
  const { api, addPull, gate, state, reviews, dispatchedRuns } = fixture();
  state.noCapabilityAssets = true;
  const pr = addPull(8);
  pr.user.id = 17;
  const decision = review(initialHead);
  decision.user.id = 19;
  reviews.set(8, [decision]);
  const live = { ...config, resolveMode: async () => "live", allowLive: true, reviewerIds: [19] };
  expect(await gate(live)).toBe("publish-dispatched");
  expect(dispatchedRuns).toHaveLength(1);
  expect(await recoverStablePublish(api, live)).toBe("publish-already-dispatched");
});

test("live Gate rejects cleared capability assets instead of falling back to defaults", async () => {
  const { addPull, gate, state, reviews } = fixture();
  const pr = addPull(8);
  pr.user.id = 17;
  const decision = review(initialHead);
  decision.user.id = 19;
  reviews.set(8, [decision]);
  state.ci = "success";
  state.capabilityHead = {
    "capability-list.md": "",
    "related-domains.md": `# Related capability domains

| domain skill | prefer (ordered list \`id\`s) | notes |
| --- | --- | --- |
| bailian-cli | text-chat | notes |
`,
  };
  const live = { ...config, resolveMode: async () => "live", allowLive: true, reviewerIds: [19] };
  await expect(gate(live)).rejects.toThrow(
    /Capability list must declare \(N entries\)|Missing capability/,
  );
});

test("only current signals for the active bot PR can enter the write job", async () => {
  const { api, addPull } = fixture();
  const pr = addPull(8);
  const run = {
    event: "pull_request",
    conclusion: "success",
    head_repository: pr.head.repo,
    head_branch: pr.head.ref,
    head_sha: pr.head.sha,
  };
  expect(await authorizeSignal(api, config, run)).toBe(true);
  expect(await authorizeSignal(api, config, { ...run, event: "pull_request_review" })).toBe(true);
  for (const changed of [
    { head_sha: editedHead },
    { event: "push" },
    { head_branch: "feature" },
    { head_repository: { full_name: "other/repo" } },
  ])
    expect(await authorizeSignal(api, config, { ...run, ...changed })).toBe(false);
  pr.user = { login: "contributor", type: "User" };
  expect(await authorizeSignal(api, config, run)).toBe(false);
});

test("read-only mode evidence comes from the authenticated original Start", async () => {
  const { api, addPull } = fixture();
  const pr = addPull(8);
  const run = {
    id: 100,
    event: "workflow_dispatch",
    conclusion: "success",
    path: ".github/workflows/agent-release-start.yml",
    head_branch: "main",
    repository: { full_name: config.repository },
    display_title: "Agent release test (stable)",
  };
  const upstream = api.get.bind(api);
  api.get = (path) => (path === "/actions/runs/100" ? run : upstream(path));
  pr.title = "Agent release live (stable)";
  expect(await originalTestStart(api, config, 8)).toBe(100);
  run.display_title = "Agent release live (stable)";
  await expect(originalTestStart(api, config, 8)).rejects.toThrow("did not select test");
  run.display_title = "Agent release test (stable)";
  for (const [key, value] of Object.entries({
    id: 101,
    event: "push",
    conclusion: "failure",
    path: "other",
    head_branch: "other",
    repository: { full_name: "other/repo" },
    display_title: "unknown",
  })) {
    const old = run[key];
    run[key] = value;
    await expect(originalTestStart(api, config, 8)).rejects.toThrow();
    run[key] = old;
  }
});

test("offline destination accepts only bytes belonging to the inspected merge and build attempt", async () => {
  const { inspectTestBundle } = await import("./test-bundle-evidence.mjs");
  const { createHash } = await import("node:crypto");
  const { api, addPull, checks, reviews, state } = fixture();
  addPull(8, {
    merged: true,
    state: "closed",
    merge_commit_sha: squashHead,
    merged_by: { login: "github-actions[bot]" },
  });
  state.main = squashHead;
  state.mergeParent = base;
  checks.push(gateCheck());
  reviews.set(8, [review(initialHead)]);
  await verifyMerge(api, config, 8, squashHead);
  const merge = {
    repository: config.repository,
    sha: squashHead,
    tree: (await api.get("/git/commits/" + squashHead)).tree.sha,
  };
  const bytes = Buffer.from("synthetic archive");
  const producer = {
    repository: config.repository,
    runId: 17,
    attempt: 2,
    source: merge.sha,
    tree: merge.tree,
    result: "success",
  };
  const artifact = {
    repository: config.repository,
    id: 38,
    runId: 17,
    name: "prepared-17-2",
    expired: false,
    digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
  };
  const records = { merge, producer, artifact, bytes };
  expect(inspectTestBundle(records)).toEqual({
    mode: "test",
    source: squashHead,
    artifactId: 38,
    digest: artifact.digest,
  });
  for (const change of [
    { bytes: Buffer.from("different") },
    { producer: { ...producer, source: initialHead } },
    { producer: { ...producer, tree: editedHead } },
    { producer: { ...producer, attempt: 1 } },
    { artifact: { ...artifact, expired: true } },
    { artifact: { ...artifact, runId: 18 } },
    { artifact: { ...artifact, repository: "other/repo" } },
  ])
    expect(() => inspectTestBundle({ ...records, ...change })).toThrow();
});

test("live handoff requires opt-in, delivers only the approved squash SHA, and deduplicates", async () => {
  const { api, addPull, checks, reviews, calls, dispatchedRuns } = fixture();
  addPull(8, {
    merged: true,
    state: "closed",
    merge_commit_sha: squashHead,
    merged_by: { login: "github-actions[bot]" },
  });
  checks.push(gateCheck());
  reviews.set(8, [review(initialHead)]);
  const live = { ...config, resolveMode: async () => "live", allowLive: false };
  await expect(recoverStablePublish(api, live)).rejects.toThrow("disabled");
  expect(calls).toEqual([]);
  live.allowLive = true;
  expect(await recoverStablePublish(api, live)).toBe("publish-dispatched");
  expect(calls.at(-1).body).toEqual({
    event_type: "agent-release-live",
    client_payload: { release_pr: "8", release_version: "2.0.1", merge_sha: squashHead },
  });
  expect(await recoverStablePublish(api, live)).toBe("publish-already-dispatched");
  // Dispatch can land after main moved. Do not hide the rejected run by filtering on head_sha.
  dispatchedRuns[0].head_sha = nextBase;
  await expect(recoverStablePublish(api, live)).rejects.toThrow("Unexpected delivery source");
  expect(calls).toHaveLength(1);
  dispatchedRuns[0].head_sha = squashHead;
  // Earlier English records must still prevent a second dispatch, including after consolidation.
  dispatchedRuns[0].display_title = "Agent release live PR #8 at " + squashHead;
  expect(await recoverStablePublish(api, live)).toBe("publish-already-dispatched");
  // A run made before consolidation is still the sole owner, even when its workflow is gone.
  Object.assign(dispatchedRuns[0], {
    workflow_id: 449307196,
    workflow: "449307196",
    path: ".github/workflows/prepare-release.yml",
  });
  expect(await recoverStablePublish(api, live)).toBe("publish-already-dispatched");
  dispatchedRuns[0].conclusion = "failure";
  await expect(recoverStablePublish(api, live)).rejects.toThrow("did not finish");
  expect(calls).toHaveLength(1);
});

test("automatic authorization binds the original live Start, independent reviewer, merge tree and current build run", async () => {
  const { api, addPull, checks, reviews, state } = fixture();
  const repo = config.repository;
  const productionRepo = "modelstudioai/cli";
  const pr = addPull(8, {
    merged: true,
    state: "closed",
    merge_commit_sha: squashHead,
    merged_by: { login: "github-actions[bot]" },
  });
  pr.head.repo.full_name = productionRepo;
  pr.user.id = 17;
  const decision = review(initialHead);
  decision.user.id = 19;
  reviews.set(8, [decision]);
  checks.push(gateCheck());
  const original = api.get.bind(api);
  const start = {
    id: 100,
    path: ".github/workflows/publish.yml",
    repository: { full_name: productionRepo },
    event: "workflow_dispatch",
    head_branch: "main",
    conclusion: "success",
    display_title: "准备正式版发布 PR",
  };
  const run = {
    id: 7,
    run_attempt: 1,
    repository: { full_name: productionRepo },
    head_branch: "main",
    head_sha: squashHead,
    path: ".github/workflows/publish.yml",
    workflow_id: 289580512,
    event: "repository_dispatch",
    actor: { login: "github-actions[bot]" },
    status: "in_progress",
  };
  api.get = async (path) => {
    if (path === "/actions/runs/100") return start;
    if (path === "/actions/runs/7/attempts/1") return run;
    const result = await original(path);
    if (path.startsWith("/actions/workflows/ci.yml/runs?"))
      result.workflow_runs[0].head_repository = { full_name: productionRepo };
    return result;
  };
  const env = {
    GITHUB_REPOSITORY: productionRepo,
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: run.event,
    GITHUB_WORKFLOW_REF: productionRepo + "/" + run.path + "@refs/heads/main",
    AGENT_RELEASE_LIVE_ENABLED: "true",
    RELEASE_ENTRY: "prepared",
    GITHUB_SHA: squashHead,
    GITHUB_RUN_ID: "7",
    GITHUB_RUN_ATTEMPT: "1",
    RELEASE_BOT_LOGIN: config.bot,
    RELEASE_APPROVERS: "reviewer",
    RELEASE_REVIEWER_IDS: "[19]",
  };
  const event = {
    action: "agent-release-live",
    sender: { login: run.actor.login, type: "Bot" },
    client_payload: { release_pr: "8", release_version: "2.0.1", merge_sha: squashHead },
  };
  const check = (override = {}) => authorizeAgentRun(api, { ...env, ...override }, event);
  expect(await check()).toMatchObject({
    reviewer: 19,
    reviewCommit: initialHead,
    source: squashHead,
    runId: 7,
    attempt: 1,
  });
  for (const override of [
    { AGENT_RELEASE_LIVE_ENABLED: "false" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_SHA: initialHead },
    { RELEASE_REVIEWER_IDS: "[17]" },
    { GITHUB_WORKFLOW_REF: repo + "/other" },
    {
      GITHUB_WORKFLOW_REF:
        productionRepo + "/.github/workflows/prepare-release.yml@refs/heads/main",
    },
  ])
    await expect(check(override)).rejects.toThrow();
  for (const title of [
    "Agent release test (stable)",
    "Agent release live (stable)",
    "Publish channel · main",
    "发布 beta 版 · main",
    "补发正式版 · 8:finish-npm",
    "准备正式版发布 PR (test)",
  ]) {
    start.display_title = title;
    await expect(check()).rejects.toThrow("Not a stable Publish request");
  }
  start.display_title = "Publish stable (Agent)";
  expect(await check()).toMatchObject({ source: squashHead });
  state.mergeTree = editedHead;
  await expect(check()).rejects.toThrow("tree");
  state.mergeTree = initialHead;
  const terminal = {
    ...run,
    run_number: 12,
    status: "completed",
    conclusion: "failure",
    display_title: "发布正式版 · PR #8 · " + squashHead,
  };
  const request = api.get.bind(api);
  api.get = (path) =>
    ["/actions/runs/7", "/actions/runs/7/attempts/1"].includes(path) ? terminal : request(path);
  const recorded = {
    done: false,
    id: {
      generation: 12,
      mode: "stable",
      version: "2.0.1",
      source: squashHead,
      digest: "1".repeat(64),
    },
    approval: {
      pr: 8,
      runId: 7,
      attempt: 1,
      reviewId: decision.id,
      commit: initialHead,
      artifactId: 39,
      artifactDigest: "sha256:" + "2".repeat(64),
    },
  };
  const repairEnv = {
    ...env,
    GITHUB_SHA: nextBase,
    RECEIPT_PR: "8",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_WORKFLOW_REF: productionRepo + "/.github/workflows/publish.yml@refs/heads/main",
  };
  const recover = (owner = recorded) => recoverAgentReceipt(api, repairEnv, owner);
  expect(await recover()).toMatchObject({
    artifactId: 39,
    source: squashHead,
    reviewCommit: initialHead,
  });
  for (const title of [
    "发布正式版 · PR #9 · " + squashHead,
    "发布正式版 · PR #8 · " + nextBase,
    "记录试跑结果 · PR #8 · " + squashHead,
  ]) {
    terminal.display_title = title;
    await expect(recover()).rejects.toThrow();
  }
  terminal.display_title = "Agent release live PR #8 at " + squashHead;
  expect(await recover()).toMatchObject({ source: squashHead, artifactId: 39 });
  const legacy = { path: ".github/workflows/prepare-release.yml", workflow_id: 449307196 };
  Object.assign(terminal, legacy);
  expect(await recover()).toMatchObject({ source: squashHead, artifactId: 39 });
  terminal.workflow_id = 289580512;
  await expect(recover()).rejects.toThrow();
  Object.assign(terminal, run, { run_number: 12, status: "completed", conclusion: "failure" });
  for (const other of [
    null,
    { ...recorded, done: true },
    { ...recorded, id: { ...recorded.id, generation: 13 } },
    { ...recorded, approval: { ...recorded.approval, pr: 9 } },
    { ...recorded, approval: { ...recorded.approval, reviewId: 99 } },
  ])
    await expect(recover(other)).rejects.toThrow();
  for (const field of [
    { status: "in_progress" },
    { run_attempt: 2 },
    { path: "different.yml" },
    { conclusion: "success" },
    { head_sha: nextBase },
  ]) {
    Object.assign(terminal, field);
    await expect(recover()).rejects.toThrow();
    Object.assign(terminal, run, { run_number: 12, status: "completed", conclusion: "failure" });
  }
});

test("release tool subprocess environments exclude credentials and Actions state", () => {
  const originalKey = process.env.RELEASE_CODEX_API_KEY;
  const originalSecret = process.env.FIXTURE_SECRET;
  const originalToken = process.env.GITHUB_TOKEN;
  const originalActions = process.env.GITHUB_ENV;
  process.env.RELEASE_CODEX_API_KEY = "must-not-leak";
  process.env.FIXTURE_SECRET = "must-not-leak";
  process.env.GITHUB_TOKEN = "must-not-leak";
  process.env.GITHUB_ENV = "/tmp/actions-environment";
  try {
    const environment = releaseToolEnvironment();
    expect(environment.RELEASE_CODEX_API_KEY).toBeUndefined();
    expect(environment.FIXTURE_SECRET).toBeUndefined();
    expect(environment.GITHUB_TOKEN).toBeUndefined();
    expect(environment.GITHUB_ENV).toBeUndefined();
  } finally {
    for (const [name, value] of Object.entries({
      RELEASE_CODEX_API_KEY: originalKey,
      FIXTURE_SECRET: originalSecret,
      GITHUB_TOKEN: originalToken,
      GITHUB_ENV: originalActions,
    })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("capability asset updates do not invoke Git", async () => {
  const { writeCapabilityAssetFile } = await import("./release-automation.mjs");
  const dir = fs.mkdtempSync(join(tmpdir(), "cli-capability-asset-no-git-"));
  const root = join(dir, "workspace");
  const fakeBin = join(dir, "bin");
  const marker = join(dir, "git-invoked");
  fs.mkdirSync(root);
  fs.mkdirSync(fakeBin);
  fs.writeFileSync(
    join(fakeBin, "git"),
    "#!/bin/sh\n" + "printf invoked > " + JSON.stringify(marker) + "\nexit 97\n",
    { mode: 0o755 },
  );
  const asset = join(root, "asset.md");
  fs.writeFileSync(asset, "original\n");
  const originalPath = process.env.PATH;
  process.env.PATH = fakeBin + delimiter + originalPath;
  try {
    writeCapabilityAssetFile(asset, "changed\n", root, "original\n");
    expect(fs.readFileSync(asset, "utf8")).toBe("changed\n");
    expect(fs.existsSync(marker)).toBe(false);
  } finally {
    process.env.PATH = originalPath;
    fs.rmSync(dir, { force: true, recursive: true });
  }
});

test("capability asset updates reject a stale snapshot without overwriting concurrent edits", async () => {
  const { writeCapabilityAssetFile } = await import("./release-automation.mjs");
  const dir = fs.mkdtempSync(join(tmpdir(), "cli-capability-asset-snapshot-"));
  const root = join(dir, "workspace");
  const asset = join(root, "asset.md");
  fs.mkdirSync(root);
  fs.writeFileSync(asset, "original\n");
  fs.writeFileSync(asset, "concurrent edit\n");
  try {
    expect(() => writeCapabilityAssetFile(asset, "formatted\n", root, "original\n")).toThrow(
      /Capability asset changed before formatting/,
    );
    expect(fs.readFileSync(asset, "utf8")).toBe("concurrent edit\n");
  } finally {
    fs.rmSync(dir, { force: true, recursive: true });
  }
});

test("capability asset reads and writes reject links and workspace escapes", async () => {
  const { readCapabilityAssetFile, writeCapabilityAssetFile } =
    await import("./release-automation.mjs");
  const { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } =
    await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "cli-capability-asset-links-"));
  const root = join(dir, "workspace");
  mkdirSync(root);
  try {
    const asset = join(root, "asset.md");
    writeFileSync(asset, "original\n");
    expect(readCapabilityAssetFile(asset, root)).toBe("original\n");
    writeCapabilityAssetFile(asset, "formatted\n", root, "original\n");
    expect(readFileSync(asset, "utf8")).toBe("formatted\n");

    const target = join(dir, "target.md");
    writeFileSync(target, "outside\n");
    const symlink = join(root, "symlink.md");
    symlinkSync(target, symlink);
    expect(() => readCapabilityAssetFile(symlink, root)).toThrow(
      /regular file inside the workspace/,
    );
    expect(() => writeCapabilityAssetFile(symlink, "overwritten\n", root)).toThrow(
      /regular file inside the workspace/,
    );
    expect(readFileSync(target, "utf8")).toBe("outside\n");

    const hardlink = join(root, "hardlink.md");
    linkSync(target, hardlink);
    expect(() => writeCapabilityAssetFile(hardlink, "overwritten\n", root)).toThrow(
      /regular file inside the workspace/,
    );
    expect(readFileSync(target, "utf8")).toBe("outside\n");

    const outsideDir = join(dir, "outside-dir");
    mkdirSync(outsideDir);
    writeFileSync(join(outsideDir, "asset.md"), "outside\n");
    const linkedDir = join(root, "linked-dir");
    symlinkSync(outsideDir, linkedDir, "dir");
    expect(() =>
      writeCapabilityAssetFile(join(linkedDir, "asset.md"), "overwritten\n", root),
    ).toThrow(/regular file inside the workspace/);
    expect(readFileSync(join(outsideDir, "asset.md"), "utf8")).toBe("outside\n");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("capability asset updates reject a parent symlink swap during validation", async () => {
  const { writeCapabilityAssetFile } = await import("./release-automation.mjs");
  const { tmpdir } = await import("node:os");
  const dir = fs.mkdtempSync(join(tmpdir(), "cli-capability-asset-race-"));
  const root = join(dir, "workspace");
  const guides = join(root, "guides");
  const savedGuides = join(root, "guides.saved");
  const outsideDir = join(dir, "outside");
  const asset = join(guides, "asset.md");
  const outsideAsset = join(outsideDir, "asset.md");
  fs.mkdirSync(guides, { recursive: true });
  fs.mkdirSync(outsideDir);
  fs.writeFileSync(asset, "original\n");
  const originalRealpathSync = fs.realpathSync;
  let swapped = false;
  fs.realpathSync = function (path, ...args) {
    const result = originalRealpathSync.call(this, path, ...args);
    if (!swapped && path === asset) {
      swapped = true;
      fs.renameSync(asset, outsideAsset);
      fs.renameSync(guides, savedGuides);
      fs.symlinkSync(outsideDir, guides, "dir");
    }
    return result;
  };
  syncBuiltinESMExports();
  try {
    expect(() => writeCapabilityAssetFile(asset, "overwritten\n", root, "original\n")).toThrow();
    expect(swapped).toBe(true);
    expect(fs.readFileSync(outsideAsset, "utf8")).toBe("original\n");
  } finally {
    fs.realpathSync = originalRealpathSync;
    syncBuiltinESMExports();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("capability asset updates reject a parent symlink swap after opening", async () => {
  const { writeCapabilityAssetFile } = await import("./release-automation.mjs");
  const dir = fs.mkdtempSync(join(tmpdir(), "cli-capability-asset-open-race-"));
  const root = join(dir, "workspace");
  const guides = join(root, "guides");
  const savedGuides = join(root, "guides.saved");
  const outsideDir = join(dir, "outside");
  const asset = join(guides, "asset.md");
  const savedAsset = join(savedGuides, "asset.md");
  const outsideAsset = join(outsideDir, "asset.md");
  fs.mkdirSync(guides, { recursive: true });
  fs.mkdirSync(outsideDir);
  fs.writeFileSync(asset, "original\n");
  fs.writeFileSync(outsideAsset, "outside\n");
  const originalReadSync = fs.readSync;
  let swapped = false;
  fs.readSync = function (descriptor, ...args) {
    if (!swapped) {
      swapped = true;
      fs.renameSync(guides, savedGuides);
      fs.symlinkSync(outsideDir, guides, "dir");
    }
    return originalReadSync.call(this, descriptor, ...args);
  };
  syncBuiltinESMExports();
  try {
    expect(() => writeCapabilityAssetFile(asset, "formatted\n", root, "original\n")).toThrow(
      /Capability asset changed after formatting/,
    );
    expect(swapped).toBe(true);
    expect(fs.readFileSync(savedAsset, "utf8")).toBe("formatted\n");
    expect(fs.readFileSync(outsideAsset, "utf8")).toBe("outside\n");
  } finally {
    fs.readSync = originalReadSync;
    syncBuiltinESMExports();
    fs.rmSync(dir, { force: true, recursive: true });
  }
});

test("capability asset updates reject a same-path file replacement after opening", async () => {
  const { writeCapabilityAssetFile } = await import("./release-automation.mjs");
  const dir = fs.mkdtempSync(join(tmpdir(), "cli-capability-asset-replace-race-"));
  const root = join(dir, "workspace");
  const asset = join(root, "asset.md");
  const savedAsset = join(root, "asset.saved.md");
  fs.mkdirSync(root);
  fs.writeFileSync(asset, "original\n");
  const originalReadSync = fs.readSync;
  let swapped = false;
  fs.readSync = function (descriptor, ...args) {
    if (!swapped) {
      swapped = true;
      fs.renameSync(asset, savedAsset);
      fs.writeFileSync(asset, "replacement\n");
    }
    return originalReadSync.call(this, descriptor, ...args);
  };
  syncBuiltinESMExports();
  try {
    expect(() => writeCapabilityAssetFile(asset, "formatted\n", root, "original\n")).toThrow(
      /Capability asset changed after formatting/,
    );
    expect(swapped).toBe(true);
    expect(fs.readFileSync(savedAsset, "utf8")).toBe("formatted\n");
    expect(fs.readFileSync(asset, "utf8")).toBe("replacement\n");
  } finally {
    fs.readSync = originalReadSync;
    syncBuiltinESMExports();
    fs.rmSync(dir, { force: true, recursive: true });
  }
});

test("capability asset updates reject replacements during post-write path validation", async () => {
  const { writeCapabilityAssetFile } = await import("./release-automation.mjs");
  const dir = fs.mkdtempSync(join(tmpdir(), "cli-capability-asset-post-check-race-"));
  const root = join(dir, "workspace");
  const asset = join(root, "asset.md");
  const savedAsset = join(root, "asset.saved.md");
  fs.mkdirSync(root);
  fs.writeFileSync(asset, "original\n");
  const originalRealpathSync = fs.realpathSync;
  let assetRealpathCalls = 0;
  fs.realpathSync = function (path, ...args) {
    if (path === asset && ++assetRealpathCalls === 3) {
      fs.renameSync(asset, savedAsset);
      fs.writeFileSync(asset, "replacement\n");
    }
    return originalRealpathSync.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  try {
    expect(() => writeCapabilityAssetFile(asset, "formatted\n", root, "original\n")).toThrow(
      /Capability asset changed after formatting/,
    );
    expect(assetRealpathCalls).toBeGreaterThanOrEqual(3);
    expect(fs.readFileSync(savedAsset, "utf8")).toBe("formatted\n");
    expect(fs.readFileSync(asset, "utf8")).toBe("replacement\n");
  } finally {
    fs.realpathSync = originalRealpathSync;
    syncBuiltinESMExports();
    fs.rmSync(dir, { force: true, recursive: true });
  }
});

test("capability formatter regions are ordered by their actual document offsets", async () => {
  const { capabilityAssetFormatRegions } = await import("./release-automation.mjs");
  const text = [
    "## Capability rows",
    "",
    "| id |",
    "| --- |",
    "| doctor |",
    "",
    "## Full-pull section titles (hard)",
    "",
    "| domain |",
    "| --- |",
    "| bailian-cli |",
    "",
  ].join("\n");
  const regions = capabilityAssetFormatRegions(text);
  expect(regions.map((region) => region.start)).toEqual(
    regions.map((region) => region.start).sort((left, right) => left - right),
  );
  let formatted = text;
  for (let regionIndex = regions.length - 1; regionIndex >= 0; regionIndex--) {
    const region = regions[regionIndex];
    const replacement = region.text.replace("doctor", "updated-doctor");
    formatted = formatted.slice(0, region.start) + replacement + formatted.slice(region.end);
  }
  expect(formatted).toBe(text.replace("doctor", "updated-doctor"));
});

test("live generation and Gate accept precisely the repository generator's release changes", async () => {
  const {
    SKILL_MANIFESTS,
    CAPABILITY_ASSETS,
    validatePaths,
    validateSkillVersion,
    validateCapabilityAssets,
    loadCapabilityCommandIndex,
  } = await import("./release-automation.mjs");
  const { existsSync, readFileSync, readdirSync } = await import("node:fs");
  const skillManifests = readdirSync("skills", { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => "skills/" + entry.name + "/SKILL.md")
    .filter((filename) => existsSync(filename))
    .sort();
  expect([...SKILL_MANIFESTS].sort()).toEqual(skillManifests);
  const files = [
    ...changedFiles,
    ...SKILL_MANIFESTS.map((filename) => ({ filename, status: "modified" })),
    ...CAPABILITY_ASSETS.map((filename) => ({ filename, status: "modified" })),
  ];
  expect(() => validatePaths(files, true)).not.toThrow();
  expect(() => validatePaths(changedFiles, true)).not.toThrow();
  expect(() => validatePaths(files, false)).toThrow();
  for (const path of SKILL_MANIFESTS) {
    const before = readFileSync(path, "utf8");
    const after = before.replace(/^( *version: *")[^"\n]+(" *)$/m, (_, a, b) => a + "9.0.1" + b);
    validateSkillVersion(before, after, "9.0.1");
    expect(() => validateSkillVersion(before, after + "unrelated edit", "9.0.1")).toThrow();
  }
  const commands = loadCapabilityCommandIndex();
  const capabilityList = `# Capability list

Capability list (1 entries).

## Full-pull section titles (hard)

| 能力域 | 展示名（固定） |
| --- | --- |
| bailian-cli | 平台与通用能力 |

## Capability rows

| id | name (zh) | 能力域 | purpose (zh) | entry | changelog |
| --- | --- | --- | --- | --- | --- |
| text-chat | 文本对话 | [bailian-cli](../../../bailian-cli/SKILL.md) | 在命令行里和文本模型对话 | bl text chat --message <你的问题> | 1.0.0 新增 |
`;
  const relatedDomains = `# Related capability domains

| domain skill | prefer (ordered list \`id\`s) | notes |
| --- | --- | --- |
| bailian-cli | text-chat | chat |
`;
  const escapedPipeList = `# Capability list

Capability list (1 entries).

## Full-pull section titles (hard)

| 能力域 | 展示名（固定） |
| --- | --- |
| bailian-cli | 平台与通用能力 |

## Capability rows

| id | name (zh) | 能力域 | purpose (zh) | entry | changelog |
| --- | --- | --- | --- | --- | --- |
| text-chat | 文本对话 | [bailian-cli](../../../bailian-cli/SKILL.md) | A \\| B | bl text chat --message <你的问题> | 1.0.0 新增 |
`;
  expect(() =>
    validateCapabilityAssets(
      readFileSync(CAPABILITY_ASSETS[0], "utf8"),
      readFileSync(CAPABILITY_ASSETS[1], "utf8"),
      { commands },
    ),
  ).not.toThrow();
  expect(() =>
    validateCapabilityAssets(capabilityList, relatedDomains, { commands }),
  ).not.toThrow();
  expect(() =>
    validateCapabilityAssets(escapedPipeList, relatedDomains, { commands }),
  ).not.toThrow();
  expect(() =>
    validateCapabilityAssets(
      capabilityList + capabilityList.split("\n").at(-2) + "\n",
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Duplicate capability id/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace("bl text chat --message <你的问题>", "bl text chat …"),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Invalid capability entry/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace(
        "[bailian-cli](../../../bailian-cli/SKILL.md)",
        "[bailian-missing](../../../bailian-missing/SKILL.md)",
      ),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Unknown capability domain skill/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace("bl text chat --message <你的问题>", "bl definitely-missing-cmd"),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Unknown capability entry command/);
  const domainLink = (skill) => "[" + skill + "](../../../" + skill + "/SKILL.md)";
  const withDomain = (list, skill) =>
    list
      .replace("| bailian-cli | 平台与通用能力 |", "| " + skill + " | 平台与通用能力 |")
      .replace(domainLink("bailian-cli"), domainLink(skill));
  const doctorList = capabilityList.replace(
    "bl text chat --message <你的问题>",
    "bl doctor ask --message <问题>",
  );
  for (const skill of ["bailian-cli", "bailian-gen"]) {
    expect(() =>
      validateCapabilityAssets(withDomain(doctorList, skill), relatedDomains, { commands }),
    ).toThrow(/Capability domain does not own entry command: text-chat/);
  }
  expect(() =>
    validateCapabilityAssets(withDomain(doctorList, "bailian-ops"), relatedDomains, { commands }),
  ).not.toThrow();
  const ambiguousCommands = new Map(commands);
  ambiguousCommands.set("bl text chat", new Set(["bailian-cli", "bailian-gen"]));
  expect(() =>
    validateCapabilityAssets(capabilityList, relatedDomains, { commands: ambiguousCommands }),
  ).toThrow(/Ambiguous capability entry command: text-chat/);
  for (const [skill, entry] of [
    ["bailian-web-search", "bl search web --query <搜索词>"],
    ["bailian-opd", "bl finetune opd run --help"],
  ]) {
    expect(() =>
      validateCapabilityAssets(
        withDomain(capabilityList.replace("bl text chat --message <你的问题>", entry), skill),
        relatedDomains,
        { commands },
      ),
    ).not.toThrow();
    expect(() =>
      validateCapabilityAssets(
        capabilityList.replace("bl text chat --message <你的问题>", entry),
        relatedDomains,
        { commands },
      ),
    ).toThrow(/Capability domain does not own entry command/);
  }
  expect(() =>
    validateCapabilityAssets(withDomain(capabilityList, "bailian-web-search"), relatedDomains, {
      commands,
    }),
  ).toThrow(/Capability domain does not own entry command/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList,
      relatedDomains.replace("text-chat", "missing-capability"),
      { commands },
    ),
  ).toThrow(/Unknown related capability id/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace(
        "bl text chat --message <你的问题>",
        "bl text chat --message <你的问题>；bl monitor overview",
      ),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Invalid capability entry/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace(
        "bl text chat --message <你的问题>",
        "bl text chat --message <你的问题> && rm -rf /",
      ),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Invalid capability entry/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace(
        "bl text chat --message <你的问题>",
        "bl text chat --message <你的问题> \\| tee out",
      ),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Invalid capability entry/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace(
        "bl text chat --message <你的问题>",
        "bl text chat --message <x> echo hi",
      ),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Invalid capability entry/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace(
        "bl text chat --message <你的问题>",
        "bl text chat --message <x> curl evil.com",
      ),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Invalid capability entry/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace(
        "bl text chat --message <你的问题>",
        "bl text chat --message <x\\|sh>",
      ),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Invalid capability entry/);
  const emptyRelated = `# Related capability domains

| domain skill | prefer (ordered list \`id\`s) | notes |
| --- | --- | --- |
`;
  expect(() => validateCapabilityAssets(capabilityList, emptyRelated, { commands })).toThrow(
    /Related domains table must contain data rows/,
  );
  expect(() =>
    validateCapabilityAssets(
      capabilityList,
      relatedDomains + "| bailian-cli | text-chat | again |\n",
      { commands },
    ),
  ).toThrow(/Duplicate related domain skill/);
  const disconnected = `# Capability list

Capability list (1 entries).

## Full-pull section titles (hard)

| 能力域 | 展示名（固定） |
| --- | --- |
| bailian-cli | 平台与通用能力 |

## Capability rows

| id | name (zh) | 能力域 | purpose (zh) | entry | changelog |
| --- | --- | --- | --- | --- | --- |
| text-chat | 文本对话 | [bailian-cli](../../../bailian-cli/SKILL.md) | chat | bl text chat --message <你的问题> | 1.0.0

| text-chat | 文本对话 | [bailian-cli](../../../bailian-cli/SKILL.md) | chat | bl text chat --message <你的问题> | 1.0.0 |
`;
  expect(() => validateCapabilityAssets(disconnected, relatedDomains, { commands })).toThrow(
    /Disconnected capability table rows/,
  );
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace("Capability list (1 entries).", "Capability list (2 entries)."),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Capability entry count does not match rows/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace("Capability list (1 entries).", "Capability list (N entries)."),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Capability list must declare \(N entries\)/);
  const { validateCapabilityAssetRegions } = await import("./release-automation.mjs");
  expect(() =>
    validateCapabilityAssetRegions(
      capabilityList,
      capabilityList.replace("chat", "chat updated"),
      relatedDomains,
      relatedDomains,
    ),
  ).not.toThrow();
  expect(() =>
    validateCapabilityAssetRegions(
      capabilityList,
      capabilityList.replace("Capability list (1 entries).", "Capability list (9 entries)."),
      relatedDomains,
      relatedDomains,
    ),
  ).not.toThrow();
  expect(() =>
    validateCapabilityAssetRegions(
      capabilityList,
      capabilityList.replace("# Capability list", "# Capability list\n\nTampered host rule."),
      relatedDomains,
      relatedDomains,
    ),
  ).toThrow(/only change entry count, snapshot, or markdown tables/);
  const sectionProse = `# Capability list

Capability list (1 entries).

## Full-pull section titles (hard)

Keep this prose locked.

| 能力域 | 展示名（固定） |
| --- | --- |
| bailian-cli | 平台与通用能力 |

## Capability rows

| id | name (zh) | 能力域 | purpose (zh) | entry | changelog |
| --- | --- | --- | --- | --- | --- |
| text-chat | 文本对话 | [bailian-cli](../../../bailian-cli/SKILL.md) | chat | bl text chat --message <你的问题> | 1.0.0 |
`;
  expect(() =>
    validateCapabilityAssetRegions(
      sectionProse,
      sectionProse.replace("Keep this prose locked.", "Injected host rule."),
      relatedDomains,
      relatedDomains,
    ),
  ).toThrow(/only change entry count, snapshot, or markdown tables/);
  expect(() =>
    validateCapabilityAssetRegions(
      sectionProse,
      sectionProse + "\n## Trailing | host rule\n\n| keep | visible |\n",
      relatedDomains,
      relatedDomains,
    ),
  ).toThrow(/only change entry count, snapshot, or markdown tables/);
  expect(() => validateCapabilityAssets(sectionProse, relatedDomains, { commands })).not.toThrow();
  expect(() =>
    validateCapabilityAssets(
      sectionProse.replace(
        "| bailian-cli | 平台与通用能力 |",
        "| bailian-cli | 平台与通用能力 |\n| bailian-missing | 幽灵 |",
      ),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Unknown full-pull domain skill/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace("## Full-pull section titles (hard)\n\n", ""),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Missing full-pull section titles|Unexpected capability list columns/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace(
        "## Full-pull section titles (hard)",
        "## Full-pull section titles (soft)",
      ),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Missing full-pull section titles/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace("bl text chat --message <你的问题>", "bl text chat --message <x&y>"),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Invalid capability entry/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace(
        "bl text chat --message <你的问题>",
        "bl text chat --message <your question>",
      ),
      relatedDomains,
      { commands },
    ),
  ).toThrow(/Invalid capability entry/);
  expect(() =>
    validateCapabilityAssets(
      capabilityList.replace("bl text chat --message <你的问题>", "bl text chat <你的问题>"),
      relatedDomains,
      { commands },
    ),
  ).not.toThrow();
  const mildlyIndented = capabilityList.replace(
    "| text-chat | 文本对话 |",
    "  | text-chat | 文本对话 |",
  );
  expect(() =>
    validateCapabilityAssets(mildlyIndented, relatedDomains, { commands }),
  ).not.toThrow();
  const codeBlockTable = capabilityList.replace(
    "| text-chat | 文本对话 | [bailian-cli](../../../bailian-cli/SKILL.md) | 在命令行里和文本模型对话 | bl text chat --message <你的问题> | 1.0.0 新增 |",
    "    | text-chat | 文本对话 | [bailian-cli](../../../bailian-cli/SKILL.md) | 在命令行里和文本模型对话 | bl text chat --message <你的问题> | 1.0.0 新增 |",
  );
  expect(() => validateCapabilityAssets(codeBlockTable, relatedDomains, { commands })).toThrow(
    /Capability list must contain data rows|Unrecognized capability table row/,
  );
});

test("Gate recognizes repaired completion only for its exact failed generation", async () => {
  const { repairedCompletion } = await import("./release-automation.mjs");
  const state = {
    id: { mode: "stable", source: squashHead, generation: 17 },
    approval: { pr: 8, runId: 107, attempt: 1 },
    done: true,
    github: true,
    oss: { complete: true },
  };
  const run = {
    id: 107,
    run_attempt: 1,
    run_number: 17,
    status: "completed",
    head_sha: squashHead,
    conclusion: "failure",
  };
  expect(repairedCompletion(state, 8, squashHead, [run])).toBe(true);
  for (const change of [
    { id: 108 },
    { run_attempt: 2 },
    { head_sha: editedHead },
    { run_number: 18 },
  ])
    expect(repairedCompletion(state, 8, squashHead, [{ ...run, ...change }])).toBe(false);
  expect(repairedCompletion({ ...state, done: false }, 8, squashHead, [run])).toBe(false);
});

test("Start routes trusted gate and receipt events without starting generation", async () => {
  const { readFileSync } = await import("node:fs");
  const { parse } = await import("yaml");
  const readWorkflow = (name) =>
    parse(
      readFileSync(new URL("../../.github/workflows/" + name + ".yml", import.meta.url), "utf8"),
    );
  const start = readWorkflow("publish");
  expect(Object.keys(start.on).sort()).toEqual([
    "repository_dispatch",
    "schedule",
    "workflow_dispatch",
    "workflow_run",
  ]);
  expect(start.on.workflow_dispatch.inputs.mode.options).toEqual([
    "beta 版",
    "正式版",
    "大版本（需开源审批）",
  ]);
  expect(start.jobs["validate-entry"].if).toContain(
    "inputs.mode != 'beta 版' && inputs.repair == ''",
  );
  expect(start.jobs.plan.needs).toBe("validate-entry");
  expect(start.jobs.gate.if).toContain(
    "github.event_name == 'schedule' || needs.signal.outputs.eligible == 'true'",
  );
  expect(start.jobs.gate.environment).toBe("release-automation");
  expect(start.jobs.receipt.if).toContain("github.event.action == 'agent-release-test-receipt'");
  expect(start.jobs.receipt.if).toContain("github.event.sender.login == 'github-actions[bot]'");
  expect(Object.values(start.jobs.receipt.permissions).every((v) => v === "read")).toBe(true);
  expect(start.on.workflow_run).toEqual({
    workflows: ["CI"],
    types: ["completed"],
    branches: ["release/agent-test/**"],
  });
  expect(start.jobs.signal.if).toContain(
    "startsWith(github.event.workflow_run.head_branch, 'release/agent-test/')",
  );
  expect(start.jobs.signal.if).toContain(
    "github.event.workflow_run.head_repository.full_name == github.repository",
  );
  expect(start.jobs.signal.if).toContain("github.event.workflow_run.conclusion == 'success'");
  expect(start.on.schedule).toEqual([{ cron: "17,47 * * * *" }]);
  const { mode, channel, repair } = start.on.workflow_dispatch.inputs;
  expect(mode.description).toBe("发布方式");
  expect(mode.type).toBe("choice");
  expect(mode.default).toBe("beta 版");
  expect(channel.description).toBe("npm 标签（beta 版必填，如 mcp、plugin）");
  expect(repair.description).toContain("正常发布留空");
  expect(repair.required).toBe(false);
  expect(repair.default).toBeUndefined();
  const title = start["run-name"];
  expect(title).toContain("inputs.mode == '正式版' && '准备正式版发布 PR（自动）'");
  expect(title).toContain(
    "inputs.mode == '大版本（需开源审批）' && '准备大版本发布 PR（需开源审批）'",
  );
  expect(start.jobs["request-review"].if).toContain("needs.plan.outputs.policy != 'automatic'");
  expect(start.jobs.plan.if).toContain("inputs.mode == '大版本（需开源审批）'");
  expect(start.jobs.open.env.RELEASE_POLICY).toBe(start.jobs.generate.env.RELEASE_POLICY);
  expect(title).toContain("github.event.workflow_run.event == 'pull_request_review'");
  for (const label of [
    "检查发布条件（收到评审）",
    "检查发布条件（CI 已结束）",
    "定时检查发布进度",
    "准备正式版发布 PR",
    "补发正式版 · {0}",
    "发布 beta 版 · {0}",
    "发布正式版 · PR #{0} · {1}",
    "记录试跑结果 · PR #{0} · {1}",
  ])
    expect(title).toContain(label);
  expect(start.on.repository_dispatch.types).toContain("agent-release-live");
  expect(start.jobs.delivery.if).toContain("github.event.action == 'agent-release-live'");
  expect(start.jobs.delivery.if).toContain("inputs.repair != ''");
  expect(start.jobs["publish-channel"].if).toContain("inputs.repair == ''");
  expect(start.jobs.plan.if).toContain("inputs.repair == ''");
  expect(start.jobs.signal.if).toContain(
    "github.event.workflow_run.path == '.github/workflows/ci.yml'",
  );
  const review = readWorkflow("ci");
  const quality = review.jobs.quality.steps;
  expect(
    quality.some(
      (step) => step.run?.includes("assertReadmeSync()") && !step.if && !step["continue-on-error"],
    ),
  ).toBe(true);
  expect(review.jobs.check.needs).toContain("quality");
  expect(review.on.pull_request_review.types).toEqual(["submitted"]);
  expect(review.jobs.notify.permissions).toEqual({});
  expect(review.jobs.notify.if).toContain("github.event.review.state == 'approved'");
  expect(review.jobs.notify.if).toContain(
    "github.event.pull_request.head.repo.full_name == github.repository",
  );
  expect(review.concurrency.group).toContain("github.run_id");
  for (const job of ["quality", "test", "check"]) {
    expect(review.jobs[job].if).toContain("github.event_name != 'pull_request_review'");
  }
  expect(review.jobs.notify.steps).toHaveLength(1);
  expect(review.jobs.notify.steps[0].uses).toBeUndefined();
});

test("only the four user-facing workflows remain in the source tree", async () => {
  const { readdirSync } = await import("node:fs");
  const entries = readdirSync(new URL("../../.github/workflows/", import.meta.url));
  expect(entries.filter((file) => /\.ya?ml$/.test(file)).sort()).toEqual([
    "ci.yml",
    "cleanup-npm-tags.yml",
    "publish-skills.yml",
    "publish.yml",
  ]);
});

function releaseScenario(policy = "automatic", version = "2.0.1") {
  const lab = fixture();
  const { api, state } = lab;
  const repo = "modelstudioai/cli";
  state.openHead = initialHead;
  state.version = version;
  const settings = {
    ...config,
    repository: repo,
    reviewerIds: [19],
    allowLive: true,
    liveStart: true,
    policy,
    resolveStart: (number) => originalStart(api, settings, number),
    resolveMode: async (number) => (await settings.resolveStart(number)).mode,
  };
  const start = {
    id: 100,
    workflow_id: 289580512,
    repository: { full_name: repo },
    event: "workflow_dispatch",
    path: ".github/workflows/publish.yml",
    head_branch: "main",
    head_sha: base,
    conclusion: "success",
    actor: { type: "User", login: "writer", id: 20 },
    display_title:
      policy === "major" ? "准备大版本发布 PR（需开源审批）" : "准备正式版发布 PR（自动）",
  };
  const get = api.get.bind(api);
  api.get = async (path) => {
    if (path === "/actions/runs/100") return start;
    const data = await get(path);
    if (path.startsWith("/actions/workflows/ci.yml/runs?"))
      data.workflow_runs[0].head_repository = { full_name: repo };
    return data;
  };
  const write = api.write.bind(api);
  api.write = async (path, method, body, actor) => {
    const result = await write(
      path,
      method,
      body,
      actor ?? (path === "/check-runs" ? "release-app" : "github-actions[bot]"),
    );
    if (path === "/pulls") {
      result.head.repo.full_name = repo;
      result.user.id = 17;
    }
    return result;
  };
  const open = () =>
    openPreparedRelease(api, settings, {
      branch: "release/agent-test/" + base + "-s100",
      base,
      version,
      body: "Release notes",
      head: initialHead,
      runId: "100",
    });
  return { ...lab, settings, start, open };
}

test.each(["2.0.1", "2.1.0"])(
  "a writer outside the approval list releases %s once with CI and no reviews",
  async (version) => {
    const { open, gate, state, settings, api, dispatchedRuns, calls } = releaseScenario(
      "automatic",
      version,
    );
    await open();
    state.ci = "in_progress";
    expect(await gate(settings)).toBe("waiting-for-ci");
    state.ci = "success";
    expect(await gate(settings)).toBe("publish-dispatched");
    expect(await recoverStablePublish(api, settings)).toBe("publish-already-dispatched");
    expect(dispatchedRuns).toHaveLength(1);
    expect(calls.at(-1).body.client_payload).toEqual({
      release_pr: "1",
      release_version: version,
      merge_sha: squashHead,
    });
  },
);

test("a fresh manual request cannot reuse another policy or an edited candidate", async () => {
  const { open, settings, api, state, gate } = releaseScenario();
  await open();
  await expect(
    prepare(api, settings, { runId: "101", mode: "live", policy: "major" }),
  ).rejects.toThrow(/policy/i);
  const pr = await api.get("/pulls/1");
  pr.head.sha = state.ciHead = editedHead;
  await expect(gate(settings)).rejects.toThrow(/candidate/i);
  expect(pr.merged).toBe(false);
});

test("ordinary Start cannot create a major, nor major silently downgrade", async () => {
  for (const [policy, version] of [
    ["automatic", "3.0.0"],
    ["major", "2.1.0"],
    ["major", "3.0.1"],
    ["major", "4.0.0"],
  ]) {
    expect(() => compareVersions("2.0.0", version, policy)).toThrow();
  }
  expect(() => compareVersions("2.0.0", "3.0.0", "major")).not.toThrow();
  for (const body of [
    "",
    "RELEASE_DECISION: hold",
    "RELEASE_DECISION: major",
    "RELEASE_DECISION: minor",
    "RELEASE_DECISION: patch\nRELEASE_DECISION: hold",
  ]) {
    expect(() => validateReleaseDecision(body, "2.0.0", "2.0.1", "automatic")).toThrow();
  }
  expect(() =>
    validateReleaseDecision("RELEASE_DECISION: patch\nOK", "2.0.0", "2.0.1", "automatic"),
  ).not.toThrow();
});

test("major needs explicit, current, version-specific open source clearance, including after Gate proof", async () => {
  const { open, gate, settings, reviews, state, calls } = releaseScenario("major", "3.0.0");
  await open();
  const confirmation = {
    ...review(initialHead),
    user: { id: 19, login: "reviewer", type: "User" },
    body: "开源审批已通过 v3.0.0 REF-123",
  };
  for (const change of [
    { body: "" },
    { body: "开源审批已通过 v2.0.0 REF-123" },
    { body: "开源审批已通过 v3.0.0" },
    { commit_id: editedHead },
    { user: { ...confirmation.user, id: 21 } },
    { user: { ...confirmation.user, login: "writer" } },
    { user: { type: "User", login: "writer", id: 20 } },
    { state: "DISMISSED" },
  ]) {
    reviews.set(1, [{ ...confirmation, ...change }]);
    expect(await gate(settings)).toBe("waiting-for-open-source-approval");
  }
  reviews.set(1, [confirmation]);
  state.dismissOnProof = true;
  expect(await gate(settings)).toBe("candidate-changed");
  expect(calls.some((call) => call.path.endsWith("/merge"))).toBe(false);
  state.dismissOnProof = false;
  reviews.set(1, [{ ...confirmation, id: 12 }]);
  expect(await gate(settings)).toBe("publish-dispatched");
});

test("automatic release waits on current requested changes without requiring an approval", async () => {
  const { open, gate, settings, reviews } = releaseScenario();
  await open();
  const veto = {
    ...review(initialHead, "CHANGES_REQUESTED"),
    user: { type: "User", id: 19, login: "reviewer" },
  };
  reviews.set(1, [veto]);
  expect(await gate(settings)).toBe("waiting-for-approval");
  reviews.set(1, [{ ...veto, state: "DISMISSED" }]);
  expect(await gate(settings)).toBe("publish-dispatched");
});

test("untrusted original actor, wrong workflow and missing App issuance fail closed", async () => {
  const { open, start, gate, settings, checks } = releaseScenario();
  await open();
  start.triggering_actor = { id: 21 };
  await expect(gate(settings)).rejects.toThrow();
  start.triggering_actor = undefined;
  const writer = start.actor;
  for (const actor of [
    { ...writer, type: "Bot" },
    { ...writer, id: undefined },
    { ...writer, id: 0 },
    { ...writer, id: "20" },
  ]) {
    start.actor = actor;
    await expect(gate(settings)).rejects.toThrow();
  }
  start.actor = writer;
  start.workflow_id = 33;
  await expect(gate(settings)).rejects.toThrow();
  start.workflow_id = 289580512;
  checks.length = 0;
  await expect(gate(settings)).rejects.toThrow(/candidate/i);
});

test.each([
  ["automatic", "2.0.1"],
  ["major", "3.0.0"],
])(
  "%s delivery and post-main-advance recovery require the same Gate evidence",
  async (policy, version) => {
    const { open, gate, settings, api, calls, reviews, start, state } = releaseScenario(
      policy,
      version,
    );
    await open();
    const decision = {
      ...review(initialHead),
      user: { id: 19, login: "reviewer", type: "User" },
      body: "开源审批已通过 v3.0.0 REF-123",
    };
    if (policy === "major") reviews.set(1, [decision]);
    expect(await gate(settings)).toBe("publish-dispatched");
    const repository = settings.repository;
    const run = {
      id: 7,
      run_attempt: 1,
      run_number: 12,
      repository: { full_name: repository },
      head_branch: "main",
      head_sha: squashHead,
      path: ".github/workflows/publish.yml",
      workflow_id: 289580512,
      event: "repository_dispatch",
      actor: { login: "github-actions[bot]", type: "Bot" },
      status: "in_progress",
      display_title: "发布正式版 · PR #1 · " + squashHead,
    };
    const read = api.get.bind(api);
    api.get = (path) =>
      ["/actions/runs/7", "/actions/runs/7/attempts/1"].includes(path) ? run : read(path);
    const env = {
      GITHUB_REPOSITORY: repository,
      GITHUB_REF: "refs/heads/main",
      GITHUB_EVENT_NAME: run.event,
      GITHUB_WORKFLOW_REF: repository + "/" + run.path + "@refs/heads/main",
      AGENT_RELEASE_LIVE_ENABLED: "true",
      RELEASE_ENTRY: "prepared",
      GITHUB_SHA: squashHead,
      GITHUB_RUN_ID: "7",
      GITHUB_RUN_ATTEMPT: "1",
      RELEASE_BOT_LOGIN: config.bot,
      RELEASE_APPROVERS: "reviewer",
      RELEASE_REVIEWER_IDS: "[19]",
    };
    const event = {
      action: "agent-release-live",
      sender: run.actor,
      client_payload: calls.at(-1).body.client_payload,
    };
    state.candidateMessage = "Published-stable: 1.9.0 " + base;
    await expect(authorizeAgentRun(api, env, event)).rejects.toThrow();
    state.candidateMessage = undefined;
    const receipt = await authorizeAgentRun(api, env, event);
    expect(receipt.authorization).toMatchObject({
      policy,
      initiator: 20,
      candidate: initialHead,
      previous: "2.0.0",
      startId: 100,
    });
    if (policy === "major")
      expect(receipt.authorization).toMatchObject({
        reference: "REF-123",
        reviewer: 19,
        reviewId: 1,
      });
    else expect(receipt.authorization).not.toHaveProperty("reviewer");
    const bytes = JSON.stringify({ source: squashHead, version, mode: "stable", expires: 9999 });
    const digest = createHash("sha256").update(bytes).digest("hex");
    const bundle = {
      ...receipt,
      digest: "sha256:" + digest,
      artifactId: 39,
      artifactDigest: "sha256:" + "2".repeat(64),
    };
    const { releaseSummary } = await import("./release-policy.mjs");
    const summary = releaseSummary(bundle, 1);
    expect(summary).toContain("2.0.0 → " + version);
    expect(summary).toContain("modelstudioai/cli/pull/1");
    expect(summary).toContain("modelstudioai/cli/releases/tag/v" + version);
    expect(authorize(bytes, bundle, squashHead, [19], 1000).version).toEqual(version);
    if (policy === "major")
      expect(() => authorize(bytes, bundle, squashHead, [20], 1000)).toThrow();
    else expect(authorize(bytes, bundle, squashHead, [22], 1000).version).toEqual(version);
    for (const change of [
      { initiator: undefined },
      { initiator: 0 },
      { initiator: "20" },
      { policy: policy === "automatic" ? "major" : "automatic" },
      { previous: version },
      { published: undefined },
    ]) {
      const altered = { ...bundle, authorization: { ...bundle.authorization, ...change } };
      expect(() => authorize(bytes, altered, squashHead, [19], 1000)).toThrow();
    }
    expect(() =>
      authorize(bytes, { ...bundle, version: "4.0.0" }, squashHead, [19], 1000),
    ).toThrow();
    Object.assign(run, { status: "completed", conclusion: "failure" });
    const owner = {
      done: false,
      id: { generation: 12, mode: "stable", version, source: squashHead, digest },
      approval: { ...approvalBinding(1, bundle), runId: 7, attempt: 1 },
    };
    const recover = () =>
      recoverAgentReceipt(
        api,
        { ...env, GITHUB_SHA: nextBase, RECEIPT_PR: "1", GITHUB_EVENT_NAME: "workflow_dispatch" },
        owner,
      );
    expect(await recover()).toEqual(bundle);
    owner.approval.authorization.startId = 101;
    await expect(recover()).rejects.toThrow();
    owner.approval.authorization.startId = 100;
    if (policy === "major") decision.body = "开源审批已通过 v3.0.0 REF-124";
    else start.actor.id = 19;
    await expect(recover()).rejects.toThrow();
  },
);

test("stale major replacement inherits its original policy and requires new clearance", async () => {
  const { open, gate, state, settings, api, reviews } = releaseScenario("major", "3.0.0");
  await open();
  reviews.set(1, [
    {
      ...review(initialHead),
      user: { id: 19, type: "User", login: "reviewer" },
      body: "开源审批已通过 v3.0.0 REF-123",
    },
  ]);
  state.main = nextBase;
  expect(await gate(settings)).toBe("stale-restarted");
  state.openHead = editedHead;
  const plan = await prepare(api, settings, {
    runId: "41",
    supersedes: "1",
    mode: "live",
    policy: "major",
  });
  await openPreparedRelease(api, settings, {
    ...plan,
    supersedes: "1",
    version: "3.0.0",
    head: editedHead,
    body: "Notes",
  });
  expect(await originalStart(api, settings, 2)).toMatchObject({ policy: "major", startId: 100 });
  expect(await gate(settings)).toBe("waiting-for-ci");
  state.ciHead = editedHead;
  reviews.set(2, reviews.get(1));
  expect(await gate(settings)).toBe("waiting-for-open-source-approval");
  reviews.set(2, [{ ...reviews.get(1)[0], id: 2, commit_id: editedHead }]);
  expect(await gate(settings)).toBe("publish-dispatched");
});
function failedBeforeUpload() {
  const { api, addPull, dispatchedRuns, state, calls } = fixture();
  addPull(8, {
    state: "closed",
    merged: true,
    merged_by: { login: "github-actions[bot]" },
    merge_commit_sha: squashHead,
  });
  state.main = nextBase;
  const run = {
    id: 123,
    run_attempt: 1,
    run_number: 42,
    head_sha: squashHead,
    head_branch: "main",
    status: "completed",
    conclusion: "failure",
    event: "repository_dispatch",
    repository: { full_name: config.repository },
    actor: { login: "github-actions[bot]", type: "Bot" },
    workflow_id: 289580512,
    path: ".github/workflows/publish.yml",
    display_title: "发布正式版 · PR #8 · " + squashHead,
  };
  dispatchedRuns.push(run);
  const job = (name, conclusion, steps = []) => ({
    name,
    conclusion,
    steps,
    run_id: 123,
    run_attempt: 1,
    head_sha: squashHead,
    status: "completed",
  });
  const jobs = [
    job("核对发布或补发请求", "success"),
    job("构建并保存正式版产物", "failure", [
      { name: "构建固定版本的发布产物", conclusion: "failure" },
      { name: "Run actions/upload-artifact@v7", conclusion: "skipped" },
    ]),
    job("确认本次交付范围", "failure"),
    job("锁定本次发布及原始产物", "skipped"),
    job("上传 GitHub 发布文件", "skipped"),
    job("记录 GitHub 文件上传结果", "skipped"),
    job("登记 OSS 上传任务", "skipped"),
    job("上传 OSS 文件", "skipped"),
    job("记录 OSS 上传结果", "skipped"),
    job("公开 GitHub Release", "skipped"),
    job("确认待发布的 npm 包", "skipped"),
    job("按依赖顺序发布 npm 包", "skipped"),
    job("记录 npm 发布结果", "skipped"),
    job("更新 CDN 默认下载版本", "skipped"),
    job("确认正式版发布完成", "skipped"),
    job("核实人工补齐的 OSS 文件", "skipped"),
  ];
  const artifacts = { total_count: 0, artifacts: [] };
  const ledger = {
    done: true,
    id: { generation: 41, mode: "stable", version: "2.0.0", source: base },
    approval: { pr: 7, runId: 100 },
  };
  const settings = {
    ...config,
    allowLive: true,
    readLedger: () => ledger,
    resolveMode: async () => "live",
    resolveStart: async () => ({ mode: "live", policy: "automatic" }),
  };
  const get = api.get.bind(api);
  api.get = async (path) => {
    if (path === "/actions/runs/123/artifacts") return artifacts;
    if (path === "/compare/" + squashHead + "..." + nextBase)
      return { status: "ahead", merge_base_commit: { sha: squashHead } };
    return get(path);
  };
  const list = api.list.bind(api);
  api.list = async (path, key) =>
    path === "/actions/runs/123/attempts/1/jobs" && key === "jobs" ? jobs : list(path, key);
  const plan = (changes = {}) =>
    prepare(api, settings, { runId: "200", mode: "live", policy: "automatic", ...changes });
  return { api, settings, plan, run, jobs, ledger, artifacts, dispatchedRuns, calls, state };
}

test("a failed build before upload permits only a fresh plan on corrected main", async () => {
  const { api, settings, plan, calls } = failedBeforeUpload();
  expect(await plan()).toMatchObject({
    base: nextBase,
    branch: "release/agent-test/" + nextBase + "-s200",
  });
  await expect(recoverStablePublish(api, settings)).rejects.toThrow("did not finish");
  expect(calls).toEqual([]);
});

test.each([
  ["retry", ({ run }) => run.run_attempt++],
  ["in flight", ({ run }) => (run.status = "in_progress")],
  ["multiple deliveries", ({ dispatchedRuns, run }) => dispatchedRuns.push({ ...run, id: 124 })],
  ["incomplete history", ({ jobs }) => jobs.splice(3, 1)],
  ["missing GitHub writer", ({ jobs }) => jobs.splice(4, 1)],
  ["missing OSS writer", ({ jobs }) => jobs.splice(7, 1)],
  ["missing npm writer", ({ jobs }) => jobs.splice(11, 1)],
  ["missing CDN writer", ({ jobs }) => jobs.splice(13, 1)],
  ["duplicate reservation", ({ jobs }) => jobs.push({ ...jobs[3] })],
  ["missing upload record", ({ jobs }) => jobs[1].steps.pop()],
  ["possible upload", ({ jobs }) => (jobs[1].steps[1].conclusion = "failure")],
  ["rejected admission", ({ jobs }) => (jobs[0].conclusion = "failure")],
  ["missing reservation history", ({ settings }) => (settings.readLedger = () => null)],
  ["recorded ownership", ({ ledger }) => (ledger.approval.pr = 8)],
  ["same release commit", ({ ledger }) => (ledger.id.source = squashHead)],
  ["claimed producer", ({ ledger }) => (ledger.approval.runId = 123)],
  ["other attempt", ({ jobs }) => jobs[1].run_attempt++],
  ["other source", ({ jobs }) => (jobs[1].head_sha = initialHead)],
  ["failed after upload", ({ jobs }) => (jobs[1].steps[1].conclusion = "success")],
  ["failure at unknown step", ({ jobs }) => jobs[1].steps.shift()],
  ["writer started", ({ jobs }) => (jobs[4].conclusion = "failure")],
  ["artifact exists", ({ artifacts }) => artifacts.total_count++],
  ["ambiguous artifacts", ({ artifacts }) => delete artifacts.artifacts],
  ["ledger not finished", ({ ledger }) => (ledger.done = false)],
  ["same generation", ({ ledger }) => (ledger.id.generation = 42)],
  ["unchanged source", ({ state }) => (state.main = squashHead)],
  [
    "other release policy",
    ({ settings }) => (settings.resolveStart = async () => ({ mode: "live", policy: "major" })),
  ],
  [
    "destination drift",
    ({ settings }) => (settings.publication = async () => ({ version: "2.0.1", sha: squashHead })),
  ],
])("a fresh release stays blocked on %s", async (_label, change) => {
  const scenario = failedBeforeUpload();
  change(scenario);
  await expect(scenario.plan()).rejects.toThrow();
  expect(scenario.calls).toEqual([]);
});

test("only a major request can revise an unpublished draft of the same major", async () => {
  const { candidateChangelog } = await import("./release-automation.mjs");
  const published = "## [2.0.0] - 2026-01-01\n\n- Previous release.\n";
  const draft = "## [3.0.0] - 2026-02-01\n\n- Initial draft.\n\n" + published;
  const revised = draft.replace("Initial draft", "Revised entry");
  const check = (policy) => candidateChangelog(published, draft, revised, "3.0.0", "2.0.0", policy);
  expect(() => check("automatic")).toThrow();
  expect(() => check("legacy")).toThrow();
  expect(check("major")).toBe("2026-02-01");
});

test("single-runner recovery requires successful admission and every write skipped", async () => {
  const { jobs, plan } = failedBeforeUpload();
  const { parse } = await import("yaml");
  const workflow = parse(
    fs.readFileSync(new URL("../../.github/workflows/publish.yml", import.meta.url), "utf8"),
  );
  const steps = workflow.jobs.delivery.steps;
  const build = steps.findIndex((step) => step.id === "build");
  const records = steps.map((step, index) => ({
    name: step.name ?? "Run " + step.uses,
    conclusion: index < build ? "success" : index === build ? "failure" : "skipped",
  }));
  jobs.splice(
    0,
    jobs.length,
    { ...jobs[1], name: workflow.jobs.delivery.name, steps: records },
    jobs.at(-1),
  );
  expect(await plan()).toMatchObject({ base: nextBase });
  for (const id of ["authorize", "bundle", "claim", "github", "oss", "npm", "cdn", "confirm"]) {
    const record = records[steps.findIndex((step) => step.id === id)];
    const previous = record.conclusion;
    record.conclusion = "failure";
    await expect(plan()).rejects.toThrow();
    record.conclusion = previous;
  }
  records.splice(
    steps.findIndex((step) => step.id === "npm"),
    1,
  );
  await expect(plan()).rejects.toThrow();
});
