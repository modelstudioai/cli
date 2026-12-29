import { deliverNpmArchive, npmArchive } from "./npm-delivery.mjs";
import assert from "node:assert/strict";
import { ALL_PACKAGES } from "../lib/packages.mjs";
import { readRegistryTags } from "../lib/npm.mjs";

// Check ownership and the predecessor before writing. Public registry data
// can lag a successful command. Always use npm's exit status for the result.
export async function advance(service, identity, key, expected, observe, apply) {
  const before = await observe();
  const grant = await service.reserve(identity, key, expected, before);
  assert.equal(grant.key, key);
  assert.equal(grant.expected, expected);
  if (before !== expected) {
    assert.equal(grant.issue, true, "Pending promotion requires authoritative reconciliation");
    assert.deepEqual(grant.predecessor, before);
    await apply(grant);
  }
}

export function compareVersion(mode, current, desired) {
  if (current === null || current === desired) return;
  if (mode === "stable") {
    const parse = (s) => {
      assert.match(s, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
      return s.split(".").map(BigInt);
    };
    const a = parse(current),
      b = parse(desired),
      index = a.findIndex((x, i) => x !== b[i]);
    assert.ok(index >= 0 && a[index] < b[index], "Stable pointer would regress");
  } else {
    const numbered = /^\d+\.\d+\.\d+-beta\.([1-9]\d*)$/;
    const from = numbered.exec(current);
    const to = numbered.exec(desired);
    if (from || to) {
      assert.ok(
        from && to && BigInt(from[1]) < BigInt(to[1]),
        "Channel pointer is newer or ambiguous",
      );
      return;
    }
    const stamp = (s) => {
      const m = /^0\.0\.0-beta-[a-f0-9]{7}-(\d{12})$/.exec(s);
      assert.ok(m);
      return m[1];
    };
    assert.ok(stamp(current) < stamp(desired), "Channel pointer is newer or ambiguous");
  }
}

// A new release only reads the predecessor before each write. An explicit
// repair must also prove that each existing version matches the approved bytes.
export async function publishNpm(
  service,
  id,
  plan,
  dir,
  { planOnly = false, recovery = false, selector = "all", verifyOnly = false } = {},
) {
  assert.equal(plan.mode, "stable");
  assert.equal(plan.distTag, "latest");
  const names = ALL_PACKAGES.map((p) => p.name);
  assert.ok(selector === "all" || (recovery && names.includes(selector)));
  if (verifyOnly) assert.ok(recovery && selector === "all");
  for (const name of names) {
    const key = "npm/" + name + "/latest";
    const selected = selector === "all" || selector === name;
    const observed = (await readRegistryTags(name)).latest;
    assert.ok(observed, "Missing latest for " + name);
    compareVersion(plan.mode, observed, plan.version);
    const current = observed === plan.version;
    if (recovery) {
      const exists = await npmArchive(dir, plan, name).matches();
      assert.equal(
        exists,
        current,
        "Archive and latest disagree for " + name + ". Reconcile before retrying.",
      );
      if (!selected || verifyOnly)
        assert.ok(current, "Missing published dependency or version: " + name);
    } else {
      assert.ok(!current, "Version already current: " + name);
    }
    if (selected) {
      if (planOnly) {
        // Only an explicit repair for an absent, immutable version may take
        // over a failed attempt's reservation. Never reissue a tag update.
        await service.reserve(id, key, plan.version, observed, {
          missingInRepair: recovery && !current,
        });
      } else {
        await advance(
          service,
          id,
          key,
          plan.version,
          () => observed,
          () => deliverNpmArchive(dir, plan, name),
        );
        console.log(
          JSON.stringify({
            name,
            version: plan.version,
            status: current ? "existing" : "published",
          }),
        );
      }
    }
    if (selector === name) break;
  }
}
