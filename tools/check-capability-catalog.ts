/**
 * Static self-check of the capability list — the product sign-off surface.
 *
 * The list is the single source of truth for capability reach: it ships with the release
 * and is readable offline, so it must match the real command surface of the installed
 * version — stable unique ids, existing command paths, exactly 5 first-install items and
 * complete bilingual copy. Any violation fails outright; there is no "just suggest one
 * fewer" fallback.
 *
 * Usage: pnpm run check:capability-catalog
 * It also runs on every vp test via packages/cli/tests/capability-catalog.test.ts.
 */
import { validateCapabilityCatalog } from "../packages/core/src/capability-reach/index.ts";
import { capabilityCatalog } from "../packages/cli/src/capabilities/catalog.ts";
import { buildCommandSurface } from "../packages/cli/src/capabilities/command-surface.ts";
import { commands } from "../packages/cli/src/commands.ts";

const issues = validateCapabilityCatalog(capabilityCatalog, buildCommandSurface(commands));

if (issues.length > 0) {
  process.stderr.write(
    `Capability catalog self-check failed (${capabilityCatalog.version}, ${capabilityCatalog.entries.length} entries):\n`,
  );
  for (const issue of issues) {
    process.stderr.write(`  - [${issue.code}] ${issue.capabilityId ?? "-"}: ${issue.message}\n`);
  }
  process.exit(1);
}

process.stdout.write(
  `Capability catalog self-check passed: ${capabilityCatalog.version}, ${capabilityCatalog.entries.length} entries.\n`,
);
