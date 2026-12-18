import { stripVTControlCharacters } from "node:util";
import type { CommandContext } from "bailian-cli-core";
import { formatTable } from "bailian-cli-runtime";
import { WORKSPACE_FLAG } from "../shared/workspace.ts";
import { defineSkillCommand } from "./update-check.ts";
import { runSkillLifecycle, useTargetRecords, withSkillMutation } from "./lifecycle.ts";
import { runRegistryLifecycle } from "./registry-lifecycle.ts";
import {
  needsCloud,
  selectorFlags,
  sourceFlag,
  targetFlags,
  validateSelection,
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

export default defineSkillCommand({
  description: {
    "en-US": "Update installed skills to the latest registry versions",
    "zh-CN": "将已安装的 Skill 更新到 Registry 最新版本",
  },
  auth: "apiKey",
  requiresApiKey: needsCloud,
  defaultOutput: "text",
  usageArgs:
    "[--name <name,...> | --code <code,...> | --all | --source oss|store] [--agent <agent|all>] [--scope user|project] [--diff]",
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
        "en-US": "Update all installed public OSS skills in the selected scope",
        "zh-CN": "更新所选范围内全部已安装的公开 OSS Skill",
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
        "--name all is an alias for --all. With no selector, update skills installed from store in Beijing or from oss on international sites.",
      "zh-CN":
        "--name all 是 --all 的兼容写法。省略选择参数时，北京站更新从 store 安装的 Skill，国际站更新从 oss 安装的 Skill。",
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
    "--name spark-video",
    "--code skill_example --agent cursor --scope project --diff --dry-run",
  ],

  async run(ctx) {
    const report = await withSkillMutation(ctx, async () =>
      useTargetRecords(ctx.flags)
        ? runSkillLifecycle("update", ctx, ctx.flags)
        : runRegistryLifecycle("update", ctx, ctx.flags),
    );
    const text =
      ctx.settings.output === "text"
        ? "text" in report
          ? formatRegistryUpdates(report, ctx.localize)
          : formatTargetUpdates(report.data, ctx.localize)
        : undefined;
    ctx.output.result(report.data, { text });
    if (report.firstError) throw report.firstError;
  },
});
