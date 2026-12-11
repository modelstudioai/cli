import assert from "node:assert/strict";

// create must implement create-only semantics at the destination.
export async function reconcileImmutable(expected, observe, create) {
  const before = await observe();
  if (before !== null) {
    assert.equal(before, expected, "Existing immutable object conflicts");
    return "existing";
  }
  let failure;
  try {
    await create();
  } catch (error) {
    failure = error;
  }
  const after = await observe();
  if (after === null && failure) throw failure;
  assert.equal(after, expected, "Destination did not confirm the approved bytes");
  return "confirmed";
}
