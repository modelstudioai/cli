import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  existsSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL_PACKAGES, readPackageJson, tarballFileName } from "../lib/packages.mjs";
import { packAndScan } from "../lib/pack-scan.mjs";

test("retains exactly the scanned archives and exposes no partial handoff on rejection", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pack-handoff-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const path = process.env.PATH;
  process.env.PATH = bin + ":" + path;
  t.after(() => {
    process.env.PATH = path;
    delete process.env.PACK_FIXTURE;
  });
  process.env.PACK_FIXTURE = dir;
  function script(name, body) {
    writeFileSync(join(bin, name), "#!/bin/sh\nset -eu\n" + body + "\n", { mode: 0o755 });
  }
  const fixture = join(dir, "package");
  mkdirSync(fixture);
  writeFileSync(join(fixture, "proof"), "bytes inspected by both scanners");
  const version = readPackageJson(ALL_PACKAGES[0]).version;
  script("pnpm", 'tar -czf "$5/$2-' + version + '.tgz" -C "$PACK_FIXTURE" package');
  script("npx", 'test -f "$3/proof"');
  script("gitleaks", 'test -f "$3/proof"');
  const dest = join(dir, "npm");
  packAndScan({ log: () => {}, packages: ALL_PACKAGES, archiveDir: dest });
  const files = ALL_PACKAGES.map((p) => tarballFileName(p.name, version)).sort();
  assert.deepEqual(readdirSync(dest).sort(), files);
  const first = readFileSync(join(dest, files[0]));
  assert.throws(() => packAndScan({ log: () => {}, packages: ALL_PACKAGES, archiveDir: dest }));
  assert.deepEqual(readFileSync(join(dest, files[0])), first);
  script("gitleaks", 'case "$3" in *extract-cli) exit 1;; esac');
  const failed = join(dir, "failed");
  assert.throws(() => packAndScan({ log: () => {}, packages: ALL_PACKAGES, archiveDir: failed }));
  assert.equal(existsSync(failed), false);
});
