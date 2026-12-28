import { defineSkillCommand, observeRegistry } from "./update-check.ts";
import {
  commandRef,
  formatCommand,
  BailianError,
  ExitCode,
  fetchSkillsIndex,
  installSkillWithFanout,
  readSkillLock,
  runWithConcurrency,
  writeSkillLock,
} from "bailian-cli-core";
import { join } from "node:path";
import { canonicalSkillPath, planFanoutLinks, summarizeAgents } from "./dry-run-plan.ts";
import { withSkillMutation } from "./lifecycle.ts";
import { fanoutAgents, skillFanoutTargets } from "./targets.ts";

/** Prefix used to identify first-party Bailian skills in the registry. */
const BAILIAN_PREFIX = "bailian-";

/** Max number of skills downloading/installing at the same time. */
const INIT_CONCURRENCY = 3;

/** All status values used by skill init (per-skill outcome + aggregate result). */
const STATUS = {
  success: "success",
  partial: "partial",
  failed: "failed",
} as const;

interface InitOutcome {
  name: string;
  status: typeof STATUS.success | typeof STATUS.failed;
  reason?: string;
}

export default defineSkillCommand({
  updateCheck: "oss",
  description: {
    "en-US": "Install all bailian-* skills (one-shot bootstrap for new environments)",
    "zh-CN": "安装全部 bailian-* Skill（用于新环境的一次性初始化）",
  },
  auth: "none",
  defaultOutput: "json",
  usageArgs: "",
  exampleArgs: [""],
  notes: [
    {
      "en-US":
        "Fetches the registry index and installs every skill whose name starts with `bailian-`.",
      "zh-CN": "获取 Registry 索引并安装名称以 `bailian-` 开头的所有 Skill。",
    },
    {
      "en-US": `Installs the \`bailian-*\` subset of \`${commandRef("skill add --all")}\`.`,
      "zh-CN": `安装 \`${commandRef("skill add --all")}\` 中名称以 \`bailian-\` 开头的 Skill。`,
    },
  ],
  async run(ctx) {
    return withSkillMutation(ctx, async () => {
      const index = observeRegistry(ctx, await fetchSkillsIndex());

      // Discover all bailian-* skills from the live registry index
      const names = Object.keys(index.skills).filter((name) => name.startsWith(BAILIAN_PREFIX));
      const agents = fanoutAgents(ctx);
      const lock = readSkillLock();
      const targetsFor = (name: string) =>
        skillFanoutTargets(agents, name, lock.skills[name], ctx.output);

      if (ctx.settings.dryRun) {
        ctx.output.result({
          action: "skill.init",
          skills: names.map((name) => ({
            name,
            links: planFanoutLinks(name, targetsFor(name)),
          })),
          agents: summarizeAgents(agents),
        });
        return;
      }

      const scopedPaths = new Set(Object.values(lock.skills).map((entry) => entry.installedPath));

      const tasks = names.map((name) => async (): Promise<InitOutcome> => {
        const entry = index.skills[name];
        try {
          const targets = targetsFor(name);
          const paths = [
            canonicalSkillPath(name),
            ...targets.map((agent) => join(agent.skillsDir, name)),
          ];
          const conflict = paths.find((path) => scopedPaths.has(path));
          if (conflict) throw new BailianError(`SOURCE_CONFLICT: ${conflict}`);
          const record = await installSkillWithFanout(
            name,
            entry,
            targets,
            lock.skills[name]?.links ?? [],
          );
          lock.skills[name] = record.lockEntry;
          return { name, status: STATUS.success };
        } catch (err) {
          return {
            name,
            status: STATUS.failed,
            reason: err instanceof Error ? err.message : String(err),
          };
        }
      });
      const results = await runWithConcurrency(tasks, INIT_CONCURRENCY);
      writeSkillLock(lock);

      const installed = results.filter((result) => result.status === STATUS.success);
      const failed = results.filter((result) => result.status === STATUS.failed);

      const status =
        failed.length === 0
          ? STATUS.success
          : installed.length === 0
            ? STATUS.failed
            : STATUS.partial;

      const agentIds = agents.map((agent) => agent.id);
      const payload: Record<string, unknown> = {
        status,
        skills: installed.map((result) => result.name),
      };
      if (failed.length > 0)
        payload.failed = failed.map((result) => ({
          name: result.name,
          reason: result.reason,
          agents: agentIds,
        }));
      const lines =
        results.length === 0
          ? [
              ctx.localize({
                "en-US": "No bailian-* skills found in the registry.",
                "zh-CN": "Registry 中未找到 bailian-* Skill。",
              }),
            ]
          : [
              ctx.localize(
                status === STATUS.success
                  ? {
                      "en-US": `Installed ${installed.length} bailian-* skills.`,
                      "zh-CN": `已安装 ${installed.length} 个 bailian-* Skill。`,
                    }
                  : {
                      "en-US": `Installed ${installed.length}/${results.length} bailian-* skills.`,
                      "zh-CN": `已安装 ${installed.length}/${results.length} 个 bailian-* Skill。`,
                    },
              ),
            ];
      if (failed.length > 0)
        lines.push(
          ctx.localize({ "en-US": "Failed:", "zh-CN": "失败：" }),
          ...failed.map((item) => `  ${item.name}: ${item.reason}`),
        );
      ctx.output.result(payload, { text: lines.join("\n") });

      if (failed.length > 0) {
        throw new BailianError(
          `${failed.length}/${results.length} skill(s) failed to install`,
          ExitCode.GENERAL,
          `Check the reason for failed skills in the output; network failures can be retried with ${formatCommand(ctx.identity, "skill init")}`,
        );
      }
    });
  },
});
