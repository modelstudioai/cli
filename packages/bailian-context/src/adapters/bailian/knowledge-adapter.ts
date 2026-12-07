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
  type RagUploadLeaseResponse,
} from "bailian-cli-core";
import { ContextError, sha256Buffer, type PctxConfig, type Scope } from "../../shared/index.ts";
import type { StateStore } from "../../store/index.ts";
import type { CloudKnowledgeProvider, RetrievalCandidate } from "../../engine/index.ts";
import type { BailianTransport } from "./client.ts";

export interface KbSyncRequest {
  filePath: string;
  scope?: Scope;
  categoryId?: string;
  dryRun?: boolean;
}

export interface KbSyncResult {
  filePath: string;
  action: "skipped_unchanged" | "dry_run" | "uploaded" | "replaced";
  contentHash: string;
  docId?: string;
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

  async searchKnowledge(
    query: string,
    scopes: readonly Scope[],
    topK: number,
  ): Promise<RetrievalCandidate[]> {
    const cfg = this.getConfig();
    const workspaceId = this.getWorkspaceId();
    const agentId = cfg.bailian.knowledge.agentId;
    if (!cfg.bailian.enabled || !workspaceId || !agentId) return [];

    const cloudScopes = scopes.filter((s) => s !== "private");
    if (cloudScopes.length === 0) return [];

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
    const defaultScope = cloudScopes[0] ?? "dev";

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
      const metaScope = meta["scope"];
      const scope: Scope = metaScope === "dev" || metaScope === "work" ? metaScope : defaultScope;

      return {
        id: `rag:${docId}:${idx}`,
        origin: "bailian_rag",
        kind: "chunk",
        scope,
        title: docName,
        summary: text.length > 120 ? `${text.slice(0, 120)}...` : text,
        fullContent: text,
        score: n.score ?? 0.5,
        source: `bailian:kb:${docId}`,
      };
    });
  }

  async syncFile(req: KbSyncRequest): Promise<KbSyncResult> {
    const absPath = resolve(req.filePath);
    const cfg = this.getConfig();
    const scope = req.scope ?? cfg.scopes.default;
    if (scope === "private") {
      throw new ContextError(
        "SCOPE_DENIED",
        "Private scope files cannot be uploaded to cloud KB.",
        403,
      );
    }

    const categoryId = req.categoryId ?? cfg.bailian.knowledge.categoryByScope[scope] ?? "";
    const buf = readFileSync(absPath);
    const stat = statSync(absPath);
    const contentHash = sha256Buffer(buf);
    const contentMd5 = createHash("md5").update(buf).digest("hex");

    const state = this.stateStore.loadState();
    const prev = state.kbDocs[absPath];

    if (prev && prev.contentHash === contentHash && prev.categoryId === categoryId) {
      return {
        filePath: absPath,
        action: "skipped_unchanged",
        contentHash,
        docId: prev.docId,
        categoryId,
        scope,
      };
    }

    if (req.dryRun) {
      return {
        filePath: absPath,
        action: "dry_run",
        contentHash,
        previousDocId: prev?.docId,
        categoryId,
        scope,
      };
    }

    const workspaceId = this.getWorkspaceId();
    if (!workspaceId) {
      throw new ContextError("BAILIAN_ERROR", "Missing Bailian workspaceId for KB sync.", 400);
    }
    if (!categoryId) {
      throw new ContextError(
        "INVALID_CONFIG",
        `Missing knowledge categoryId for scope "${scope}". Pass --category or configure bailian.knowledge.categoryByScope.${scope}.`,
        400,
      );
    }

    // 1. Overwrite guard: delete old version before uploading replacement
    if (prev?.docId) {
      await this.transport
        .requestJson<unknown>({
          url: ragEndpoint(workspaceId, RAG_PATHS.deleteFile),
          method: "POST",
          body: { fileId: prev.docId },
        })
        .catch(() => undefined);
    }

    // 2. Apply upload lease
    const lease = await this.transport.requestJson<RagUploadLeaseResponse>({
      url: ragEndpoint(workspaceId, RAG_PATHS.applyFileUploadLease),
      method: "POST",
      body: {
        category: categoryId,
        fileName: basename(absPath),
        sizeBytes: String(stat.size),
        contentMd5,
      },
    });
    const leaseId = lease.data?.leaseId;
    const leaseParam = lease.data?.param;
    if (!leaseId || !leaseParam?.url) {
      throw new ContextError("BAILIAN_ERROR", `Upload lease failed for ${basename(absPath)}`, 502);
    }

    // 3. PUT raw bytes to OSS presigned URL (no Bearer header)
    const ossHeaders: Record<string, string> = {};
    if (leaseParam.headers && typeof leaseParam.headers === "object") {
      for (const [k, v] of Object.entries(leaseParam.headers)) {
        if (typeof v === "string") ossHeaders[k] = v;
      }
    }
    await this.transport.putRaw(leaseParam.url, buf, ossHeaders);

    // 4. Register file in Bailian Knowledge Base
    const added = await this.transport.requestJson<RagAddFileResponse>({
      url: ragEndpoint(workspaceId, RAG_PATHS.addFile),
      method: "POST",
      body: {
        leaseId,
        category: categoryId,
        parser: "AUTO_SELECT",
        tags: [`scope:${scope}`, "source:pctx"],
      },
    });
    const fileId = added.data?.fileId ?? leaseId;

    this.stateStore.updateState((s) => {
      s.kbDocs[absPath] = {
        docId: fileId,
        fileId,
        contentHash,
        scope,
        categoryId,
        updatedAt: new Date().toISOString(),
      };
    });

    return {
      filePath: absPath,
      action: prev ? "replaced" : "uploaded",
      contentHash,
      docId: fileId,
      previousDocId: prev?.docId,
      categoryId,
      scope,
    };
  }
}
