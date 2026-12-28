import { existsSync, lstatSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import {
  BailianError,
  computeDirContentHash,
  detectInstalledAgents,
  formatCommand,
  getSkillsDir,
  installationRoots,
  isSafeSkillName,
  parseSkillNames,
  readSkillLock,
  type AgentTarget,
  type CommandContext,
  type SkillLockEntry,
  type SkillLockFile,
  type SkillsIndex,
  type FlagsDef,
  type LocalizedText,
} from "bailian-cli-core";

export const sourceFlag = {
  type: "string",
  choices: ["oss", "store"],
  choiceAliases: { cloud: "store" },
  valueHint: "<oss|store>",
  description: {
    "en-US":
      "Select store for the Skill OpenAPI on a Beijing workspace endpoint or oss for the public registry. International sites support oss only.",
    "zh-CN":
      "store 通过北京工作空间专属地址访问 Skill OpenAPI，oss 使用公开 OSS 目录。国际站仅支持 oss。",
  },
} as const;
export const selectorFlags = {
  name: {
    type: "string",
    valueHint: "<name,...>",
    description: {
      "en-US": "Public OSS registry skill names, separated by commas",
      "zh-CN": "公开 OSS Registry 的 Skill 名称，多个名称用逗号分隔",
    },
  },
  code: {
    type: "string",
    valueHint: "<code,...>",
    description: {
      "en-US": "Skill codes returned by skill search --source store, separated by commas",
      "zh-CN": "skill search --source store 返回的 Skill 编码，多个编码用逗号分隔",
    },
  },
} as const satisfies FlagsDef;
export const targetFlags = {
  agent: {
    type: "string",
    valueHint: "<agent|all>",
    description: {
      "en-US": "Target agent ID, or all detected agents",
      "zh-CN": "目标 Agent ID，all 表示全部已检测 Agent",
    },
  },
  scope: {
    type: "string",
    choices: ["user", "project"],
    valueHint: "<user|project>",
    description: { "en-US": "Installation scope (default user)", "zh-CN": "安装范围（默认 user）" },
  },
} as const satisfies FlagsDef;

export type SkillSource = (typeof sourceFlag.choices)[number];

export interface Selection {
  workspaceId?: string;
  type?: string;
  agent?: string;
  scope?: "user" | "project";
  source?: SkillSource;
  name?: string;
  code?: string;
  all?: boolean;
  skillVersion?: string;
  withMcp?: boolean;
  diff?: boolean;
  // A bulk update can include both canonical OSS installs and per-agent copies.
  ossBatch?: { keys: ReadonlySet<string>; index: () => Promise<SkillsIndex> };
}
export function installedSource(entry: SkillLockEntry): SkillSource {
  return entry.sourceType === "openapi" ? "store" : "oss";
}
// List and update span both catalogs unless a selector names one of them.
export function combinesSources(flags: Selection) {
  return flags.source === undefined && flags.name === undefined && flags.code === undefined;
}
export function skillSource(flags: Selection): SkillSource {
  if (flags.name !== undefined) return "oss";
  if (flags.code !== undefined) return "store";
  return flags.source ?? (flags.all ? "oss" : "store");
}
export function needsCloud(flags: Selection) {
  return skillSource(flags) === "store";
}
// A missing directory can still belong to another source and be restored by its next update.
export function otherSourcePaths(source: SkillSource, lock: SkillLockFile) {
  const paths = new Set<string>();
  for (const [key, entry] of Object.entries(lock.skills)) {
    if (installedSource(entry) === source) continue;
    paths.add(resolve(entry.installedPath ?? join(getSkillsDir(), entry.canonicalName ?? key)));
    for (const link of entry.links ?? []) paths.add(resolve(link));
  }
  return paths;
}
export function validateSelection(
  flags: Selection,
  action?: "add" | "remove",
): LocalizedText | undefined {
  const hasName = flags.name !== undefined;
  const hasCode = flags.code !== undefined;
  if (
    (hasName && hasCode) ||
    (flags.all && (hasName || hasCode)) ||
    (action && !flags.all && !hasName && !hasCode)
  ) {
    if (action === "add" || flags.all)
      return {
        "en-US": "Specify exactly one of --name, --code or --all.",
        "zh-CN": "请在 --name、--code、--all 中选择一个。",
      };
    return {
      "en-US": "Specify either --name or --code.",
      "zh-CN": "请在 --name 与 --code 中选择一个。",
    };
  }
  if (action === "add" && flags.all && flags.source === "store")
    return {
      "en-US": "--all installs public OSS skills. Use --source oss or omit --source.",
      "zh-CN": "--all 安装公开 OSS Skill。请使用 --source oss 或省略 --source。",
    };
  if (flags.source && flags.source !== skillSource(flags))
    return {
      "en-US":
        "--name uses OSS (--source oss). --code uses the Skill OpenAPI (--source store). Use the matching source or omit --source.",
      "zh-CN":
        "--name 对应 --source oss，--code 对应 --source store。请选择对应来源或省略 --source。",
    };
  const selector = flags.name ?? flags.code;
  if (selector !== undefined) {
    const names = selector.split(",").map((name) => name.trim());
    if (
      names.some((name) => !validName(name)) ||
      new Set(names).size > 30 ||
      (hasName && names.includes("all") && names.length > 1)
    )
      return {
        "en-US":
          "Provide 1–30 valid skill names or codes. Use --name all by itself for all registry skills.",
        "zh-CN":
          "请提供 1～30 个有效的 Skill 名称或编码。选择所有 OSS Skill 可单独使用 --name all。",
      };
  }
  if (flags.skillVersion !== undefined && !validName(flags.skillVersion))
    return { "en-US": "Invalid --skill-version.", "zh-CN": "--skill-version 无效。" };
  if (
    flags.agent !== undefined &&
    flags.agent !== "all" &&
    ![...installationRoots().values()].some(
      (root) => root.agent === flags.agent && root.scope === (flags.scope ?? "user"),
    )
  )
    return {
      "en-US": "Unknown agent or unsupported --scope for this agent.",
      "zh-CN": "未知 Agent，或该 Agent 不支持指定的 --scope。",
    };
}
export function validName(name: string) {
  return (
    isSafeSkillName(name) &&
    !name.includes("\0") &&
    !["skill-lock.json", "skill-lock.json.lock", "__proto__", "constructor", "prototype"].includes(
      name,
    )
  );
}
export function selectedNames(flags: Selection) {
  if (flags.code !== undefined)
    return [...new Set(flags.code.split(",").map((code) => code.trim()))];
  return flags.name === undefined ? "all" : parseSkillNames(flags.name, false);
}
export function entrySelector(key: string, entry: SkillLockEntry) {
  const name = entry.canonicalName ?? key;
  return entry.sourceType === "openapi" ? (entry.remoteId ?? name) : name;
}
export function selectedEntries(flags: Selection, lock = readSkillLock()) {
  const names = selectedNames(flags);
  return Object.entries(lock.skills).filter(([key, entry]) => {
    if (flags.ossBatch && !flags.ossBatch.keys.has(key)) return false;
    if ((entry.scope ?? "user") !== (flags.scope ?? "user")) return false;
    if (entry.scope === "project" && entry.projectRoot !== process.cwd()) return false;
    if (installedSource(entry) !== skillSource(flags)) return false;
    if (flags.agent && flags.agent !== "all" && entry.installedPath && entry.agent !== flags.agent)
      return false;
    return names === "all" || names.includes(entrySelector(key, entry));
  });
}
export type Target = { root: string; agent: string | null; scope: "user" | "project" };
type FanoutContext = Pick<CommandContext, "output" | "settings" | "identity">;
/**
 * Agents that may receive a link to a canonical install. With `skill_fanout` disabled
 * this is empty: skills stay under ~/.bailian/skills and no agent directory is touched.
 */
export function fanoutAgents(ctx: FanoutContext): AgentTarget[] {
  if (ctx.settings.skillFanout !== false) return detectInstalledAgents();
  ctx.output.warning({
    code: "SKILL_FANOUT_DISABLED",
    message: {
      "en-US": `skill_fanout is off: skills are installed under ${getSkillsDir()} only and are not linked into any agent. Re-enable with ${formatCommand(ctx.identity, "config set --key skill_fanout --value true")}.`,
      "zh-CN": `skill_fanout 已关闭：Skill 只安装到 ${getSkillsDir()}，不会链接到任何 Agent。可运行 ${formatCommand(ctx.identity, "config set --key skill_fanout --value true")} 重新开启。`,
    },
    details: { config_key: "skill_fanout" },
  });
  return [];
}

// QwenWork also installs its own copies. Exclude those before checking the
// shared install so an independent skill cannot block other agents.
export function preserveQwenWorkSkill(
  agent: string | null,
  path: string,
  output?: CommandContext["output"],
) {
  if (
    agent !== "qwenwork" ||
    !lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ||
    !existsSync(join(path, "SKILL.md"))
  )
    return false;
  output?.warning({
    code: "QWENWORK_SKILL_PRESERVED",
    message: {
      "en-US": `Kept the independently installed QwenWork skill at ${path}. QwenWork may continue using that copy.`,
      "zh-CN": `已保留千问办公独立安装的 Skill（${path}）。千问办公可能继续使用该副本。`,
    },
    details: { agent, path },
  });
  return true;
}

export function skillFanoutTargets(
  agents: AgentTarget[],
  name: string,
  entry: SkillLockEntry | undefined,
  output?: CommandContext["output"],
) {
  return agents.filter((agent) => {
    const path = join(agent.skillsDir, name);
    return entry?.links?.includes(path) || !preserveQwenWorkSkill(agent.id, path, output);
  });
}

export function installTargets(flags: Selection, settings: CommandContext["settings"]): Target[] {
  const scope = flags.scope ?? "user";
  const agents = new Set(detectInstalledAgents().map((target) => target.id));
  const targets: Target[] = [];
  for (const [root, target] of installationRoots()) {
    if (!target.agent || target.scope !== scope) continue;
    const selected =
      flags.agent && flags.agent !== "all"
        ? target.agent === flags.agent
        : (scope === "project" && existsSync(dirname(root))) ||
          (settings.skillFanout !== false && agents.has(target.agent));
    if (selected) targets.push({ root, ...target });
  }
  if (targets.length === 0 && (!flags.agent || flags.agent === "all")) {
    const root =
      scope === "user" ? resolve(getSkillsDir()) : join(process.cwd(), ".agents", "skills");
    targets.push({ root, agent: scope === "user" ? null : "universal", scope });
  }
  return targets;
}
export function targetForEntry(key: string, entry: SkillLockEntry): Target {
  const name = entry.canonicalName ?? key;
  const path = entry.installedPath ?? join(getSkillsDir(), name);
  const root = dirname(resolve(path));
  const target = installationRoots().get(root);
  if (
    !validName(name) ||
    !target ||
    resolve(path) !== join(root, name) ||
    target.agent !== (entry.agent ?? null) ||
    target.scope !== (entry.scope ?? "user")
  )
    throw new BailianError(
      "Installation path does not match its agent and scope. / 安装路径与 Agent、范围不符。",
    );
  return { root, ...target };
}
export function present(path: string) {
  return !!lstatSync(path, { throwIfNoEntry: false });
}

export function hasContentHash(entry?: SkillLockEntry) {
  return /^sha256:[0-9a-f]{64}$/.test(entry?.contentHash ?? "");
}

// A symlink on the agent's parent can make the alleged copy the canonical
// directory itself. Never move it aside or replace it with a link to itself.
export function checkAgentRoot(path: string, canonical: string) {
  const root = dirname(path);
  if (!existsSync(root)) return;
  if (
    relative(realpathSync.native(root), realpathSync.native(dirname(canonical))) === "" ||
    traversesSkillPath(root, canonical, "entry")
  )
    throw new BailianError(`INVALID_TARGET: ${path}`);
}

// realpath gives the endpoint, but loses the intermediate entries that an update
// might replace. Expand one component at a time so even "link/.." follows link first.
export function traversesSkillPath(path: string, target: string, mode: "entry" | "contents") {
  if (!present(path)) return false;
  const parent = dirname(target);
  const entry = join(existsSync(parent) ? realpathSync.native(parent) : parent, basename(target));
  let current = "";
  const pending: string[] = [];
  function expand(raw: string) {
    const { root } = parse(raw);
    if (root) current = root;
    const parts = raw.slice(root.length).split(process.platform === "win32" ? /[\\/]/ : "/");
    pending.push(...parts.filter((part) => part && part !== ".").reverse());
  }
  expand(resolve(path));
  let hops = 0;
  while (pending.length) {
    const part = pending.pop()!;
    if (part === "..") {
      current = dirname(current);
      continue;
    }
    if (mode === "contents" && relative(current, entry) === "") return true;
    const next = join(current, part);
    if (mode === "entry" && relative(next, entry) === "") return true;
    const stat = lstatSync(next, { throwIfNoEntry: false });
    if (!stat) return false;
    if (!stat.isSymbolicLink()) current = next;
    else {
      // Bound cycles, including links with a growing suffix (link -> link/subdir).
      if (++hops > 64) return false;
      expand(readlinkSync(next));
    }
  }
  return false;
}

// Indirect links may follow an update only when the backing files can be verified.
// Never use their destination as proof of ownership for add or remove.
export function isRegistryLink(path: string, canonical: string, update?: SkillLockEntry) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  try {
    const raw = readlinkSync(path);
    const direct = relative(resolve(dirname(path), raw), canonical) === "";
    if (!present(canonical)) {
      // Only a missing final component is repairable. Don't collapse a broken
      // intermediate component (e.g. missing/../name) before checking its parent.
      if (!direct) return false;
      const target = isAbsolute(raw) ? raw : `${dirname(path)}${sep}${raw}`;
      const parent = realpathSync.native(dirname(target));
      const root = realpathSync.native(dirname(canonical));
      return relative(join(parent, basename(target)), join(root, basename(canonical))) === "";
    }
    if (!direct && (!update || update.installedPath || !hasContentHash(update))) return false;
    if (relative(realpathSync.native(path), realpathSync.native(canonical)) !== "") return false;
    // The replacement can remove any child, even one followed immediately by "..".
    return !update || !traversesSkillPath(path, canonical, "contents");
  } catch {
    return false;
  }
}

// Content checks alone allow missing paths (repair) and equivalent symlinks. During
// a download neither disappearance nor replacement should authorize a new write.
export function guardSkillTargets(paths: Iterable<string>) {
  function identity(path: string) {
    const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true });
    if (!stat) return;
    return `${stat.dev}:${stat.ino}:${stat.ctimeNs}`;
  }
  const original = new Map(Array.from(paths, (path) => [path, identity(path)] as const));
  return () => {
    for (const [path, previous] of original) {
      if (identity(path) !== previous) throw new BailianError(`MODIFIED_CONFLICT: ${path}`);
    }
  };
}

export function checkContent(path: string, entry?: SkillLockEntry) {
  if (!present(path)) return;
  if (!entry) throw new BailianError(`UNTRACKED_CONFLICT: ${path}`);
  if (!lstatSync(path).isDirectory()) throw new BailianError(`MODIFIED_CONFLICT: ${path}`);
  if (hasContentHash(entry)) {
    function checkTree(directory: string) {
      for (const item of readdirSync(directory, { withFileTypes: true })) {
        if (item.isDirectory()) checkTree(join(directory, item.name));
        else if (!item.isFile()) throw new BailianError(`MODIFIED_CONFLICT: ${path}`);
      }
    }
    checkTree(path);
    if (computeDirContentHash(path) !== entry.contentHash)
      throw new BailianError(`MODIFIED_CONFLICT: ${path}`);
  }
}
export function checkProjectRoot(target: Target) {
  if (target.scope !== "project") return;
  let path = target.root;
  while (!present(path)) path = dirname(path);
  if (realpathSync(path) !== resolve(path))
    throw new BailianError(`Project skill root is redirected / 项目 Skill 目录已被重定向：${path}`);
}
