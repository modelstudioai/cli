import { observeRegistry } from "./update-check.ts";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  BailianError,
  ExitCode,
  fetchSkillsIndex,
  getAgentTargets,
  getSkillLockPath,
  getSkillRegistryBaseUrl,
  getSkillsDir,
  installationRoots,
  planUnlinkSkillFromAgents,
  readSkillLock,
  validateSkillDir,
  writeSkillLock,
  type CommandContext,
  type SkillLockEntry,
  type SkillsIndex,
} from "bailian-cli-core";
import { withStateLock } from "../shared/state-lock.ts";
import { cloudRevision, unpackRevision, type Revision } from "./packages.ts";
import {
  cachedPackage,
  cacheKey,
  commitTarget,
  fileDiff,
  releaseCache,
  saveCache,
} from "./managed-files.ts";
import {
  checkAgentRoot,
  checkContent,
  checkProjectRoot,
  entrySelector,
  guardSkillTargets,
  installedSource,
  installTargets,
  isRegistryLink,
  otherSourcePaths,
  present,
  preserveQwenWorkSkill,
  selectedEntries,
  selectedNames,
  skillSource,
  targetForEntry,
  traversesSkillPath,
  validName,
  type Selection,
  type SkillSource,
  type Target,
} from "./targets.ts";

import type { SkillAddPackages } from "./mcp-dependencies.ts";

type Action = "add" | "update" | "remove";
export function withSkillMutation<T>(
  ctx: Pick<CommandContext, "settings" | "localize">,
  run: () => Promise<T>,
) {
  return ctx.settings.dryRun ? run() : withStateLock(getSkillLockPath(), ctx.localize, run);
}
export function useTargetRecords(flags: Selection) {
  return !!(
    skillSource(flags) === "store" ||
    flags.scope ||
    flags.agent ||
    flags.skillVersion ||
    flags.diff ||
    selectedEntries(flags).some(([, entry]) => entry.installedPath)
  );
}
type Context = Pick<CommandContext, "client" | "localize" | "output" | "settings">;
interface Destination {
  target: Target;
  key?: string;
  entry?: SkillLockEntry;
  link?: boolean;
}
interface Result {
  code: string;
  status: "succeeded" | "noop" | "failed";
  reason: string;
  message?: string;
  locked_version?: string | null;
  target_version?: string | null;
  diff?:
    | ReturnType<typeof fileDiff>
    | { available: false; download_required: true; content_path?: string };
  agent?: string | null;
  scope?: string;
  installed_path?: string;
  [key: string]: unknown;
}

function destinations(key: string, entry: SkillLockEntry, flags: Selection, action: Action) {
  const primary = targetForEntry(key, entry);
  const targets: Destination[] = [{ target: primary, key, entry }];
  if (!entry.installedPath) {
    const roots = installationRoots();
    for (const path of new Set([...(entry.links ?? []), ...planUnlinkSkillFromAgents(key)])) {
      const root = dirname(resolve(path));
      const target = roots.get(root);
      if (flags.agent && flags.agent !== "all" && target?.agent !== flags.agent) continue;
      const valid = target?.agent && resolve(path) === join(root, key);
      if (
        action === "update" &&
        installedSource(entry) === "oss" &&
        (!valid || target.scope !== primary.scope || (entry.canonicalName ?? key) !== key)
      )
        throw new BailianError(`INVALID_TARGET: ${path}`);
      if (valid) targets.unshift({ target: { root, ...target }, key, entry, link: true });
    }
  }
  return targets.filter(
    ({ target }) => !flags.agent || flags.agent === "all" || target.agent === flags.agent,
  );
}

function verifyDestination(
  path: string,
  name: string,
  dest: Destination,
  ossUpdate?: "shared" | "single",
) {
  checkProjectRoot(dest.target);
  if (dest.link) {
    const canonical = join(getSkillsDir(), name);
    if (ossUpdate) checkAgentRoot(path, canonical);
    // A single-agent update converts a link to a standalone copy. An indirect
    // link discovered by the unlink scan is not permission to replace it.
    const allowIndirect =
      ossUpdate === "shared" ||
      (ossUpdate === "single" && dest.entry?.links?.some((link) => resolve(link) === path));
    if (isRegistryLink(path, canonical, allowIndirect ? dest.entry : undefined)) {
      // A shared update already validates the backing directory as a target.
      if (ossUpdate !== "shared") checkContent(canonical, dest.entry);
      return canonical;
    }
  }
  checkContent(path, dest.entry);
  return path;
}

// A file or a link cycle in an unrelated agent's root cannot expose a skill.
// Keep permission errors and all checks on actual write targets strict.
function agentDependsOn(candidate: string, target: string, mode: "entry" | "contents") {
  try {
    return traversesSkillPath(candidate, target, mode);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOTDIR" || code === "ELOOP") return false;
    throw error;
  }
}

// Detaching an intermediate link would also switch other agents to the new copy.
function checkDependents(
  path: string,
  name: string,
  selected: string,
  recorded: string[],
  localize: Context["localize"],
) {
  // A relocated agent can still have a live link in its previous config directory.
  const candidates = new Set(recorded.map((link) => resolve(link)));
  candidates.delete(path);
  for (const agent of getAgentTargets()) {
    if (agent.id !== selected) candidates.add(join(agent.skillsDir, name));
  }
  for (const candidate of candidates) {
    if (!agentDependsOn(candidate, path, "entry")) continue;
    throw new BailianError(
      localize({
        "en-US": `SHARED_TARGET: ${candidate} depends on ${path}. Check the link before updating this agent separately.`,
        "zh-CN": `SHARED_TARGET: ${candidate} 依赖 ${path}，请先检查该链接，再单独更新此 Agent。`,
      }),
    );
  }
}

export async function runSkillLifecycle(
  action: Action,
  ctx: Context,
  flags: Selection,
  staged?: SkillAddPackages,
) {
  const lock = readSkillLock();
  const reservedPaths = otherSourcePaths(skillSource(flags), lock);
  const requested = selectedNames(flags);
  const results: Result[] = [];
  let firstError: Error | undefined;
  function failure(id: string, error: unknown, target?: Target, installedPath?: string) {
    const caught = error instanceof Error ? error : new Error(String(error));
    firstError ??= caught;
    const api = caught instanceof BailianError ? caught.api : undefined;
    results.push({
      code: id,
      status: "failed",
      reason: api?.apiCode ?? caught.message.split(":")[0]!,
      message: caught.message,
      error_code:
        api?.apiCode ?? (caught instanceof BailianError ? caught.exitCode : ExitCode.GENERAL),
      request_id: api?.requestId,
      http_status: api?.httpStatus,
      ...(target && { agent: target.agent, scope: target.scope }),
      ...(installedPath && { installed_path: installedPath }),
    });
  }
  let index: Promise<SkillsIndex> | undefined;
  const ossIndex = () =>
    (index ??= (flags.ossBatch?.index() ?? staged?.ossIndex() ?? fetchSkillsIndex()).then((value) =>
      observeRegistry(ctx, value),
    ));
  const revisions = staged?.revisions ?? new Map<string, Promise<Revision>>();
  const packages =
    staged?.packages ?? new Map<string, Awaited<ReturnType<typeof unpackRevision>>>();
  const scratch: string[] = [];
  async function processSkill(
    id: string,
    source: SkillSource,
    targets: Destination[],
    pinned?: string,
  ) {
    if (!targets.length)
      throw new BailianError("NOT_INSTALLED: No matching target / 没有匹配的安装目标");
    const location = source === "store" ? ctx.client.baseUrl : getSkillRegistryBaseUrl();
    let revision: Revision | undefined;
    let artifact: Awaited<ReturnType<typeof unpackRevision>> | undefined;
    const known = targets[0]!.entry;
    if (action !== "remove") {
      if (known?.sourceLocation && known.sourceLocation !== location)
        throw new BailianError(
          "SOURCE_MISMATCH: Select the original gateway or registry / 请切换至原安装来源",
        );
      if (source === "store") {
        const versionKey = JSON.stringify([id, pinned]);
        const pending = revisions.get(versionKey) ?? cloudRevision(ctx, id, pinned);
        revisions.set(versionKey, pending);
        revision = await pending;
      } else {
        const entries = (await ossIndex()).skills;
        const entry = Object.hasOwn(entries, id) ? entries[id] : undefined;
        if (!entry && action === "update") {
          results.push({ code: id, status: "noop", reason: "DELISTED" });
          return;
        }
        if (!entry) throw new BailianError("Skill not found in registry / Registry 中未找到 Skill");
        if (pinned && pinned !== entry.version)
          throw new BailianError(
            "The OSS registry does not publish the requested version / OSS Registry 未提供指定版本",
          );
        revision = {
          source,
          id,
          version: entry.version,
          oss: entry,
          description: entry.description,
        };
      }
    }
    const revisionKey = cacheKey(
      location,
      id,
      revision?.oss?.contentHash ?? revision?.version ?? "",
    );
    async function loadPackage() {
      if (!packages.has(revisionKey)) {
        const cached = cachedPackage(revisionKey);
        const record = Object.values(lock.skills).find((entry) => entry.cacheKey === revisionKey);
        if (
          record?.contentHash &&
          existsSync(cached) &&
          (source === "store" || revision?.oss?.contentHash)
        ) {
          checkContent(cached, record);
          const meta = validateSkillDir(cached, id);
          packages.set(revisionKey, {
            root: cached,
            name: source === "store" ? meta.name : id,
            hash: record.contentHash,
          });
          return packages.get(revisionKey)!;
        }
        const temp = staged?.temp() ?? mkdtempSync(join(tmpdir(), "bl-skill-"));
        if (!staged) scratch.push(temp);
        packages.set(revisionKey, await unpackRevision(ctx, revision!, temp));
      }
      return packages.get(revisionKey)!;
    }
    // A legacy canonical directory backs all its symlinks. Validate them before changing it.
    const updatingOss = action === "update" && source === "oss";
    const sharedLinks = new Set<Destination>();
    let recheckGroup: (() => void) | undefined;
    if (known && !known.installedPath && targets.some((dest) => !dest.link)) {
      const group = new Map<Destination, string>();
      const name = known.canonicalName ?? targets[0]!.key!;
      for (const dest of targets) {
        const path = join(dest.target.root, name);
        try {
          if (reservedPaths.has(resolve(path))) throw new BailianError(`SOURCE_CONFLICT: ${path}`);
          const backing = verifyDestination(path, name, dest, updatingOss ? "shared" : undefined);
          group.set(dest, path);
          // --diff uses the per-target lifecycle. Compare and replace the backing
          // directory once, keeping its verified symlinks attached to it.
          if (action === "update" && backing !== path) sharedLinks.add(dest);
        } catch (error) {
          if (action !== "update") throw error;
          failure(id, error, dest.target, path);
          return;
        }
      }
      // An unrecorded alias can depend on a directory that disappears on
      // replacement. Inspect it without adopting it as an installation target.
      const managed = new Set(group.values());
      const checkAliases = () => {
        for (const agent of getAgentTargets()) {
          const path = join(agent.skillsDir, name);
          if (!managed.has(path) && agentDependsOn(path, join(getSkillsDir(), name), "contents"))
            throw new BailianError(`UNTRACKED_CONFLICT: ${path}`);
        }
      };
      if (updatingOss) checkAliases();
      if (updatingOss && !ctx.settings.dryRun) {
        const assertUnchanged = guardSkillTargets(group.values());
        recheckGroup = () => {
          assertUnchanged();
          checkAliases();
          for (const [dest, path] of group) verifyDestination(path, name, dest, "shared");
        };
      }
    }
    for (const dest of targets) {
      if (sharedLinks.has(dest)) continue;
      let installedPath: string | undefined;
      try {
        let name = dest.entry?.canonicalName ?? (dest.entry ? dest.key! : id);
        if (!validName(name)) throw new BailianError("Invalid installation name / 安装名无效");
        // New cloud installs learn the canonical directory name from the verified archive.
        if (!dest.entry && source === "store" && (!ctx.settings.dryRun || staged)) {
          artifact = await loadPackage();
          name = artifact.name;
        }
        const path = join(dest.target.root, name);
        if (action === "update") installedPath = path;
        const targetKey =
          dest.key ?? `target:${cacheKey(dest.target.scope, dest.target.root, name)}`;
        const owned =
          dest.entry ??
          (Object.hasOwn(lock.skills, targetKey) ? lock.skills[targetKey] : undefined);
        const nameKnown = source !== "store" || !!owned || !!artifact;
        if (
          (nameKnown && reservedPaths.has(resolve(path))) ||
          (owned && installedSource(owned) !== source) ||
          (owned?.remoteId && source === "store" && owned.remoteId !== id) ||
          (action !== "remove" && owned?.sourceLocation && owned.sourceLocation !== location)
        )
          throw new BailianError(`SOURCE_CONFLICT: ${path}`);
        const details = {
          source,
          agent: dest.target.agent,
          scope: dest.target.scope,
          target_root: dest.target.root,
          installed_path: nameKnown ? path : undefined,
          locked_version: owned?.installedVersion ?? null,
          target_version: revision?.version ?? null,
        };
        // Single-target installs must still report a conflict when nothing can be installed.
        if (
          action === "add" &&
          targets.length > 1 &&
          nameKnown &&
          !owned &&
          preserveQwenWorkSkill(
            dest.target.agent,
            path,
            ctx.settings.dryRun || !staged ? ctx.output : undefined,
          )
        )
          continue;
        const destination = { ...dest, entry: owned };
        const verify = () =>
          verifyDestination(path, name, destination, updatingOss ? "single" : undefined);
        const backing = nameKnown && !recheckGroup ? verify() : path;
        const unchanged =
          !!owned &&
          existsSync(join(path, "SKILL.md")) &&
          (source === "store"
            ? owned.installedVersion === revision?.version
            : !!revision?.oss?.contentHash && owned.contentHash === revision.oss.contentHash);
        const current =
          action !== "remove" && unchanged && (action !== "add" || pinned === owned?.pinnedVersion);
        if (
          updatingOss &&
          dest.target.scope === "user" &&
          flags.agent &&
          flags.agent !== "all" &&
          !current
        ) {
          const selected = flags.agent;
          // The shared record retains the other links even after this agent detaches.
          const assertIndependent = () =>
            checkDependents(path, name, selected, lock.skills[name]?.links ?? [], ctx.localize);
          assertIndependent();
          if (!ctx.settings.dryRun) {
            const assertUnchanged = guardSkillTargets([path, backing]);
            recheckGroup = () => {
              assertUnchanged();
              assertIndependent();
              verify();
            };
          }
        }
        if (staged) {
          if (!artifact && !(current && owned?.contentHash?.startsWith("sha256:")))
            artifact = await loadPackage();
          staged.inspect(id, artifact?.root ?? path, ctx.settings.dryRun);
        }
        let diff: Result["diff"];
        if (flags.diff && revision) {
          const next = cachedPackage(revisionKey);
          if (!current && !ctx.settings.dryRun) artifact = await loadPackage();
          diff = current
            ? { added: [], removed: [], modified: [] }
            : artifact || existsSync(next)
              ? fileDiff(backing, artifact?.root ?? next)
              : {
                  available: false,
                  download_required: true,
                  content_path: revision.versionPath
                    ? revision.versionPath + "/content"
                    : undefined,
                };
        }
        const reason =
          action === "remove"
            ? "REMOVED"
            : current
              ? action === "add"
                ? "ALREADY_INSTALLED"
                : "UP_TO_DATE"
              : action === "add"
                ? "INSTALLED"
                : "UPDATED";
        if (!current && !ctx.settings.dryRun) {
          let nextEntry: SkillLockEntry | undefined;
          if (revision) {
            artifact ??= await loadPackage();
            // Keep the established install path if a newer manifest renames itself.
            saveCache(revisionKey, artifact.root);
            nextEntry = {
              sourceType: source === "store" ? "openapi" : "oss",
              sourceLocation: location,
              remoteId: source === "store" ? id : revision.oss?.remoteId,
              canonicalName: name,
              installedVersion: revision.version,
              pinnedVersion: pinned,
              contentHash: artifact.hash,
              cacheKey: revisionKey,
              description: revision.description,
              publishedAt: revision.oss?.publishedAt,
              installedAt: new Date().toISOString(),
              agent: dest.target.agent ?? undefined,
              scope: dest.target.scope,
              projectRoot: dest.target.scope === "project" ? process.cwd() : undefined,
              ...(action === "update" && !dest.link && owned && !owned.installedPath
                ? { links: lock.skills[targetKey]?.links }
                : { installedPath: path }),
            };
          }
          const commit = () => {
            const skills = { ...lock.skills };
            if (dest.link) {
              const parent = skills[targetKey]!;
              skills[targetKey] = {
                ...parent,
                links: parent.links?.filter((link) => resolve(link) !== path),
              };
              if (nextEntry)
                skills[`target:${cacheKey(dest.target.scope, dest.target.root, name)}`] = nextEntry;
            } else if (nextEntry) skills[targetKey] = nextEntry;
            else delete skills[targetKey];
            writeSkillLock({ version: 1, skills });
            lock.skills = skills;
          };
          try {
            // Check all shared targets before the first write, including links
            // which stay attached and therefore have no commit of their own.
            if (recheckGroup) {
              recheckGroup();
              recheckGroup = undefined;
            } else verify();
            if (action === "remove" && !present(path)) commit();
            else commitTarget(path, nextEntry ? artifact!.root : undefined, commit);
          } catch (error) {
            releaseCache(nextEntry?.cacheKey, lock);
            throw error;
          }
          releaseCache(owned?.cacheKey, lock);
        }
        const result: Result = {
          code: id,
          status: current ? "noop" : "succeeded",
          reason,
          ...details,
          ...(diff && { diff }),
        };
        if (!dest.link) {
          for (const { target } of sharedLinks)
            results.push({
              ...result,
              agent: target.agent,
              target_root: target.root,
              installed_path: join(target.root, name),
            });
        }
        results.push(result);
      } catch (error) {
        failure(id, error, dest.target, installedPath);
        if (dest.link) break;
      }
    }
  }
  try {
    const entries = selectedEntries(flags, lock);
    if (action === "add") {
      const source = skillSource(flags);
      const ids = requested === "all" ? Object.keys((await ossIndex()).skills) : requested;
      const targets = installTargets(flags, ctx.settings);
      for (const id of ids) {
        try {
          const existing = Object.entries(lock.skills).filter(
            ([key, entry]) =>
              installedSource(entry) === source &&
              entrySelector(key, entry) === id &&
              (!entry.projectRoot || entry.projectRoot === process.cwd()),
          );
          const locations = existing.flatMap(([key, entry]) =>
            destinations(key, entry, flags, action),
          );
          await processSkill(
            id,
            source,
            targets.map(
              (target) => locations.find((dest) => dest.target.root === target.root) ?? { target },
            ),
            flags.skillVersion,
          );
        } catch (error) {
          failure(id, error);
        }
      }
    } else {
      for (const [key, entry] of entries) {
        const id = entrySelector(key, entry);
        try {
          const targets = destinations(key, entry, flags, action);
          // Legacy OSS records store their agents in links, not on the entry.
          if (
            action === "update" &&
            !targets.length &&
            (requested === "all" ||
              entries.some(
                ([otherKey, other]) => other.installedPath && entrySelector(otherKey, other) === id,
              ))
          )
            continue;
          await processSkill(id, installedSource(entry), targets, entry.pinnedVersion);
        } catch (error) {
          failure(id, error);
        }
      }
      if (requested !== "all")
        for (const name of requested) {
          if (!entries.some(([key, entry]) => name === entrySelector(key, entry)))
            failure(name, new BailianError("NOT_INSTALLED: Skill not installed / Skill 未安装"));
        }
    }
  } finally {
    for (const temp of scratch) rmSync(temp, { recursive: true, force: true });
  }
  const summary = { succeeded: 0, failed: 0, noop: 0 };
  for (const row of results) summary[row.status]++;
  return {
    data: {
      action: `skill.${action}`,
      dry_run: ctx.settings.dryRun,
      summary,
      results,
      skills: results.map((row) => ({ ...row, name: row.code })),
    },
    firstError,
  };
}
