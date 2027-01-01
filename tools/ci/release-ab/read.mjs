// Benchmark data access only. There are no release credentials, receipts or writes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  createReadStream,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { inspectNative } from "../../release/migration/prepared.mjs";
import { ALL_PACKAGES, tarballFileName } from "../../release/lib/packages.mjs";

const { GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA, RUNNER_TEMP, PHASE } = process.env;
const api = "repos/" + GITHUB_REPOSITORY + "/actions/";
const listing = JSON.parse(
  execFileSync("gh", ["api", api + "runs/" + GITHUB_RUN_ID + "/artifacts?per_page=100"]),
);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const needsFiles = ["github", "oss-once", "npm-write", "cdn"].includes(PHASE);

async function sample(arm, round) {
  const full = arm === "A" || needsFiles;
  const name = full ? "ab-bundle" : "ab-manifest";
  const artifact = listing.artifacts.find((entry) => entry.name === name);
  assert.ok(artifact && !artifact.expired && Number.isSafeInteger(artifact.id));
  const temp = mkdtempSync(join(RUNNER_TEMP, "ab-"));
  const zip = join(temp, "artifact.zip");
  const dir = join(temp, "files");
  try {
    const start = performance.now();
    const output = openSync(zip, "wx", 0o600);
    try {
      execFileSync("gh", ["api", api + "artifacts/" + artifact.id + "/zip"], {
        stdio: ["ignore", output, "pipe"],
      });
    } finally {
      closeSync(output);
    }
    const downloaded = performance.now();
    const digest = createHash("sha256");
    for await (const chunk of createReadStream(zip)) digest.update(chunk);
    assert.equal("sha256:" + digest.digest("hex"), artifact.digest);
    const checked = performance.now();
    execFileSync("unzip", ["-q", zip, "-d", dir]);
    const unpacked = performance.now();
    const bytes = readFileSync(join(dir, "manifest.json"));
    const plan = JSON.parse(bytes);
    assert.equal(plan.source, GITHUB_SHA);
    assert.equal(plan.mode, "stable");
    assert.equal(plan.tag, "v" + plan.version);
    assert.ok(plan.expires > Date.now());
    if (full) {
      const native = inspectNative(join(dir, "native"), plan.version, plan.mode);
      const expected = [
        "CHANGELOG.md",
        "CHANGELOG.zh.md",
        ...native.map((file) => "native/" + file),
        ...ALL_PACKAGES.map((pkg) => "npm/" + tarballFileName(pkg.name, plan.version)),
      ];
      assert.deepEqual(Object.keys(plan.files).sort(), expected.sort());
      for (const file of expected)
        assert.equal(hash(readFileSync(join(dir, file))), plan.files[file]);
    }
    const end = performance.now();
    const elapsed = (finish, begin) => Math.round(finish - begin);
    console.log(
      "READ_AB",
      JSON.stringify({
        phase: PHASE,
        arm,
        round,
        full,
        bytes: statSync(zip).size,
        download: elapsed(downloaded, start),
        hash: elapsed(checked, downloaded),
        unzip: elapsed(unpacked, checked),
        verify: elapsed(end, unpacked),
        total: elapsed(end, start),
      }),
    );
    return bytes;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

for (const round of [1, 2, 3]) {
  const order = round === 2 ? ["B", "A"] : ["A", "B"];
  const first = await sample(order[0], round);
  const second = await sample(order[1], round);
  const verify = (candidate) => assert.equal(hash(candidate), hash(first), "Manifest mismatch");
  verify(second);
  const damaged = Buffer.from(second);
  damaged[0] ^= 1;
  assert.throws(() => verify(damaged), /Manifest mismatch/);
}
