import { stripVTControlCharacters } from "node:util";
import { fetchSkillsIndex, type CommandContext, type SkillsIndex } from "bailian-cli-core";
import { formatTable } from "bailian-cli-runtime";
import { WORKSPACE_FLAG } from "../shared/workspace.ts";
import { defineSkillCommand } from "./update-check.ts";
import { runSkillLifecycle, useTargetRecords, withSkillMutation } from "./lifecycle.ts";
import { runRegistryLifecycle } from "./registry-lifecycle.ts";
import {
  combinesSources,
  needsCloud,
  selectedEntries,
  selectedNames,
  selectorFlags,
  skillSource,
  sourceFlag,
  targetFlags,
  validateSelection,
  type Selection,
  type SkillSource,
} from "./targets.ts";

function updateTable(headers: string[], rows: string[][]) {
  return formatTable(
    headers,
    rows.map((row) => row.map((cell) => stripVTControlCharacters(cell).replace(/\p{Cc}+/gu, " "))),
  )
    .map((line) => line.trimEnd())
    .join("\n");
}

function formatRegistryUpdates(
  report: Awaited<ReturnType<typeof runRegistryLifecycle>>,
  localize: CommandContext["localize"],
) {
  const rows: string[][] = [];
  for (const skill of report.data.results) {
    for (const link of skill.agent_results ?? []) {
      rows.push([
        skill.code,
        link.agent,
        link.scope,
        link.status,
        link.reason,
        link.installed_path,
      ]);
      if (link.message && link.message !== `${link.reason}: ${link.installed_path}`)
        rows.push(["", "", "", "", "", link.message]);
    }
  }
  const summary = stripVTControlCharacters(report.text);
  if (!rows.length) return summary;
  const details = updateTable(
    ["NAME", "AGENT", "SCOPE", "STATUS", "REASON", "INSTALLED_PATH"],
    rows,
  );
  const preview = report.data.dry_run
    ? localize({ "en-US": "Preview only. No files changed.", "zh-CN": "仅预览，未修改文件。" }) +
      "\n"
    : "";
  return `${preview}${summary}\n\n${details}`;
}

function updateStatus(status: string, reason: string, preview: boolean) {
  if (status === "failed") return "failed";
  if (reason === "DELISTED") return "skipped";
  if (status === "noop") return "up-to-date";
  return preview ? "update" : "updated";
}

function formatTargetUpdates(
  report: Awaited<ReturnType<typeof runSkillLifecycle>>["data"],
  localize: CommandContext["localize"],
) {
  const rows: string[][] = [];
  for (const result of report.results) {
    const { code, agent, scope, reason, locked_version, target_version, diff } = result;
    const status = updateStatus(result.status, reason, report.dry_run);
    const version =
      locked_version && target_version && locked_version !== target_version
        ? `${locked_version} → ${target_version}`
        : (target_version ?? locked_version ?? "-");
    rows.push([
      code,
      agent ?? "-",
      scope ?? "-",
      status,
      version,
      reason,
      result.installed_path ?? "-",
    ]);
    const detail = (line: string) => rows.push(["", "", "", "", "", "", line]);
    if (
      result.message &&
      result.message !== reason &&
      result.message !== `${reason}: ${result.installed_path}`
    )
      detail(result.message);
    if (!diff) continue;
    if ("download_required" in diff) {
      const message = localize({ "en-US": "Download required", "zh-CN": "需要下载" });
      detail(diff.content_path ? `${message} ${diff.content_path}` : message);
    } else {
      for (const path of diff.added) detail(`+ ${path}`);
      for (const path of diff.modified) detail(`~ ${path}`);
      for (const path of diff.removed) detail(`- ${path}`);
    }
  }
  return updateTable(
    ["NAME", "AGENT", "SCOPE", "STATUS", "VERSION", "REASON", "INSTALLED_PATH"],
    rows,
  );
}

async function updateSource(ctx: CommandContext, flags: Selection, source: SkillSource) {
  const selection = { ...flags, source };
  const report = useTargetRecords(selection)
    ? await runSkillLifecycle("update", ctx, selection)
    : await runRegistryLifecycle("update", ctx, selection);
  const text =
    ctx.settings.output === "text"
      ? "text" in report
        ? formatRegistryUpdates(report, ctx.localize)
        : formatTargetUpdates(report.data, ctx.localize)
      : undefined;
  return {
    data: {
      ...report.data,
      skills: report.data.skills.map((row) => ({ ...row, source })),
      results: report.data.results.map((row) => ({ ...row, source })),
    },
    text,
    firstError: report.firstError,
  };
}

type UpdateReport = Awaited<ReturnType<typeof updateSource>>;

function mergeUpdates(first: UpdateReport, second: UpdateReport, mixedSources: boolean) {
  if (!second.data.results.length) return first;
  if (!first.data.results.length) return second;
  const left = first.data.summary;
  const right = second.data.summary;
  const text =
    first.text && second.text
      ? mixedSources
        ? `[store]\n${first.text}\n\n[oss]\n${second.text}`
        : `${first.text}\n\n${second.text}`
      : undefined;
  return {
    data: {
      ...second.data,
      summary: {
        succeeded: left.succeeded + right.succeeded,
        noop: left.noop + right.noop,
        failed: left.failed + right.failed,
      },
      skills: [...first.data.skills, ...second.data.skills],
      results: [...first.data.results, ...second.data.results],
    },
    text,
    firstError: first.firstError ?? second.firstError,
  };
}

async function updateOss(ctx: CommandContext, flags: Selection) {
  if (
    flags.diff ||
    flags.scope === "project" ||
    (flags.agent && flags.agent !== "all") ||
    selectedNames(flags) !== "all"
  )
    return updateSource(ctx, flags, "oss");

  // A target record must not turn unrelated canonical packages and their
  // symlinks into per-agent copies. Both batches use the same index snapshot.
  const targets = new Set<string>();
  const canonical = new Set<string>();
  for (const [key, entry] of selectedEntries({ ...flags, source: "oss" })) {
    (entry.installedPath ? targets : canonical).add(key);
  }
  const bulk = { ...flags, scope: undefined, agent: undefined };
  if (!targets.size || !canonical.size) return updateSource(ctx, bulk, "oss");
  let pending: Promise<SkillsIndex> | undefined;
  const index = () => (pending ??= fetchSkillsIndex());
  const copies = await updateSource(ctx, { ...bulk, ossBatch: { keys: targets, index } }, "oss");
  const links = await updateSource(ctx, { ...bulk, ossBatch: { keys: canonical, index } }, "oss");
  return mergeUpdates(copies, links, false);
}

async function updateInstalled(ctx: CommandContext, flags: Selection) {
  if (!combinesSources(flags))
    return skillSource(flags) === "oss" ? updateOss(ctx, flags) : updateSource(ctx, flags, "store");

  if (!selectedEntries({ ...flags, source: "store" }).length)
    return updateOss(ctx, { ...flags, source: "oss" });
  // Both lifecycles write the same lock file. Read the committed store records
  // before updating OSS entries and repairing legacy agent links.
  const store = await updateSource(ctx, flags, "store");
  const oss = await updateOss(ctx, flags);
  return mergeUpdates(store, oss, true);
}

export default defineSkillCommand({
  description: {
    "en-US": "Update installed skills from their original sources",
    "zh-CN": "按原安装来源更新已安装的 Skill",
  },
  auth: "apiKey",
  requiresApiKey: (flags) =>
    combinesSources(flags)
      ? selectedEntries({ ...flags, source: "store" }).length > 0
      : needsCloud(flags),
  updateCheck: "update",
  defaultOutput: "text",
  usageArgs:
    "[--name <name,...> | --code <code,...> | --all] [--source oss|store] [--agent <agent|all>] [--scope user|project] [--diff]",
  flags: {
    ...WORKSPACE_FLAG,
    source: sourceFlag,
    ...targetFlags,
    diff: {
      type: "switch",
      description: {
        "en-US": "Show changed files, or the required download in a preview",
        "zh-CN": "显示文件差异，预览时标明所需下载",
      },
    },
    all: {
      type: "switch",
      description: {
        "en-US": "Update all installed skills in the selected scope (default)",
        "zh-CN": "更新所选范围内全部已安装的 Skill（默认行为）",
      },
    },
    ...selectorFlags,
  },
  notes: [
    {
      "en-US":
        "Text output shows each reported agent's status, reason and installation path. Use --output json for the full structured report.",
      "zh-CN":
        "默认文本表格显示各 Agent 的更新状态、原因和安装路径。使用 --output json 可获取完整的结构化报告。",
    },
    {
      "en-US":
        "By default and with --all, update installed store and OSS skills in Beijing, or only OSS skills on international sites. Use --name all or --source oss for OSS only, and --source store for store only.",
      "zh-CN":
        "默认或指定 --all 时，北京站合并更新 store 和 OSS 的已安装 Skill，国际站仅更新 OSS。--name all 或 --source oss 仅更新 OSS，--source store 仅更新 store。",
    },
    {
      "en-US":
        "Other Skill commands check for updates to unpinned installations from the selected source. Available updates appear on stderr. Removal uses the cached check offline.",
      "zh-CN":
        "其他 Skill 命令会检查所选来源中未固定版本的安装项，有更新时在 stderr 提示。卸载时仅读取有效缓存。",
    },
  ],
  validate(flags) {
    return validateSelection(flags);
  },
  exampleArgs: [
    "",
    "--all",
    "--name all",
    "--name spark-video",
    "--code skill_example --agent cursor --scope project --diff --dry-run",
  ],

  async run(ctx) {
    const report = await withSkillMutation(ctx, () => updateInstalled(ctx, ctx.flags));
    ctx.output.result(report.data, { text: report.text });
    if (report.firstError) throw report.firstError;
  },
});
