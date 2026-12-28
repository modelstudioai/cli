#!/usr/bin/env node
import { readFileSync, writeFileSync } from "fs";
import { parseArgs } from "util";

import { checkManualWindow } from "./migration/repository-ledger.mjs";
import { claimRelease } from "./migration/ownership.mjs";
import { runCheck } from "./check.mjs";
import { npmViewExists, pnpmPublish, readRegistryTags } from "./lib/npm.mjs";
import {
  ALL_PACKAGES,
  packageJsonPath,
  readPackageJson,
  writePackageJson,
} from "./lib/packages.mjs";
import { assertChannel, loadAndValidatePackages } from "./lib/validate.mjs";
import { finalizeRollingPointers, releaseBinaryArtifacts } from "./lib/binary-release.mjs";

function log(msg = "") {
  process.stdout.write(`${msg}\n`);
}

function step(msg) {
  log(`\n==> ${msg}`);
}

const { values } = parseArgs({
  options: {
    channel: { type: "string" },
    "dry-run": { type: "boolean", default: false },
    "skip-binary": { type: "boolean", default: false },
  },
  allowPositionals: false,
});
const channel = values.channel;
const dryRun = values["dry-run"];
const skipBinary = values["skip-binary"];
const packages = ALL_PACKAGES;
assertChannel(channel);

if (!dryRun && !process.env.CI) {
  process.stderr.write("publish-channel is CI-only. Pass --dry-run to test locally.\n");
  process.exit(1);
}

// Snapshot every package.json so the temporary version bump is reverted in
// `finally`, even when the release fails midway.
const originals = packages.map((pkg) => {
  const path = packageJsonPath(pkg);
  return { pkg, path, content: readFileSync(path, "utf-8") };
});

function restoreOriginals() {
  for (const { path, content } of originals) writeFileSync(path, content);
}

try {
  step("compute channel version");
  const { cliJson } = loadAndValidatePackages({ packages });
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(cliJson.version)) {
    throw new Error("Expected a stable source version, got " + cliJson.version);
  }
  // A re-run keeps its number. Only local previews may use a placeholder.
  const runNumber = process.env.GITHUB_RUN_NUMBER ?? (dryRun ? "1" : "");
  if (!/^[1-9]\d*$/.test(runNumber)) throw new Error("Expected a positive GITHUB_RUN_NUMBER");
  const betaVersion = `${cliJson.version}-beta.${runNumber}`;
  log(`channel=${channel}  version=${betaVersion}`);

  step("temporarily bump package.json (not committed)");
  for (const pkg of packages) {
    const json = readPackageJson(pkg);
    json.version = betaVersion;
    writePackageJson(pkg, json);
  }

  await runCheck({ channel: true });

  step(`idempotency: check ${betaVersion} against registry`);
  const published = new Map();
  for (const pkg of packages) {
    const exists = npmViewExists(pkg.name, betaVersion);
    if (exists && !dryRun && (await readRegistryTags(pkg.name))[channel] !== betaVersion)
      throw new Error(pkg.name + "@" + betaVersion + " exists but does not own tag " + channel);
    published.set(pkg.key, exists);
    log(`${pkg.name}@${betaVersion}: ${exists ? "already published" : "to publish"}`);
  }
  if (!dryRun && process.env.RELEASE_ENFORCE_OWNERSHIP === "true") {
    checkManualWindow("manual-channel");
    claimRelease("origin", {
      version: betaVersion,
      source: process.env.GITHUB_SHA,
      owner: "manual",
      digest: null,
      runId: process.env.GITHUB_RUN_ID,
      requireExisting: [...published.values()].some(Boolean),
    });
  }

  // 1) binary GitHub Release before npm, and before finally restores package.json.
  // OSS sync-release.json can fail on a network blip; npm must not land first.
  if (skipBinary) {
    log("\n[skip-binary] skipping binary GitHub Release");
  } else {
    step(
      `publish binary GitHub Release (mode=channel, npm-tag=${channel}, CDN=sync-release, version=${betaVersion})`,
    );
    const result = await releaseBinaryArtifacts({ mode: "channel", channel, dryRun });
    if (result?.mirrorSkipped && !dryRun)
      log("OSS mirror skipped. No binary files were uploaded to OSS.");
  }

  // 2) npm (dependency order: core → runtime → commands → cli → kscli → dsh plugins)
  if (packages.every((pkg) => published.get(pkg.key))) {
    log("\nall packages already published; nothing to do for npm.");
  } else {
    for (const pkg of packages) {
      if (published.get(pkg.key)) continue;
      step(`publish ${pkg.name}@${betaVersion} (tag=${channel}, provenance)`);
      pnpmPublish(pkg, { tag: channel, provenance: true, dryRun });
    }
  }

  // 3) Rolling CDN pointer sync-release.json moves only after npm landed.
  if (!skipBinary) {
    step("finalize rolling CDN pointer sync-release.json (after npm)");
    const result = await finalizeRollingPointers({ mode: "channel", version: betaVersion, dryRun });
    if (result?.skipped && !dryRun) log("CDN pointer sync-release.json was not updated.");
  }

  const parts = ["npm"];
  if (!skipBinary) parts.push("binary/sync-release");
  log(`\nchannel release complete: ${channel}@${betaVersion} (${parts.join(" + ")})`);
} catch (error) {
  process.stderr.write(`\nrelease publish-channel failed: ${error.message}\n`);
  // Use exitCode (not process.exit) so `finally` can restore package.json bumps.
  process.exitCode = 1;
} finally {
  restoreOriginals();
}
