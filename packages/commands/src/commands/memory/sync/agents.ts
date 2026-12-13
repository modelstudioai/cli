import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep, basename } from "node:path";
import JSON5 from "json5";
import { parse as parseToml } from "smol-toml";
import { UsageError } from "bailian-cli-core";
import {
  collectFiles,
  exists,
  isMissing,
  missingSource,
  type FileSource,
  type Sources,
} from "./files.ts";
import { readIdeMemory } from "./qoder-ide.ts";

const COMMON = ["codex", "antigravity-rules", "claude", "qwen", "gemini", "openclaw", "qwenwork"];
export const agentNames = (platform: NodeJS.Platform) =>
  platform === "darwin" ? [...COMMON, "qoder-app", "qoder-ide"] : [...COMMON];
export interface Environment {
  home: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}
const current = (): Environment => ({
  home: homedir(),
  cwd: process.cwd(),
  env: process.env,
  platform: process.platform,
});
async function optionalText(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return "";
    throw error;
  }
}
export async function projectRoot(cwd: string) {
  let dir = await realpath(cwd);
  while (dirname(dir) !== dir && !(await exists(join(dir, ".git")))) dir = dirname(dir);
  return (await exists(join(dir, ".git"))) ? dir : await realpath(cwd);
}
function configPath(path: string, system: Environment) {
  if (path === "~") return system.home;
  if (/^~[\\/]/.test(path)) return resolve(system.home, path.slice(2));
  return resolve(system.cwd, path);
}
async function findSource(name: string, system: Environment, project: string): Promise<FileSource> {
  const { home, env } = system;
  const topics = (path: string): FileSource => ({ path, directory: true, kind: "topics" });
  const root = (variable: string, folder: string) =>
    env[variable] ? configPath(env[variable]!, system) : join(home, folder);
  if (name === "antigravity-rules")
    return { path: join(project, ".agents", "rules"), directory: true, kind: "rules", project };
  if (name === "codex") {
    const base = root("CODEX_HOME", ".codex");
    const config = parseToml(await optionalText(join(base, "config.toml"))).memories as
      | { version?: string; dual_write?: boolean }
      | undefined;
    const old = join(base, "memories");
    const version = config?.version;
    if (version !== undefined && !["1", "2", "v1", "v2"].includes(String(version)))
      return missingSource(base);
    const legacy =
      version === undefined
        ? config?.dual_write === false || (await exists(old))
        : ["1", "v1"].includes(String(version));
    const dir = legacy ? old : join(base, "memories_v2");
    for (const filename of ["MEMORY.md", "memory_summary.md"])
      if (await exists(join(dir, filename))) return { path: join(dir, filename), scope: "user" };
    if (await exists(dir))
      return {
        ...topics(dir),
        scope: "user",
        only: [],
      };
    return missingSource(dir);
  }
  if (name === "qwenwork") {
    const candidates = [
      join(home, ".qwenworkcn/awareness/main/MEMORY.md"),
      join(home, ".qwenwork/awareness/main/MEMORY.md"),
    ];
    const found = [];
    for (const path of candidates) if (await exists(path)) found.push(path);
    if (!found.length) return missingSource(candidates.join(", "));
    if (found.length === 1) return { path: found[0], scope: "user" };
    const sources = await Promise.all(found.map((path) => collectFiles({ path, scope: "user" })));
    const nonempty = sources.filter((source) => source.documents.some((doc) => doc.text.trim()));
    if (nonempty.length > 1) return missingSource(candidates.join(", "));
    return { path: nonempty[0]?.location ?? found[0], scope: "user" };
  }
  if (name === "qwen") {
    if (env.QWEN_CODE_MEMORY_LOCAL === "1")
      return { ...topics(join(project, ".qwen/memory")), index: "skip" };
    const key = system.platform === "win32" ? project.toLowerCase() : project;
    const prefix = key.replace(/[^a-z0-9]/gi, "-").slice(0, 120) || "root";
    const hash = createHash("sha256").update(key).digest("hex").slice(0, 16);
    return {
      ...topics(
        join(
          env.QWEN_CODE_MEMORY_BASE_DIR
            ? configPath(env.QWEN_CODE_MEMORY_BASE_DIR, system)
            : root("QWEN_RUNTIME_DIR", ".qwen"),
          "projects",
          prefix + "-" + hash,
          "memory",
        ),
      ),
      index: "skip",
    };
  }
  if (name === "gemini") {
    const base = join(
      env.GEMINI_CLI_HOME ? configPath(env.GEMINI_CLI_HOME, system) : home,
      ".gemini",
    );
    const registry = JSON.parse((await optionalText(join(base, "projects.json"))) || "{}");
    const canonical = (path: string) =>
      system.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
    const key = registry.projects?.[canonical(project)];
    if (typeof key !== "string" || !key || basename(key) !== key || key === "." || key === "..")
      return missingSource(join(base, "projects.json"));
    const dir = join(base, "tmp", key);
    const owner = (await optionalText(join(dir, ".project_root"))).trim();
    if (owner && canonical(owner) !== canonical(project)) return missingSource(dir);
    return { ...topics(join(dir, "memory")), exclude: [".inbox"] };
  }
  if (name === "qoder-app") {
    const prefix = project.replace(/[^a-z0-9]/gi, "-");
    let key = prefix;
    if (prefix.length > 200) {
      let hash = 5381;
      for (let index = 0; index < project.length; index++)
        hash = (hash * 33) ^ project.charCodeAt(index);
      key = prefix.slice(0, 200) + "-" + Math.abs(hash).toString(36);
    }
    return {
      ...topics(join(root("QODER_CONFIG_DIR", ".qoder"), "projects", key, "memory")),
      index: "skip-links",
    };
  }
  if (name === "claude") {
    const base = root("CLAUDE_CONFIG_DIR", ".claude");
    const prefs = JSON.parse((await optionalText(join(base, "settings.json"))) || "{}");
    // A repository setting only takes effect inside a trusted Claude session.
    for (const file of ["settings.json", "settings.local.json"]) {
      const local = JSON.parse((await optionalText(join(project, ".claude", file))) || "{}");
      if (local.autoMemoryDirectory && local.autoMemoryDirectory !== prefs.autoMemoryDirectory)
        return missingSource("Claude /memory");
    }
    if (
      typeof prefs.autoMemoryDirectory === "string" &&
      (isAbsolute(prefs.autoMemoryDirectory) || prefs.autoMemoryDirectory.startsWith("~/"))
    )
      return {
        ...topics(configPath(prefs.autoMemoryDirectory, system)),
        scope: "configured",
        index: "skip-links",
      };
    const key = env.CLAUDE_CODE_PROJECT_DIR_NAME;
    if (env.CLAUDE_CONFIG_DIR && key && basename(key) === key && key !== "." && key !== "..")
      return {
        ...topics(join(base, "projects", key, "memory")),
        scope: "configured",
        index: "skip-links",
      };
    return missingSource("Claude /memory");
  }
  if (name === "openclaw") {
    const profile = env.OPENCLAW_PROFILE || "default";
    if (basename(profile) !== profile) return missingSource("OPENCLAW_PROFILE");
    const base = root(
      "OPENCLAW_STATE_DIR",
      profile === "default" ? ".openclaw" : ".openclaw-" + profile,
    );
    const config = JSON5.parse(
      (await optionalText(env.OPENCLAW_CONFIG_PATH || join(base, "openclaw.json"))) || "{}",
    );
    const defaults = config.agents?.defaults?.workspace;
    const main = configPath(
      defaults || env.OPENCLAW_WORKSPACE_DIR || join(base, "workspace"),
      system,
    );
    const choices = new Set<string>();
    const entries: [string, { workspace?: string; default?: boolean }][] = config.agents?.entries
      ? Object.entries(config.agents.entries)
      : (config.agents?.list ?? []).map((agent: { id: string }) => [agent.id, agent]);
    if (!entries.length || defaults) choices.add(main);
    for (const [id, agent] of entries) {
      if (!id || basename(id) !== id || id === "." || id === "..") return missingSource(base);
      if (agent.workspace) choices.add(configPath(agent.workspace, system));
      else if (id === "main" || agent.default) choices.add(main);
      else choices.add(defaults ? join(main, id) : join(base, "workspace-" + id));
    }
    const matches = [...choices].filter((path) => {
      const rel = relative(path, system.cwd);
      return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
    });
    const selected =
      choices.size === 1 ? [...choices][0] : matches.length === 1 ? matches[0] : undefined;
    if (!selected) return missingSource([...choices].join(", "));
    return { path: join(selected, "MEMORY.md"), scope: selected };
  }
  throw new UsageError("Unsupported agent / 不支持的 Agent: " + name);
}
export async function collectAgent(name: string, system = current()): Promise<Sources> {
  if (!agentNames(system.platform).includes(name))
    throw new UsageError("Unsupported agent / 不支持的 Agent: " + name);
  const project = await projectRoot(system.cwd);
  if (name === "qoder-ide") return readIdeMemory(system.home, project);
  const source = await findSource(name, system, project);
  if (!(await exists(source.path))) return missingSource(source.path);
  // A workspace-controlled parent such as .agents must not redirect discovery.
  const anchor = [project, system.home].find((base) => source.path.startsWith(base + sep));
  if (
    anchor &&
    (await realpath(source.path)) !== resolve(await realpath(anchor), relative(anchor, source.path))
  )
    return missingSource(source.path);
  return collectFiles(source);
}
