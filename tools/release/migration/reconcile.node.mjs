import test from "node:test";
import assert from "node:assert/strict";
import { reconcileImmutable } from "./reconcile.mjs";

test("observes the destination after an ambiguous upload and skips equivalent retries", async () => {
  let stored = null,
    calls = 0;
  const observe = async () => stored;
  const create = async () => {
    calls++;
    stored = "approved";
    throw Error("response lost");
  };
  assert.equal(await reconcileImmutable("approved", observe, create), "confirmed");
  assert.equal(await reconcileImmutable("approved", observe, create), "existing");
  assert.equal(calls, 1);
  await assert.rejects(reconcileImmutable("conflict", observe, create));
  assert.equal(calls, 1);
});
