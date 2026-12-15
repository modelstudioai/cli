import { readBack } from "./npm-delivery.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ALL_PACKAGES, tarballFileName } from "../lib/packages.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Every native non-CAS command needs a single-use grant. An ambiguous command
// can be confirmed by observation, but cannot be issued again under that grant.
export async function advance(service, identity, key, expected, observe, apply) {
  const before = await observe();
  const grant = await service.reserve(identity, key, expected, before);
  assert.equal(grant.key, key);
  assert.equal(grant.expected, expected);
  if (before !== expected) {
    assert.equal(grant.issue, true, "Pending promotion requires authoritative reconciliation");
    assert.deepEqual(grant.predecessor, before);
    let cause;
    try {
      await apply(grant);
    } catch (error) {
      cause = error;
    }
    if ((await readBack(observe, before)) !== expected)
      throw cause ?? Error("Promotion not confirmed: " + key);
  }
  await service.confirm(identity, key, expected, grant.id);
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
    const stamp = (s) => {
      const m = /^0\.0\.0-beta-[a-f0-9]{7}-(\d{12})$/.exec(s);
      assert.ok(m);
      return m[1];
    };
    assert.ok(stamp(current) < stamp(desired), "Channel pointer is newer or ambiguous");
  }
}

export async function promoteNpm(service, id, plan, dir, planOnly = false) {
  const registry = "https://registry.npmjs.org/";
  for (const { name } of ALL_PACKAGES) {
    const file = tarballFileName(name, plan.version);
    const bytes = readFileSync(join(dir, "npm", file));
    assert.equal(sha(bytes), plan.files["npm/" + file]);
    const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
    const metadata = async () => {
      const result = await fetch(registry + encodeURIComponent(name), {
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      });
      assert.ok(result.ok);
      const data = await result.json();
      return data.versions[plan.version] ? data : null;
    };
    const observe = async () => {
      const data = await readBack(metadata, null);
      assert.ok(data, "Package version missing from registry metadata");
      assert.equal(data.versions[plan.version]?.dist.integrity, integrity);
      const value = data["dist-tags"][plan.distTag] ?? null;
      compareVersion(plan.mode, value, plan.version);
      return value;
    };
    if (planOnly) {
      await service.reserve(id, "npm/" + name + "/" + plan.distTag, plan.version, await observe());
      continue;
    }
    await advance(service, id, "npm/" + name + "/" + plan.distTag, plan.version, observe, () => {
      execFileSync(
        "npm",
        ["dist-tag", "add", name + "@" + plan.version, plan.distTag, "--registry", registry],
        { stdio: "inherit" },
      );
    });
  }
}

// promoteGithub (GitHub rolling prerelease `channel-sync-release`) is retired:
// immutable releases forbid mutating a published release. The OSS
// sync-release.json is the sole rolling channel pointer (see legacy-oss.mjs
// and binary-release.mjs finalizeRollingPointers). The ledger's github-pointer
// phase now only records completion.
