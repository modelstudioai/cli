// Server-side transition function. Persist the returned record using a linearizable
// compare-and-swap before replying. Identity, capabilities and namespace are
// derived from verified OIDC, approved bundle metadata and repository policy.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
export function transition(previous, action, id, args = {}) {
  assert.ok(Number.isSafeInteger(id.generation) && id.generation > 0);
  assert.match(id.source, /^[0-9a-f]{40}$/);
  assert.match(id.digest, /^[0-9a-f]{64}$/);
  assert.ok(id.mode === "channel" || id.mode === "stable");
  let record = structuredClone(previous);
  if (action === "begin" && (!record || record.id.generation !== id.generation)) {
    if (record) {
      assert.ok(record.complete, "Earlier generation requires reconciliation");
      assert.ok(record.id.generation < id.generation, "Superseded generation");
    }
    record = { id, steps: {}, phases: [], complete: false };
  }
  assert.deepEqual(record?.id, id, "Release ownership conflict");
  if (action === "begin") return { record, reply: { accepted: true } };
  const required = ["oss", "github", "npm"];
  assert.ok(required.includes(args.phase));
  const index = required.indexOf(args.phase);
  assert.ok(
    required.slice(0, index).every((k) => record.phases.includes(k)),
    "Earlier promotion phase incomplete",
  );
  if (action === "finish") {
    assert.ok(
      Object.values(record.steps)
        .filter((s) => s.phase === args.phase)
        .every((s) => s.confirmed),
    );
    // The trusted server independently verifies all required public destinations
    // for this phase. This value must never come from a runner request.
    assert.equal(args.verified, true);
    if (!record.phases.includes(args.phase)) record.phases.push(args.phase);
    record.complete = required.every((k) => record.phases.includes(k));
    return { record, reply: { confirmed: true } };
  }
  const { key, expected } = args;
  assert.ok(typeof key === "string" && key.startsWith(args.phase + "/"));
  assert.equal(typeof expected, "string");
  let step = Object.hasOwn(record.steps, key) ? record.steps[key] : null;
  if (action === "reserve") {
    if (!step) {
      assert.ok(!record.phases.includes(args.phase), "Phase sealed");
      step = {
        phase: args.phase,
        key,
        expected,
        predecessor: args.observed,
        id: randomUUID(),
        confirmed: false,
      };
      record.steps[key] = step;
      return { record, reply: { ...step, issue: args.observed !== expected } };
    }
    assert.equal(step.expected, expected);
    return { record, reply: { ...step, issue: false } };
  }
  assert.equal(action, "confirm");
  assert.equal(step?.id, args.grant);
  assert.equal(step.expected, expected);
  assert.equal(args.verified, true);
  step.confirmed = true;
  return { record, reply: { confirmed: true } };
}
