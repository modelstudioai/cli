// Internal destination adapter. Activation requires approval and exclusive ownership
// upstream. Version-specific staging tags keep immutable repair off rolling tags.
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL_PACKAGES, tarballFileName } from "../lib/packages.mjs";
import { reconcileImmutable } from "./reconcile.mjs";

// Registry reads may briefly lag a successful write. Retry only reads of
// the known predecessor, never a mutation or a conflicting observation.
export async function readBack(observe, predecessor, wait = sleep) {
  let value = await observe();
  // Acknowledged package versions can take over five minutes to appear.
  // Poll at most twice a minute after the initial 30s, for 15 min total sleep.
  for (const delay of [1000, 2000, 4000, 8000, 15000, ...Array(29).fill(30000)]) {
    if (value !== predecessor) break;
    await wait(delay);
    value = await observe();
  }
  return value;
}
export async function deliverNpmArchive(bundle, plan, name) {
  assert.ok(ALL_PACKAGES.some((p) => p.name === name));
  assert.match(plan.version, /^(?:\d+\.\d+\.\d+|0\.0\.0-beta-[a-f0-9]{7}-\d{12})$/);
  const file = tarballFileName(name, plan.version);
  const bytes = readFileSync(join(bundle, "npm", file));
  const digest = createHash("sha256").update(bytes).digest("hex");
  assert.equal(plan.files["npm/" + file], digest);
  const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
  const registry = "https://registry.npmjs.org/";
  const read = async () => {
    const res = await fetch(registry + encodeURIComponent(name) + "/" + plan.version, {
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 404) return null;
    assert.ok(res.ok, "Registry observation failed: " + res.status);
    const data = await res.json();
    assert.equal(data.name, name);
    assert.equal(data.version, plan.version);
    assert.equal(typeof data.dist.integrity, "string");
    return data.dist.integrity;
  };
  let attempted = false;
  return reconcileImmutable(
    integrity,
    () => (attempted ? readBack(read, null) : read()),
    async () => {
      attempted = true;
      const dir = mkdtempSync(join(tmpdir(), "release-npm-"));
      try {
        const path = join(dir, file);
        writeFileSync(path, bytes, { flag: "wx" });
        execFileSync(
          "npm",
          [
            "publish",
            path,
            "--ignore-scripts",
            "--provenance",
            "--registry",
            registry,
            "--tag",
            "prepared-" + plan.version,
          ],
          { cwd: dir, stdio: "inherit" },
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
}
