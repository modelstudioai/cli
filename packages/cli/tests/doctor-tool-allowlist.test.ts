/**
 * Product contract for the diagnostic agent's tool surface, derived from the
 * real `bl` command map: every derived tool is read-only, decision lists A/B
 * are honored exactly, no write/credential/arbitrary-call path leaks, and the
 * spend/usage commands that motivated the derivation are present.
 * Pure module calls over the map (≈550 entries, milliseconds).
 */
import { describe, expect, test } from "vite-plus/test";
import {
  DOCTOR_BILLABLE_TOOLS,
  DOCTOR_LOCAL_WRITE_TOOLS,
  DOCTOR_TOOL_MANIFEST,
  classifyDoctorTool,
  deriveDoctorToolManifest,
  isDoctorTool,
} from "bailian-cli-core";
import { commandAliases, commands } from "../src/commands.ts";

const product = { ...commands, ...commandAliases };
const derived = deriveDoctorToolManifest(product);
const derivedPaths = new Set(
  derived.filter((entry) => !isDoctorTool(entry.tool)).map((entry) => entry.commandPath.join(" ")),
);

/** Leaf verbs that always mutate state, credentials, or spend per call. */
const WRITE_LEAFS =
  /^(create|delete|remove|update|set|add|import|upload|publish|apply|enable|disable|activate|deactivate|revoke|grant|rename|restore|login|logout|install|uninstall|link|sync|send|submit|run|call|chat|generate|synthesize|recognize|translate|edit|purchase|renew|unsubscribe|scale|cancel|archive|redact|test|watch|wait|stream|connect|debug|clone|design|playground|workbench|build|init|use|request|reply|close|evaluate|reopen|save|copy|export|download|url|ref|style|retalk|authorize|clean|prepare|copy|split|convert|tag|optimize|search-web)$/;

describe("bl doctor tool allowlist (derived from the product map)", () => {
  test("every entry is read-only and maps to a registered product command", () => {
    expect(derived.length).toBeGreaterThan(DOCTOR_TOOL_MANIFEST.length);
    for (const entry of derived) {
      expect(entry.readOnly).toBe(true);
      expect(product[entry.commandPath.join(" ")]).toBeDefined();
    }
  });

  test("spend and usage evidence is reachable", () => {
    for (const path of [
      "billing trend",
      "billing overview",
      "billing details",
      "billing dimensions",
      "billing breakdown",
      "billing export get",
      "billing export list",
      "usage overview",
      "usage models",
      "usage trend",
      "usage breakdown",
      "usage dimensions",
      "knowledge doc status",
      "knowledge service list",
      "memory rule list",
      "managed-agent webhook events",
      "model code",
    ])
      expect(derivedPaths.has(path), path).toBe(true);
  });

  test("decision list A (billable reads) is exposed exactly as decided", () => {
    const billable = Object.entries(product)
      .filter(([path, command]) => classifyDoctorTool(path.split(" "), command) === "billable")
      .map(([path]) => path);
    expect(billable.sort()).toEqual([...DOCTOR_BILLABLE_TOOLS].sort());
    for (const path of billable) expect(derivedPaths.has(path), path).toBe(true);
    // Model-calling commands stay out even though they only read.
    for (const path of [
      "text chat",
      "image generate",
      "speech synthesize",
      "embedding create",
      "advisor recommend",
      "mcp tool call",
    ])
      expect(derivedPaths.has(path), path).toBe(false);
  });

  test("decision list B (local-file writes) is exposed exactly as decided", () => {
    const localWrites = Object.entries(product)
      .filter(([path, command]) => classifyDoctorTool(path.split(" "), command) === "local-write")
      .map(([path]) => path);
    expect(localWrites.sort()).toEqual([...DOCTOR_LOCAL_WRITE_TOOLS].sort());
    for (const path of localWrites) expect(derivedPaths.has(path), path).toBe(true);
    // Server-side export tasks and non-listed downloads stay out.
    for (const path of ["billing export", "finetune export", "flow-agent workflow export"])
      expect(derivedPaths.has(path)).toBe(DOCTOR_LOCAL_WRITE_TOOLS.includes(path));
    expect(derivedPaths.has("billing export")).toBe(false);
  });

  test("no write, credential, arbitrary-call or risk-gated path leaks into the surface", () => {
    const localWrites = new Set(DOCTOR_LOCAL_WRITE_TOOLS);
    for (const path of derivedPaths) {
      if (localWrites.has(path)) continue;
      expect(path.split(" ").at(-1)!.match(WRITE_LEAFS), path).toBeNull();
    }
    for (const path of [
      "console call",
      "connector call",
      "app call",
      "flow-agent call",
      "pipeline run",
      "auth login",
      "auth logout",
      "auth generate-access-token",
      "token-plan create-key",
      "token-plan assign-seats",
      "config set",
      "config use",
      "plugin install",
      "plugin remove",
      "skill init",
      "skill update",
      "quota request",
      "deploy create",
      "deploy pause",
      "sandbox connect",
      "doctor ask",
    ])
      expect(derivedPaths.has(path), path).toBe(false);
    for (const [path, command] of Object.entries(product))
      if (command.risk !== undefined) expect(derivedPaths.has(path), path).toBe(false);
  });
});
