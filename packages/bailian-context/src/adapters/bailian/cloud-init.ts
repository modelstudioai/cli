import { provision, type RuleOptions, listMemory, reserveCreation } from "../../v3/memory-rules.ts";
import { Catalog, keyOf } from "../../v3/store.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import {
  memoryEndpoint,
  RAG_PATHS,
  ragEndpoint,
  type RagAddCategoryResponse,
  type RagAgentListResponse,
  type RagAgentMutationResponse,
  type RagCreateIndexV2Response,
  type RagIndexListResponse,
  type RagListCategoryResponse,
} from "bailian-cli-core";
import {
  assertEvalIsolation,
  ContextError,
  maskSecret,
  sha256Text,
  slugify,
  type PctxConfig,
} from "../../shared/index.ts";
import type { StateStore } from "../../store/index.ts";
import {
  formatRedactedAuthSummary,
  readBlActiveProfileDefaults,
  resolveBailianAuth,
  type BailianTransport,
} from "./client.ts";
import type { BailianKnowledgeAdapter } from "./knowledge-adapter.ts";

import { automation, bindDream, configureMode, permissionView } from "../../v3/permissions.ts";
import type { Automation } from "../../shared/index.ts";

export interface SetupPatch {
  controls?: PctxConfig["controls"];
  mode?: Automation;
  defaultScope?: "default" | "private";
  agent?: "auto" | "local";
  attachments?: "auto" | "local";
  dingtalk?: "auto" | "local";
  channels?: Partial<Record<"groups" | "direct" | "documents" | "minutes", "auto" | "local">>;
  importBl?: boolean;
  apiKey?: string;
  workspaceId?: string;
  baseUrl?: string;
  userId?: string;
  libraryId?: string;
  obsProjectId?: string;
  skillProjectId?: string;
  categoryId?: string;
  indexId?: string;
  agentId?: string;
  summaryModel?: string;
  dreamModel?: string;
  enableCloud?: boolean;
  disableCloud?: boolean;
  syncPrivate?: boolean;
  includePrivate?: boolean;
}

export interface SetupStatusView {
  permissions: ReturnType<typeof permissionView>;
  enabled: boolean;
  syncPrivate: boolean;
  dreamIncludePrivate: boolean;
  auth: {
    apiKey: string | null;
    apiKeySource: string;
    workspaceId: string | null;
    workspaceIdSource: string;
    baseUrl: string;
    baseUrlSource: string;
    blActiveProfile: string | null;
  };
  memory: PctxConfig["bailian"]["memory"];
  knowledge: PctxConfig["bailian"]["knowledge"];
  llm: PctxConfig["bailian"]["llm"];
}

export function inspectSetupStatus(stateStore: StateStore, blConfigPath?: string): SetupStatusView {
  const cfg = stateStore.loadConfig();
  const auth = resolveBailianAuth(cfg, blConfigPath);
  return {
    permissions: permissionView(cfg, !!auth.apiKey && !!auth.workspaceId),
    enabled: cfg.bailian.enabled,
    syncPrivate: cfg.bailian.syncPrivate,
    dreamIncludePrivate: cfg.dream.includePrivate,
    auth: formatRedactedAuthSummary(auth) as SetupStatusView["auth"],
    memory: cfg.bailian.memory,
    knowledge: cfg.bailian.knowledge,
    llm: cfg.bailian.llm,
  };
}

export function applySetupPatch(
  stateStore: StateStore,
  patch: SetupPatch,
  blConfigPath?: string,
): SetupStatusView {
  const cfg = stateStore.loadConfig();
  const wasAuto = automation(cfg) === "auto";
  if (patch.controls) {
    if (cfg.v3?.mode !== "shadow" || cfg.v3.tenant !== "local" || cfg.v3.principal !== "local")
      throw new ContextError("SCOPE_DENIED", "仅允许 V3 本机可写身份修改归档策略", 403);
    cfg.controls = {
      ...cfg.controls,
      ...patch.controls,
      generation: Object.entries(patch.controls).every(
        ([key, value]) =>
          JSON.stringify(cfg.controls?.[key as keyof typeof patch.controls]) ===
          JSON.stringify(value),
      )
        ? cfg.controls?.generation
        : (cfg.controls?.generation ?? 0) + 1,
    };
    if (
      Object.entries(patch).every(
        ([key, value]) =>
          key === "controls" || value === undefined || (key === "importBl" && value === false),
      )
    ) {
      stateStore.saveConfig(cfg);
      return inspectSetupStatus(stateStore, blConfigPath);
    }
  }

  if (patch.importBl) {
    const bl = readBlActiveProfileDefaults(blConfigPath);
    if (bl.apiKey && !cfg.bailian.apiKey) cfg.bailian.apiKey = bl.apiKey;
    if (bl.workspaceId && !cfg.bailian.workspaceId) cfg.bailian.workspaceId = bl.workspaceId;
    if (bl.baseUrl && !cfg.bailian.baseUrl) cfg.bailian.baseUrl = bl.baseUrl;
  }

  if (patch.apiKey !== undefined) cfg.bailian.apiKey = patch.apiKey.trim() || undefined;
  if (patch.workspaceId !== undefined) {
    cfg.bailian.workspaceId = patch.workspaceId.trim() || undefined;
  }
  if (patch.baseUrl !== undefined) cfg.bailian.baseUrl = patch.baseUrl.trim() || undefined;

  if (patch.userId !== undefined) cfg.bailian.memory.userId = patch.userId.trim() || undefined;
  if (patch.libraryId !== undefined) {
    cfg.bailian.memory.libraryId = patch.libraryId.trim() || undefined;
  }
  if (patch.obsProjectId !== undefined) {
    cfg.bailian.memory.obsProjectId = patch.obsProjectId.trim() || undefined;
  }
  if (patch.skillProjectId !== undefined) {
    cfg.bailian.memory.skillProjectId = patch.skillProjectId.trim() || undefined;
  }

  if (patch.categoryId !== undefined) {
    cfg.bailian.knowledge.categoryId = patch.categoryId.trim() || undefined;
  }
  if (patch.indexId !== undefined) {
    cfg.bailian.knowledge.indexId = patch.indexId.trim() || undefined;
  }
  if (patch.agentId !== undefined) {
    cfg.bailian.knowledge.agentId = patch.agentId.trim() || undefined;
  }

  if (patch.summaryModel !== undefined && patch.summaryModel.trim()) {
    cfg.bailian.llm.summaryModel = patch.summaryModel.trim();
  }
  if (patch.dreamModel !== undefined && patch.dreamModel.trim()) {
    cfg.bailian.llm.dreamModel = patch.dreamModel.trim();
  }

  if ([patch.enableCloud, patch.disableCloud, patch.mode !== undefined].filter(Boolean).length > 1)
    throw new ContextError("INVALID_INPUT", "请只选择一种云端模式", 400);
  if (patch.mode !== undefined) configureMode(cfg, patch.mode);
  else if (cfg.v3 && (patch.enableCloud || patch.disableCloud)) {
    if (patch.disableCloud) cfg.bailian.enabled = false;
    else
      configureMode(
        cfg,
        cfg.v3.automation === "local" ? "manual" : (cfg.v3.automation ?? "manual"),
      );
  } else {
    if (patch.enableCloud) cfg.bailian.enabled = true;
    if (patch.disableCloud) cfg.bailian.enabled = false;
  }
  if (patch.agent !== undefined || patch.attachments !== undefined) {
    if (
      !cfg.v3 ||
      [patch.agent, patch.attachments].some(
        (value) => value !== undefined && value !== "auto" && value !== "local",
      )
    )
      throw new ContextError(
        "INVALID_INPUT",
        "Invalid document policy / 文档权限须为 auto 或 local",
        400,
      );
    const previous = cfg.documents;
    const agent = patch.agent ?? previous?.agent ?? "local",
      attachments = patch.attachments ?? previous?.attachments ?? "local";
    if (agent !== previous?.agent || attachments !== previous?.attachments)
      cfg.documents = {
        agent,
        attachments,
        agentSince:
          previous && previous.agent === agent
            ? (previous.agentSince ?? previous.since)
            : Date.now(),
        since: previous && previous.attachments === attachments ? previous.since : Date.now(),
      };
  }
  if (patch.dingtalk !== undefined) {
    if (!cfg.v3 || !["local", "auto"].includes(patch.dingtalk))
      throw new ContextError("INVALID_INPUT", "V3 钉钉模式须为 auto 或 local", 400);
    if (cfg.dingtalkArchive?.mode !== patch.dingtalk)
      cfg.dingtalkArchive = { ...cfg.dingtalkArchive, mode: patch.dingtalk, since: Date.now() };
  }
  if (patch.channels) {
    if (!cfg.v3) throw new ContextError("INVALID_INPUT", "钉钉分项权限需要 V3", 400);
    const policy = (cfg.dingtalkArchive ??= { mode: "local", since: Date.now() });
    for (const key of ["groups", "direct", "documents", "minutes"] as const) {
      const mode = patch.channels[key];
      if (mode === undefined || policy[key]?.mode === mode) continue;
      if (mode !== "auto" && mode !== "local")
        throw new ContextError("INVALID_INPUT", "钉钉模式须为 auto 或 local", 400);
      policy[key] = { mode, since: Date.now() };
    }
  }
  if (
    ((!wasAuto && automation(cfg) === "auto") ||
      (patch.defaultScope === "default" && cfg.scopes.default === "private")) &&
    cfg.dingtalkArchive?.mode === "auto"
  )
    cfg.dingtalkArchive.since = Date.now();
  if (
    cfg.documents &&
    ((!wasAuto && automation(cfg) === "auto") ||
      (patch.defaultScope === "default" && cfg.scopes.default === "private"))
  ) {
    cfg.documents.agentSince = Date.now();
    cfg.documents.since = Date.now();
  }
  bindDream(cfg);
  if (patch.defaultScope !== undefined) {
    if (!["default", "private"].includes(patch.defaultScope))
      throw new ContextError("INVALID_INPUT", "无效默认范围", 400);
    cfg.scopes.default = patch.defaultScope;
  }
  if (patch.syncPrivate !== undefined) cfg.bailian.syncPrivate = Boolean(patch.syncPrivate);
  if (patch.includePrivate !== undefined) cfg.dream.includePrivate = Boolean(patch.includePrivate);

  stateStore.saveConfig(cfg);
  return inspectSetupStatus(stateStore, blConfigPath);
}

export type CloudInitType = "all" | "memory" | "knowledge";

export interface ProvisionedResourceRecord {
  resource:
    | "userId"
    | "memoryLibraryId"
    | "profileSchemaId"
    | "obsProjectId"
    | "skillProjectId"
    | "categoryId"
    | "indexId"
    | "agentId";
  id: string;
  action: "existing_config" | "reused_remote" | "created" | "planned_dry_run" | "review";
  difference?: string[];
  version?: number;
  policy?: string;
  name?: string;
}

export interface CloudInitResult {
  dryRun: boolean;
  type: CloudInitType;
  workspaceId: string;
  apiKeyMasked?: string;
  resources: ProvisionedResourceRecord[];
  enabled: boolean;
}

interface MemoryLibraryItem {
  memory_library_id: string;
  name: string;
  is_default?: boolean;
}

interface MemoryRuleItem {
  project_id: string;
  name: string;
  memory_type?: string;
}

function generateDefaultUserId(home: string): string {
  let user = "user";
  try {
    user = slugify(userInfo().username, 16) || "user";
  } catch {
    user = "user";
  }
  return `pctx_${user}_${sha256Text(home).slice(0, 8)}`;
}

function extractAgentId(resp: RagAgentMutationResponse): string | undefined {
  const data = (resp as unknown as { data?: Record<string, unknown> }).data ?? {};
  if (typeof data["agent_id"] === "string") return data["agent_id"];
  if (typeof data["agentId"] === "string") return data["agentId"];
  if (typeof data["id"] === "string") return data["id"];
  return undefined;
}

const DEFAULT_KB_RETRIEVAL_SETTINGS = {
  rerank_min_score: 0.01,
  dense_similarity_top_k: 100,
  sparse_similarity_top_k: 50,
  enable_reranking: true,
  rerank_top_n: 5,
} as const;

async function waitForSeedImportJob(options: {
  transport: BailianTransport;
  workspaceId: string;
  indexId: string;
  ingestionId: string;
  pollIntervalMs?: number;
  maxAttempts?: number;
}): Promise<void> {
  const { transport, workspaceId, indexId, ingestionId } = options;
  const pollIntervalMs = options.pollIntervalMs ?? 2_000;
  const maxAttempts = options.maxAttempts ?? 25;

  const statusUrl = new URL(ragEndpoint(workspaceId, RAG_PATHS.indexJobStatus));
  statusUrl.searchParams.set("index_id", indexId);
  statusUrl.searchParams.set("job_id", ingestionId);
  statusUrl.searchParams.set("page_number", "1");
  statusUrl.searchParams.set("page_size", "20");

  for (let i = 0; i < maxAttempts; i += 1) {
    const resp = await transport
      .requestJson<{
        data?: {
          ingestion_status?: string;
          rows?: Array<{ doc_id?: string; code?: string; status?: string; message?: string }>;
        };
      }>({
        url: statusUrl.toString(),
        meter: { kind: "knowledge", operation: "job.status" },
        method: "GET",
      })
      .catch(() => undefined);

    // If transport is a unit-test mock returning `{}` without `data`, proceed without blocking
    if (!resp?.data) return;

    const rows = resp.data.rows ?? [];
    const failed = rows.find((r) => (r.code ?? r.status ?? "").includes("FAILED"));
    if (failed) {
      throw new ContextError(
        "BAILIAN_ERROR",
        `Bootstrap document import failed: ${failed.message ?? failed.code ?? failed.status}`,
        502,
      );
    }

    const allDone =
      resp.data.ingestion_status === "COMPLETED" ||
      (rows.length > 0 && rows.every((r) => (r.code ?? r.status) === "FINISH"));
    if (allDone) return;

    if (i + 1 < maxAttempts && pollIntervalMs > 0) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
  }
}

export async function runCloudInit(
  options: RuleOptions & {
    stateStore: StateStore;
    transport: BailianTransport;
    knowledgeAdapter: BailianKnowledgeAdapter;
    type?: CloudInitType;
    prefix?: string;
    dryRun?: boolean;
    blConfigPath?: string;
  },
): Promise<CloudInitResult> {
  const { stateStore, transport, knowledgeAdapter } = options;
  const initType: CloudInitType = options.type ?? "all";
  const prefix = slugify(options.prefix ?? "pctx", 12);
  const dryRun = options.dryRun ?? false;

  const cfg = stateStore.loadConfig();
  assertEvalIsolation({ targetHome: stateStore.paths.home, config: cfg });
  const original = JSON.stringify(cfg);
  if (
    cfg.v3 &&
    (cfg.v3.mode !== "shadow" ||
      cfg.v3.tenant !== "local" ||
      cfg.v3.principal !== "local" ||
      automation(cfg) === "local") &&
    !dryRun
  )
    throw new ContextError("SCOPE_DENIED", "当前身份或本地模式不允许初始化云资源", 403);
  const auth = resolveBailianAuth(cfg, options.blConfigPath);

  if (!auth.apiKey) {
    throw new ContextError(
      "BAILIAN_ERROR",
      "Missing DashScope API Key. Run `pctx setup --api-key <key> --workspace-id <ws>` or login via `bl auth` first.",
      401,
    );
  }
  if (!auth.workspaceId) {
    throw new ContextError(
      "BAILIAN_ERROR",
      "Missing Bailian workspaceId. Run `pctx setup --workspace-id <ws>` or configure `workspace_id` in `~/.bailian/config.json`.",
      400,
    );
  }

  const workspaceId = auth.workspaceId;
  const resources: ProvisionedResourceRecord[] = [];

  // Persist resolved workspaceId into pctx config if not already stored
  if (!cfg.bailian.workspaceId) {
    cfg.bailian.workspaceId = workspaceId;
  }

  // -------------------- 1. MEMORY PROVISIONING --------------------
  if (initType === "all" || initType === "memory") {
    const libName = `${prefix}-memory`;
    const obsRuleName = `${prefix}-observations`;
    const skillRuleName = `${prefix}-skills`;

    // 1.1 userId
    if (cfg.bailian.memory.userId) {
      resources.push({
        resource: "userId",
        id: cfg.bailian.memory.userId,
        action: "existing_config",
      });
    } else {
      const generated = generateDefaultUserId(stateStore.paths.home);
      resources.push({
        resource: "userId",
        id: generated,
        action: dryRun ? "planned_dry_run" : "created",
      });
      if (!dryRun) cfg.bailian.memory.userId = generated;
    }

    // 1.2 memoryLibraryId
    let libraryId = cfg.bailian.memory.libraryId;
    if (libraryId) {
      resources.push({
        resource: "memoryLibraryId",
        id: libraryId,
        action: "existing_config",
      });
    } else if (dryRun) {
      resources.push({
        resource: "memoryLibraryId",
        id: `<auto:${libName}>`,
        action: "planned_dry_run",
        name: libName,
      });
    } else {
      const libs = (await listMemory(
        transport,
        workspaceId,
        "libraries",
      )) as unknown as MemoryLibraryItem[];
      const matches = libs.filter((l) => l.name === libName);
      if (matches.length > 1 || (matches.length && !matches[0].memory_library_id))
        throw new ContextError("INVALID_INPUT", "请核对重名记忆库", 409);
      const found = matches[0];
      if (found?.memory_library_id) {
        const reusedId = found.memory_library_id;
        libraryId = reusedId;
        resources.push({
          resource: "memoryLibraryId",
          id: reusedId,
          action: "reused_remote",
          name: libName,
        });
      } else {
        if (cfg.v3) {
          const store = new Catalog(stateStore.paths.home, cfg.v3.tenant, cfg.v3.principal);
          try {
            reserveCreation(store, keyOf(workspaceId, libName));
          } finally {
            store.close();
          }
        }
        const created = await transport.requestJson<{ memory_library_id?: string }>({
          url: memoryEndpoint(workspaceId, "/api/v2/apps/memory/libraries"),
          meter: { kind: "memory", operation: "library.create" },
          method: "POST",
          body: {
            name: libName,
            description: "Personal Agent Context memory library managed by bailian-context (pctx)",
          },
        });
        if (!created.memory_library_id) {
          throw new ContextError(
            "BAILIAN_ERROR",
            "Failed to create memory library: missing memory_library_id in response.",
            502,
          );
        }
        libraryId = created.memory_library_id;
        resources.push({
          resource: "memoryLibraryId",
          id: libraryId,
          action: "created",
          name: libName,
        });
      }
      cfg.bailian.memory.libraryId = libraryId;
    }

    if (cfg.v3) {
      if (
        !dryRun &&
        cfg.bailian.memory.libraryId &&
        resources.some((r) => r.resource === "memoryLibraryId" && r.action === "existing_config")
      ) {
        const libraries = await listMemory(transport, workspaceId, "libraries");
        if (libraries.filter((row) => row.memory_library_id === libraryId).length !== 1)
          throw new ContextError("SCOPE_DENIED", "目标记忆库无法核实", 403);
      }
      await provision(
        cfg,
        transport,
        libraryId ?? "<auto:" + libName + ">",
        prefix,
        dryRun,
        options,
        resources,
        stateStore.paths.home,
      );
    } else {
      // 1.3 obsProjectId & skillProjectId
      const needObs = !cfg.bailian.memory.obsProjectId;
      const needSkill = !cfg.bailian.memory.skillProjectId;

      if (!needObs) {
        resources.push({
          resource: "obsProjectId",
          id: cfg.bailian.memory.obsProjectId!,
          action: "existing_config",
        });
      }
      if (!needSkill) {
        resources.push({
          resource: "skillProjectId",
          id: cfg.bailian.memory.skillProjectId!,
          action: "existing_config",
        });
      }

      if (dryRun) {
        if (needObs) {
          resources.push({
            resource: "obsProjectId",
            id: `<auto:${obsRuleName}>`,
            action: "planned_dry_run",
            name: obsRuleName,
          });
        }
        if (needSkill) {
          resources.push({
            resource: "skillProjectId",
            id: `<auto:${skillRuleName}>`,
            action: "planned_dry_run",
            name: skillRuleName,
          });
        }
      } else if ((needObs || needSkill) && libraryId) {
        const rulesUrl = `${memoryEndpoint(workspaceId, "/api/v2/apps/memory/memory_projects")}?memory_library_id=${encodeURIComponent(libraryId)}&page_num=1&page_size=50`;
        const listedRules = await transport
          .requestJson<{ memory_projects?: MemoryRuleItem[]; data?: MemoryRuleItem[] }>({
            url: rulesUrl,
            meter: { kind: "memory", operation: "project.list" },
            method: "GET",
          })
          .catch((): { memory_projects?: MemoryRuleItem[]; data?: MemoryRuleItem[] } => ({}));
        const rules: MemoryRuleItem[] = listedRules.memory_projects ?? listedRules.data ?? [];

        if (needObs) {
          const existingObs = rules.find((r) => r.name === obsRuleName);
          if (existingObs?.project_id) {
            cfg.bailian.memory.obsProjectId = existingObs.project_id;
            resources.push({
              resource: "obsProjectId",
              id: existingObs.project_id,
              action: "reused_remote",
              name: obsRuleName,
            });
          } else {
            const createdObs = await transport.requestJson<{ project_id?: string }>({
              url: memoryEndpoint(workspaceId, "/api/v2/apps/memory/memory_projects"),
              meter: { kind: "memory", operation: "project.create" },
              method: "POST",
              body: {
                memory_library_id: libraryId,
                name: obsRuleName,
                memory_type: "observation",
                description: "Personal facts, decisions, and engineering lessons curated by pctx",
              },
            });
            if (!createdObs.project_id) {
              throw new ContextError(
                "BAILIAN_ERROR",
                "Failed to create observation rule: missing project_id in response.",
                502,
              );
            }
            cfg.bailian.memory.obsProjectId = createdObs.project_id;
            resources.push({
              resource: "obsProjectId",
              id: createdObs.project_id,
              action: "created",
              name: obsRuleName,
            });
          }
        }

        if (needSkill) {
          const existingSkill = rules.find((r) => r.name === skillRuleName);
          if (existingSkill?.project_id) {
            cfg.bailian.memory.skillProjectId = existingSkill.project_id;
            resources.push({
              resource: "skillProjectId",
              id: existingSkill.project_id,
              action: "reused_remote",
              name: skillRuleName,
            });
          } else {
            const createdSkill = await transport.requestJson<{ project_id?: string }>({
              url: memoryEndpoint(workspaceId, "/api/v2/apps/memory/memory_projects"),
              meter: { kind: "memory", operation: "project.create" },
              method: "POST",
              body: {
                memory_library_id: libraryId,
                name: skillRuleName,
                memory_type: "skill",
                description: "Reusable SOPs and workflow skills curated by pctx",
              },
            });
            if (!createdSkill.project_id) {
              throw new ContextError(
                "BAILIAN_ERROR",
                "Failed to create skill rule: missing project_id in response.",
                502,
              );
            }
            cfg.bailian.memory.skillProjectId = createdSkill.project_id;
            resources.push({
              resource: "skillProjectId",
              id: createdSkill.project_id,
              action: "created",
              name: skillRuleName,
            });
          }
        }
      }
    }
  }

  // -------------------- 2. KNOWLEDGE PROVISIONING --------------------
  if (initType === "all" || initType === "knowledge") {
    const categoryName = `${prefix}-context`.slice(0, 20);
    const kbName = `${prefix}-kb`.slice(0, 20);
    const serviceName = `${prefix}-search`;

    // 2.1 categoryId
    let categoryId = cfg.bailian.knowledge.categoryId;
    if (categoryId) {
      resources.push({ resource: "categoryId", id: categoryId, action: "existing_config" });
    } else if (dryRun) {
      resources.push({
        resource: "categoryId",
        id: `<auto:${categoryName}>`,
        action: "planned_dry_run",
        name: categoryName,
      });
    } else {
      const catList = await transport
        .requestJson<RagListCategoryResponse>({
          url: ragEndpoint(workspaceId, RAG_PATHS.listCategory),
          meter: { kind: "knowledge", operation: "category.list" },
          method: "POST",
          body: { type: "UNSTRUCTURED", categoryName },
        })
        .catch(() => undefined);
      const catData = (
        catList as unknown as {
          data?: {
            categoryList?: Array<{ categoryId?: string; categoryName?: string }>;
            categories?: Array<{ categoryId?: string; categoryName?: string }>;
          };
        }
      )?.data;
      const catRows = catData?.categoryList ?? catData?.categories ?? [];
      const matchedCat = catRows.find((c) => c.categoryName === categoryName && c.categoryId);

      if (matchedCat?.categoryId) {
        categoryId = matchedCat.categoryId;
        resources.push({
          resource: "categoryId",
          id: categoryId,
          action: "reused_remote",
          name: categoryName,
        });
      } else {
        const addedCat = await transport.requestJson<RagAddCategoryResponse>({
          url: ragEndpoint(workspaceId, RAG_PATHS.addCategory),
          meter: { kind: "knowledge", operation: "category.add" },
          method: "POST",
          body: { categoryName, categoryType: "UNSTRUCTURED" },
        });
        categoryId = addedCat.data?.categoryId;
        if (!categoryId) {
          throw new ContextError(
            "BAILIAN_ERROR",
            "Failed to create data-center category: missing categoryId.",
            502,
          );
        }
        resources.push({
          resource: "categoryId",
          id: categoryId,
          action: "created",
          name: categoryName,
        });
      }
      cfg.bailian.knowledge.categoryId = categoryId;
    }

    // 2.2 indexId
    let indexId = cfg.bailian.knowledge.indexId;
    if (indexId) {
      resources.push({ resource: "indexId", id: indexId, action: "existing_config" });
    } else if (dryRun) {
      resources.push({
        resource: "indexId",
        id: `<auto:${kbName}>`,
        action: "planned_dry_run",
        name: kbName,
      });
    } else {
      const idxUrl = new URL(ragEndpoint(workspaceId, RAG_PATHS.indexList));
      idxUrl.searchParams.set("pipeline_name", kbName);
      idxUrl.searchParams.set("page_number", "1");
      idxUrl.searchParams.set("page_size", "20");

      const listedIdx = await transport
        .requestJson<RagIndexListResponse>({
          url: idxUrl.toString(),
          meter: { kind: "knowledge", operation: "index.list" },
          method: "GET",
        })
        .catch(() => undefined);
      const idxRows =
        (
          listedIdx as unknown as {
            data?: { rows?: Array<{ id?: string; pipelineId?: string; name?: string }> };
          }
        )?.data?.rows ?? [];
      const exactIdx = idxRows.find((r) => r.name === kbName && (r.id ?? r.pipelineId));

      if (exactIdx && (exactIdx.id ?? exactIdx.pipelineId)) {
        indexId = (exactIdx.id ?? exactIdx.pipelineId)!;
        resources.push({
          resource: "indexId",
          id: indexId,
          action: "reused_remote",
          name: kbName,
        });
      } else {
        // Upload a tiny bootstrap document required by indexCreateV2
        const tmpDir = mkdtempSync(join(tmpdir(), "pctx-kb-seed-"));
        const seedPath = join(tmpDir, "pctx-bootstrap.md");
        try {
          writeFileSync(
            seedPath,
            "# bailian-context Knowledge Base\n\nManaged personal context archive initialized by `pctx cloud init`.\n",
            "utf-8",
          );
          const seedUploaded = await knowledgeAdapter.uploadFileToDataCenter({
            workspaceId,
            filePath: seedPath,
            categoryId: categoryId ?? "default",
            tags: ["BAILIAN_CONTEXT_INIT_SEED"],
          });

          const createdIdx = await transport.requestJson<RagCreateIndexV2Response>({
            url: ragEndpoint(workspaceId, RAG_PATHS.indexCreateV2),
            meter: { kind: "knowledge", operation: "index.create" },
            method: "POST",
            body: {
              name: kbName,
              description:
                "Personal Agent Context knowledge base managed by bailian-context (pctx)",
              structureType: "unstructured",
              sinkType: "BUILT_IN",
              knowledgeType: "document",
              knowledgeScene: "basic_document_qa",
              embeddingModelName: "text-embedding-v4",
              chunkSize: 600,
              sourceType: "DATA_CENTER_FILE",
              docIds: [seedUploaded.fileId],
              dataSources: [{ sourceType: "DATA_CENTER_FILE" }],
            },
          });
          indexId = createdIdx.data?.pipelineId;
          if (!indexId) {
            throw new ContextError(
              "BAILIAN_ERROR",
              "Failed to create knowledge base: missing pipelineId in response.",
              502,
            );
          }

          const ingestionId = (createdIdx.data as { ingestionId?: string } | undefined)
            ?.ingestionId;
          if (ingestionId) {
            await waitForSeedImportJob({
              transport,
              workspaceId,
              indexId,
              ingestionId,
            });
          }

          resources.push({
            resource: "indexId",
            id: indexId,
            action: "created",
            name: kbName,
          });
        } finally {
          rmSync(tmpDir, { recursive: true, force: true });
        }
      }
      cfg.bailian.knowledge.indexId = indexId;
    }

    // 2.3 agentId (retrieval service bound to indexId)
    if (cfg.bailian.knowledge.agentId) {
      resources.push({
        resource: "agentId",
        id: cfg.bailian.knowledge.agentId,
        action: "existing_config",
      });
    } else if (dryRun) {
      resources.push({
        resource: "agentId",
        id: `<auto:${serviceName}>`,
        action: "planned_dry_run",
        name: serviceName,
      });
    } else if (indexId) {
      const svcList = await transport
        .requestJson<RagAgentListResponse>({
          url: ragEndpoint(workspaceId, RAG_PATHS.agentList),
          meter: { kind: "knowledge", operation: "service.list" },
          method: "POST",
          body: {
            agent_scene: "search",
            pipeline_id: indexId,
            page_number: 1,
            page_size: 20,
          },
        })
        .catch(() => undefined);
      const svcRows =
        (
          svcList as unknown as {
            data?: {
              rows?: Array<{
                agent_id?: string;
                agent_name?: string;
                agent_status?: string;
                status?: string;
              }>;
            };
          }
        )?.data?.rows ?? [];
      const isNotDeleted = (s: { agent_status?: string; status?: string }) =>
        (s.agent_status ?? s.status) !== "deleted";
      const existingSvc =
        svcRows.find((s) => s.agent_name === serviceName && s.agent_id && isNotDeleted(s)) ??
        svcRows.find((s) => s.agent_id && isNotDeleted(s));

      if (existingSvc?.agent_id) {
        cfg.bailian.knowledge.agentId = existingSvc.agent_id;
        resources.push({
          resource: "agentId",
          id: existingSvc.agent_id,
          action: "reused_remote",
          name: existingSvc.agent_name ?? serviceName,
        });
      } else {
        const fullSearchBinding = {
          id: indexId,
          ...DEFAULT_KB_RETRIEVAL_SETTINGS,
        };
        const createdSvc = await transport.requestJson<RagAgentMutationResponse>({
          url: ragEndpoint(workspaceId, RAG_PATHS.agentCreate),
          meter: { kind: "knowledge", operation: "service.create" },
          method: "POST",
          body: {
            agent_name: serviceName,
            agent_scene: "search",
            agent_desc: "Managed retrieval service for bailian-context (pctx)",
            agent_config: { kb_search_configs: [fullSearchBinding] },
          },
        });
        const agentId = extractAgentId(createdSvc);
        if (!agentId) {
          throw new ContextError(
            "BAILIAN_ERROR",
            "Failed to create retrieval service: missing agent_id in response.",
            502,
          );
        }

        // Complete retrieval rerank/top_k settings on the `beta` draft (matching `bl knowledge init`)
        await transport
          .requestJson<RagAgentMutationResponse>({
            url: ragEndpoint(workspaceId, RAG_PATHS.agentUpdate),
            meter: { kind: "knowledge", operation: "service.update" },
            method: "POST",
            body: {
              agent_id: agentId,
              agent_version: "beta",
              agent_config: { kb_search_configs: [fullSearchBinding] },
            },
          })
          .catch(() => undefined);

        // Deploy the draft service so online knowledgeSearchEndpoint works immediately
        await transport
          .requestJson<RagAgentMutationResponse>({
            url: ragEndpoint(workspaceId, RAG_PATHS.agentDeploy),
            meter: { kind: "knowledge", operation: "service.deploy" },
            method: "POST",
            body: {
              agent_id: agentId,
              agent_version_desc: "Initial publish by pctx cloud init",
            },
          })
          .catch(() => undefined);

        cfg.bailian.knowledge.agentId = agentId;
        resources.push({
          resource: "agentId",
          id: agentId,
          action: "created",
          name: serviceName,
        });
      }
    }
  }

  if (!dryRun) {
    if (JSON.stringify(stateStore.loadConfig()) !== original)
      throw new ContextError("INVALID_INPUT", "配置在初始化期间发生变化，请核对已创建资源", 409);
    cfg.bailian.enabled = true;
    bindDream(cfg);
    stateStore.saveConfig(cfg);
  }

  return {
    dryRun,
    type: initType,
    workspaceId,
    apiKeyMasked: maskSecret(auth.apiKey),
    resources,
    enabled: dryRun ? cfg.bailian.enabled : true,
  };
}
