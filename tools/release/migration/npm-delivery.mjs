// Internal destination adapter. Activation requires approval and exclusive ownership
// upstream. Version-specific staging tags keep immutable repair off rolling tags.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL_PACKAGES, tarballFileName } from "../lib/packages.mjs";

const registry = "https://registry.npmjs.org/";

export function npmArchive(bundle, plan, name) {
  assert.ok(ALL_PACKAGES.some((p) => p.name === name));
  assert.match(plan.version, /^(?:\d+\.\d+\.\d+|0\.0\.0-beta-[a-f0-9]{7}-\d{12})$/);
  const file = tarballFileName(name, plan.version);
  const bytes = readFileSync(join(bundle, "npm", file));
  const digest = createHash("sha256").update(bytes).digest("hex");
  assert.equal(plan.files["npm/" + file], digest);
  async function matches() {
    const res = await fetch(registry + encodeURIComponent(name) + "/" + plan.version, {
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 404) return false;
    assert.ok(res.ok, "Registry observation failed: " + res.status);
    const data = await res.json();
    assert.equal(data.name, name);
    assert.equal(data.version, plan.version);
    assert.equal(typeof data.dist.integrity, "string");
    const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
    assert.equal(data.dist.integrity, integrity, "Existing immutable object conflicts: " + name);
    return true;
  }
  return { file, bytes, matches };
}

export async function deliverNpmArchive(bundle, plan, name, { recovery = false } = {}) {
  const { file, bytes, matches } = npmArchive(bundle, plan, name);
  if (recovery && (await matches())) return "existing";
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
    return "published";
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
