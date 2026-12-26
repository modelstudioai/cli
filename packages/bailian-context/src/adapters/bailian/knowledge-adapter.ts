import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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

export const PRIVATE_KB_DOC_PREFIX = "[private] ";

function formatCloudKbFileName(fileName: string, scope: Scope): string {
  if (scope === "private") {
    return fileName.startsWith(PRIVATE_KB_DOC_PREFIX)
      ? fileName
      : `${PRIVATE_KB_DOC_PREFIX}${fileName}`;
  }
  return fileName.startsWith(PRIVATE_KB_DOC_PREFIX)
    ? fileName.slice(PRIVATE_KB_DOC_PREFIX.length)
    : fileName;
}

function inferCloudKbChunkScope(
  docName: string,
  meta: Record<string, unknown>,
  knownScopeByDocId: ReadonlyMap<string, Scope>,
  docId: string,
): Scope {
  if (docName.startsWith(PRIVATE_KB_DOC_PREFIX) || /^\[private\]/i.test(docName)) {
    return "private";
  }
  if (meta["scope"] !== undefined && meta["scope"] !== "default") {
    return "private";
  }
  if (
    Array.isArray(meta["tags"]) &&
    meta["tags"].some((tag) => /^(?:scope:)?(?:private|secret)$/i.test(String(tag)))
  ) {
    return "private";
  }
  if (knownScopeByDocId.get(docId) === "private") {
    return "private";
  }
  return "default";
}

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
  private readonly meter?: import("../../v3/meter.ts").PctxMeter;
  private readonly transport: BailianTransport;
  private readonly getConfig: () => PctxConfig;
  private readonly getWorkspaceId: () => string | undefined;
  private readonly stateStore: StateStore;

  constructor(options: {
    meter?: import("../../v3/meter.ts").PctxMeter;
    transport: BailianTransport;
    getConfig: () => PctxConfig;
    getWorkspaceId: () => string | undefined;
    stateStore: StateStore;
  }) {
    this.transport = options.transport;
    this.meter = options.meter;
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
    counts?: import("../../engine/query-cloud.ts").SearchCounts,
  ): Promise<RetrievalCandidate[]> {
    const cfg = this.getConfig();
    const workspaceId = this.getWorkspaceId();
    const agentId = cfg.bailian.knowledge.agentId;
    if (!cfg.bailian.enabled || !workspaceId || !agentId) return [];

    const cloudEligibleScopes = cfg.bailian.syncPrivate
      ? scopes
      : scopes.filter((s) => s !== "private");
    if (cloudEligibleScopes.length === 0) return [];

    const body: KnowledgeSearchRequest = {
      agent_id: agentId,
      query,
    };

    const url = knowledgeSearchEndpoint(workspaceId);
    if (counts) counts.requested = true;
    const resp = await this.transport.requestJson<KnowledgeSearchResponse>({
      url,
      meter: { kind: "knowledge", operation: "search" },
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
    const knownScopeByDocId = new Map<string, Scope>();
    for (const rec of Object.values(this.stateStore.loadState().kbDocs)) {
      knownScopeByDocId.set(rec.docId, rec.scope);
    }

    if (counts && Array.isArray(dataObj.data?.nodes ?? dataObj.nodes)) counts.raw = nodes.length;
    const results = nodes
      .map((n, idx) => {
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
        const itemScope = inferCloudKbChunkScope(docName, meta, knownScopeByDocId, docId);

        return {
          id: `rag:${docId}:${idx}`,
          origin: "bailian_rag" as const,
          kind: "chunk" as const,
          scope: itemScope,
          valid_from: typeof meta.valid_from === "string" ? meta.valid_from : undefined,
          valid_until: typeof meta.valid_until === "string" ? meta.valid_until : undefined,
          superseded_by: typeof meta.superseded_by === "string" ? meta.superseded_by : undefined,
          title: docName,
          summary: text.length > 120 ? `${text.slice(0, 120)}...` : text,
          fullContent: text,
          score: n.score ?? 0.5,
          source: `bailian:kb:${docId}`,
        };
      })
      .filter((item) => cloudEligibleScopes.includes(item.scope));
    if (counts && counts.raw !== undefined) {
      counts.filtered = nodes.length - results.length;
      counts.truncated = Math.max(0, results.length - topK);
    }
    return results.slice(0, topK);
  }

  async uploadFileToDataCenter(options: {
    workspaceId: string;
    filePath: string;
    fileName?: string;
    categoryId: string;
    categoryType?: "UNSTRUCTURED" | "SESSION_FILE";
    tags?: string[];
  }): Promise<{ fileId: string; leaseId: string; signedUrl: string }> {
    return this.uploadBytes(readFileSync(options.filePath), {
      ...options,
      fileName: options.fileName ?? basename(options.filePath),
    });
  }

  async uploadBytes(
    buf: Buffer,
    options: {
      workspaceId: string;
      fileName: string;
      recheck?: () => void;
      categoryId: string;
      categoryType?: "UNSTRUCTURED" | "SESSION_FILE";
      tags?: string[];
    },
  ) {
    // Live Bailian `applyFileUploadLease` requires base64-encoded MD5 (not hex)
    const contentMd5 = createHash("md5").update(buf).digest("base64");
    const fileName = options.fileName;

    const lease = await this.transport.requestJson<RagUploadLeaseResponse>({
      url: ragEndpoint(options.workspaceId, RAG_PATHS.applyFileUploadLease),
      meter: { kind: "knowledge", operation: "lease" },
      method: "POST",
      body: {
        category: options.categoryId,
        ...(options.categoryType ? { categoryType: options.categoryType } : {}),
        fileName,
        sizeBytes: String(buf.length),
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
    options.recheck?.();
    await this.transport.putRaw(leaseParam.url, buf, ossHeaders);
    options.recheck?.();

    const added = await this.transport.requestJson<RagAddFileResponse>({
      url: ragEndpoint(options.workspaceId, RAG_PATHS.addFile),
      meter: { kind: "knowledge", operation: "addFile" },
      method: "POST",
      body: {
        leaseId,
        category: options.categoryId,
        ...(options.categoryType ? { categoryType: options.categoryType } : {}),
        ...(options.categoryType === "SESSION_FILE" ? {} : { parser: "AUTO_SELECT" }),
        ...(options.tags?.length ? { tags: options.tags } : {}),
      },
    });
    const fileId = added.data?.fileId;
    if (!fileId) {
      throw new ContextError(
        "BAILIAN_ERROR",
        added.message || "File registration returned no file ID.",
        502,
      );
    }
    return { fileId, leaseId, signedUrl: leaseParam.url };
  }

  async syncFile(req: KbSyncRequest): Promise<KbSyncResult> {
    return this.meter
      ? this.meter.run({ kind: "knowledge", operation: "syncFile" }, () => this.executeSync(req))
      : this.executeSync(req);
  }
  private async executeSync(req: KbSyncRequest): Promise<KbSyncResult> {
    const absPath = resolve(req.filePath);
    const recordKey = req.logicalKey?.trim() || absPath;
    const cfg = this.getConfig();
    const scope = req.scope ?? cfg.scopes.default;
    if (scope === "private" && !cfg.bailian.syncPrivate) {
      throw new ContextError(
        "SCOPE_DENIED",
        "Private scope files cannot be uploaded to cloud KB by default (enable via `pctx setup --sync-private true`).",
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
      prev.scope === scope &&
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
          meter: { kind: "knowledge", operation: "delete" },
          method: "POST",
          body: { index_id: targetIndex, doc_ids: [prev.docId] },
        })
        .catch(() => undefined);

      await this.transport
        .requestJson<unknown>({
          url: ragEndpoint(workspaceId, RAG_PATHS.deleteFile),
          meter: { kind: "knowledge", operation: "delete" },
          method: "POST",
          body: { fileId: prev.fileId ?? prev.docId },
        })
        .catch(() => undefined);
    }

    // 2. Upload to data center (applyFileUploadLease -> OSS PUT -> addFile)
    const uploaded = await this.uploadFileToDataCenter({
      workspaceId,
      filePath: absPath,
      fileName: formatCloudKbFileName(req.fileNameOverride ?? basename(absPath), scope),
      categoryId,
      tags: ["pctx", scope],
    });

    // 3. Import registered data-center file into the Knowledge Base index!
    const jobResp = await this.transport.requestJson<RagJobCreateResponse>({
      url: ragEndpoint(workspaceId, RAG_PATHS.indexJobCreate),
      meter: { kind: "knowledge", operation: "append" },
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
    if ("success" in jobResp && jobResp.success === false) {
      throw new ContextError("BAILIAN_ERROR", "Knowledge import failed / 知识库导入失败", 502);
    }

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
