// Offline read-back contract. The caller supplies an already verified merge and
// authenticated producer/artifact records. This module performs no I/O.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export function inspectTestBundle({ merge, producer, artifact, bytes }) {
  assert.match(merge.sha, /^[a-f0-9]{40}$/);
  assert.match(merge.tree, /^[a-f0-9]{40}$/);
  assert.equal(producer.repository, merge.repository);
  assert.equal(producer.source, merge.sha);
  assert.equal(producer.tree, merge.tree);
  assert.equal(producer.result, "success");
  for (const id of [producer.runId, producer.attempt, artifact.id])
    assert.ok(Number.isSafeInteger(id) && id > 0);
  assert.equal(artifact.repository, producer.repository);
  assert.equal(artifact.runId, producer.runId);
  assert.equal(artifact.name, "prepared-" + producer.runId + "-" + producer.attempt);
  assert.equal(artifact.expired, false);
  const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
  assert.equal(artifact.digest, digest);
  return { mode: "test", source: merge.sha, artifactId: artifact.id, digest };
}
