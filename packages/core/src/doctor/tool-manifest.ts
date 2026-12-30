/**
 * Diagnostic tool whitelist. Only read-only evidence commands listed here can
 * be invoked by the diagnostic agent; the manifest is the single governance
 * point (credential domain + product-independent command path).
 */
import type { ToolManifestEntry } from "./types.ts";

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

export function findToolManifestEntry(tool: string): ToolManifestEntry | undefined {
  return MANIFEST_BY_TOOL.get(tool);
}

export function isDoctorTool(tool: string): boolean {
  return MANIFEST_BY_TOOL.has(tool);
}
