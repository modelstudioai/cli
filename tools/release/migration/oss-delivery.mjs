// Requires a conditional presign from a trusted FC adapter. Legacy
// release-prepare signs only content-type and is deliberately insufficient.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { reconcileImmutable, reconcilePointer } from "./reconcile.mjs";

async function put(ticket, bytes, required) {
  const u = new URL(ticket.url);
  assert.equal(u.protocol, "https:");
  const headers = new Headers(ticket.headers);
  for (const [name, value] of Object.entries(required))
    assert.equal(headers.get(name), value, "Missing signed precondition " + name);
  const response = await fetch(u, { method: "PUT", headers, body: bytes, redirect: "error" });
  assert.ok(response.ok, "Conditional OSS PUT failed: " + response.status);
}
export async function deliverOssObject({ key, bytes, approvedSha256, service, generation }) {
  const digest = createHash("sha256").update(bytes).digest("hex");
  assert.equal(digest, approvedSha256);
  // observe must return verified object bytes or an authoritative stored digest.
  // A size-only response cannot confirm approval.
  const observe = () => service.observe(key);
  if (generation === undefined) {
    return reconcileImmutable(
      digest,
      async () => {
        const current = await observe();
        if (current === null) return null;
        assert.match(current.digest, /^[0-9a-f]{64}$/);
        return current.digest;
      },
      async () => {
        const ticket = await service.presign(key, { digest, createOnly: true });
        await put(ticket, bytes, { "x-oss-forbid-overwrite": "true" });
      },
    );
  }
  const replace =
    service.presignConditional &&
    (async (etag, desired) => {
      const ticket = await service.presignConditional(key, { ...desired, etag });
      await put(
        ticket,
        bytes,
        etag === null ? { "x-oss-forbid-overwrite": "true" } : { "if-match": etag },
      );
    });
  return reconcilePointer({ digest, generation }, observe, replace);
}
