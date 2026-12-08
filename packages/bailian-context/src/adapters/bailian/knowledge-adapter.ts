import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  knowledgeSearchEndpoint,
  RAG_PATHS,
  ragEndpoint,
  type KnowledgeSearchRequest,
  type KnowledgeSearchResponse,
  type RagAddFileResponse,
  type RagJobCreateResponse,
  type RagUploadLeaseResponse,
} from "bailian-cli-core";
import { ContextError, sha256Buffer, type PctxConfig, type Scope } from "../../shared/index.ts";
import type { StateStore } from "../../store/index.ts";
import type { CloudKnowledgeProvider, RetrievalCandidate } from "../../engine/index.ts";
import type { BailianTransport } from "./client.ts";

export interface KbSyncRequest {
  filePath: string;
  /** Stable logical key in state.kbDocs (defaults to resolved filePath; use URI for temp artifacts) */
  logicalKey?: string;
  fileNameOverride?: string;
  scope?: Scope;
  categoryId?: string;
  indexId?: string;
  dryRun?: boolean;
}

export interface KbSyncResult {
  filePath: string;
  recordKey: string;
  action: "skipped_unchanged" | "dry_run" | "uploaded" | "replaced";
  contentHash: string;
  docId?: string;
  indexId?: string;
  jobId?: string;
  previousDocId?: string;
  categoryId: string;
  scope: Scope;
}

export class BailianKnowledgeAdapter implements CloudKnowledgeProvider {
  private readonly transport: BailianTransport;
  private readonly getConfig: () => PctxConfig;
  private readonly getWorkspaceId: () => string | undefined;
  private readonly stateStore: StateStore;

  constructor(options: {
    transport: BailianTransport;
    getConfig: () => PctxConfig;
    getWorkspaceId: () => string | undefined;
    stateStore: StateStore;
  }) {
    this.transport = options.transport;
    this.getConfig = options.getConfig;
    this.getWorkspaceId = options.getWorkspaceId;
    this.stateStore = options.stateStore;
  }

  isConfigured(): boolean {
    const cfg = this.getConfig();
    return Boolean(cfg.bailian.enabled && this.getWorkspaceId() && cfg.bailian.knowledge.agentId);
  }

  async searchKnowledge(
    query: string,
    scopes: readonly Scope[],
    topK: number,
  ): Promise<RetrievalCandidate[]> {
    const cfg = this.getConfig();
    const workspaceId = this.getWorkspaceId();
    const agentId = cfg.bailian.knowledge.agentId;
    if (!cfg.bailian.enabled || !workspaceId || !agentId) return [];
    if (!scopes.includes("default")) return [];

    const body: KnowledgeSearchRequest = {
      agent_id: agentId,
      query,
    };

    const url = knowledgeSearchEndpoint(workspaceId);
    const resp = await this.transport.requestJson<KnowledgeSearchResponse>({
      url,
      method: "POST",
      body,
    });

    const dataObj = resp as unknown as {
      data?: {
        nodes?: Array<{
          text?: string;
          score?: number;
          metadata?: Record<string, unknown>;
        }>;
      };
      nodes?: Array<{
        text?: string;
        score?: number;
        metadata?: Record<string, unknown>;
      }>;
    };
    const nodes = dataObj.data?.nodes ?? dataObj.nodes ?? [];

    return nodes.slice(0, topK).map((n, idx) => {
      const meta = n.metadata ?? {};
      const text = n.text ?? "";
      const docName =
        typeof meta["doc_name"] === "string"
          ? meta["doc_name"]
          : typeof meta["title"] === "string"
            ? meta["title"]
            : `kb-chunk-${idx + 1}`;
      const docId =
        typeof meta["doc_id"] === "string" ? meta["doc_id"] : `kb_${idx}_${text.slice(0, 12)}`;

      return {
        id: `rag:${docId}:${idx}`,
        origin: "bailian_rag",
        kind: "chunk",
        scope: "default",
        title: docName,
        summary: text.length > 120 ? `${text.slice(0, 120)}...` : text,
        fullContent: text,
        score: n.score ?? 0.5,
        source: `bailian:kb:${docId}`,
      };
    });
  }

  async uploadFileToDataCenter(options: {
    workspaceId: string;
    filePath: string;
    fileName?: string;
    categoryId: string;
    categoryType?: "UNSTRUCTURED" | "SESSION_FILE";
    tags?: string[];
  }): Promise<{ fileId: string; leaseId: string; signedUrl: string }> {
    const buf = readFileSync(options.filePath);
    const stat = statSync(options.filePath);
    const contentMd5 = createHash("md5").update(buf).digest("hex");
    const fileName = options.fileName ?? basename(options.filePath);

    const lease = await this.transport.requestJson<RagUploadLeaseResponse>({
      url: ragEndpoint(options.workspaceId, RAG_PATHS.applyFileUploadLease),
      method: "POST",
      body: {
        category: options.categoryId,
        ...(options.categoryType ? { categoryType: options.categoryType } : {}),
        fileName,
        sizeBytes: String(stat.size),
        contentMd5,
      },
    });
    const leaseId = lease.data?.leaseId;
    const leaseParam = lease.data?.param;
    if (!leaseId || !leaseParam?.url) {
      throw new ContextError("BAILIAN_ERROR", `Upload lease failed for ${fileName}`, 502);
    }

    const ossHeaders: Record<string, string> = {};
    if (leaseParam.headers && typeof leaseParam.headers === "object") {
      for (const [k, v] of Object.entries(leaseParam.headers)) {
        if (typeof v === "string") ossHeaders[k] = v;
      }
    }
    await this.transport.putRaw(leaseParam.url, buf, ossHeaders);

    const added = await this.transport.requestJson<RagAddFileResponse>({
      url: ragEndpoint(options.workspaceId, RAG_PATHS.addFile),
      method: "POST",
      body: {
        leaseId,
        category: options.categoryId,
        ...(options.categoryType ? { categoryType: options.categoryType } : {}),
        parser: "DASHSCOPE_DOCMIND",
        ...(options.tags?.length ? { tags: options.tags } : {}),
      },
    });
    const fileId = added.data?.fileId ?? leaseId;
    return { fileId, leaseId, signedUrl: leaseParam.url };
  }

  async syncFile(req: KbSyncRequest): Promise<KbSyncResult> {
    const absPath = resolve(req.filePath);
    const recordKey = req.logicalKey?.trim() || absPath;
    const cfg = this.getConfig();
    const scope = req.scope ?? cfg.scopes.default;
    if (scope === "private") {
      throw new ContextError(
        "SCOPE_DENIED",
        "Private scope files cannot be uploaded to cloud KB.",
        403,
      );
    }

    const categoryId = req.categoryId ?? cfg.bailian.knowledge.categoryId ?? "default";
    const indexId = req.indexId ?? cfg.bailian.knowledge.indexId;
    const buf = readFileSync(absPath);
    const contentHash = sha256Buffer(buf);

    const state = this.stateStore.loadState();
    const prev = state.kbDocs[recordKey];

    if (
      prev &&
      prev.contentHash === contentHash &&
      prev.categoryId === categoryId &&
      (prev.indexId ?? undefined) === (indexId ?? undefined)
    ) {
      return {
        filePath: absPath,
        recordKey,
        action: "skipped_unchanged",
        contentHash,
        docId: prev.docId,
        indexId: prev.indexId,
        categoryId,
        scope,
      };
    }

    if (req.dryRun) {
      return {
        filePath: absPath,
        recordKey,
        action: "dry_run",
        contentHash,
        previousDocId: prev?.docId,
        indexId,
        categoryId,
        scope,
      };
    }

    const workspaceId = this.getWorkspaceId();
    if (!workspaceId) {
      throw new ContextError("BAILIAN_ERROR", "Missing Bailian workspaceId for KB sync.", 400);
    }
    if (!indexId) {
      throw new ContextError(
        "INVALID_CONFIG",
        "Missing Bailian knowledge `indexId`. Run `pctx cloud init --type knowledge` or `pctx setup --index-id <id>`.",
        400,
      );
    }

    // 1. Overwrite guard: delete old document from KB index AND data center before uploading new version
    if (prev?.docId) {
      const targetIndex = prev.indexId ?? indexId;
      await this.transport
        .requestJson<unknown>({
          url: ragEndpoint(workspaceId, RAG_PATHS.indexDeleteFile),
          method: "POST",
          body: { index_id: targetIndex, doc_ids: [prev.docId] },
        })
        .catch(() => undefined);

      await this.transport
        .requestJson<unknown>({
          url: ragEndpoint(workspaceId, RAG_PATHS.deleteFile),
          method: "POST",
          body: { fileId: prev.fileId ?? prev.docId },
        })
        .catch(() => undefined);
    }

    // 2. Upload to data center (applyFileUploadLease -> OSS PUT -> addFile)
    const uploaded = await this.uploadFileToDataCenter({
      workspaceId,
      filePath: absPath,
      fileName: req.fileNameOverride ?? basename(absPath),
      categoryId,
      tags: ["source:pctx"],
    });

    // 3. Import registered data-center file into the Knowledge Base index!
    const jobResp = await this.transport.requestJson<RagJobCreateResponse>({
      url: ragEndpoint(workspaceId, RAG_PATHS.indexJobCreate),
      method: "POST",
      body: {
        indexId,
        sourceType: "DATA_CENTER_FILE",
        docIds: [uploaded.fileId],
      },
    });
    const jobId =
      (jobResp as { data?: { id?: string; jobId?: string } }).data?.id ??
      (jobResp as { data?: { jobId?: string } }).data?.jobId;

    this.stateStore.updateState((s) => {
      s.kbDocs[recordKey] = {
        docId: uploaded.fileId,
        fileId: uploaded.fileId,
        indexId,
        contentHash,
        scope,
        categoryId,
        updatedAt: new Date().toISOString(),
      };
    });

    return {
      filePath: absPath,
      recordKey,
      action: prev ? "replaced" : "uploaded",
      contentHash,
      docId: uploaded.fileId,
      indexId,
      jobId,
      previousDocId: prev?.docId,
      categoryId,
      scope,
    };
  }
}
