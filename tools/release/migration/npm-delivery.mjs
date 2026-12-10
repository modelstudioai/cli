// Internal destination adapter. Activation requires approval and exclusive ownership
// upstream. Version-specific staging tags keep immutable repair off rolling tags.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL_PACKAGES, tarballFileName } from "../lib/packages.mjs";
import { reconcileImmutable } from "./reconcile.mjs";

export async function deliverNpmArchive(bundle, plan, name) {
  assert.ok(ALL_PACKAGES.some((p) => p.name === name));
  assert.match(plan.version, /^(?:\d+\.\d+\.\d+|0\.0\.0-beta-[a-f0-9]{7}-\d{12})$/);
  const file = tarballFileName(name, plan.version);
  const bytes = readFileSync(join(bundle, "npm", file));
  const digest = createHash("sha256").update(bytes).digest("hex");
  assert.equal(plan.files["npm/" + file], digest);
  const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
  const registry = "https://registry.npmjs.org/";
  const observe = async () => {
    const res = await fetch(registry + encodeURIComponent(name) + "/" + plan.version);
    if (res.status === 404) return null;
    assert.ok(res.ok, "Registry observation failed: " + res.status);
    const data = await res.json();
    assert.equal(data.name, name);
    assert.equal(data.version, plan.version);
    assert.equal(typeof data.dist.integrity, "string");
    return data.dist.integrity;
  };
  return reconcileImmutable(integrity, observe, async () => {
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
  });
}
