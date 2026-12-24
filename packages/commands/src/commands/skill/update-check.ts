import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  BailianError,
  ExitCode,
  isBeijingWorkspaceEndpoint,
  defineCommand,
  fetchSkillsIndex,
  formatCommand,
  getConfigDir,
  getSkillRegistryBaseUrl,
  mcpBaseUrl,
  readSkillLock,
  runWithConcurrency,
  skillBaseUrl,
  skillsPath,
  type Command,
  type CommandContext,
  type FlagsDef,
  type SkillsIndex,
} from "bailian-cli-core";
import { readJson, writeJsonAtomic } from "../config/agent/writers/utils.ts";
import { workspaceApiSite } from "../shared/workspace.ts";
import type { CatalogSkill } from "./catalog.ts";
import {
  combinesSources,
  installedSource,
  selectedEntries,
  skillSource,
  validName,
  type Selection,
  type SkillSource,
} from "./targets.ts";

type Context = Pick<CommandContext, "client" | "output" | "identity">;
const maxAge = 24 * 60 * 60 * 1000;
const timeoutMs = 2000;

// Reuse catalog reads from the same invocation, including add's preparation stage.
const cloudReads = new WeakMap<Context["client"], Map<string, string | null>>();
const ossReads = new WeakMap<Context["client"], SkillsIndex>();

function activeVersion(skill: CatalogSkill) {
  return skill.status === "active" && typeof skill.latest_version === "string"
    ? skill.latest_version
    : null;
}
export function observeCloudSkill(ctx: Pick<Context, "client">, skill: CatalogSkill) {
  let latest = cloudReads.get(ctx.client);
  if (!latest) {
    latest = new Map();
    cloudReads.set(ctx.client, latest);
  }
  latest.set(skill.id, activeVersion(skill));
}
export function observeRegistry(ctx: Pick<Context, "client">, index: SkillsIndex) {
  ossReads.set(ctx.client, index);
  return index;
}

async function checkInstalled(ctx: Context, source: SkillSource, offline: boolean) {
  const location = source === "oss" ? getSkillRegistryBaseUrl() : ctx.client.baseUrl;
  const installs = Object.entries(readSkillLock().skills).flatMap(([key, entry]) => {
    const id = source === "oss" ? (entry.canonicalName ?? key) : entry.remoteId;
    const current = source === "oss" ? entry.contentHash : entry.installedVersion;
    if (
      !id ||
      !validName(id) ||
      !current ||
      entry.pinnedVersion ||
      installedSource(entry) !== source ||
      (entry.sourceLocation && entry.sourceLocation !== location) ||
      (entry.scope === "project" && entry.projectRoot !== process.cwd())
    )
      return [];
    return [{ id, current, scope: entry.scope ?? "user", agent: entry.agent }];
  });
  if (!installs.length) return;
  const latest = new Map<string, string | null>();
  let index: Promise<SkillsIndex> | undefined;
  const signal = AbortSignal.timeout(timeoutMs);
  const ids = [...new Set(installs.map((entry) => entry.id))];
  const observed = source === "oss" ? ossReads.get(ctx.client) : undefined;
  const versions = source === "store" ? cloudReads.get(ctx.client) : undefined;
  // Keep existing update checks usable after renaming the public source.
  const cacheSource = source === "store" ? "cloud" : source;
  await runWithConcurrency(
    ids.map((id) => async () => {
      const digest = createHash("sha256")
        .update(JSON.stringify([cacheSource, location, id]))
        .digest("hex");
      const path = join(getConfigDir(), "skill-update-cache", digest + ".json");
      const cached = readJson(path);
      const fresh =
        typeof cached?.checkedAt === "number" &&
        Date.now() - cached.checkedAt >= 0 &&
        Date.now() - cached.checkedAt < maxAge;
      let revision = observed ? (observed.skills[id]?.contentHash ?? null) : versions?.get(id);
      if (
        revision === undefined &&
        fresh &&
        (typeof cached.revision === "string" || cached.revision === null)
      ) {
        latest.set(id, cached.revision);
        return;
      }
      try {
        if (revision === undefined) {
          if (offline || signal.aborted) return;
          if (source === "oss") {
            index ??= fetchSkillsIndex(timeoutMs, 1);
            revision = (await index).skills[id]?.contentHash ?? null;
          } else {
            const reply = await ctx.client.requestJson<{ success: boolean; data?: CatalogSkill }>({
              method: "GET",
              path: skillsPath(id),
              signal,
            });
            if (!reply?.success || reply.data?.id !== id) return;
            revision = activeVersion(reply.data);
          }
        }
        latest.set(id, revision);
        if (!fresh || cached.revision !== revision)
          writeJsonAtomic(path, { checkedAt: Date.now(), revision });
      } catch {
        // A secondary lookup or a read-only cache directory cannot fail the command.
      }
    }),
    3,
  );
  for (const scope of ["user", "project"] as const) {
    const outdated = installs.filter((entry) => {
      const revision = latest.get(entry.id);
      return (
        entry.scope === scope &&
        revision &&
        (source === "oss"
          ? revision !== entry.current
          : revision.localeCompare(entry.current, "en", { numeric: true }) > 0)
      );
    });
    if (!outdated.length) continue;
    const names = [...new Set(outdated.map((entry) => entry.id))].join(", ");
    const command = formatCommand(
      ctx.identity,
      `skill update --source ${source}${scope === "project" ? " --scope project" : ""}`,
    );
    ctx.output.warning({
      code: "SKILL_UPDATE_AVAILABLE",
      message: {
        "en-US": `Updates available for ${names}. Run ${command}.`,
        "zh-CN": `${names} 有更新，可运行 ${command}。`,
      },
      details: {
        source,
        scope,
        update_command: command,
        skills: outdated.map(({ id, current, agent }) => ({
          skill_code: id,
          agent,
          current,
          latest: latest.get(id),
        })),
      },
    });
  }
}

export function defineSkillCommand<F extends FlagsDef, Prepared = undefined>({
  updateCheck,
  localDryRun,
  ...command
}: Command<F, Prepared> & {
  updateCheck?: "oss" | "offline" | "update";
  localDryRun?: boolean;
}): Command<F, Prepared> {
  return defineCommand({
    ...command,
    resolveApiTarget(target) {
      const { flags, settings, localize, output, baseUrl, workspaceId } = target;
      const selection: Selection = flags as Selection;
      const combined = updateCheck === "update" && combinesSources(selection);
      const source = combined ? "store" : skillSource(selection);
      const host = workspaceApiSite(target);
      // Only matching store installations require a workspace and key. Keep the
      // international fallback below so it can still explain the OSS-only run.
      if (
        combined &&
        host !== "international" &&
        !selectedEntries({ ...selection, source: "store" }).length
      )
        return { flags: { ...flags, source: "oss" } };
      // A configured proxy owns its routes. Never retry API errors on another origin.
      if (host === "unknown") return;
      if (host === "international") {
        // Only add with MCP enabled needs optional credentials for an OSS package.
        if (source === "oss") {
          output.warning({
            code: "SKILL_MCP_SKIPPED",
            message: {
              "en-US":
                "MCP OpenAPI is unavailable on international sites. Skipping MCP dependency checks and activation for this OSS install.",
              "zh-CN":
                "国际站暂不支持 MCP OpenAPI。本次仅安装 OSS Skill，跳过 MCP 依赖检查和开通。",
            },
          });
          return { flags: { ...flags, withMcp: false } };
        }
        if (
          selection.code !== undefined ||
          selection.source === "store" ||
          selection.type?.toLowerCase() === "private"
        ) {
          throw new BailianError(
            localize({
              "en-US":
                "Skill OpenAPI is unavailable on international sites. Omit --source store and --type private to browse public OSS skills. Use --name with an OSS skill name instead of --code.",
              "zh-CN":
                "国际站暂不支持 Skill OpenAPI。请省略 --source store 和 --type private 浏览公开 OSS Skill，指定单个 Skill 时请用 --name 传入 OSS 名称，不能使用 --code。",
            }),
            ExitCode.USAGE,
          );
        }
        output.warning({
          code: "SKILL_OSS_FALLBACK",
          message: {
            "en-US":
              "Skill OpenAPI is unavailable on international sites. Using the public OSS registry.",
            "zh-CN": "国际站暂不支持 Skill OpenAPI，已改用公开 OSS Registry。",
          },
        });
        return { flags: { ...flags, source: "oss" } };
      }
      if (localDryRun && settings.dryRun) return;
      return {
        resolveBaseUrl() {
          const id = selection.workspaceId ?? workspaceId;
          if (id !== undefined) return source === "oss" ? mcpBaseUrl(id) : skillBaseUrl(id);
          if (isBeijingWorkspaceEndpoint(baseUrl)) return baseUrl;
          // An OSS package without MCP dependencies needs no workspace.
          if (source === "oss") return;
          throw new BailianError(
            localize({
              "en-US":
                "Cloud skills require a workspace endpoint. Pass --workspace-id, set BAILIAN_WORKSPACE_ID or workspace_id, or pass the workspace API Host as --base-url.",
              "zh-CN":
                "云端 Skill 需要工作空间专属地址。请传入 --workspace-id，配置 BAILIAN_WORKSPACE_ID 或 workspace_id，或用 --base-url 指定工作空间 API Host。",
            }),
            ExitCode.USAGE,
          );
        },
      };
    },
    async run(ctx) {
      try {
        await command.run(ctx);
        if (ctx.settings.dryRun) return;
        try {
          if (updateCheck === "update") {
            // Refresh the cache without querying installations outside the update scope.
            if (cloudReads.has(ctx.client)) await checkInstalled(ctx, "store", true);
            if (ossReads.has(ctx.client)) await checkInstalled(ctx, "oss", true);
            return;
          }
          const source = updateCheck === "oss" ? "oss" : skillSource(ctx.flags as Selection);
          const offline = updateCheck === "offline";
          const workspaceId = ctx.settings.workspaceId;
          const client =
            offline && source === "store" && workspaceId
              ? ctx.client.withDefaultBaseUrl(() => skillBaseUrl(workspaceId))
              : ctx.client;
          await checkInstalled({ ...ctx, client }, source, offline);
          // A combined list also observed the public index, even if the cloud catalog was empty.
          if (source === "store" && ossReads.has(ctx.client))
            await checkInstalled(ctx, "oss", offline);
        } catch {
          ctx.output.debug({
            "en-US": "Skill update check unavailable.",
            "zh-CN": "暂时无法检查 Skill 更新。",
          });
        }
      } finally {
        cloudReads.delete(ctx.client);
        ossReads.delete(ctx.client);
      }
    },
  });
}
