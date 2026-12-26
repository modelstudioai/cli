#!/usr/bin/env node
import { fileURLToPath } from "url";

import { packAndScan } from "./lib/pack-scan.mjs";
import { run, runCapture } from "./lib/proc.mjs";
import { assertReadmeSync, loadAndValidatePackages } from "./lib/validate.mjs";
import { ALL_PACKAGES, KSCLI_PACKAGE, PCTX_PACKAGE, DSH_PACKAGES } from "./lib/packages.mjs";

function log(msg = "") {
  process.stdout.write(`${msg}\n`);
}

function step(msg) {
  log(`\n==> ${msg}`);
}

/**
 * Pure-validation pipeline. Reusable from publish-stable / publish-channel.
 * Returns { coreJson, cliJson } for callers that need the parsed package.jsons.
 *
 * @param {{ channel?: boolean, archiveDir?: string }} [options]
 * @param {boolean} [options.channel] — When true (publish-channel): regenerate
 *   `references/commands/` and assert it matches git, but do not sync `SKILL.md` from the
 *   temporary beta `package.json` version (repo skill stays aligned with stable).
 */
export async function runCheck(options = {}) {
  const channel = options.channel === true;
  const packages = ALL_PACKAGES;

  step("pnpm install --frozen-lockfile");
  run("pnpm", ["install", "--frozen-lockfile"]);

  step("metadata: README sync, version consistency, workspace:* dep");
  assertReadmeSync();
  const { coreJson, cliJson } = loadAndValidatePackages({ packages });
  log(`bailian-cli-core@${coreJson.version}`);
  log(`bailian-cli@${cliJson.version}`);

  step("build bailian-cli dependencies (core, commands, runtime)");
  run("pnpm", ["--filter", "bailian-cli^...", "run", "build"]);

  step(
    channel
      ? "generate skill reference (channel: skip SKILL.md version sync)"
      : "generate skill reference + sync SKILL.md version",
  );
  run("pnpm", ["--filter", "bailian-cli", "run", "generate:reference"]);
  if (!channel) {
    run("pnpm", ["--filter", "bailian-cli", "run", "sync:skill-version"]);
  }

  step(
    channel
      ? "verify committed references/commands/ matches generator"
      : "verify committed skill assets match generators",
  );
  // Include new untracked command groups as well as changed or removed files.
  const changes = runCapture("git", [
    "status",
    "--porcelain",
    "--untracked-files=all",
    "--",
    ...(channel ? [] : [":(glob)skills/bailian-*/SKILL.md"]),
    ":(glob)skills/bailian-*/references/commands/*.md",
  ]);
  if (changes) {
    throw new Error(
      `Skill assets differ from git. Run pnpm run sync:skill-assets and commit the results.\n${changes}`,
    );
  }

  step("build bailian-cli");
  run("pnpm", ["--filter", "bailian-cli", "run", "build"]);

  for (const pkg of [KSCLI_PACKAGE, PCTX_PACKAGE, ...DSH_PACKAGES]) {
    step(`build ${pkg.name}`);
    run("pnpm", ["--filter", pkg.name, "run", "build"]);
  }

  step("pack + scan (publint, gitleaks)");
  packAndScan({ log, packages, archiveDir: options.archiveDir });

  log("\nrelease check passed.");
  return { coreJson, cliJson };
}

const invokedDirectly = process.argv[1] === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  try {
    await runCheck();
  } catch (error) {
    process.stderr.write(`\nrelease check failed: ${error.message}\n`);
    process.exit(1);
  }
}
