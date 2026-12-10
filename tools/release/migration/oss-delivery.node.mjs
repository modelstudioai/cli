import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deliverOssObject } from "./oss-delivery.mjs";
test("legacy size-only observations, unconditional tickets and superseded repairs stop before PUT", async () => {
  const bytes = Buffer.from("expected");
  const base = {
    key: "fixture",
    bytes,
    approvedSha256: createHash("sha256").update(bytes).digest("hex"),
  };
  await assert.rejects(
    deliverOssObject({ ...base, service: { observe: async () => ({ size: 8 }) } }),
  );
  await assert.rejects(
    deliverOssObject({
      ...base,
      service: {
        observe: async () => null,
        presign: async () => ({ url: "https://unused.invalid/", headers: {} }),
      },
    }),
    /Missing signed precondition/,
  );
  await assert.rejects(
    deliverOssObject({
      ...base,
      generation: 2,
      service: { observe: async () => ({ generation: 3, digest: "newer", etag: "3" }) },
    }),
    /superseded/,
  );
});
