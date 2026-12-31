/**
 * Diagnostic tool whitelist. Only read-only evidence commands listed here can
 * be invoked by the diagnostic agent; the manifest is the single governance
 * point (credential domain + product-independent command path).
 *
 * Two layers make up the effective surface (`deriveDoctorToolManifest`):
 *
 * 1. `DOCTOR_TOOL_MANIFEST` — the hand-curated baseline the deterministic
 *    planner menu relies on. Every entry is pinned by tests.
 * 2. Derived entries — read-only commands of the running product, classified
 *    by leaf verb (`classifyDoctorTool`) instead of a hand-maintained list, so
 *    a new read-only command is reachable by the agent without registry work.
 *    Commands with a runtime `risk` (the `--yes` gate) are never derived, and
 *    two explicit decision lists cover the edges: calls that spend model or
 *    retrieval budget (`DOCTOR_BILLABLE_TOOLS`) and remote reads that only
 *    write local files (`DOCTOR_LOCAL_WRITE_TOOLS`).
 */
import type { AnyCommand, AuthRequirement } from "../types/command.ts";
import type { ToolCredentialDomain, ToolManifestEntry } from "./types.ts";

export const DOCTOR_TOOL_MANIFEST: readonly ToolManifestEntry[] = [
  {
    tool: "monitor.overview",
    commandPath: ["monitor", "overview"],
    readOnly: true,
    credential: "console",
  },
  {
    tool: "monitor.errors",
    commandPath: ["monitor", "errors"],
    readOnly: true,
    credential: "console",
  },
  {
    tool: "monitor.metrics",
    commandPath: ["monitor", "metrics"],
    readOnly: true,
    credential: "console",
  },
  {
    tool: "monitor.models",
    commandPath: ["monitor", "models"],
    readOnly: true,
    credential: "console",
  },
  {
    tool: "monitor.delivery-status",
    commandPath: ["monitor", "delivery", "status"],
    readOnly: true,
    credential: "console",
  },
  {
    tool: "quota.list",
    commandPath: ["monitor", "quota", "list"],
    readOnly: true,
    credential: "apiKey",
  },
  {
    tool: "quota.check",
    commandPath: ["monitor", "quota", "check"],
    readOnly: true,
    credential: "console",
  },
  { tool: "usage.free", commandPath: ["usage", "free"], readOnly: true, credential: "console" },
  {
    tool: "usage.token-plan",
    commandPath: ["usage", "token-plan"],
    readOnly: true,
    credential: "console",
  },
  {
    tool: "usage.coding-plan",
    commandPath: ["usage", "coding-plan"],
    readOnly: true,
    credential: "console",
  },
  {
    tool: "log.status",
    commandPath: ["monitor", "log", "status"],
    readOnly: true,
    credential: "console",
  },
  {
    tool: "log.inference-list",
    commandPath: ["monitor", "log", "inference", "list"],
    readOnly: true,
    credential: "console",
  },
  {
    tool: "log.inference-get",
    commandPath: ["monitor", "log", "inference", "get"],
    readOnly: true,
    credential: "console",
  },
  { tool: "model.list", commandPath: ["model", "list"], readOnly: true, credential: "none" },
  { tool: "model.search", commandPath: ["model", "search"], readOnly: true, credential: "none" },
  { tool: "deploy.list", commandPath: ["deploy", "list"], readOnly: true, credential: "apiKey" },
  { tool: "deploy.get", commandPath: ["deploy", "get"], readOnly: true, credential: "apiKey" },
  {
    tool: "deploy.instances",
    commandPath: ["deploy", "instances"],
    readOnly: true,
    credential: "console",
  },
  {
    tool: "deploy.capacity-get",
    commandPath: ["deploy", "capacity", "get"],
    readOnly: true,
    credential: "apiKey",
  },
  {
    tool: "deploy.capacity-list",
    commandPath: ["deploy", "capacity", "list"],
    readOnly: true,
    credential: "apiKey",
  },
  { tool: "auth.status", commandPath: ["auth", "status"], readOnly: true, credential: "none" },
  { tool: "config.show", commandPath: ["config", "show"], readOnly: true, credential: "none" },
  { tool: "skill.list", commandPath: ["skill", "list"], readOnly: true, credential: "apiKey" },
  { tool: "search.web", commandPath: ["search", "web"], readOnly: true, credential: "apiKey" },
];

const MANIFEST_BY_TOOL = new Map(DOCTOR_TOOL_MANIFEST.map((entry) => [entry.tool, entry]));
const BASELINE_PATHS = new Set(DOCTOR_TOOL_MANIFEST.map((entry) => entry.commandPath.join(" ")));

export function findToolManifestEntry(tool: string): ToolManifestEntry | undefined {
  return MANIFEST_BY_TOOL.get(tool);
}

export function isDoctorTool(tool: string): boolean {
  return MANIFEST_BY_TOOL.has(tool);
}

/** Index any manifest (baseline or derived) by tool id. */
export function indexToolManifest(
  entries: readonly ToolManifestEntry[],
): ReadonlyMap<string, ToolManifestEntry> {
  return new Map(entries.map((entry) => [entry.tool, entry]));
}

export type DoctorToolClass = "read" | "billable" | "local-write" | "excluded";

/**
 * Leaf verbs that only read state. A command whose last path segment is one of
 * these is derived into the agent surface unless it declares a runtime risk,
 * is deprecated, or its last segment is listed in `NEVER_DERIVED_LEAFS`.
 */
export const DOCTOR_READ_LEAF_VERBS: ReadonlySet<string> = new Set([
  "list",
  "get",
  "show",
  "search",
  "status",
  "check",
  "count",
  "metrics",
  "summary",
  "history",
  "stats",
  "logs",
  "log",
  "trace",
  "dimensions",
  "trend",
  "details",
  "breakdown",
  "versions",
  "version",
  "info",
  "groups",
  "notes",
  "product",
  "category",
  "records",
  "total",
  "events",
  "preview",
  "validate",
  "quota",
  "seats",
  "build-status",
  "official-images",
  "templates",
  "specs",
  "params",
  "price",
  "capability",
  "options",
  "datasets",
  "checkpoints",
  "compare",
  "models",
  "errors",
  "overview",
  "skill-list",
  "schema",
  "tools",
  "instances",
  "result",
  "code",
]);

/** Leaves that look read-only but are excluded from derivation regardless. */
const NEVER_DERIVED_LEAFS: ReadonlySet<string> = new Set(["test", "watch", "wait"]);

/**
 * Multi-word leaves whose last word is not a read verb but that only read
 * state (for example `mtu usage records`, `capacity list` is already covered).
 */
export const DOCTOR_READ_EXACT_LEAVES: ReadonlySet<string> = new Set([
  "mtu usage total",
  "mtu usage summary",
  "mtu usage records",
  "mtu instances get",
  "mtu instances list",
  "free-tier",
  "coding-plan",
  "token-plan",
  "harness-quota",
  "list-seats",
  "official-images",
  "skill-list",
  "base-models",
  "free-quota-only",
]);

/**
 * Decision list A — read-only, but every call spends model or retrieval
 * budget. Only these are exposed to the agent; the rest (`text chat`,
 * `image generate`, `speech synthesize`, ...) stay out even though they are
 * "read-only" from the account's point of view.
 */
export const DOCTOR_BILLABLE_TOOLS: readonly string[] = [
  "usage analyze",
  "billing analyze",
  "knowledge search",
];

/**
 * Decision list B — remote reads whose only side effect is writing a local
 * file (export / download). Exposed because the agent runs in the user's own
 * working directory, exactly like the user running the command by hand.
 */
export const DOCTOR_LOCAL_WRITE_TOOLS: readonly string[] = [
  "doctor export",
  "finetune export",
  "flow-agent workflow export",
  "memory skill export",
  "eval case export",
  "managed-agent session export",
  "managed-agent file download",
  "managed-agent skill download",
  "batch download",
  "video download",
];

const BILLABLE_PATHS = new Set(DOCTOR_BILLABLE_TOOLS);
const LOCAL_WRITE_PATHS = new Set(DOCTOR_LOCAL_WRITE_TOOLS);

/** Product-level deprecated wrappers prefix the description; never derived. */
function isDeprecatedCommand(command: AnyCommand): boolean {
  const description = command.description;
  return typeof description === "string"
    ? description.startsWith("[Deprecated]")
    : description["en-US"].startsWith("[Deprecated]");
}

function leafOf(commandPath: readonly string[]): string {
  return commandPath.length > 1 ? commandPath.slice(1).join(" ") : commandPath[0];
}

/**
 * Classify a product command for the diagnostic agent. Pure over the path and
 * the command metadata; `excluded` is the fail-closed default.
 */
export function classifyDoctorTool(
  commandPath: readonly string[],
  command: Pick<AnyCommand, "risk" | "description">,
): DoctorToolClass {
  if (command.risk !== undefined) return "excluded";
  const path = commandPath.join(" ");
  if (BILLABLE_PATHS.has(path)) return "billable";
  if (LOCAL_WRITE_PATHS.has(path)) return "local-write";
  if (isDeprecatedCommand(command as AnyCommand)) return "excluded";
  const leaf = leafOf(commandPath);
  const last = leaf.slice(leaf.lastIndexOf(" ") + 1);
  if (NEVER_DERIVED_LEAFS.has(last)) return "excluded";
  if (DOCTOR_READ_EXACT_LEAVES.has(leaf) || DOCTOR_READ_LEAF_VERBS.has(last)) return "read";
  return "excluded";
}

function credentialDomain(auth: AuthRequirement | undefined): ToolCredentialDomain {
  switch (auth) {
    case "console":
      return "console";
    case "none":
    case undefined:
      return "none";
    default:
      return "apiKey";
  }
}

/**
 * Effective agent surface: the pinned baseline plus every derived read-only
 * command of the running product. Baseline paths keep their hand-written
 * entries (the planner menu refers to them by tool id).
 */
export function deriveDoctorToolManifest(
  commands: Readonly<Record<string, AnyCommand>>,
): ToolManifestEntry[] {
  const entries: ToolManifestEntry[] = [...DOCTOR_TOOL_MANIFEST];
  const seenTools = new Set(entries.map((entry) => entry.tool));
  for (const [path, command] of Object.entries(commands)) {
    if (BASELINE_PATHS.has(path)) continue;
    const commandPath = path.split(" ");
    if (classifyDoctorTool(commandPath, command) === "excluded") continue;
    const tool = commandPath.join(".");
    if (seenTools.has(tool)) continue;
    seenTools.add(tool);
    entries.push({
      tool,
      commandPath,
      readOnly: true,
      credential: credentialDomain(command.auth),
    });
  }
  return entries;
}
