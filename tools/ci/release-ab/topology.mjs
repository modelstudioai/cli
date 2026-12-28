// Draft #464 only. Exercise real bundle checks, but never call a release writer.
// The checkpoint below is disposable test data, not a durable ledger or approval.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  createReadStream,
  openSync,
  readFileSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { verifyApprovedBundle } from "../../release/migration/approved-bundle.mjs";
import { rollingManifestFileName } from "../../release/lib/binary-options.mjs";
import { ALL_PACKAGES, tarballFileName } from "../../release/lib/packages.mjs";

const { GITHUB_JOB, GITHUB_REPOSITORY, GITHUB_SHA, RUNNER_TEMP, GITHUB_OUTPUT, PRIOR } =
  process.env;
assert.equal(process.env.GITHUB_EVENT_NAME, "pull_request");
assert.equal(process.env.GITHUB_HEAD_REF, "perf/release-ab-20261228");
assert.match(GITHUB_JOB, /^(one|six|fifteen)_[123]_\d+$/);
const [arm, sample, index] = GITHUB_JOB.split("_");
const groups = [
  ["claim", "github", "github-pointer"],
  ["oss-reserve", "oss-once", "oss-confirm"],
  ["github-public"],
  ["npm-plan", "npm-write", "npm-confirm"],
  ["cdn", "complete"],
];
const phases = groups.flat();
const batches = {
  one: [phases],
  six: [[], ...groups],
  fifteen: [null, [], null, ...phases.map((phase) => [phase])],
};
const batch = batches[arm][Number(index) - 1];
assert.ok(batch);
const dir = join(RUNNER_TEMP, "bundle");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const manifest = () => hash(readFileSync(join(dir, "manifest.json")));
const time = performance.now();
let bytes = 0;
const checkpoint = PRIOR
  ? JSON.parse(PRIOR)
  : {
      id: process.env.BUNDLE_ID,
      digest: process.env.BUNDLE_DIGEST,
      manifest: manifest(),
      origin: arm + "_" + sample,
      next: 0,
    };
assert.equal(checkpoint.origin, arm + "_" + sample);
assert.match(checkpoint.id, /^\d+$/);
assert.match(checkpoint.digest, /^[a-f0-9]{64}$/);
if (PRIOR) {
  const archive = join(RUNNER_TEMP, "probe.zip");
  const output = openSync(archive, "wx", 0o600);
  try {
    execFileSync(
      "gh",
      ["api", "repos/" + GITHUB_REPOSITORY + "/actions/artifacts/" + checkpoint.id + "/zip"],
      {
        stdio: ["ignore", output, "pipe"],
      },
    );
  } finally {
    closeSync(output);
  }
  bytes = statSync(archive).size;
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(archive)) digest.update(chunk);
  assert.equal(digest.digest("hex"), checkpoint.digest);
  execFileSync("unzip", ["-q", archive, "-d", dir]);
}
const unpacked = performance.now();
// The build-only jobs carry the manifest hash to their first consumer.
if (batch.length) {
  const fixture = {
    decision: "approve",
    reviewer: "offline-fixture",
    source: GITHUB_SHA,
    digest: "sha256:" + checkpoint.manifest,
  };
  const plan = verifyApprovedBundle(dir, fixture, GITHUB_SHA, ["offline-fixture"]);
  assert.equal(plan.mode, "stable");
  assert.equal(plan.distTag, "latest");
  for (const phase of batch) {
    assert.equal(phase, phases[checkpoint.next]);
    if (phase === "github" || phase === "oss-once") {
      for (const [file, expected] of Object.entries(plan.files)) {
        if (file.startsWith("native/")) assert.equal(hash(readFileSync(join(dir, file))), expected);
      }
    }
    if (phase === "npm-write") {
      for (const pkg of ALL_PACKAGES) {
        const file = join(dir, "npm", tarballFileName(pkg.name, plan.version));
        const packed = JSON.parse(execFileSync("tar", ["-xOf", file, "package/package.json"]));
        assert.equal(packed.name, pkg.name);
        assert.equal(packed.version, plan.version);
      }
    }
    if (phase === "cdn") {
      const pointer = join(dir, "native", rollingManifestFileName(plan.mode));
      assert.equal(JSON.parse(readFileSync(pointer)).version, plan.version);
    }
    checkpoint.next++;
  }
}
if (Number(index) === batches[arm].length) assert.equal(checkpoint.next, phases.length);
appendFileSync(GITHUB_OUTPUT, "receipt=" + JSON.stringify(checkpoint) + "\n");
console.log(
  "TOPOLOGY",
  JSON.stringify({
    job: GITHUB_JOB,
    batch,
    bytes,
    readMs: Math.round(unpacked - time),
    verifyAndSimulateMs: Math.round(performance.now() - unpacked),
    next: checkpoint.next,
  }),
);
