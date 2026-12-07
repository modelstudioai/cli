import {
  memoryAddAsyncPath,
  memoryEndpoint,
  memoryNodePath,
  memorySearchPath,
  memorySkillExportPath,
  type MemoryAddAsyncResponse,
  type MemoryAddRequest,
  type MemoryNode,
  type MemoryNodeUpdateRequest,
  type MemorySearchRequest,
  type MemorySearchResponse,
  type MemorySkillExportResponse,
} from "bailian-cli-core";
import { ContextError, type PctxConfig, type Scope } from "../../shared/index.ts";
import type {
  CloudSearchProvider,
  RetrievalCandidate,
  StashedFullItem,
} from "../../engine/index.ts";
import type { BailianTransport } from "./client.ts";

export interface AddCloudMemoryInput {
  content: string;
  summary: string;
  scope: Scope;
  source?: string;
  validFrom?: string;
  kind?: "observation" | "skill";
  skillName?: string;
  skillDescription?: string;
  skillTags?: string[];
}

export class BailianMemoryAdapter implements CloudSearchProvider {
  private readonly transport: BailianTransport;
  private readonly getConfig: () => PctxConfig;
  private readonly getWorkspaceId: () => string | undefined;

  constructor(options: {
    transport: BailianTransport;
    getConfig: () => PctxConfig;
    getWorkspaceId: () => string | undefined;
  }) {
    this.transport = options.transport;
    this.getConfig = options.getConfig;
    this.getWorkspaceId = options.getWorkspaceId;
  }

  isConfigured(): boolean {
    const cfg = this.getConfig();
    return Boolean(cfg.bailian.enabled && this.getWorkspaceId() && cfg.bailian.userId);
  }

  async searchMemory(
    query: string,
    scopes: readonly Scope[],
    topK: number,
  ): Promise<RetrievalCandidate[]> {
    const cfg = this.getConfig();
    const workspaceId = this.getWorkspaceId();
    const userId = cfg.bailian.userId;
    if (!cfg.bailian.enabled || !workspaceId || !userId) return [];

    // Private scope is strictly local-only and never queried/synced on cloud
    const cloudScopes = scopes.filter((s) => s !== "private");
    if (cloudScopes.length === 0) return [];

    const projectIds = [
      ...new Set(cloudScopes.flatMap((s) => cfg.bailian.scopeProjectIds[s] ?? [])),
    ];

    const body: MemorySearchRequest = {
      user_id: userId,
      messages: [{ role: "user", content: query }],
      top_k: topK,
      plan_version: cfg.bailian.planVersion,
      memory_types: ["observation", "skill"],
      ...(cfg.bailian.memoryLibraryId ? { memory_library_id: cfg.bailian.memoryLibraryId } : {}),
      ...(projectIds.length > 0 ? { project_ids: projectIds } : {}),
    };

    const url = memoryEndpoint(workspaceId, memorySearchPath());
    const resp = await this.transport.requestJson<MemorySearchResponse>({
      url,
      method: "POST",
      body,
    });

    const nodes = resp.memory_nodes ?? [];
    return nodes
      .map((node) => this.nodeToCandidate(node))
      .filter((item) => item.scope !== "private" && cloudScopes.includes(item.scope));
  }

  async addMemory(input: AddCloudMemoryInput): Promise<MemoryAddAsyncResponse | undefined> {
    const cfg = this.getConfig();
    const workspaceId = this.getWorkspaceId();
    const userId = cfg.bailian.userId;
    if (!cfg.bailian.enabled || !workspaceId || !userId) return undefined;
    if (input.scope === "private") {
      throw new ContextError("SCOPE_DENIED", "Private scope memories must stay local-only.", 403);
    }

    const projectId = cfg.bailian.scopeProjectIds[input.scope]?.[0];
    const body: MemoryAddRequest = {
      user_id: userId,
      custom_content: input.content.slice(0, 512),
      meta_data: {
        summary: input.summary,
        scope: input.scope,
        valid_from: input.validFrom ?? new Date().toISOString(),
        valid_until: null,
        superseded_by: null,
        source: input.source ?? "local:pctx",
      },
      ...(cfg.bailian.memoryLibraryId ? { memory_library_id: cfg.bailian.memoryLibraryId } : {}),
      ...(projectId ? { project_id: projectId } : {}),
      ...(input.kind === "skill" && input.skillName && input.skillDescription
        ? {
            skill_name: input.skillName,
            skill_description: input.skillDescription,
            skill_tags: input.skillTags ?? [],
          }
        : {}),
    };

    const url = memoryEndpoint(workspaceId, memoryAddAsyncPath());
    return this.transport.requestJson<MemoryAddAsyncResponse>({
      url,
      method: "POST",
      body,
    });
  }

  async softInvalidate(
    nodeId: string,
    existingContent: string,
    validUntil: string,
    supersededBy: string | null,
  ): Promise<void> {
    const cfg = this.getConfig();
    const workspaceId = this.getWorkspaceId();
    if (!cfg.bailian.enabled || !workspaceId) return;

    const body: MemoryNodeUpdateRequest = {
      custom_content: existingContent.slice(0, 512),
      meta_data: {
        valid_until: validUntil,
        superseded_by: supersededBy,
      },
      ...(cfg.bailian.memoryLibraryId ? { memory_library_id: cfg.bailian.memoryLibraryId } : {}),
    };

    const url = memoryEndpoint(workspaceId, memoryNodePath(nodeId));
    await this.transport.requestJson<unknown>({
      url,
      method: "PATCH",
      body,
    });
  }

  async exportSkill(nodeId: string): Promise<StashedFullItem | undefined> {
    const cfg = this.getConfig();
    const workspaceId = this.getWorkspaceId();
    if (!cfg.bailian.enabled || !workspaceId) return undefined;

    const url = memoryEndpoint(workspaceId, memorySkillExportPath(nodeId));
    const resp = await this.transport.requestJson<MemorySkillExportResponse>({
      url,
      method: "GET",
    });
    const node = resp.memory_node;
    if (!node) return undefined;

    const meta = node.meta_data ?? {};
    const scope = (typeof meta["scope"] === "string" ? meta["scope"] : "dev") as Scope;
    return {
      id: node.memory_node_id,
      origin: "bailian_memory",
      kind: "skill",
      scope,
      title: node.skill_name ?? node.memory_node_id,
      content: node.content,
      source: typeof meta["source"] === "string" ? meta["source"] : `bailian:memory:${nodeId}`,
    };
  }

  private nodeToCandidate(node: MemoryNode): RetrievalCandidate {
    const meta = node.meta_data ?? {};
    const scopeRaw = meta["scope"];
    const scope: Scope =
      scopeRaw === "dev" || scopeRaw === "work" || scopeRaw === "private" ? scopeRaw : "dev";
    const isSkill = node.memory_type === "skill";
    const summary =
      typeof meta["summary"] === "string"
        ? meta["summary"]
        : node.content.length > 100
          ? `${node.content.slice(0, 100)}...`
          : node.content;

    return {
      id: node.memory_node_id,
      origin: "bailian_memory",
      kind: isSkill ? "skill" : "observation",
      scope,
      title:
        typeof meta["skill_name"] === "string"
          ? meta["skill_name"]
          : typeof meta["title"] === "string"
            ? meta["title"]
            : summary.slice(0, 48),
      summary,
      fullContent: node.content,
      score: node.score ?? 0.5,
      valid_from:
        typeof meta["valid_from"] === "string"
          ? meta["valid_from"]
          : node.created_at
            ? new Date(node.created_at * 1000).toISOString()
            : undefined,
      valid_until: typeof meta["valid_until"] === "string" ? meta["valid_until"] : null,
      superseded_by: typeof meta["superseded_by"] === "string" ? meta["superseded_by"] : null,
      source:
        typeof meta["source"] === "string"
          ? meta["source"]
          : `bailian:memory:${node.memory_node_id}`,
      skillName: typeof meta["skill_name"] === "string" ? meta["skill_name"] : undefined,
      skillDescription:
        typeof meta["skill_description"] === "string" ? meta["skill_description"] : summary,
      skillTags: Array.isArray(meta["skill_tags"]) ? meta["skill_tags"].map(String) : undefined,
    };
  }
}
