// Internal adapter for one immutable, versioned asset on an existing release.
// Rolling tags have a separate update contract and cannot enter this path.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matrixAssetNames } from "../lib/binary-build.mjs";
import { validateSelection } from "./dispatch-policy.mjs";
import { reconcileImmutable } from "./reconcile.mjs";

const execute = promisify(execFile);
const gh = async (...args) => (await execute("gh", args, { encoding: "utf8" })).stdout;

export async function deliverGithubAssets(
  bundle,
  plan,
  selector,
  repo,
  report,
  deliver = deliverGithubAsset,
) {
  validateSelection("github", selector, plan.version);
  const pending =
    selector === "all" ? [...matrixAssetNames(plan.version), "SHA256SUMS"] : [selector];
  // A failed transfer must block OSS, but let in-flight writes finish their
  // readback and remove their temporary copies before reporting failure.
  const failures = [];
  async function worker() {
    while (pending.length && !failures.length) {
      const item = pending.shift();
      const started = Date.now();
      try {
        const status = await deliver(bundle, plan, item, repo);
        report({ item, status, elapsedMs: Date.now() - started });
      } catch (error) {
        failures.push(new Error("GitHub asset " + item + ": " + error.message, { cause: error }));
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, pending.length) }, worker));
  if (failures.length) throw failures[0];
}

export async function deliverGithubAsset(bundle, plan, file, repo) {
  assert.match(repo, /^[\w.-]+\/[\w.-]+$/);
  assert.match(plan.source, /^[a-f0-9]{40}$/);
  assert.equal(plan.tag, "v" + plan.version);
  assert.ok([...matrixAssetNames(plan.version), "SHA256SUMS"].includes(file));
  assert.ok(!file.includes("/"));
  const base = "repos/" + repo;
  const ref = JSON.parse(await gh("api", base + "/git/ref/tags/" + plan.tag)).object;
  const commit =
    ref.type === "tag" ? JSON.parse(await gh("api", base + "/git/tags/" + ref.sha)).object : ref;
  assert.equal(commit.type, "commit");
  assert.equal(commit.sha, plan.source);
  const bytes = readFileSync(join(bundle, "native", file));
  const digest = createHash("sha256").update(bytes).digest("hex");
  assert.equal(plan.files["native/" + file], digest);
  return reconcileImmutable(
    "sha256:" + digest,
    async () => {
      const release = JSON.parse(
        await gh(
          "release",
          "view",
          plan.tag,
          "--repo",
          repo,
          "--json",
          "assets,isPrerelease,tagName",
        ),
      );
      assert.equal(release.tagName, plan.tag);
      assert.equal(release.isPrerelease, plan.prerelease);
      const existing = release.assets.filter((a) => a.name === file);
      if (!existing.length) return null;
      assert.equal(existing.length, 1);
      assert.match(existing[0].digest, /^sha256:[a-f0-9]{64}$/);
      return existing[0].digest;
    },
    async () => {
      const temp = mkdtempSync(join(tmpdir(), "release-asset-"));
      try {
        const path = join(temp, file);
        writeFileSync(path, bytes, { flag: "wx" });
        await gh("release", "upload", plan.tag, path, "--repo", repo);
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    },
  );
}
