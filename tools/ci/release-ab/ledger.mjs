// Local in-memory experiment only. No repository ledger client or registry.
import assert from "node:assert/strict";
import { ALL_PACKAGES } from "../../release/lib/packages.mjs";
import { begin, grantsFor } from "../../release/migration/repository-ledger.mjs";
const identity = { generation: 1, version: "1.0.1" };
const keys = ALL_PACKAGES.map((pkg) => "npm/" + pkg.name + "/latest");
function plan(batch, stale = false) {
  let state = begin(null, identity);
  let writes = 0;
  const ledger = {
    change(update) {
      writes++;
      state = update(structuredClone(state));
      return state;
    },
  };
  const reserve = (store) => {
    const grants = grantsFor(store, identity, "npm-plan", "1/1");
    for (const key of keys) grants.reserve(identity, key, identity.version, "1.0.0");
  };
  if (batch) {
    ledger.change((snapshot) => {
      reserve({ change: (update) => update(snapshot) });
      return snapshot;
    });
  } else reserve(ledger);
  const writer = grantsFor({ read: () => state }, identity, "npm-write", "1/1");
  for (const key of keys)
    assert.ok(writer.reserve(identity, key, identity.version, stale ? "1.0.2" : "1.0.0").issue);
  return { writes, state };
}
const separate = plan(false),
  together = plan(true);
assert.deepEqual(separate.state, together.state);
assert.equal(separate.writes, keys.length);
assert.equal(together.writes, 1);
assert.throws(() => plan(true, true), /Pointer changed/);
console.log("LEDGER_AB", separate.writes, together.writes);
