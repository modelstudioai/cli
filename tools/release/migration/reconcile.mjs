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

// generation is a trusted monotonic release sequence shared by every writer of
// this exact pointer. A null predecessor requires create-if-absent semantics.
export async function reconcilePointer(desired, observe, replaceIfMatch) {
  assert.ok(Number.isSafeInteger(desired.generation) && desired.generation > 0);
  const before = await observe();
  if (before !== null) {
    assert.ok(Number.isSafeInteger(before.generation) && before.generation > 0);
    if (before.generation === desired.generation && before.digest === desired.digest)
      return "existing";
    assert.ok(before.generation < desired.generation, "Pointer already superseded or forked");
    assert.ok(typeof before.etag === "string" && before.etag.length > 0);
  }
  assert.equal(typeof replaceIfMatch, "function", "Destination lacks conditional update");
  let failure;
  try {
    await replaceIfMatch(before?.etag ?? null, desired);
  } catch (error) {
    failure = error;
  }
  const after = await observe();
  if (after?.generation !== desired.generation || after?.digest !== desired.digest)
    throw failure ?? Error("Conditional update could not be confirmed");
  return "confirmed";
}
