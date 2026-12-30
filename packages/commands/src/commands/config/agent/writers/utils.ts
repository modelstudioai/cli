import { AsyncLocalStorage } from "node:async_hooks";
import { dirname } from "path";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  rmSync,
} from "fs";
import { BailianError, ExitCode, type LocalizedText } from "bailian-cli-core";

/** Parameters shared by every agent writer. */
export interface WriteParams {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** OpenClaw model entry context window (tokens). */
  contextWindow?: number;
  /** Codex provider wire protocol: "responses" or "chat". */
  wireApi?: string;
  /** Locale selection for new agent-specific messages. */
  localize?: (text: LocalizedText) => string;
}

/** What a writer reports back after configuring an agent. */
export interface WriteSummary {
  paths: string[];
  nextStep: string;
  /** Non-fatal issues the command should surface to the user. */
  warnings?: string[];
}

/** An agent configuration writer: a human label plus a `write` that applies it. */
export interface AgentDef {
  label: string;
  write(params: WriteParams): WriteSummary;
}

/**
 * Strip JSONC syntax (line / block comments and trailing commas) so the result
 * parses with `JSON.parse`. String contents are preserved verbatim.
 */
export function stripJsonc(text: string): string {
  // Pass 1 — drop comments (string contents preserved verbatim).
  let uncommented = "";
  let index = 0;
  let inString = false;
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (inString) {
      uncommented += char;
      if (char === "\\") {
        uncommented += next ?? "";
        index += 2;
        continue;
      }
      if (char === '"') inString = false;
      index += 1;
      continue;
    }
    if (char === '"') {
      inString = true;
      uncommented += char;
      index += 1;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index += 1;
      index += 2;
      continue;
    }
    uncommented += char;
    index += 1;
  }

  // Pass 2 — drop trailing commas (a comma whose next non-whitespace char
  // closes an object/array). Runs after comment removal so a trailing comment
  // cannot hide the closing bracket.
  let output = "";
  index = 0;
  inString = false;
  while (index < uncommented.length) {
    const char = uncommented[index];
    if (inString) {
      output += char;
      if (char === "\\") {
        output += uncommented[index + 1] ?? "";
        index += 2;
        continue;
      }
      if (char === '"') inString = false;
      index += 1;
      continue;
    }
    if (char === '"') inString = true;
    if (char === ",") {
      let lookahead = index + 1;
      while (lookahead < uncommented.length && /\s/.test(uncommented[lookahead])) lookahead += 1;
      if (uncommented[lookahead] === "}" || uncommented[lookahead] === "]") {
        index += 1;
        continue;
      }
    }
    output += char;
    index += 1;
  }
  return output;
}

/** Read a JSON object file, returning `{}` when missing or unparseable. */
export function readJson(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** Like {@link readJson}, but tolerates JSONC (comments / trailing commas). */
export function readJsonc(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(stripJsonc(readFileSync(path, "utf-8"))) as Record<string, unknown>;
  } catch {
    return {};
  }
}

// Capture the same serialized files as the real adapters without creating backups or directories.
interface AgentFilePlan {
  files: Map<string, string>;
  immutableFiles: Map<string, string>;
  hasKey: boolean;
  beforeApply?: () => void;
  advisories: string[];
}
const staged = new AsyncLocalStorage<AgentFilePlan>();
export function currentAgentFilePlan() {
  return staged.getStore();
}
export function stageAgentFiles(agent: AgentDef, params: WriteParams, hasKey: boolean) {
  const plan: AgentFilePlan = {
    files: new Map(),
    immutableFiles: new Map(),
    hasKey,
    advisories: [],
  };
  const summary = staged.run(plan, () => agent.write(params));
  return { ...plan, summary };
}

/** Atomically write `data` as pretty JSON with owner-only permissions. */
export function writeJsonAtomic(path: string, data: unknown): void {
  writeTextAtomic(path, JSON.stringify(data, null, 2) + "\n");
}

/** Create a new private file, without replacing an existing path. */
export function writeTextExclusive(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const handle = openSync(path, "wx", 0o600);
  try {
    try {
      writeFileSync(handle, content);
    } finally {
      closeSync(handle);
    }
  } catch (error) {
    rmSync(path, { force: true });
    throw error;
  }
}

/** Atomically write raw text with owner-only permissions. */
export function writeTextAtomic(path: string, content: string): void {
  const target = staged.getStore();
  if (target) {
    target.files.set(path, content);
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomUUID()}.tmp`;
  const handle = openSync(tmp, "wx", 0o600);
  try {
    try {
      writeFileSync(handle, content);
    } finally {
      closeSync(handle);
    }
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Private backup. Multiple Agent updates in the same second keep separate copies. */
export function backup(path: string): string | undefined {
  if (staged.getStore()) return;
  if (!existsSync(path)) return;
  const name = `${path}.bak.${Date.now()}-${randomUUID()}`;
  writeFileSync(name, readFileSync(path), { flag: "wx", mode: 0o600 });
  return name;
}

/** Whether a base URL targets the Anthropic-messages compatible endpoint. */
export function isAnthropicEndpoint(baseUrl: string): boolean {
  return baseUrl.includes("/apps/anthropic");
}

/**
 * Claude Code speaks Anthropic Messages only. Users often paste the OpenAI
 * compatible-mode URL; rewrite that to `/apps/anthropic` when possible, otherwise
 * fail with a clear USAGE error before writing a broken config.
 */
export function resolveClaudeCodeBaseUrl(baseUrl: string): {
  url: string;
  rewrittenFrom?: string;
} {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");

  if (isAnthropicEndpoint(trimmed)) {
    return { url: trimmed };
  }

  if (trimmed.includes("/compatible-mode")) {
    const rewritten = trimmed.replace(/\/compatible-mode(?:\/v\d+)?/, "/apps/anthropic");
    return { url: rewritten, rewrittenFrom: baseUrl.trim() };
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname;
    const isDashScopeHost =
      host.includes("dashscope") ||
      host.includes("maas.aliyuncs.com") ||
      host.includes("token-plan");
    if (isDashScopeHost && (parsed.pathname === "/" || parsed.pathname === "")) {
      return {
        url: `${parsed.origin}/apps/anthropic`,
        rewrittenFrom: baseUrl.trim(),
      };
    }
  } catch {
    // Fall through to the USAGE error below.
  }

  throw new BailianError(
    `Claude Code requires an Anthropic-compatible base URL, got "${baseUrl}".`,
    ExitCode.USAGE,
    "Use a URL ending in /apps/anthropic (not /compatible-mode/v1). Example: https://dashscope.aliyuncs.com/apps/anthropic",
  );
}

/**
 * Convert a Model Studio region id into a Token Plan base URL, used in place of
 * --base-url. Produces the OpenAI-compatible endpoint; the claude-code writer
 * rewrites it to /apps/anthropic on its own, and the other writers consume the
 * compatible-mode URL directly.
 */
export function resolveRegionBaseUrl(region: string): string {
  const normalized = region.trim();
  if (!/^[a-z0-9-]+$/.test(normalized)) {
    throw new BailianError(
      `Invalid --region "${region}".`,
      ExitCode.USAGE,
      "Use a Model Studio region id, e.g. cn-beijing or ap-southeast-1.",
    );
  }
  return `https://token-plan.${normalized}.maas.aliyuncs.com/compatible-mode/v1`;
}
