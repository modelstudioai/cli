import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fcService } from "./fc-service.mjs";
import { deliverOssObject } from "./oss-delivery.mjs";
test("FC contract confirms a lost response by digest and refuses a superseded rolling update", async (t) => {
  const bytes = Buffer.from("approved"),
    digest = createHash("sha256").update(bytes).digest("hex");
  const objects = new Map(),
    tickets = new Map();
  let puts = 0;
  const original = globalThis.fetch,
    oldUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL,
    oldToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  process.env.ACTIONS_ID_TOKEN_REQUEST_URL = "https://oidc.invalid/request";
  process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = "fixture";
  t.after(() => {
    globalThis.fetch = original;
    for (const [k, v] of [
      ["ACTIONS_ID_TOKEN_REQUEST_URL", oldUrl],
      ["ACTIONS_ID_TOKEN_REQUEST_TOKEN", oldToken],
    ]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  globalThis.fetch = async (url, req) => {
    const u = new URL(url);
    if (u.hostname === "oidc.invalid") return Response.json({ value: "fixture" });
    if (u.hostname === "fc.invalid") {
      const { key, conditions, binding } = JSON.parse(req.body);
      assert.equal(binding.source, "fixture");
      if (u.pathname.endsWith("/observe"))
        return Response.json({ protocol: "release-v2", key, object: objects.get(key) ?? null });
      assert.ok(u.pathname.endsWith("/presign"));
      tickets.set(key, conditions);
      return Response.json({
        protocol: "release-v2",
        ticket: {
          url: "https://storage.invalid/" + key,
          headers: conditions.etag
            ? { "if-match": conditions.etag }
            : { "x-oss-forbid-overwrite": "true" },
        },
      });
    }
    assert.equal(u.hostname, "storage.invalid");
    const key = u.pathname.slice(1),
      c = tickets.get(key),
      before = objects.get(key);
    if (before && (!c.etag || before.etag !== c.etag)) return new Response(null, { status: 412 });
    assert.equal(createHash("sha256").update(req.body).digest("hex"), c.digest);
    puts++;
    objects.set(key, { digest: c.digest, generation: c.generation, etag: String(puts) });
    throw Error("response lost after conditional write");
  };
  const service = fcService("https://fc.invalid", "fixture", { source: "fixture" });
  const args = { key: "shared", bytes, approvedSha256: digest, service, generation: 2 };
  assert.equal(await deliverOssObject(args), "confirmed");
  assert.equal(await deliverOssObject(args), "existing");
  await assert.rejects(deliverOssObject({ ...args, generation: 1 }), /superseded/);
  assert.equal(puts, 1);
});
