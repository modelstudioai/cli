// Proposed FC v2 contract. Older handlers cannot grant a conditional write.
import assert from "node:assert/strict";
export function fcService(base, audience, binding) {
  const target = new URL(base);
  assert.equal(target.protocol, "https:");
  assert.ok(audience);
  async function call(action, payload) {
    const oidc = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
    oidc.searchParams.set("audience", audience);
    const token = await fetch(oidc, {
      headers: { authorization: "Bearer " + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
      redirect: "error",
    });
    assert.ok(token.ok, "OIDC unavailable");
    const { value } = await token.json();
    assert.ok(typeof value === "string" && value.length);
    const result = await fetch(target.href.replace(/\/$/, "") + "/release-v2/" + action, {
      method: "POST",
      headers: { authorization: "Bearer " + value, "content-type": "application/json" },
      body: JSON.stringify({ binding, ...payload }),
      redirect: "error",
    });
    assert.ok(result.ok, "Missing FC v2 capability or rejected request: " + result.status);
    const data = await result.json();
    assert.equal(data.protocol, "release-v2");
    return data;
  }
  return {
    async begin(id) {
      const r = await call("promotion-begin", { id });
      assert.equal(r.accepted, true);
      assert.equal(r.capability, "exclusive-forward-v1");
    },
    async reserve(id, key, expected, observed) {
      return (await call("promotion-reserve", { id, key, expected, observed })).grant;
    },
    async confirm(id, key, expected, grant) {
      assert.equal((await call("promotion-confirm", { id, key, expected, grant })).confirmed, true);
    },
    async finish(id, phase) {
      assert.equal((await call("promotion-finish", { id, phase })).confirmed, true);
    },
    async readStablePair() {
      return (await call("stable-pair-observe", {})).pair;
    },
    async commitStablePair(id, grant, latest) {
      assert.equal((await call("stable-pair-commit", { id, grant, latest })).committed, true);
    },
    async observe(key) {
      const data = await call("observe", { key });
      assert.equal(data.key, key);
      assert.ok(Object.hasOwn(data, "object"));
      return data.object;
    },
    async presign(key, conditions) {
      return (await call("presign", { key, conditions })).ticket;
    },
    async presignConditional(key, conditions) {
      return (await call("presign", { key, conditions })).ticket;
    },
  };
}
