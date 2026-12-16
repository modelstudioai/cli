#!/usr/bin/env node
// Keep the local release checklist compatible without a second stable writer.
import { parseArgs } from "node:util";
import { runCheck } from "./check.mjs";
import { releaseBinaryArtifacts } from "./lib/binary-release.mjs";
import { ALL_PACKAGES } from "./lib/packages.mjs";
import { npmViewExists } from "./lib/npm.mjs";

const { values } = parseArgs({
  options: {
    "dry-run": { type: "boolean" },
    "skip-binary": { type: "boolean" },
  },
});
try {
  if (!values["dry-run"])
    throw Error("Use Publish → stable on main. Only --dry-run is supported locally.");
  const {
    coreJson: { version },
  } = await runCheck();
  const published = ALL_PACKAGES.map(({ name }) => {
    const exists = npmViewExists(name, version);
    console.log("[dry-run]", name + "@" + version, exists ? "already published" : "not published");
    return exists;
  });
  if (published.some(Boolean))
    throw Error("Stable version already used. Inspect the original delivery.");
  if (!values["skip-binary"]) await releaseBinaryArtifacts({ mode: "stable", dryRun: true });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
