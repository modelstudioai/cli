import {
  memoryAddAsyncPath,
  memoryEndpoint,
  memoryEventPath,
  memoryNodePath,
  memorySearchPath,
  memorySkillExportPath,
  type MemoryAddAsyncResponse,
  type MemoryAddRequest,
  type MemoryEventResponse,
  type MemoryNode,
  type MemoryNodeUpdateRequest,
  type MemorySearchRequest,
  type MemorySearchResponse,
  type MemorySkillExportResponse,
} from "bailian-cli-core";
import { ContextError, ScopeSchema, type PctxConfig, type Scope } from "../../shared/index.ts";
import type {
  CloudSearchProvider,
  RetrievalCandidate,
  StashedFullItem,
} from "../../engine/index.ts";
import type { BailianTransport } from "./client.ts";
import type { StandardMessage } from "../../plugins/contract.ts";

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
  pollForNodeId?: boolean;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
}

export interface AddCloudMemoryResult {
  response: MemoryAddAsyncResponse;
  memoryNodeId?: string;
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
    return Boolean(cfg.bailian.enabled && this.getWorkspaceId() && cfg.bailian.memory.userId);
  }

  async searchMemory(
    query: string,
    scopes: readonly Scope[],
    topK: number,
    counts?: import("../../engine/query-cloud.ts").SearchCounts,
  ): Promise<RetrievalCandidate[]> {
    const cfg = this.getConfig();
    const workspaceId = this.getWorkspaceId();
    const userId = cfg.bailian.memory.userId;
    if (!cfg.bailian.enabled || !workspaceId || !userId) return [];

    const cloudEligibleScopes = cfg.bailian.syncPrivate
      ? scopes
      : scopes.filter((s) => s !== "private");
    if (cloudEligibleScopes.length === 0) return [];

    const projectIds = [cfg.bailian.memory.obsProjectId, cfg.bailian.memory.skillProjectId].filter(
      (id): id is string => Boolean(id?.trim()),
    );

    const body: MemorySearchRequest = {
      user_id: userId,
      messages: [{ role: "user", content: query }],
      top_k: topK,
      plan_version: cfg.bailian.memory.planVersion,
      memory_types: ["observation", "skill"],
      ...(cfg.bailian.memory.libraryId ? { memory_library_id: cfg.bailian.memory.libraryId } : {}),
      ...(projectIds.length > 0 ? { project_ids: projectIds } : {}),
    };

    const url = memoryEndpoint(workspaceId, memorySearchPath());
    if (counts) counts.requested = true;
    const resp = await this.transport.requestJson<MemorySearchResponse>({
      url,
      meter: { kind: "memory", operation: "search" },
      method: "POST",
      body,
    });

    const nodes = resp.memory_nodes ?? [];
    if (counts && Array.isArray(resp.memory_nodes)) counts.raw = nodes.length;
    const results = nodes
      .filter(
        (node) =>
          node.meta_data?.scope === undefined ||
          node.meta_data.scope === "default" ||
          node.meta_data.scope === "private",
      )
      .map((node) => this.nodeToCandidate(node))
      .filter((item) => cloudEligibleScopes.includes(item.scope));
    if (counts && counts.raw !== undefined) {
      counts.filtered = nodes.length - results.length;
      counts.truncated = 0;
    }
    return results;
  }

  async extractChat(rows: StandardMessage[], scope: Scope, source: string, account: string) {
    const { enabled, syncPrivate, memory } = this.getConfig().bailian;
    const workspace = this.getWorkspaceId();
    if (!enabled || !workspace || !memory.userId || (scope === "private" && !syncPrivate)) return;
    const messages = rows.filter((row) => row.text.trim());
    if (!messages.length) return;
    const body: MemoryAddRequest = {
      user_id: memory.userId,
      ...(memory.libraryId ? { memory_library_id: memory.libraryId } : {}),
      ...(memory.obsProjectId ? { project_ids: [memory.obsProjectId] } : {}),
      messages: messages.map((row) => ({
        role: row.isSelf === true ? "user" : "assistant",
        content: row.isSelf === true ? row.text : `[钉钉发言人 ${row.sender}] ${row.text}`,
      })),
      meta_data: {
        scope,
        source,
        account,
        valid_from: messages[0]!.timestamp,
        provenance: JSON.stringify(
          messages.map(({ id, sender, senderId, timestamp, isSelf }) => ({
            id,
            sender,
            senderId,
            timestamp,
            isSelf,
          })),
        ),
      },
    };
    const response = await this.transport.requestJson<MemoryAddAsyncResponse>({
      url: memoryEndpoint(workspace, memoryAddAsyncPath()),
      meter: { kind: "memory", operation: "add" },
      method: "POST",
      body,
    });
    if (
      ("success" in response && response.success === false) ||
      !(response.event_id || response.events?.some((event) => event.event_id)) ||
      response.events?.some((event) => event.status === "FAILED")
    ) {
      throw new ContextError(
        "BAILIAN_ERROR",
        "Memory extraction was not accepted / 记忆抽取未受理",
        502,
      );
    }
  }

  async addMemory(input: AddCloudMemoryInput): Promise<AddCloudMemoryResult | undefined> {
    const cfg = this.getConfig();
    const workspaceId = this.getWorkspaceId();
    const userId = cfg.bailian.memory.userId;
    if (!cfg.bailian.enabled || !workspaceId || !userId) return undefined;
    if (input.scope === "private" && !cfg.bailian.syncPrivate) {
      throw new ContextError(
        "SCOPE_DENIED",
        "Private scope memories stay local-only by default (enable via `pctx setup --sync-private true`).",
        403,
      );
    }

    const isSkill = input.kind === "skill";
    const projectId = isSkill ? cfg.bailian.memory.skillProjectId : cfg.bailian.memory.obsProjectId;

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
      ...(cfg.bailian.memory.libraryId ? { memory_library_id: cfg.bailian.memory.libraryId } : {}),
      ...(projectId ? { project_id: projectId } : {}),
      ...(isSkill && input.skillName && input.skillDescription
        ? {
            skill_name: input.skillName,
            skill_description: input.skillDescription,
            skill_tags: input.skillTags ?? [],
          }
        : {}),
    };

    const url = memoryEndpoint(workspaceId, memoryAddAsyncPath());
    const response = await this.transport.requestJson<MemoryAddAsyncResponse>({
      url,
      meter: { kind: "memory", operation: "add" },
      method: "POST",
      body,
    });

    let memoryNodeId: string | undefined;
    const eventId = response.event_id ?? response.events?.[0]?.event_id;
    if (eventId && input.pollForNodeId !== false) {
      memoryNodeId = await this.pollCreatedNodeId(
        workspaceId,
        eventId,
        input.pollIntervalMs ?? 500,
        input.maxPollAttempts ?? 4,
      );
    }

    return { response, memoryNodeId };
  }

  async softInvalidate(
    nodeId: string,
    existingContent: string,
    validUntil: string,
    supersededBy: string | null,
    skillTriple?: { skillName: string; skillDescription: string; skillTags: string[] },
  ): Promise<void> {
    const cfg = this.getConfig();
    const workspaceId = this.getWorkspaceId();
    if (!cfg.bailian.enabled || !workspaceId) return;

    // Bailian server requires skill_name / skill_description / skill_tags when PATCHing a skill node
    let resolvedSkill = skillTriple;
    if (!resolvedSkill) {
      const exported = await this.fetchRawSkillExport(workspaceId, nodeId).catch(() => undefined);
      if (exported?.skill_name && exported.skill_description) {
        resolvedSkill = {
          skillName: exported.skill_name,
          skillDescription: exported.skill_description,
          skillTags: exported.skill_tags ?? [],
        };
      }
    }

    const body: MemoryNodeUpdateRequest = {
      custom_content: existingContent.slice(0, 512),
      meta_data: {
        valid_until: validUntil,
        superseded_by: supersededBy,
      },
      ...(cfg.bailian.memory.libraryId ? { memory_library_id: cfg.bailian.memory.libraryId } : {}),
      ...(resolvedSkill
        ? {
            skill_name: resolvedSkill.skillName,
            skill_description: resolvedSkill.skillDescription,
            skill_tags: resolvedSkill.skillTags,
          }
        : {}),
    };

    const url = memoryEndpoint(workspaceId, memoryNodePath(nodeId));
    await this.transport.requestJson<unknown>({
      url,
      meter: { kind: "memory", operation: "update" },
      method: "PATCH",
      body,
    });
  }

  async exportSkill(nodeId: string): Promise<StashedFullItem | undefined> {
    const cfg = this.getConfig();
    const workspaceId = this.getWorkspaceId();
    if (!cfg.bailian.enabled || !workspaceId) return undefined;

    const node = await this.fetchRawSkillExport(workspaceId, nodeId);
    if (!node) return undefined;

    const meta = node.meta_data ?? {};
    const parsedScope = ScopeSchema.safeParse(meta["scope"]);
    const scope: Scope =
      (meta.scope !== undefined && !parsedScope.success) ||
      (Array.isArray(meta.tags) &&
        meta.tags.some((tag) => /^(?:scope:)?(?:private|secret)$/iu.test(String(tag))))
        ? "private"
        : parsedScope.success
          ? parsedScope.data
          : "default";
    if (scope === "private" && !cfg.bailian.syncPrivate) {
      return undefined;
    }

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

  private async fetchRawSkillExport(
    workspaceId: string,
    nodeId: string,
  ): Promise<MemorySkillExportResponse["memory_node"] | undefined> {
    const url = memoryEndpoint(workspaceId, memorySkillExportPath(nodeId));
    const resp = await this.transport.requestJson<MemorySkillExportResponse>({
      url,
      meter: { kind: "memory", operation: "skill.export" },
      method: "GET",
    });
    return resp.memory_node;
  }

  private async pollCreatedNodeId(
    workspaceId: string,
    eventId: string,
    intervalMs: number,
    maxAttempts: number,
  ): Promise<string | undefined> {
    const url = memoryEndpoint(workspaceId, memoryEventPath(eventId));
    for (let i = 0; i < maxAttempts; i += 1) {
      try {
        const resp = await this.transport.requestJson<MemoryEventResponse>({
          url,
          meter: { kind: "memory", operation: "event.get" },
          method: "GET",
        });
        const events = resp.events ?? [];
        for (const ev of events) {
          for (const res of ev.result ?? []) {
            if (res.memory_node_id) return res.memory_node_id;
          }
          if (ev.status === "FAILED" || ev.status === "UNRECORDED") return undefined;
        }
      } catch {
        return undefined;
      }
      if (i + 1 < maxAttempts && intervalMs > 0) {
        await new Promise((r) => setTimeout(r, intervalMs));
      }
    }
    return undefined;
  }

  private nodeToCandidate(node: MemoryNode): RetrievalCandidate {
    const meta = node.meta_data ?? {};
    const parsedScope = ScopeSchema.safeParse(meta["scope"]);
    const scope: Scope =
      Array.isArray(meta.tags) &&
      meta.tags.some((tag) => /^(?:scope:)?(?:private|secret)$/iu.test(String(tag)))
        ? "private"
        : parsedScope.success
          ? parsedScope.data
          : "default";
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
