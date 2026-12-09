#!/usr/bin/env node
import { readFileSync, writeFileSync } from "fs";
import { parseArgs } from "util";
import { execFileSync } from "node:child_process";

import { runCheck } from "./check.mjs";
import { headSha7, utcDateStamp } from "./lib/git.mjs";
import { npmViewExists, pnpmPublish } from "./lib/npm.mjs";
import {
  ALL_PACKAGES,
  packageJsonPath,
  readPackageJson,
  writePackageJson,
} from "./lib/packages.mjs";
import { assertChannel } from "./lib/validate.mjs";
import { releaseBinaryArtifacts } from "./lib/binary-release.mjs";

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
  const expectedSha = process.env.RELEASE_EXPECTED_SHA;
  const plannedVersion = process.env.RELEASE_CHANNEL_VERSION;
  if (expectedSha || plannedVersion) {
    const actualSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const planned = /^0\.0\.0-beta-([0-9a-f]{7})-\d{12}-[1-9]\d*$/.exec(plannedVersion ?? "");
    if (actualSha !== expectedSha || planned?.[1] !== actualSha.slice(0, 7))
      throw new Error("Channel version and source must match the approved request");
  }
  const betaVersion = plannedVersion || "0.0.0-beta-" + headSha7() + "-" + utcDateStamp();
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
    published.set(pkg.key, exists);
    log(`${pkg.name}@${betaVersion}: ${exists ? "already published" : "to publish"}`);
  }
  if (plannedVersion && !dryRun && packages.every((pkg) => published.get(pkg.key))) {
    log("All packages for the requested channel release already exist. Nothing to publish.");
  } else {
    // 1) binary GitHub Release before npm, and before finally restores package.json.
    // OSS sync-release.json can fail on a network blip; npm must not land first.
    if (skipBinary) {
      log("\n[skip-binary] skipping binary GitHub Release");
    } else {
      step(
        `publish binary GitHub Release (mode=channel, npm-tag=${channel}, CDN=sync-release, version=${betaVersion})`,
      );
      await releaseBinaryArtifacts({ mode: "channel", channel, dryRun });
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
