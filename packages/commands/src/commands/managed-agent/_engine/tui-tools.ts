import { getSkillsDir } from "bailian-cli-core";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmod,
  glob,
  lstat,
  open,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse } from "yaml";
import type { FunctionResult } from "./tui-api.ts";

const maxSkillBytes = 48 * 1024;
const maxOutputBytes = 24 * 1024;

export function cleanTerminalText(value: string) {
  // eslint-disable-next-line no-control-regex -- Escape sequences must not reach display text.
  return value.replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g, "");
}

const string = { type: "string" } as const;
const number = { type: "number" } as const;
const boolean = { type: "boolean" } as const;
const filePath = {
  ...string,
  description: "Path relative to the user's local project, or an absolute path inside it.",
};
function localFunction(name: string, description: string, properties: object, required: string[]) {
  return {
    type: "function",
    name,
    description,
    parameters: { type: "object", properties, required, additionalProperties: false },
  };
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
  localFunction(
    "dsh_pc_read",
    "Read line-numbered UTF-8 text in the local project.",
    { file_path: filePath, offset: number, limit: number },
    ["file_path"],
  ),
  localFunction(
    "dsh_pc_write",
    "Create or replace a UTF-8 file in the local project, with approval.",
    { file_path: filePath, content: string },
    ["file_path", "content"],
  ),
  localFunction(
    "dsh_pc_edit",
    "Replace literal text in a local project file, with approval.",
    { file_path: filePath, old_string: string, new_string: string, replace_all: boolean },
    ["file_path", "old_string", "new_string"],
  ),
  localFunction(
    "dsh_pc_glob",
    "Find files in the local project using a glob pattern.",
    { path: filePath, pattern: string },
    ["pattern"],
  ),
  localFunction(
    "dsh_pc_grep",
    "Search files in the local project by regular expression.",
    { path: filePath, include: string, pattern: string },
    ["pattern"],
  ),
  localFunction(
    "dsh_pc_bash",
    "Run Bash in the local project. The user must approve the command.",
    { workdir: filePath, timeoutMs: number, description: string, command: string },
    ["description", "command"],
  ),
] as const;

const localNames = new Set<string>(["local_bash", ...localTuiTools.map((tool) => tool.name)]);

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

function textField(value: unknown, name: string, empty = false): string {
  if (typeof value !== "string" || (!empty && !value.trim()))
    throw new Error("Invalid " + name + ".");
  return value;
}

async function projectPath(project: string, value: unknown, create = false) {
  const input = textField(value, "project path");
  if (cleanTerminalText(input) !== input || /[\r\n\t]/.test(input))
    throw new Error("Invalid project path.");
  const path = resolve(project, input);
  const target = await realpath(path).catch(async (error: NodeJS.ErrnoException) => {
    if (!create || error.code !== "ENOENT") throw error;
    const directory = await realpath(dirname(path));
    return join(directory, basename(path));
  });
  if (!within(project, target)) throw new Error("The path resolves outside the local project.");
  return target;
}

function integerField(value: unknown, fallback: number, limit: number) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new Error("Expected a positive integer.");
  return Math.min(value, limit);
}

const maxFileBytes = 1_048_576;

async function readProjectText(path: string) {
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > maxFileBytes)
      throw new Error("Expected a text file of at most 1 MiB.");
    const buffer = Buffer.alloc(maxFileBytes + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > maxFileBytes) throw new Error("File exceeds 1 MiB.");
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}

function boundedOutput(text: string) {
  const bytes = Buffer.from(text);
  return bytes.length > maxOutputBytes
    ? bytes.subarray(0, maxOutputBytes).toString("utf8") + "\n[truncated]"
    : text;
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
    const root = await realpath(project);
    const args: unknown = JSON.parse(argumentsJson);
    if (!args || typeof args !== "object" || Array.isArray(args))
      throw new Error("Expected an arguments object.");
    const fields = args as Record<string, unknown>;
    const confirm = async (details: string) => {
      if (!(await approve({ tool: name, details })))
        throw new Error("The user declined the local tool.");
      signal.throwIfAborted();
    };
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
      case "dsh_pc_read": {
        const path = await projectPath(root, fields.file_path);
        const offset = integerField(fields.offset, 1, Number.MAX_SAFE_INTEGER);
        const limit = integerField(fields.limit, 2000, 2000);
        await confirm(
          path +
            "\nShare lines " +
            offset +
            "–" +
            (offset + limit - 1) +
            " with the remote session?",
        );
        const text = (await readProjectText(path)).split(/\r?\n/);
        if (text.at(-1) === "") text.pop();
        return {
          isError: false,
          output: boundedOutput(
            text
              .slice(offset - 1, offset - 1 + limit)
              .map((line, index) => offset + index + "\t" + line)
              .join("\n"),
          ),
        };
      }
      case "dsh_pc_write":
      case "dsh_pc_edit": {
        const write = name === "dsh_pc_write";
        const path = await projectPath(root, fields.file_path, write);
        const previous = await readProjectText(path).catch((error: NodeJS.ErrnoException) => {
          if (write && error.code === "ENOENT") return undefined;
          throw error;
        });
        const oldText = write ? undefined : textField(fields.old_string, "old_string");
        if (
          oldText &&
          (!previous?.includes(oldText) ||
            (!fields.replace_all && previous.indexOf(oldText) !== previous.lastIndexOf(oldText)))
        )
          throw new Error("The original text is missing or ambiguous.");
        const replacement = textField(
          write ? fields.content : fields.new_string,
          write ? "content" : "new_string",
          true,
        );
        const content =
          oldText === undefined || previous === undefined
            ? replacement
            : fields.replace_all === true
              ? previous.replaceAll(oldText, () => replacement)
              : previous.replace(oldText, () => replacement);
        if (Buffer.byteLength(content) > maxFileBytes) throw new Error("File exceeds 1 MiB.");
        await confirm(
          path +
            "\n" +
            (write
              ? "Write UTF-8 content:\n" + boundedOutput(replacement)
              : "Replace literal text:\n" +
                boundedOutput(oldText ?? "") +
                "\nWith:\n" +
                boundedOutput(replacement)),
        );
        const current = await readProjectText(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined;
          throw error;
        });
        if (previous !== current) throw new Error("The file changed while waiting for approval.");
        const temporary = join(dirname(path), "." + basename(path) + "." + randomUUID());
        try {
          await writeFile(temporary, content, { flag: "wx", mode: 0o600 });
          if (previous !== undefined) await chmod(temporary, (await lstat(path)).mode & 0o777);
          await rename(temporary, path);
        } finally {
          await rm(temporary, { force: true });
        }
        return { isError: false, output: "Updated " + relative(root, path) + "." };
      }
      case "dsh_pc_glob":
      case "dsh_pc_grep": {
        const path = await projectPath(root, fields.path ?? ".");
        if (!(await stat(path)).isDirectory()) throw new Error("Search path must be a directory.");
        const pattern = textField(fields.pattern, "pattern");
        if (name === "dsh_pc_glob") {
          if (isAbsolute(pattern) || pattern.split("/").includes(".."))
            throw new Error("Use a relative glob in the project.");
          await confirm(path + "\nFind local files matching " + pattern + "?");
          const files: string[] = [];
          for await (const entry of glob(pattern, { cwd: path })) {
            signal.throwIfAborted();
            const target = await projectPath(root, join(path, entry)).catch(() => undefined);
            if (target && (await stat(target)).isFile()) files.push(relative(root, target));
            if (files.length === 100) break;
          }
          return { isError: false, output: boundedOutput(files.join("\n")) };
        }
        const include =
          fields.include === undefined ? undefined : textField(fields.include, "include");
        await confirm(
          path +
            "\nSearch local files for " +
            pattern +
            (include ? " (" + include + ")" : "") +
            "?",
        );
        return runLocalProcess(
          "rg",
          [
            "--line-number",
            "--max-count",
            "250",
            ...(include ? ["--glob", include] : []),
            "--",
            pattern,
            ".",
          ],
          path,
          signal,
          30_000,
          true,
        );
      }
      case "local_bash":
      case "dsh_pc_bash": {
        const { command } = fields;
        if (
          typeof command !== "string" ||
          !command.trim() ||
          command.length > 4000 ||
          cleanTerminalText(command) !== command
        ) {
          throw new Error("Expected a Bash command between 1 and 4000 characters.");
        }
        const workdir = await projectPath(root, fields.workdir ?? ".");
        if (!(await stat(workdir)).isDirectory())
          throw new Error("Bash workdir must be a directory.");
        if (!(await approve({ tool: name, details: workdir + "\n$ " + command }))) {
          return { isError: true, output: "The user declined the local command." };
        }
        signal.throwIfAborted();
        return await runLocalProcess(
          "/bin/bash",
          ["--noprofile", "--norc", "-c", command],
          workdir,
          signal,
          integerField(fields.timeoutMs, 30_000, 120_000),
        );
      }
      default:
        throw new Error("Unknown local tool.");
    }
  } catch (error) {
    if (signal.aborted) throw error;
    return { isError: true, output: error instanceof Error ? error.message : String(error) };
  }
}

function runLocalProcess(
  executable: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  timeout: number,
  noMatchIsSuccess = false,
): Promise<FunctionResult> {
  const env = Object.fromEntries(
    ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE"].map((key) => [
      key,
      process.env[key],
    ]),
  );
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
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
    }, timeout);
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
        isError: (code !== 0 && !(noMatchIsSuccess && code === 1)) || timedOut,
        output:
          status +
          "\n" +
          Buffer.concat(output).toString("utf8") +
          (truncated ? "\n[truncated]" : ""),
      });
    });
  });
}
