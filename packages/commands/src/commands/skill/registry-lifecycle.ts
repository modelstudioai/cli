import { observeRegistry } from "./update-check.ts";
import { existsSync, lstatSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  BailianError,
  fanOutSkillToAgents,
  fetchSkillsIndex,
  getAgentTargets,
  getSkillRegistryBaseUrl,
  installSkillWithFanout,
  planUnlinkSkillFromAgents,
  readSkillLock,
  runWithConcurrency,
  writeSkillLock,
  type AgentTarget,
  type CommandContext,
  type SkillInstallRecord,
  type SkillLockEntry,
  type SkillsIndex,
  type LinkResult,
} from "bailian-cli-core";
import { commitTargets, SkillRollbackError } from "./managed-files.ts";
import { unpackRevision } from "./packages.ts";
import type { SkillAddPackages } from "./mcp-dependencies.ts";
import { formatTable } from "bailian-cli-runtime";
import { canonicalSkillPath, planFanoutLinks, summarizeAgents } from "./dry-run-plan.ts";
import {
  checkAgentRoot,
  checkContent,
  fanoutAgents,
  guardSkillTargets,
  hasContentHash,
  isRegistryLink,
  otherSourcePaths,
  present,
  selectedEntries,
  selectedNames,
  skillFanoutTargets,
  validName,
  type Selection,
} from "./targets.ts";

// Older OSS records own a canonical installation plus agent symlinks or recorded fallback copies.
function checkRegistryTargets(
  name: string,
  entry: SkillLockEntry | undefined,
  agents: AgentTarget[],
  reservedPaths: Set<string>,
  action: "add" | "update" | "remove",
  preview: boolean,
) {
  if (!validName(name)) throw new BailianError("Invalid skill name / Skill 名称无效");
  const canonical = canonicalSkillPath(name);
  if (reservedPaths.has(resolve(canonical)))
    throw new BailianError(`SOURCE_CONFLICT: ${canonical}`);
  const allowed = new Map(
    getAgentTargets().map((agent) => [resolve(agent.skillsDir, name), agent.id]),
  );
  const recorded = new Set((entry?.links ?? []).map((path) => resolve(path)));
  const paths = new Set([
    ...recorded,
    ...agents.map((agent) => join(agent.skillsDir, name)),
    ...planUnlinkSkillFromAgents(name),
  ]);
  const preserveLinks = new Set<string>();
  function verify() {
    checkContent(canonical, entry);
    for (const path of paths) {
      if (reservedPaths.has(resolve(path))) throw new BailianError(`SOURCE_CONFLICT: ${path}`);
      const agent = allowed.get(path);
      if (!agent) throw new BailianError(`INVALID_TARGET: ${path}`);
      if (action === "update") checkAgentRoot(path, canonical);
      if (!present(path)) continue;
      if (isRegistryLink(path, canonical, action === "update" ? entry : undefined)) {
        preserveLinks.add(path);
        continue;
      }
      // Include legacy recorded placeholders in the removal preview.
      if (
        action === "remove" &&
        preview &&
        recorded.has(path) &&
        lstatSync(path).isFile() &&
        !hasContentHash(entry)
      )
        continue;
      try {
        checkContent(path, recorded.has(path) ? entry : undefined);
      } catch (error) {
        if (!(error instanceof BailianError)) throw error;
        return { agent, path, error };
      }
    }
  }
  const conflict = verify();
  if (conflict || action !== "update" || preview) return { conflict };
  const assertCanonicalUnchanged = guardSkillTargets([canonical]);
  const assertAgentsUnchanged = guardSkillTargets(paths);
  const copies = agents
    .map((agent) => ({ path: join(agent.skillsDir, name) }))
    .filter(({ path }) => recorded.has(path) && !preserveLinks.has(path) && present(path));
  return {
    options: {
      preserveLinks,
      copies,
      assertAgentsUnchanged,
      beforeSwap: () => {
        const changed = verify();
        if (changed) throw changed.error;
        assertCanonicalUnchanged();
        assertAgentsUnchanged();
      },
    },
  };
}

function agentResult(link: { agent: string; path: string }, reason: string, outcome?: LinkResult) {
  const failed = outcome?.mode === "skipped";
  return {
    agent: link.agent,
    scope: "user",
    installed_path: link.path,
    status: failed ? "failed" : reason === "UP_TO_DATE" ? "noop" : "succeeded",
    reason: failed ? "LINK_FAILED" : reason,
    ...(failed && { message: outcome.reason }),
  };
}

class RegistryLinkFailure extends BailianError {
  constructor(readonly links: LinkResult[]) {
    super(`LINK_FAILED: ${links[0]!.reason ?? links[0]!.path}`);
  }
}

type RollbackFailure = { path: string; message: string };

// Remove only new paths. One busy link must not block restoration of other copies.
function rollbackLinks(
  links: LinkResult[],
  failures: RollbackFailure[],
  preserved?: ReadonlySet<string>,
) {
  for (const link of links) {
    if (link.mode === "skipped" || preserved?.has(link.path)) continue;
    try {
      rmSync(link.path, { recursive: true, force: true });
    } catch (error) {
      failures.push({
        path: link.path,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

// The installer keeps the canonical backup until this returns. Keep the old
// fallback copies on their own filesystems for the same interval.
function commitRegistryUpdate(
  copies: { path: string }[],
  preserved: ReadonlySet<string>,
  fanOut: () => SkillInstallRecord,
  save: (record: SkillInstallRecord) => void,
  failures: RollbackFailure[],
) {
  return commitTargets(copies, () => {
    const record = fanOut();
    try {
      const failed = record.linkResults.filter((link) => link.mode === "skipped");
      if (failed.length) throw new RegistryLinkFailure(failed);
      save(record);
      return record;
    } catch (error) {
      rollbackLinks(record.linkResults, failures, preserved);
      throw error;
    }
  });
}

export async function runRegistryLifecycle(
  action: "add" | "update" | "remove",
  ctx: Pick<CommandContext, "output" | "settings" | "localize" | "client" | "identity">,
  flags: Selection,
  staged?: SkillAddPackages,
) {
  const lock = readSkillLock();
  const reservedPaths = otherSourcePaths("oss", lock);
  // A canonical install must not fan out over an independent copy of the same name.
  if (flags.ossBatch) {
    for (const entry of Object.values(lock.skills)) {
      if (entry.installedPath) reservedPaths.add(resolve(entry.installedPath));
    }
  }
  // Updates share one lazy lookup. Empty selections stay offline and a failed
  // index request is reported alongside any completed store updates.
  let pending: Promise<SkillsIndex> | undefined;
  const loadIndex = () =>
    (pending ??= (flags.ossBatch?.index() ?? staged?.ossIndex() ?? fetchSkillsIndex()).then(
      (index) => observeRegistry(ctx, index),
    ));
  const addIndex = action === "add" ? await loadIndex() : undefined;
  const agents = action === "remove" ? [] : fanoutAgents(ctx);
  const requested = selectedNames(flags);
  const installed = new Map(selectedEntries(flags, lock));
  const names =
    requested === "all"
      ? action === "add"
        ? Object.keys(addIndex!.skills)
        : [...installed.keys()]
      : requested;
  const preview = ctx.settings.dryRun;
  let firstError: Error | undefined;
  const tasks = names.map((name) => async () => {
    const rollbackFailures: RollbackFailure[] = [];
    try {
      const index = action === "update" ? await loadIndex() : addIndex;
      const locked = installed.get(name);
      if (action === "add" && !locked && Object.hasOwn(lock.skills, name))
        throw new BailianError(`SOURCE_CONFLICT: ${name}`);
      if (action !== "add" && !locked)
        throw new BailianError(
          ctx.localize({
            "en-US": "NOT_INSTALLED: Skill not installed",
            "zh-CN": "NOT_INSTALLED: Skill 未安装",
          }),
        );
      const canonical = canonicalSkillPath(name);
      if (
        action !== "remove" &&
        locked?.sourceLocation &&
        locked.sourceLocation !== getSkillRegistryBaseUrl()
      )
        throw new BailianError(
          "SOURCE_MISMATCH: Select the original registry / 请切换至原 OSS Registry",
        );
      const remote = index && Object.hasOwn(index.skills, name) ? index.skills[name] : undefined;
      if (action === "update" && !remote && requested === "all")
        return { name, status: "skipped", reason: "DELISTED" };
      if (action !== "remove" && !remote)
        throw new BailianError(
          ctx.localize({
            "en-US": "Skill not found in registry",
            "zh-CN": "Registry 中未找到 Skill",
          }),
        );
      const targets = skillFanoutTargets(
        agents.filter((agent) => !reservedPaths.has(resolve(agent.skillsDir, name))),
        name,
        locked,
        // A staged add already ran this check during preparation.
        preview || !staged ? ctx.output : undefined,
      );
      const { conflict, options } = checkRegistryTargets(
        name,
        locked,
        targets,
        reservedPaths,
        action,
        preview,
      );
      if (conflict) {
        if (action !== "update") throw conflict.error;
        // Preflight stops before fan-out. Only the blocked destination has a result.
        firstError ??= conflict.error;
        const message = conflict.error.message;
        return {
          name,
          status: "failed",
          reason: message,
          agent_results: [
            {
              agent: conflict.agent,
              scope: "user",
              installed_path: conflict.path,
              status: "failed",
              reason: message.split(":")[0]!,
              message,
            },
          ],
        };
      }
      if (action === "remove") {
        const links = planUnlinkSkillFromAgents(name, locked!.links);
        if (preview) return { name, status: "remove", canonical, links };
        commitTargets(
          [...new Set([...links, canonical])].map((path) => ({ path })),
          () => {
            const skills = { ...lock.skills };
            delete skills[name];
            writeSkillLock({ ...lock, skills });
            lock.skills = skills;
          },
        );
        return { name, status: "removed", canonical, removedLinks: links.length };
      }
      const entry = remote!;
      const same =
        !!locked &&
        !!entry.contentHash &&
        entry.contentHash === locked.contentHash &&
        existsSync(join(canonical, "SKILL.md"));
      let packageRoot: string | undefined;
      if (staged) {
        if (same && locked?.contentHash?.startsWith("sha256:")) packageRoot = canonical;
        else {
          let artifact = staged.packages.get(name);
          if (!artifact) {
            artifact = await unpackRevision(
              ctx,
              { source: "oss", id: name, oss: entry },
              staged.temp(),
            );
            staged.packages.set(name, artifact);
          }
          packageRoot = artifact.root;
        }
        staged.inspect(name, packageRoot, preview);
      }
      if (same) {
        const links = planFanoutLinks(name, targets);
        const missing = new Set(links.filter((link) => !link.exists).map((link) => link.agent));
        const fanout =
          !preview && missing.size
            ? fanOutSkillToAgents(
                name,
                targets.filter((agent) => missing.has(agent.id)),
                locked.links,
              )
            : undefined;
        if (fanout) {
          const skills = { ...lock.skills, [name]: { ...locked, links: fanout.links } };
          try {
            writeSkillLock({ ...lock, skills });
          } catch (error) {
            rollbackLinks(fanout.results, rollbackFailures);
            throw error;
          }
          lock.skills = skills;
        }
        const agent_results = links.map((link) =>
          agentResult(
            link,
            link.exists ? "UP_TO_DATE" : "REPAIRED",
            fanout?.results.find((result) => result.agent === link.agent),
          ),
        );
        const failure = agent_results.find((row) => row.status === "failed");
        if (failure) firstError ??= new BailianError(failure.message ?? failure.reason);
        return {
          name,
          canonical,
          publishedAt: locked.publishedAt,
          agent_results,
          ...(preview && { links }),
          status: failure ? "failed" : missing.size ? "repaired" : "up-to-date",
          ...(failure && { reason: failure.reason }),
        };
      }
      const reason = action === "add" ? "INSTALLED" : "UPDATED";
      if (preview) {
        const links = planFanoutLinks(name, targets);
        return {
          name,
          status: action === "add" ? "install" : "update",
          canonical,
          publishedAt: entry.publishedAt,
          links,
          agent_results: links.map((link) => agentResult(link, reason)),
        };
      }
      const save = (record: SkillInstallRecord) => {
        const skills = {
          ...lock.skills,
          [name]: { ...record.lockEntry, sourceLocation: getSkillRegistryBaseUrl() },
        };
        writeSkillLock({ ...lock, skills });
        lock.skills = skills;
      };
      const record = await installSkillWithFanout(
        name,
        entry,
        targets,
        locked?.links,
        undefined,
        packageRoot,
        options && {
          beforeSwap: options.beforeSwap,
          preserveLinks: options.preserveLinks,
          commit(fanOut) {
            options.assertAgentsUnchanged();
            return commitRegistryUpdate(
              options.copies,
              options.preserveLinks,
              fanOut,
              save,
              rollbackFailures,
            );
          },
        },
      );
      if (!options) save(record);
      const agent_results = record.linkResults.map((link) => agentResult(link, reason, link));
      const failure = agent_results.find((row) => row.status === "failed");
      if (failure) firstError ??= new BailianError(failure.message ?? failure.reason);
      return {
        name,
        status: failure ? "failed" : action === "add" ? "installed" : "updated",
        agent_results,
        ...(failure && { reason: failure.reason }),
        publishedAt: entry.publishedAt,
        agents: record.linkedAgents,
      };
    } catch (error) {
      const rollback = error instanceof SkillRollbackError ? error : undefined;
      if (rollbackFailures.length || rollback) {
        ctx.output.warning({
          code: "SKILL_ROLLBACK_FAILED",
          message: {
            "en-US": `Could not fully roll back ${name}. Check the affected paths.`,
            "zh-CN": `未能完整回滚 ${name}，请检查受影响的路径。`,
          },
          details: {
            failures: rollbackFailures,
            restore_errors: rollback?.restoreErrors.map(String),
          },
        });
      }
      const original = rollback ? rollback.original : error;
      const caught = original instanceof Error ? original : new Error(String(original));
      firstError ??= caught;
      if (caught instanceof RegistryLinkFailure)
        return {
          name,
          status: "failed",
          reason: "LINK_FAILED",
          agent_results: caught.links.map((link) => agentResult(link, "LINK_FAILED", link)),
        };
      return { name, status: "failed", reason: caught.message };
    }
  });
  const skills = await runWithConcurrency(tasks, 3);
  const summary = { succeeded: 0, noop: 0, failed: 0 };
  const results = skills.map((row) => {
    const status =
      row.status === "failed"
        ? "failed"
        : ["up-to-date", "skipped"].includes(row.status)
          ? "noop"
          : "succeeded";
    summary[status]++;
    return {
      code: row.name,
      status,
      ...("agent_results" in row && { agent_results: row.agent_results }),
      reason:
        row.reason?.split(":")[0] ??
        (row.status === "repaired"
          ? "REPAIRED"
          : row.status === "up-to-date"
            ? action === "add"
              ? "ALREADY_INSTALLED"
              : "UP_TO_DATE"
            : { add: "INSTALLED", update: "UPDATED", remove: "REMOVED" }[action]),
      installed_path: canonicalSkillPath(row.name),
    };
  });
  return {
    data: {
      action: `skill.${action}`,
      dry_run: preview,
      skills,
      summary,
      results,
      ...(action !== "remove" && {
        registry: getSkillRegistryBaseUrl(),
        agents: preview ? summarizeAgents(agents) : agents.map((agent) => agent.id),
      }),
    },
    text: formatTable(
      ["NAME", "STATUS", "DETAIL"],
      skills.map((row) => [row.name, row.status, row.reason ?? "-"]),
    ).join("\n"),
    firstError,
  };
}
