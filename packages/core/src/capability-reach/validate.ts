import type { LocalizedText } from "../types/command.ts";
import { REACH_PUSH_LIMIT } from "./types.ts";
import type { CapabilityCatalog } from "./types.ts";
import { entryPrefixes } from "./select.ts";

export type CatalogIssueCode =
  | "empty-catalog"
  | "invalid-id"
  | "duplicate-id"
  | "empty-field"
  | "incomplete-localized-text"
  | "unknown-command-path"
  | "ambiguous-command-path"
  | "entry-not-executable"
  | "credential-in-entry"
  | "risk-preview-missing"
  | "first-run-count"
  | "first-run-rank-duplicate"
  | "first-run-rank-gap";

export interface CatalogIssue {
  readonly code: CatalogIssueCode;
  readonly capabilityId?: string;
  readonly message: string;
}

/** What a capability entry is allowed to assume about the command it points at. */
export interface CapabilityCommandSurface {
  readonly path: string;
  /** Kebab-case flag names without the leading `--`, taken from the command's own flags. */
  readonly requiredFlags: readonly string[];
  readonly riskLevel?: "high";
}

/** Accounting keys must stay stable across versions, so they are limited to a lowercase safe charset with no file-name ambiguity. */
const CAPABILITY_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/;

/**
 * Flags that carry a secret. A reach entry must never suggest them: the contract forbids
 * credentials in laid-out content, and a copied line leaves the key in shell history.
 * Bare `--key` is excluded on purpose — `bl config set --key` is a config name, not a secret.
 */
const CREDENTIAL_FLAGS = new Set([
  "api-key",
  "access-key-id",
  "access-key-secret",
  "security-token",
  "bearer-token",
  "password",
  "secret",
]);

function isCompleteLocalizedText(value: LocalizedText | undefined): boolean {
  if (typeof value === "string") return false;
  if (!value || typeof value !== "object") return false;
  return value["en-US"].trim().length > 0 && value["zh-CN"].trim().length > 0;
}

function flagNamesIn(template: string): string[] {
  return template
    .split(/\s+/)
    .filter((token) => token.startsWith("--"))
    .map((token) => token.slice(2).replace(/=.*$/, ""));
}

/**
 * Check one entry's executable entry against the command surface.
 *
 * A suggested line must actually run. `--help` is an accepted escape hatch for commands
 * whose required flags include a credential, because no copy-pasteable line for them is
 * safe. High-risk commands must show the preview form, never the side-effecting one.
 */
function validateEntryExecutability(
  entry: CapabilityCatalog["entries"][number],
  surface: CapabilityCommandSurface | undefined,
  issues: CatalogIssue[],
): void {
  if (!surface) return;
  const template = entry.argTemplate.trim();
  if (template.endsWith("--help")) return;

  const present = new Set(flagNamesIn(template));
  const credentialFlags = surface.requiredFlags.filter((flag) => CREDENTIAL_FLAGS.has(flag));
  if (credentialFlags.length > 0) {
    issues.push({
      code: "credential-in-entry",
      capabilityId: entry.id,
      message: `${surface.path} needs a credential flag (${credentialFlags.join(", ")}); point the entry at \`--help\` instead of a copyable line`,
    });
    return;
  }

  const missing = surface.requiredFlags.filter((flag) => !present.has(flag));
  if (missing.length > 0) {
    issues.push({
      code: "entry-not-executable",
      capabilityId: entry.id,
      message: `${surface.path} requires --${missing.join(", --")}; the entry cannot be run as written`,
    });
  }
  const leaked = [...present].filter((flag) => CREDENTIAL_FLAGS.has(flag));
  if (leaked.length > 0) {
    issues.push({
      code: "credential-in-entry",
      capabilityId: entry.id,
      message: `The entry must not suggest a credential flag: --${leaked.join(", --")}`,
    });
  }
  if (surface.riskLevel === "high" && !present.has("dry-run")) {
    issues.push({
      code: "risk-preview-missing",
      capabilityId: entry.id,
      message: `${surface.path} is high-risk; the entry must show the --dry-run preview form`,
    });
  }
}

/**
 * Static self-check of the capability list. This is the product sign-off surface:
 * entries must be bilingual, every declared command prefix must really exist, the
 * suggested entry must actually run, and T1 must be exactly 5 items with contiguous,
 * non-duplicated ranks. A failure fails CI — there is no "just suggest one fewer" fallback.
 */
export function validateCapabilityCatalog(
  catalog: CapabilityCatalog,
  commandSurface: readonly CapabilityCommandSurface[],
): CatalogIssue[] {
  const issues: CatalogIssue[] = [];
  const surfaces = new Map(commandSurface.map((item) => [item.path, item]));
  const knownPaths = [...surfaces.keys()];

  if (catalog.entries.length === 0) {
    issues.push({ code: "empty-catalog", message: "The capability list is empty" });
    return issues;
  }

  const seenIds = new Set<string>();
  const prefixOwners = new Map<string, string>();
  const rankOwners = new Map<number, string>();

  for (const entry of catalog.entries) {
    if (!CAPABILITY_ID_PATTERN.test(entry.id)) {
      issues.push({
        code: "invalid-id",
        capabilityId: entry.id,
        message: `Entry id does not match ${CAPABILITY_ID_PATTERN}: ${entry.id}`,
      });
    }
    if (seenIds.has(entry.id)) {
      issues.push({
        code: "duplicate-id",
        capabilityId: entry.id,
        message: `Duplicate entry id: ${entry.id}`,
      });
    }
    seenIds.add(entry.id);

    if (!isCompleteLocalizedText(entry.name)) {
      issues.push({
        code: "incomplete-localized-text",
        capabilityId: entry.id,
        message: "The capability name must provide both en-US and zh-CN",
      });
    }
    if (!isCompleteLocalizedText(entry.summary)) {
      issues.push({
        code: "incomplete-localized-text",
        capabilityId: entry.id,
        message: "The one-sentence purpose must provide both en-US and zh-CN",
      });
    }
    if (entry.changeNote !== undefined && !isCompleteLocalizedText(entry.changeNote)) {
      issues.push({
        code: "incomplete-localized-text",
        capabilityId: entry.id,
        message: "The change note must provide both en-US and zh-CN",
      });
    }

    // Every declared prefix must be a real command path or a real group of them, and must
    // belong to exactly one entry — otherwise "one entry = one capability type" silently breaks.
    for (const prefix of entryPrefixes(entry)) {
      const exact = surfaces.get(prefix);
      const coversGroup = knownPaths.some((path) => path.startsWith(`${prefix} `));
      if (!exact && !coversGroup) {
        issues.push({
          code: "unknown-command-path",
          capabilityId: entry.id,
          message: `Unknown command path or group: ${prefix}`,
        });
        continue;
      }
      const owner = prefixOwners.get(prefix);
      if (owner && owner !== entry.id) {
        issues.push({
          code: "ambiguous-command-path",
          capabilityId: entry.id,
          message: `Command prefix "${prefix}" is owned by both ${owner} and ${entry.id}`,
        });
      } else {
        prefixOwners.set(prefix, entry.id);
      }
      // Executability is checked against the representative command only: extra prefixes exist so a whole
      // group counts as one capability type, while the displayed entry always comes from commandPath + argTemplate.
      if (prefix === entry.commandPath.trim() && exact) {
        validateEntryExecutability(entry, exact, issues);
      }
    }

    if (entry.argTemplate.includes("undefined") || entry.argTemplate.includes("<>")) {
      issues.push({
        code: "empty-field",
        capabilityId: entry.id,
        message:
          "The argument template contains a leftover placeholder; use <meaningful-name> or leave it empty",
      });
    }

    if (entry.t1Rank !== undefined) {
      const owner = rankOwners.get(entry.t1Rank);
      if (owner) {
        issues.push({
          code: "first-run-rank-duplicate",
          capabilityId: entry.id,
          message: `First-run slot ${entry.t1Rank} duplicates the one owned by ${owner}`,
        });
      } else {
        rankOwners.set(entry.t1Rank, entry.id);
      }
    }
  }

  if (rankOwners.size !== REACH_PUSH_LIMIT) {
    issues.push({
      code: "first-run-count",
      message: `The first-run overview must be exactly ${REACH_PUSH_LIMIT} entries, got ${rankOwners.size}`,
    });
  }
  for (let position = 1; position <= REACH_PUSH_LIMIT; position += 1) {
    if (!rankOwners.has(position)) {
      issues.push({ code: "first-run-rank-gap", message: `First-run slot ${position} is missing` });
    }
  }

  return issues;
}
