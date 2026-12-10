import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const ref = "heads/release-control/prepared-ledger";
const prefix = "prepared release state v1\n";
export function repositoryLedger(repository) {
  function request(method, path, body) {
    const args = ["api", "--method", method, "repos/" + repository + "/" + path];
    if (body) args.push("--input", "-");
    return JSON.parse(
      execFileSync("gh", args, { encoding: "utf8", input: body && JSON.stringify(body) }),
    );
  }
  function snapshot() {
    const refs = request("GET", "git/matching-refs/" + ref);
    const head = refs.find((r) => r.ref === "refs/" + ref);
    if (!head) return { parent: null, state: null };
    const commit = request("GET", "git/commits/" + head.object.sha);
    assert.ok(commit.message.startsWith(prefix));
    return {
      parent: head.object.sha,
      state: JSON.parse(commit.message.slice(prefix.length)).state,
    };
  }
  return {
    read: () => snapshot().state,
    change(fn, source) {
      const { parent, state } = snapshot();
      const next = fn(state);
      const base = parent ?? source;
      const tree = request("GET", "git/commits/" + base).tree.sha;
      const commit = request("POST", "git/commits", {
        parents: [base],
        tree,
        message: prefix + JSON.stringify({ transaction: randomUUID(), state: next }),
      });
      if (parent) request("PATCH", "git/refs/" + ref, { sha: commit.sha, force: false });
      else request("POST", "git/refs", { ref: "refs/" + ref, sha: commit.sha });
      return next;
    },
  };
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

// GitHub phase mutations are individually journalled. npm uses three jobs so
// its OIDC-enabled writer can only read grants allocated by the coordinator.
export function grantsFor(ledger, id, phase, execution) {
  const change = (fn) => ledger.change((state) => fn(requireOwner(state, id)), id.source);
  function check(grant, expected, observed) {
    assert.equal(grant.expected, expected);
    if (observed !== expected) assert.equal(grant.predecessor, observed, "Pointer changed");
  }
  return {
    reserve(_id, key, expected, observed) {
      if (phase === "npm-write" || phase === "npm-confirm") {
        const state = requireOwner(ledger.read(), id);
        const grant = state.grants[key];
        check(grant, expected, observed);
        if (observed !== expected) {
          assert.equal(phase, "npm-write");
          assert.equal(grant.execution, execution, "Unresolved prior grant");
        }
        return { ...grant, issue: phase === "npm-write" && grant.execution === execution };
      }
      let issue = false;
      const state = change((state) => {
        if (!state.grants[key]) {
          state.grants[key] = { id: key, key, expected, predecessor: observed, execution };
          issue = true;
        }
        check(state.grants[key], expected, observed);
        if (phase === "npm-plan" && observed !== expected)
          assert.equal(state.grants[key].execution, execution);
        return state;
      });
      return { ...state.grants[key], issue };
    },
    confirm() {},
  };
}
