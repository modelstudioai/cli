import { getSkillsDir } from "bailian-cli-core";
import { spawn } from "node:child_process";
import { open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { parse } from "yaml";
import type { FunctionResult } from "./tui-api.ts";

const maxSkillBytes = 48 * 1024;
const maxOutputBytes = 24 * 1024;

export function cleanTerminalText(value: string) {
  // eslint-disable-next-line no-control-regex -- Escape sequences must not reach display text.
  return value.replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g, "");
}

export const localTuiTools = [
  {
    type: "function",
    name: "list_local_skills",
    description:
      "Discover available local Agent Skills by name and description. Use this when a user asks to use a local skill.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    type: "function",
    name: "load_local_skill",
    description:
      "Read the selected local skill's SKILL.md. Select its name from list_local_skills. The user approves sending the file contents to this session.",
    parameters: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "local_bash",
    description:
      "Run a Bash command on the user's local computer in the current project directory. The user must approve the exact command.",
    parameters: {
      type: "object",
      properties: { command: { type: "string", maxLength: 4000 } },
      required: ["command"],
      additionalProperties: false,
    },
  },
] as const;

const localNames = new Set<string>(localTuiTools.map((tool) => tool.name));

export function isLocalTuiTool(name: string) {
  return localNames.has(name);
}

interface LocalSkill {
  name: string;
  description: string;
  file: string;
}

function within(root: string, path: string) {
  const child = relative(root, path);
  return child !== ".." && !child.startsWith(".." + sep) && !isAbsolute(child);
}

async function readSkill(file: string) {
  const handle = await open(file, "r");
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > maxSkillBytes)
      throw new Error("Invalid or oversized SKILL.md.");
    const bytes = Buffer.alloc(maxSkillBytes + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > maxSkillBytes) throw new Error("SKILL.md exceeds the size limit.");
    return bytes.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

export async function discoverLocalSkills(home = homedir(), installedRoot = getSkillsDir()) {
  const requestedRoot = join(home, ".agents", "skills");
  const root = await realpath(requestedRoot).catch(() => undefined);
  if (!root) return [];
  const installed = await realpath(installedRoot).catch(() => undefined);
  const entries = await readdir(root);
  const skills = new Map<string, LocalSkill>();
  for (const entry of entries.sort()) {
    try {
      const file = await realpath(join(root, entry, "SKILL.md"));
      if (!within(root, file) && !(installed && within(installed, file))) continue;
      const content = await readSkill(file);
      const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)?.[1];
      if (!frontmatter) continue;
      const metadata: unknown = parse(frontmatter);
      if (!metadata || typeof metadata !== "object") continue;
      const { name, description } = metadata as Record<string, unknown>;
      if (typeof name !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(name)) continue;
      if (typeof description !== "string" || !description.trim() || skills.has(name)) continue;
      skills.set(name, { name, description: description.trim().slice(0, 500), file });
      if (skills.size === 100) break;
    } catch {
      // An unreadable or invalid skill does not prevent discovery.
    }
  }
  return [...skills.values()];
}

export interface ToolApproval {
  tool: string;
  details: string;
}

export async function runLocalTuiTool(
  name: string,
  argumentsJson: string,
  project: string,
  signal: AbortSignal,
  approve: (request: ToolApproval) => Promise<boolean>,
): Promise<FunctionResult> {
  if (!isLocalTuiTool(name)) return { isError: true, output: "Unknown local tool." };
  try {
    const args: unknown = JSON.parse(argumentsJson);
    if (!args || typeof args !== "object" || Array.isArray(args))
      throw new Error("Expected an arguments object.");
    const fields = args as Record<string, unknown>;
    switch (name) {
      case "list_local_skills": {
        const skills = await discoverLocalSkills();
        return {
          isError: false,
          output: JSON.stringify(skills.map(({ name, description }) => ({ name, description }))),
        };
      }
      case "load_local_skill": {
        const skill = (await discoverLocalSkills()).find((entry) => entry.name === fields.name);
        if (!skill) throw new Error("Local skill not found.");
        const content = await readSkill(skill.file);
        if (
          !(await approve({
            tool: name,
            details: skill.file + "\nShare this SKILL.md with the remote session?",
          }))
        ) {
          return { isError: true, output: "The user declined to share the skill." };
        }
        signal.throwIfAborted();
        return { isError: false, output: content };
      }
      case "local_bash": {
        const { command } = fields;
        if (
          typeof command !== "string" ||
          !command.trim() ||
          command.length > 4000 ||
          cleanTerminalText(command) !== command
        ) {
          throw new Error("Expected a Bash command between 1 and 4000 characters.");
        }
        if (!(await approve({ tool: name, details: project + "\n$ " + command }))) {
          return { isError: true, output: "The user declined the local command." };
        }
        signal.throwIfAborted();
        return await runBash(project, command, signal);
      }
      default:
        throw new Error("Unknown local tool.");
    }
  } catch (error) {
    if (signal.aborted) throw error;
    return { isError: true, output: error instanceof Error ? error.message : String(error) };
  }
}

function runBash(cwd: string, command: string, signal: AbortSignal): Promise<FunctionResult> {
  const env = Object.fromEntries(
    ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE"].map((key) => [
      key,
      process.env[key],
    ]),
  );
  return new Promise((resolve, reject) => {
    const child = spawn("/bin/bash", ["--noprofile", "--norc", "-c", command], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const output: Buffer[] = [];
    let received = 0;
    let truncated = false;
    let timedOut = false;
    function terminate() {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already exited.
      }
    }
    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, 30_000);
    signal.addEventListener("abort", terminate, { once: true });
    if (signal.aborted) terminate();
    function collect(chunk: Buffer) {
      const available = maxOutputBytes - received;
      if (available > 0) output.push(chunk.subarray(0, available));
      received += Math.min(chunk.length, available);
      if (chunk.length > available) truncated = true;
    }
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.once("error", reject);
    child.once("close", (code, terminationSignal) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", terminate);
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      const status = timedOut ? "Timed out." : "Exit: " + (code ?? terminationSignal);
      resolve({
        isError: code !== 0 || timedOut,
        output:
          status +
          "\n" +
          Buffer.concat(output).toString("utf8") +
          (truncated ? "\n[truncated]" : ""),
      });
    });
  });
}
