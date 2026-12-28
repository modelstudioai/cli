import test from "node:test";
import assert from "node:assert/strict";
import { versionFor, authorize } from "./prepared.mjs";
const source = "ab".repeat(20),
  now = Date.UTC(2026, 11, 10, 12, 30);
test("channel version stays fixed across later retries", () => {
  assert.equal(
    versionFor("channel", "mcp", "2.21.0", source, now),
    "0.0.0-beta-abababa-202612101230",
  );
  assert.throws(() => versionFor("channel", "latest", "2.21.0", source, now));
  assert.equal(versionFor("stable", null, "2.21.0", source, now), "2.21.0");
});
test("receipt binds immutable data, trusted reviewer, source and expiry", () => {
  const plan = { source, expires: now + 1000 };
  const bytes = Buffer.from(JSON.stringify(plan));
  const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
  const receipt = { source, digest, reviewer: "release-owner", decision: "approve" };
  assert.deepEqual(authorize(bytes, receipt, source, ["release-owner"], now), plan);
  for (const r of [
    { ...receipt, reviewer: "stranger" },
    { ...receipt, decision: "reject" },
    { ...receipt, digest: "wrong" },
  ])
    assert.throws(() => authorize(bytes, r, source, ["release-owner"], now));
  assert.throws(() => authorize(bytes, receipt, "stale", ["release-owner"], now));
  assert.throws(() => authorize(bytes, receipt, source, ["release-owner"], now + 1000));
});
import { createHash } from "node:crypto";
