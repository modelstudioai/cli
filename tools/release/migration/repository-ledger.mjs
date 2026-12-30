import { ALL_PACKAGES } from "../lib/packages.mjs";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const ref = "heads/release-control/prepared-ledger";
const prefix = "prepared release state v1\n";
export function repositoryLedger(repository, writerToken) {
  function request(method, path, body) {
    const args = ["api", "--method", method, "repos/" + repository + "/" + path];
    if (body) args.push("--input", "-");
    return JSON.parse(
      execFileSync("gh", args, {
        encoding: "utf8",
        input: body && JSON.stringify(body),
        env: method === "GET" ? process.env : { ...process.env, GH_TOKEN: writerToken },
      }),
    );
  }
  function snapshot(allowVirgin = false) {
    const refs = request("GET", "git/matching-refs/" + ref);
    const head = refs.find((r) => r.ref === "refs/" + ref);
    const markerRef = "tags/release-control/activated";
    const markers = request("GET", "git/matching-refs/" + markerRef);
    const marker = markers.find((r) => r.ref === "refs/" + markerRef);
    const root = process.env.RELEASE_LEDGER_ROOT;
    if (allowVirgin && !marker && !head && !root) return { parent: null, state: null };
    assert.ok(head, "Protected release ledger is missing");
    assert.ok(
      marker && marker.object.type === "commit" && marker.object.sha === root,
      "Missing or inconsistent protected activation tag",
    );
    assert.match(root ?? "", /^[0-9a-f]{40}$/, "Missing pinned initial ledger commit");
    if (head.object.sha === root) return { parent: root, state: null };
    const commit = request("GET", "git/commits/" + head.object.sha);
    assert.ok(commit.message.startsWith(prefix));
    const { state } = JSON.parse(commit.message.slice(prefix.length));
    assert.ok(state && typeof state.done === "boolean");
    assert.ok(Number.isSafeInteger(state.id?.generation) && state.id.generation > 0);
    validateIdentity(state);
    assert.equal(typeof state.github, "boolean");
    assert.ok(state.grants && typeof state.grants === "object" && !Array.isArray(state.grants));
    if (state.oss !== null) {
      assert.equal(state.github, true);
      assert.equal(typeof state.oss.complete, "boolean");
      assert.match(state.oss.execution, /^[1-9]\d*\/[1-9]\d*$/);
    }
    if (state.done) requireFinished(state);
    return { parent: head.object.sha, state };
  }
  return {
    read: () => snapshot().state,
    readManual: () => snapshot(true).state,
    change(fn) {
      assert.ok(writerToken?.trim(), "Missing release ledger identity");
      const { parent, state } = snapshot();
      const next = fn(state);
      const base = parent;
      const tree = request("GET", "git/commits/" + base).tree.sha;
      const commit = request("POST", "git/commits", {
        parents: [base],
        tree,
        message: prefix + JSON.stringify({ transaction: randomUUID(), state: next }),
      });
      request("PATCH", "git/refs/" + ref, { sha: commit.sha, force: false });
      return next;
    },
  };
}

function validateIdentity(state) {
  const { generation, mode, version, distTag, digest, source } = state.id;
  assert.ok(Number.isSafeInteger(generation) && generation > 0);
  assert.match(source, /^[a-f0-9]{40}$/);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.ok(mode === "stable" || mode === "channel");
  assert.match(
    version,
    mode === "stable" ? /^\d+\.\d+\.\d+$/ : /^0\.0\.0-beta-[a-f0-9]{7}-\d{12}$/,
  );
  assert.match(distTag, /^[a-z0-9][a-z0-9-]*$/);
  if (mode === "stable") assert.equal(distTag, "latest");
}

export function requireFinished(state) {
  if (state === null) return; // Only snapshot() can authenticate the pinned idle root.
  assert.equal(state.done, true, "Prepared generation requires original approved repair");
  assert.equal(state.github, true);
  assert.equal(state.oss?.complete, true);
  assert.match(state.oss.execution, /^[1-9]\d*\/[1-9]\d*$/);
  requireNpmGrants(state);
}

export function requireNpmGrants(state) {
  const { version, distTag } = state.id;
  for (const { name } of ALL_PACKAGES) {
    const key = "npm/" + name + "/" + distTag;
    const grant = state.grants[key];
    assert.equal(grant.key, key);
    assert.equal(grant.expected, version);
    assert.match(grant.execution, /^[1-9]\d*\/[1-9]\d*$/);
  }
}

// The coordinator records the successful npm-write step separately from
// the reservations, which can already exist before the first command runs.
export function recordNpmSuccess(state, execution, writerExecution) {
  assert.match(execution, /^[1-9]\d*\/[1-9]\d*$/);
  assert.equal(writerExecution, execution, "Missing npm writer result for this attempt");
  assert.ok(state.github && state.oss?.complete && !state.cdnExecution && !state.done);
  requireNpmGrants(state);
  return { ...state, cdnExecution: execution };
}

export function checkManualWindow(operation, env = process.env) {
  assert.equal(env.GITHUB_REPOSITORY, "modelstudioai/cli");
  const channel = operation === "manual-channel";
  const cleanup = operation === "cleanup";
  assert.ok(channel || cleanup || operation === "manual" || operation === "maintenance");
  if (channel) assert.match(env.GITHUB_REF ?? "", /^refs\/heads\/.+/);
  else assert.equal(env.GITHUB_REF, "refs/heads/main");
  const selected = env.RELEASE_ENTRY || "manual";
  if (cleanup) assert.ok(env.RELEASE_ENTRY === "manual" || env.RELEASE_ENTRY === "maintenance");
  else assert.equal(selected, channel ? "manual" : operation);
  const ref = env.GITHUB_REF.slice("refs/".length).split("/").map(encodeURIComponent).join("/");
  const head = JSON.parse(execFileSync("gh", ["api", "repos/modelstudioai/cli/git/ref/" + ref]));
  assert.match(env.GITHUB_SHA ?? "", /^[a-f0-9]{40}$/);
  assert.equal(head.object.sha, env.GITHUB_SHA, "Dispatch SHA is stale");
  const ledger = repositoryLedger(env.GITHUB_REPOSITORY);
  requireFinished(!cleanup && selected === "manual" ? ledger.readManual() : ledger.read());
}

export function begin(previous, id) {
  if (previous?.id.generation === id.generation) {
    assert.deepEqual(previous.id, id);
    return previous;
  }
  if (previous) {
    assert.ok(
      previous.done && previous.id.generation < id.generation,
      "Earlier release unresolved or candidate superseded",
    );
  }
  return { id, grants: {}, github: false, oss: null, done: false };
}
export function requireOwner(state, id) {
  assert.deepEqual(state?.id, id, "Missing or superseded release owner");
  return state;
}
// A newer workflow may continue only the recorded active admission. The
// payload remains the immutable artefact from its original prepare attempt.
export function requireRecovery(state, id, binding, compare) {
  requireOwner(state, id);
  assert.equal(state.done, false, "Generation already finished");
  assert.deepEqual(state.approval, binding, "Original approved admission required");
  const lineage = compare();
  assert.equal(lineage.status, "ahead");
  assert.equal(lineage.merge_base_commit.sha, id.source, "Prepared source is not an ancestor");
}
export function reserveOss(state, id, execution) {
  requireOwner(state, id);
  assert.ok(
    state.github && state.oss === null,
    "OSS already attempted or GitHub incomplete; reconcile manually",
  );
  state.oss = { execution, complete: false };
  return state;
}
export function requireOssExecution(state, id, execution) {
  requireOwner(state, id);
  assert.ok(
    state.oss?.execution === execution && !state.oss.complete,
    "OSS attempt cannot be replayed",
  );
}

// GitHub phase mutations are individually journalled. npm uses three phases so
// its OIDC-enabled writer can only read grants allocated by the coordinator.
export function grantsFor(ledger, id, phase, execution) {
  assert.ok(phase === "npm-plan" || phase === "npm-write");
  const change = (fn) => ledger.change((state) => fn(requireOwner(state, id)), id.source);
  function check(grant, expected, observed) {
    assert.equal(grant.expected, expected);
    if (observed !== expected) assert.equal(grant.predecessor, observed, "Pointer changed");
  }
  return {
    reserve(_id, key, expected, observed, { missingInRepair = false } = {}) {
      if (phase === "npm-write") {
        const state = requireOwner(ledger.read(), id);
        const grant = state.grants[key];
        check(grant, expected, observed);
        if (observed !== expected) {
          assert.equal(grant.execution, execution, "Unresolved prior grant");
        }
        return { ...grant, issue: grant.execution === execution };
      }
      let issue = false;
      const state = change((state) => {
        if (!state.grants[key]) {
          state.grants[key] = { id: key, key, expected, predecessor: observed, execution };
          issue = true;
        }
        check(state.grants[key], expected, observed);
        if (observed !== expected) {
          if (missingInRepair) state.grants[key].execution = execution;
          assert.equal(state.grants[key].execution, execution);
        }
        return state;
      });
      return { ...state.grants[key], issue };
    },
  };
}
