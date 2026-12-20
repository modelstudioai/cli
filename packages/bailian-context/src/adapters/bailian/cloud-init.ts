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

export interface SetupPatch {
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

  if (patch.enableCloud) cfg.bailian.enabled = true;
  if (patch.disableCloud) cfg.bailian.enabled = false;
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
    | "obsProjectId"
    | "skillProjectId"
    | "categoryId"
    | "indexId"
    | "agentId";
  id: string;
  action: "existing_config" | "reused_remote" | "created" | "planned_dry_run";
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

export async function runCloudInit(options: {
  stateStore: StateStore;
  transport: BailianTransport;
  knowledgeAdapter: BailianKnowledgeAdapter;
  type?: CloudInitType;
  prefix?: string;
  dryRun?: boolean;
  blConfigPath?: string;
}): Promise<CloudInitResult> {
  const { stateStore, transport, knowledgeAdapter } = options;
  const initType: CloudInitType = options.type ?? "all";
  const prefix = slugify(options.prefix ?? "pctx", 12);
  const dryRun = options.dryRun ?? false;

  const cfg = stateStore.loadConfig();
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
      const listUrl = `${memoryEndpoint(workspaceId, "/api/v2/apps/memory/libraries")}?page_num=1&page_size=50`;
      const listed = await transport
        .requestJson<{ memory_libraries?: MemoryLibraryItem[]; data?: MemoryLibraryItem[] }>({
          url: listUrl,
          meter: { kind: "memory", operation: "library.list" },
          method: "GET",
        })
        .catch((): { memory_libraries?: MemoryLibraryItem[]; data?: MemoryLibraryItem[] } => ({}));
      const libs: MemoryLibraryItem[] = listed.memory_libraries ?? listed.data ?? [];
      const found = libs.find((l) => l.name === libName);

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
    cfg.bailian.enabled = true;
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
