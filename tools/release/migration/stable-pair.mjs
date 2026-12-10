// FC reference algorithm. Both public paths must resolve through the same
// committed generation. Two independent root-key PUTs cannot implement this.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { compareVersion } from "./promotion.mjs";
const hash = (b) => createHash("sha256").update(b).digest("hex");
export async function commitStableGeneration(
  store,
  id,
  latestBytes,
  approvedDigest,
  deriveManifest,
) {
  assert.equal(id.mode, "stable");
  assert.equal(hash(latestBytes), approvedDigest);
  const latest = JSON.parse(latestBytes);
  assert.equal(latest.version, id.version);
  assert.equal(latest.channel, "latest");
  const head = await store.readHead();
  if (head !== null) {
    if (head.generation === id.generation) {
      assert.equal(head.latestDigest, approvedDigest);
      assert.equal(head.owner, id.digest);
      return head;
    }
    assert.ok(head.generation < id.generation, "Stable generation superseded");
    compareVersion("stable", head.version, id.version);
    assert.notEqual(head.version, id.version, "Stable version already owned");
  }
  const manifestBytes = await deriveManifest(head, latest);
  const next = {
    generation: id.generation,
    version: id.version,
    owner: id.digest,
    latestDigest: approvedDigest,
    manifestDigest: hash(manifestBytes),
  };
  await store.putImmutable(next.latestDigest, latestBytes);
  await store.putImmutable(next.manifestDigest, manifestBytes);
  // The backend performs one conditional switch for both readers. Any upload
  // before this point is invisible. After an unknown response, read the head.
  let failure;
  try {
    await store.switchHead(head, next);
  } catch (error) {
    failure = error;
  }
  const observed = await store.readHead();
  if (observed?.owner !== next.owner && failure) throw failure;
  assert.deepEqual(observed, next);
  return next;
}
