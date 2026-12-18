import { WORKSPACE_FLAG } from "../shared/workspace.ts";
import { defineSkillCommand, observeRegistry } from "./update-check.ts";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  fetchSkillsIndex,
  getSkillRegistryBaseUrl,
  installationRoots,
  readCatalogInstalls,
  readSkillLock,
  type CommandContext,
  type SkillLockFile,
  type SkillStatus,
  type SkillStatusRow,
} from "bailian-cli-core";
import { cloudCatalog } from "./packages.ts";
import {
  entrySelector,
  needsCloud,
  selectedEntries,
  selectedNames,
  selectorFlags,
  skillSource,
  sourceFlag,
  targetFlags,
  validateSelection,
  validName,
  type Selection,
  type SkillSource,
} from "./targets.ts";
import { formatTable } from "bailian-cli-runtime";

const statuses: SkillStatus[] = ["installed", "outdated", "not-installed", "missing", "untracked"];
const sourceOrder = { store: 0, local: 1, oss: 2 };
interface Item {
  name: string;
  code?: string;
  version?: string | null;
  hash?: string;
  description?: string;
  publishedAt?: string;
}

// Cloud IDs and OSS names occupy separate namespaces, even when an OSS package has a remoteId.
async function listCatalog(
  ctx: Pick<CommandContext, "client" | "localize" | "settings"> & { flags: Selection },
  source: SkillSource,
  lock: SkillLockFile,
  combined: boolean,
) {
  const registry = source === "oss" ? getSkillRegistryBaseUrl() : ctx.client.baseUrl;
  const items = new Map<string, Item>();
  for (const [key, entry] of selectedEntries({ ...ctx.flags, source }, lock)) {
    if (
      source === "store" &&
      entry.sourceLocation &&
      entry.sourceLocation.replace(/\/+$/, "") !== registry.replace(/\/+$/, "")
    )
      continue;
    items.set(entrySelector(key, entry), {
      name: entry.canonicalName ?? key,
      code: entry.remoteId,
      description: entry.description,
      publishedAt: entry.publishedAt,
    });
  }
  let updatedAt: string | undefined;
  if (source === "oss") {
    const index = observeRegistry(ctx, await fetchSkillsIndex());
    updatedAt = index.updatedAt;
    for (const [name, entry] of Object.entries(index.skills)) {
      items.set(name, {
        name,
        code: entry.remoteId,
        version: entry.version,
        hash: entry.contentHash,
        description: entry.description,
        publishedAt: entry.publishedAt,
      });
    }
  } else {
    for (const [id, remote] of await cloudCatalog(ctx)) {
      items.set(id, {
        name: items.get(id)?.name ?? id,
        version: remote.latest_version,
        description: remote.display_description,
      });
    }
  }
  const local = readCatalogInstalls(registry, source === "store" ? "openapi" : "oss", lock, {
    includeUntracked: !combined,
  });
  return { source, registry, items, local, updatedAt };
}

export default defineSkillCommand({
  description: {
    "en-US": "List registry skills and local installations by agent, scope and status",
    "zh-CN": "按 Agent、范围及状态查看 Skill 目录和本地安装",
  },
  auth: "apiKey",
  requiresApiKey: needsCloud,
  defaultOutput: "json",
  usageArgs:
    "[--name <name,...> | --code <code,...> | --source oss|store] [--agent <agent|all>] [--scope user|project] [--status <s,...>]",
  flags: {
    ...WORKSPACE_FLAG,
    source: sourceFlag,
    ...selectorFlags,
    ...targetFlags,
    status: {
      type: "string",
      valueHint: "<s,...>",
      description: {
        "en-US": "Comma-separated installation states",
        "zh-CN": "安装状态，以逗号分隔",
      },
    },
  },
  exampleArgs: [
    "",
    "--status installed,outdated --output text",
    "--source store",
    "--source oss --status not-installed",
    "--name spark-video",
    "--code skill_example",
    "--agent cursor --scope project --status installed,outdated",
  ],
  notes: [
    {
      "en-US":
        "In Beijing, list combines store and oss results by default. Same-name skills keep separate rows and installation states. Untracked paths appear once as local. Use --source store or --code for OpenAPI only, or --source oss or --name for OSS only.",
      "zh-CN":
        "北京站默认合并 store 与 oss 目录，同名 Skill 按来源分行显示安装状态。未跟踪的本地路径只列一次，标记为 local。用 --source store 或 --code 只查 Skill OpenAPI，用 --source oss 或 --name 只查 OSS。",
    },
    {
      "en-US":
        "In Beijing, --workspace-id selects the Skill API workspace even when a public DashScope URL is configured. International sites default to the public OSS registry.",
      "zh-CN":
        "北京站优先使用 --workspace-id 指定的工作空间，即使已配置 DashScope 公共地址。国际站默认查询公开 OSS Registry。",
    },
    {
      "en-US":
        "States: installed, outdated, not-installed, missing (tracked path absent), untracked (local files without a lock record).",
      "zh-CN":
        "支持 installed、outdated、not-installed、missing（已记录但路径缺失）、untracked（本地文件无安装记录）。",
    },
  ],
  validate(flags) {
    if (
      flags.status !== undefined &&
      flags.status.split(",").some((value) => !statuses.some((status) => status === value.trim()))
    )
      return {
        "en-US": "Unknown --status. Use installed, outdated, not-installed, missing or untracked.",
        "zh-CN": "--status 须为 installed、outdated、not-installed、missing 或 untracked。",
      };
    return validateSelection(flags);
  },
  async run(ctx) {
    const flags = ctx.flags;
    // The international fallback has already set source to oss before authentication.
    const combined =
      flags.source === undefined && flags.name === undefined && flags.code === undefined;
    const sources: SkillSource[] = combined ? ["store", "oss"] : [skillSource(flags)];
    const selected = selectedNames(flags);
    const scope = flags.scope ?? "user";
    const lock = readSkillLock();
    const catalogs = await Promise.all(
      sources.map((source) => listCatalog(ctx, source, lock, combined)),
    );
    const wanted = new Set(flags.status?.split(",").map((status) => status.trim()));
    const roots = [...installationRoots()].filter(
      ([, target]) =>
        target.scope === scope &&
        (!flags.agent || flags.agent === "all" || target.agent === flags.agent),
    );
    const skills: Array<
      SkillStatusRow & {
        skill_code: string;
        source: SkillSource | "local";
        install_state: SkillStatus;
        agent: string | null;
        scope: string;
        installed_path: string | null;
        locked_version: string | null;
        latest_version: string | null;
      }
    > = [];
    // Both snapshots include paths claimed by every lock record, including other workspaces.
    const primary = catalogs[0]!;
    const seenPaths = new Set(primary.local.claimedPaths);
    for (const { source, items, local } of catalogs) {
      for (const [key, item] of items) {
        if (selected !== "all" && !selected.includes(key)) continue;
        const id = item.code ?? key;
        const version = item.version ?? null;
        const locations = local
          .inspect(id, version, item.name, item.hash)
          .installations.filter((row) => {
            if (
              row.scope !== scope ||
              (flags.agent && flags.agent !== "all" && row.agent !== flags.agent)
            )
              return false;
            if (row.install_state !== "untracked") return true;
            if (seenPaths.has(row.installed_path)) return false;
            seenPaths.add(row.installed_path);
            return true;
          });
        const rows = locations.length
          ? locations
          : [
              {
                agent: flags.agent && flags.agent !== "all" ? flags.agent : null,
                scope,
                installed_path: null,
                locked_version: null,
                install_state: "not-installed" as const,
              },
            ];
        for (const row of rows) {
          const status = row.install_state;
          if (!wanted.size || wanted.has(status))
            skills.push({
              name: item.name,
              skill_code: id,
              source,
              description: item.description,
              publishedAt: item.publishedAt,
              latest_version: version,
              ...row,
              install_state: status,
              status,
            });
        }
      }
    }
    // Scan for unclaimed paths once, including names shared by both catalogs.
    if (!wanted.size || wanted.has("untracked")) {
      for (const [root, target] of roots) {
        if (!existsSync(root)) continue;
        for (const entry of readdirSync(root, { withFileTypes: true })) {
          const name = entry.name;
          if (
            !(entry.isDirectory() || entry.isSymbolicLink()) ||
            !validName(name) ||
            (selected !== "all" && !selected.includes(name))
          )
            continue;
          const path = join(root, name);
          if (seenPaths.has(path) || !existsSync(join(path, "SKILL.md"))) continue;
          skills.push({
            name,
            skill_code: name,
            source: combined ? "local" : primary.source,
            ...target,
            installed_path: path,
            locked_version: null,
            latest_version: null,
            install_state: "untracked",
            status: "untracked",
          });
        }
      }
    }
    skills.sort(
      (left, right) =>
        left.name.localeCompare(right.name) || sourceOrder[left.source] - sourceOrder[right.source],
    );
    const updatedAt = catalogs.find((catalog) => catalog.source === "oss")?.updatedAt;
    ctx.output.result(
      {
        registry: primary.registry,
        ...(combined && {
          registries: Object.fromEntries(
            catalogs.map(({ source, registry }) => [source, registry]),
          ),
        }),
        ...(updatedAt && { updatedAt }),
        skills,
      },
      {
        text: formatTable(
          ["NAME", "SOURCE", "STATUS", "AGENT", "SCOPE", "VERSION", "PATH"],
          skills.map((row) => [
            row.name,
            row.source,
            row.status,
            row.agent ?? "-",
            row.scope,
            row.latest_version ?? "-",
            row.installed_path ?? "-",
          ]),
        ).join("\n"),
      },
    );
  },
});
