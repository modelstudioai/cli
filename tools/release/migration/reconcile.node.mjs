import test from "node:test";
import assert from "node:assert/strict";
import { reconcileImmutable, reconcilePointer } from "./reconcile.mjs";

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
test("shared pointer cannot regress, fork or write without conditional replacement", async () => {
  const prior = { generation: 2, digest: "new", etag: "2" };
  for (const desired of [
    { generation: 1, digest: "old" },
    { generation: 2, digest: "different" },
  ])
    await assert.rejects(
      reconcilePointer(
        desired,
        async () => prior,
        () => assert.fail(),
      ),
    );
  await assert.rejects(
    reconcilePointer({ generation: 3, digest: "newer" }, async () => prior, null),
  );
  let seen = prior;
  const desired = { generation: 3, digest: "newer" };
  assert.equal(
    await reconcilePointer(
      desired,
      async () => seen,
      async (etag) => {
        assert.equal(etag, "2");
        seen = { ...desired, etag: "3" };
      },
    ),
    "confirmed",
  );
});
