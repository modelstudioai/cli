import { queryCloud, cloudState, searchLeg, type QueryCloud } from "./query-cloud.ts";
import { safeQuery } from "../v3/recall.ts";
import { archiveRestriction, excludedFromArchive } from "../v3/privacy.ts";
import { randomUUID } from "node:crypto";
import {
  cleanCacheLogs,
  ContextError,
  estimateTokens,
  inspectCacheStorage,
  isScopeAllowed,
  PctxLogger,
  resolveAllowedScopes,
  sha256Text,
  type CacheStorageStats,
  type CleanCacheOptions,
  type CleanCacheResult,
  type LogLevel,
  type LogRecord,
  type PctxConfig,
  type QueryMode,
  type Scope,
  type TraceRecord,
} from "../shared/index.ts";
import {
  LocalMemoryIndex,
  MarkdownStore,
  SidecarStore,
  StateStore,
  type LocalMemoryDocument,
  type StatsSidecar,
  type TraverseNode,
} from "../store/index.ts";
import type { PointerResolution } from "../plugins/contract.ts";
import { TtlLruCache } from "./lru-cache.ts";
import { SequentialQueue } from "./queue.ts";
import {
  cropCandidatesForLlm,
  filterBiTemporalCandidates,
  rrfFuse,
  type CompactRecallItem,
  type RetrievalCandidate,
  type StashedFullItem,
} from "./rrf.ts";

export interface CloudSearchProvider {
  isConfigured?(): boolean;
  searchMemory(
    query: string,
    scopes: readonly Scope[],
    topK: number,
  ): Promise<RetrievalCandidate[]>;
  exportSkill?(nodeId: string): Promise<StashedFullItem | undefined>;
}

export interface CloudKnowledgeProvider {
  isConfigured?(): boolean;
  searchKnowledge(
    query: string,
    scopes: readonly Scope[],
    topK: number,
  ): Promise<RetrievalCandidate[]>;
}

export interface DirtyFlusher {
  flushDirtyWithTimeout(scopes: readonly Scope[], timeoutMs: number): Promise<number>;
}

export interface PointerResolver {
  resolvePointer(uri: string): Promise<PointerResolution | undefined>;
}

export interface ProfileResponse {
  scopes: Scope[];
  profile: string;
  active: string;
  interests: string[];
  catalog: {
    skills: Array<{ id: string; name: string; description: string; tags: string[]; scope: Scope }>;
    digestCount: number;
    dailyCount: number;
  };
  approxTokens: number;
}

export interface QueryRequest {
  cloud?: boolean;
  localOnly?: boolean;
  query: string;
  mode?: QueryMode;
  scope?: Scope;
  host?: string;
  topK?: number;
  asOf?: string;
}

export interface QueryResponse {
  cloud?: QueryCloud;
  traceId: string;
  tier: "T0" | "T1" | "T2";
  mode: QueryMode;
  scopes: Scope[];
  items: CompactRecallItem[];
  approxTokens: number;
  latencyMs: number;
}

export interface CurateRequest {
  localOnly?: boolean;
  verifiedSelf?: boolean;
  text: string;
  scope?: Scope;
  host?: string;
  title?: string;
  files?: string[];
  kind?: "daily" | "personal" | "procedure" | "wiki" | "skill";
  source?: string;
  tags?: string[];
  links?: string[];
  summary?: string;
  skillName?: string;
  skillDescription?: string;
  skillTags?: string[];
}

export interface CurateResponse {
  id: string;
  relPath: string;
  scope: Scope;
  kind: string;
}

export interface ExpandResultItem {
  id: string;
  found: boolean;
  origin?: string;
  title?: string;
  content?: string;
  source?: string;
  relPath?: string;
  inlinks?: string[];
  outlinks?: string[];
  message?: string;
}

export interface ContextEngineDeps {
  home?: string;
  logger?: PctxLogger;
  cloudMemory?: CloudSearchProvider;
  cloudKnowledge?: CloudKnowledgeProvider;
  dirtyFlusher?: DirtyFlusher;
  pointerResolver?: PointerResolver;
}

export class ContextEngine {
  localContext?: import("../v3/local-context.ts").LocalContext;
  projectRecall?: (
    request: import("../v3/recall.ts").Request,
  ) => Promise<{ block?: string; response: QueryResponse }>;
  managedProject?: string;
  requiresProject?: (host: string) => boolean;
  queryAllowed?: (host: string | undefined, text: string) => boolean;
  bindMaterial?: (
    host: string,
    cwd: string,
    file: string,
    id: string,
    kind: string,
    text: string,
  ) => void;
  projectCloud?: (
    proofs: Map<string, string>,
    host: string,
    project?: string,
    parents?: ReadonlySet<string>,
  ) => import("../v3/recall.ts").Cloud | undefined;
  recordWiki?: (text: string, unchanged: () => boolean, host?: string) => Promise<void>;
  declareDocument?: (object: string, final: boolean, taskEnded: boolean) => unknown;
  previewForget?: (query: string, scope?: Scope) => Promise<unknown>;
  allowCapture?: (kind: string, host?: string) => boolean;
  recordDaily?: (
    journal: string,
    segmentId: string,
    text: string,
    self?: boolean,
    host?: string,
  ) => Promise<void>;
  allowCloudHit?: (item: Pick<StashedFullItem, "id" | "origin" | "source" | "scope">) => boolean;
  recordCacheHit?: (kind: "memory" | "knowledge") => void;

  readonly stateStore: StateStore;
  readonly mdStore: MarkdownStore;
  readonly sidecar: SidecarStore;
  readonly logger: PctxLogger;
  readonly index: LocalMemoryIndex;
  readonly queue: SequentialQueue;
  readonly queryCache: TtlLruCache<string, QueryResponse>;
  readonly expandCache: TtlLruCache<string, StashedFullItem>;

  private cloudMemory?: CloudSearchProvider;
  private cloudKnowledge?: CloudKnowledgeProvider;
  private dirtyFlusher?: DirtyFlusher;
  private pointerResolver?: PointerResolver;
  private lastInternalReindexAt = 0;

  constructor(deps: ContextEngineDeps = {}) {
    this.stateStore = new StateStore(deps.home);
    this.stateStore.ensureInitialized();
    this.mdStore = new MarkdownStore(deps.home);
    this.sidecar = new SidecarStore(deps.home);
    this.logger = deps.logger ?? new PctxLogger({ home: deps.home });
    this.index = new LocalMemoryIndex();
    this.queue = new SequentialQueue();

    const cfg = this.stateStore.loadConfig();
    this.logger.setByteLimits({
      maxFileBytes: cfg.daemon.logMaxFileBytes,
      maxTotalBytes: cfg.daemon.logMaxTotalBytes,
    });
    this.sidecar.setByteLimits({
      maxFileBytes: cfg.daemon.logMaxFileBytes,
      maxTotalBytes: cfg.daemon.logMaxTotalBytes,
    });
    this.queryCache = new TtlLruCache<string, QueryResponse>({
      maxSize: 256,
      defaultTtlMs: cfg.daemon.cacheTtlMs,
    });
    this.expandCache = new TtlLruCache<string, StashedFullItem>({
      maxSize: 512,
      defaultTtlMs: cfg.daemon.cacheTtlMs,
    });

    this.cloudMemory = deps.cloudMemory;
    this.cloudKnowledge = deps.cloudKnowledge;
    this.dirtyFlusher = deps.dirtyFlusher;
    this.pointerResolver = deps.pointerResolver;

    this.reindex();
  }

  setCloudProviders(providers: {
    cloudMemory?: CloudSearchProvider;
    cloudKnowledge?: CloudKnowledgeProvider;
  }): void {
    if (providers.cloudMemory !== undefined) this.cloudMemory = providers.cloudMemory;
    if (providers.cloudKnowledge !== undefined) this.cloudKnowledge = providers.cloudKnowledge;
  }

  setPluginBridges(bridges: {
    dirtyFlusher?: DirtyFlusher;
    pointerResolver?: PointerResolver;
  }): void {
    if (bridges.dirtyFlusher !== undefined) this.dirtyFlusher = bridges.dirtyFlusher;
    if (bridges.pointerResolver !== undefined) this.pointerResolver = bridges.pointerResolver;
  }

  private reading?: PctxConfig;
  // A single synchronous lookup can verify hundreds of related rows. Re-read
  // the configuration at both boundaries, never retain it over a network wait.
  recallRead<T>(work: () => T): T {
    if (this.reading) return work();
    const snapshot = this.stateStore.loadConfig();
    this.reading = snapshot;
    try {
      const result = work();
      if (
        result instanceof Promise ||
        JSON.stringify(snapshot) !== JSON.stringify(this.stateStore.loadConfig())
      )
        throw Error("changed");
      return result;
    } finally {
      this.reading = undefined;
    }
  }
  getConfig(): PctxConfig {
    return this.reading ?? this.stateStore.loadConfig();
  }

  reindex(options: { fromWatcher?: boolean } = {}): { count: number; version: number } {
    if (options.fromWatcher && Date.now() - this.lastInternalReindexAt < 600) {
      return { count: this.index.size, version: this.index.version };
    }
    const start = Date.now();
    if (!options.fromWatcher) {
      this.lastInternalReindexAt = start;
    }
    const docs = this.mdStore.listAllDocuments();
    // Protect legacy journals containing mixed scopes without changing their files.
    if (this.getConfig().v3)
      for (const doc of docs) {
        if (doc.kind === "daily" && /^> scope: private\b/imu.test(doc.body)) doc.scope = "private";
      }
    this.index.rebuild(docs);
    this.queryCache.clear();
    if (options.fromWatcher) {
      this.logger.info({
        module: "daemon",
        event: "watcher.reindexed",
        message: `Rebuilt BM25 index from file watcher (${docs.length} docs, v${this.index.version})`,
        durationMs: Date.now() - start,
        meta: { docCount: docs.length, version: this.index.version },
      });
    }
    return { count: docs.length, version: this.index.version };
  }

  async profile(
    options: { scope?: Scope; host?: string; localOnly?: boolean } = {},
  ): Promise<ProfileResponse> {
    const start = Date.now();
    const cfg = this.getConfig();
    const scopes = resolveAllowedScopes(cfg, options.host, options.scope);

    if (!options.localOnly && this.dirtyFlusher) {
      await this.dirtyFlusher.flushDirtyWithTimeout(scopes, 2000).catch((err: unknown) => {
        this.logger.warn({
          module: "plugin",
          event: "flush.pre_profile_degraded",
          message: `Dirty bucket flush failed before profile read: ${err instanceof Error ? err.message : String(err)}`,
        });
        return 0;
      });
    }

    const local =
      !options.host && scopes.includes("default") ? (this.localContext?.active() ?? []) : [];
    const values = (kind: string) =>
      local.filter((row) => row.kind === kind).map((row) => row.value);
    const profileText = cfg.bailian.memory.profileEnabled
      ? ""
      : [this.mdStore.readProfile(), ...values("profile")].filter(Boolean).join("\n");
    const activeText = [this.mdStore.readActive(), ...values("focus")].filter(Boolean).join("\n");
    const interests = cfg.bailian.memory.profileEnabled
      ? []
      : [...new Set([...this.mdStore.readInterests().topics, ...values("interest")])];

    const allDocs = this.index.listAll().filter((d) => isScopeAllowed(scopes, d.scope));
    const skills = allDocs
      .filter((d) => d.kind === "skill" && !d.frontmatter.valid_until)
      .map((d) => ({
        id: d.id,
        name: d.frontmatter.skill_name ?? d.title,
        description: d.frontmatter.skill_description ?? d.summary,
        tags: d.frontmatter.skill_tags ?? d.frontmatter.tags,
        scope: d.scope,
      }));
    for (const item of local.filter((row) => row.kind === "skill"))
      skills.push({
        id: item.id,
        name: item.value.split(/[:：]/u)[0],
        description: item.value,
        tags: [],
        scope: "default",
      });
    const digestCount = allDocs.filter(
      (d) =>
        (d.kind === "personal" || d.kind === "procedure" || d.kind === "wiki") &&
        !d.frontmatter.valid_until,
    ).length;
    const dailyCount = allDocs.filter((d) => d.kind === "daily").length;

    const payload: ProfileResponse = {
      scopes,
      profile: profileText,
      active: activeText,
      interests,
      catalog: { skills, digestCount, dailyCount },
      approxTokens: estimateTokens(`${profileText}\n${activeText}\n${JSON.stringify(skills)}`),
    };

    this.safeRecordTrace({
      traceId: randomUUID(),
      timestamp: new Date().toISOString(),
      kind: "profile",
      host: options.host,
      scopes,
      tier: "N/A",
      hitCount: skills.length,
      sources: ["local:profile", "local:active"],
      latencyMs: Date.now() - start,
      approxTokens: payload.approxTokens,
    });

    return payload;
  }

  async query(req: QueryRequest): Promise<QueryResponse> {
    const start = Date.now();
    const requested = queryCloud(req);
    const queryText = typeof req.query === "string" ? req.query.trim() : "";
    if (!queryText) {
      throw new ContextError("INVALID_INPUT", "Query string must not be empty.", 400);
    }

    const cfg = this.getConfig();
    const scopes = resolveAllowedScopes(cfg, req.host, req.scope);
    const mode: QueryMode = req.mode ?? "memories";
    const host =
      req.host === "claude-code" ? "claude" : req.host === "agy" ? "antigravity" : req.host;
    if (
      host &&
      this.requiresProject?.(host) &&
      (!this.managedProject || !this.projectRecall || !scopes.includes("default"))
    )
      throw new ContextError("SCOPE_DENIED", "Project binding required / 需要项目绑定", 403);
    if (this.projectRecall && this.managedProject && host && scopes.includes("default")) {
      return (
        await this.projectRecall({
          host,
          cwd: this.managedProject,
          prompt: queryText,
          cloud: requested,
          mode,
          topK: req.topK,
        })
      ).response;
    }
    const topK = req.topK ?? cfg.retrieval.defaultTopK;

    const allowed =
      requested &&
      (req.scope ?? cfg.scopes.default) !== "private" &&
      scopes.includes("default") &&
      safeQuery(queryText, cfg) &&
      (this.queryAllowed?.(host, queryText) ?? true);
    const memReady =
      allowed &&
      mode !== "chunks" &&
      !!this.cloudMemory &&
      (this.cloudMemory.isConfigured?.() ?? true);
    const kbReady =
      allowed &&
      mode !== "memories" &&
      !!this.cloudKnowledge &&
      (this.cloudKnowledge.isConfigured?.() ?? true);
    const status = cloudState(mode, !requested ? "local" : !allowed ? "denied" : "unavailable");
    if (allowed && this.dirtyFlusher) {
      const flushed = await this.dirtyFlusher
        .flushDirtyWithTimeout(scopes, 2000)
        .catch((err: unknown) => {
          this.logger.warn({
            module: "plugin",
            event: "flush.pre_query_degraded",
            message: `Dirty bucket flush failed before query: ${err instanceof Error ? err.message : String(err)}`,
          });
          return 0;
        });
      if (flushed > 0) {
        this.reindex();
      }
    }

    if (
      allowed &&
      (JSON.stringify(cfg) !== JSON.stringify(this.getConfig()) ||
        this.queryAllowed?.(host, queryText) === false ||
        (host && this.requiresProject?.(host)))
    )
      throw new ContextError("SCOPE_DENIED", "Query permissions changed / 查询权限已变化", 403);

    // Tier 0: Exact/normalized in-memory LRU cache
    const cacheKey = sha256Text(
      JSON.stringify({
        q: queryText.toLowerCase(),
        host: req.host,
        identity: cfg.v3 && [cfg.v3.tenant, cfg.v3.principal, cfg.v3.epoch, cfg.v3.automation],
        status,
        requestedScope: req.scope ?? cfg.scopes.default,
        scopes,
        mode,
        topK,
        asOf: req.asOf ?? null,
        v: this.index.version,
      }),
    );
    const cached = !memReady && !kbReady && this.queryCache.get(cacheKey);
    if (cached) {
      const traceId = randomUUID();
      const response: QueryResponse = {
        ...cached,
        traceId,
        tier: "T0",
        latencyMs: Date.now() - start,
      };
      this.safeRecordTrace({
        traceId,
        timestamp: new Date().toISOString(),
        kind: "query",
        host: req.host,
        scopes,
        mode,
        query: this.allowCloudHit ? undefined : queryText,
        tier: "T0",
        hitCount: response.items.length,
        sources: [...new Set(response.items.map((i) => i.origin))],
        latencyMs: response.latencyMs,
        approxTokens: response.approxTokens,
      });
      return response;
    }

    // Tier 1: Local BM25 search
    const localRawHits = this.index.search(queryText, {
      allowedScopes: scopes,
      topK: Math.max(topK * 2, 10),
      asOf: req.asOf,
    });
    const localCandidates: RetrievalCandidate[] = localRawHits.map((hit) =>
      this.localDocToCandidate(hit.doc, hit.score, hit.inlinks, hit.outlinks),
    );

    if (!memReady && !kbReady) {
      const sliced = localCandidates.slice(0, topK);
      const compact = cropCandidatesForLlm(
        sliced,
        this.expandCache,
        cfg.retrieval.shortContentMaxChars,
      );
      const traceId = randomUUID();
      const approxTokens = estimateTokens(JSON.stringify(compact));
      const response: QueryResponse = {
        traceId,
        tier: "T1",
        cloud: status,
        mode,
        scopes,
        items: compact,
        approxTokens,
        latencyMs: Date.now() - start,
      };
      this.queryCache.set(cacheKey, response);
      this.recordRetrievalSidecars(response, queryText, req.host);
      return response;
    }

    // Tier 2: Multi-source parallel retrieval + algorithm RRF fusion (0 LLM)
    const lists: RetrievalCandidate[][] = [];
    if (localCandidates.length > 0) {
      lists.push(localCandidates);
    }

    const cloudScopes: Scope[] = !cfg.v3 && cfg.bailian.syncPrivate ? scopes : ["default"];
    const batches = await Promise.all([
      searchLeg(
        status,
        "memory",
        memReady ? () => this.cloudMemory!.searchMemory(queryText, cloudScopes, topK) : undefined,
        5000,
      ),
      searchLeg(
        status,
        "knowledge",
        kbReady
          ? () => this.cloudKnowledge!.searchKnowledge(queryText, cloudScopes, topK)
          : undefined,
        5000,
      ),
    ]);
    for (const [kind, state] of Object.entries(status)) {
      if (state === "timeout" || state === "error" || state === "denied")
        this.logger.warn({
          module: "engine",
          event: `query.t2_${kind}_degraded`,
          message: `Cloud search degraded / 云检索降级 (${kind}, ${state})`,
        });
    }
    if (
      JSON.stringify(cfg) !== JSON.stringify(this.getConfig()) ||
      this.queryAllowed?.(host, queryText) === false ||
      (host && this.requiresProject?.(host))
    ) {
      Object.assign(status, cloudState(mode, "denied"));
      lists.length = 0;
    } else {
      for (const batch of batches)
        lists.push(
          batch.filter(
            (hit) =>
              cloudScopes.includes(hit.scope) &&
              !hit.superseded_by &&
              !hit.valid_until &&
              (!hit.valid_from || Date.parse(hit.valid_from) <= Date.now()) &&
              (!this.allowCloudHit || hit.source === "pctx-v3:approved" || this.allowCloudHit(hit)),
          ),
        );
    }
    const seen = new Set<string>();
    const fused = filterBiTemporalCandidates(rrfFuse(lists, cfg.retrieval.rrfK), req.asOf)
      .filter((item) => {
        const key = item.fullContent.trim();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, topK);
    const compact = cropCandidatesForLlm(
      fused,
      this.expandCache,
      cfg.retrieval.shortContentMaxChars,
    );
    const traceId = randomUUID();
    const approxTokens = estimateTokens(JSON.stringify(compact));
    const response: QueryResponse = {
      traceId,
      tier: "T2",
      cloud: status,
      mode,
      scopes,
      items: compact,
      approxTokens,
      latencyMs: Date.now() - start,
    };

    this.recordRetrievalSidecars(response, queryText, req.host);
    return response;
  }

  async expand(
    ids: string[],
    options: { host?: string; scope?: Scope } = {},
  ): Promise<ExpandResultItem[]> {
    const start = Date.now();
    const cfg = this.getConfig();
    const scopes = resolveAllowedScopes(cfg, options.host, options.scope);
    const results: ExpandResultItem[] = [];

    for (const id of ids) {
      // 1. BFF 10-minute in-memory cache hit
      const stashed = this.expandCache.get(id);
      if (
        stashed &&
        isScopeAllowed(scopes, stashed.scope) &&
        (stashed.origin === "local" || !this.allowCloudHit || this.allowCloudHit(stashed))
      ) {
        results.push({
          id,
          found: true,
          origin: stashed.origin,
          title: stashed.title,
          content: stashed.content,
          source: stashed.source,
          relPath: stashed.relPath,
          inlinks: stashed.inlinks,
          outlinks: stashed.outlinks,
        });
        continue;
      }

      // 2. Local Markdown store lookup
      const localDoc = this.index.getById(id);
      if (localDoc && isScopeAllowed(scopes, localDoc.scope)) {
        const links = this.index.getLinks(localDoc.relPath);
        results.push({
          id: localDoc.id,
          found: true,
          origin: "local",
          title: localDoc.title,
          content: localDoc.body,
          source: localDoc.frontmatter.source,
          relPath: localDoc.relPath,
          inlinks: links.inlinks,
          outlinks: links.outlinks,
        });
        continue;
      }

      // 3. External URI pointer via pluggable Source Plugin (e.g. dingtalk://...)
      if (id.includes("://") && this.pointerResolver) {
        const resolved = await this.pointerResolver.resolvePointer(id);
        if (resolved) {
          if (resolved.unavailable) {
            results.push({
              id,
              found: false,
              origin: "plugin",
              message: resolved.message ?? `Source plugin for "${id}" is not enabled.`,
            });
          } else {
            results.push({
              id,
              found: true,
              origin: "plugin",
              title: resolved.title ?? id,
              content: resolved.text ?? "",
              source: id,
            });
          }
          continue;
        }
      }

      // 4. Fallback: Bailian cloud skill export
      if (
        this.cloudMemory?.exportSkill &&
        (!this.allowCloudHit ||
          ((options.scope ?? cfg.scopes.default) !== "private" && scopes.includes("default")))
      ) {
        const exported = await this.cloudMemory.exportSkill(id).catch((err: unknown) => {
          this.logger.warn({
            module: "engine",
            event: "expand.cloud_skill_degraded",
            message: `Cloud skill export failed for "${id}": ${err instanceof Error ? err.message : String(err)}`,
            meta: { id },
          });
          return undefined;
        });
        if (exported && isScopeAllowed(scopes, exported.scope)) {
          if (!this.allowCloudHit) this.expandCache.set(id, exported);
          results.push({
            id,
            found: true,
            origin: exported.origin,
            title: exported.title,
            content: exported.content,
            source: exported.source,
          });
          continue;
        }
      }

      results.push({ id, found: false, message: `Item "${id}" not found or out of scope.` });
    }

    this.safeRecordTrace({
      traceId: randomUUID(),
      timestamp: new Date().toISOString(),
      kind: "expand",
      host: options.host,
      scopes,
      tier: "T3",
      hitCount: results.filter((r) => r.found).length,
      sources: [...new Set(results.map((r) => r.origin ?? "miss"))],
      latencyMs: Date.now() - start,
      approxTokens: estimateTokens(JSON.stringify(results)),
    });

    return results;
  }

  async skillUse(
    id: string,
    options: { host?: string; scope?: Scope } = {},
  ): Promise<ExpandResultItem> {
    if (
      id.startsWith("local-review-") &&
      !options.host &&
      resolveAllowedScopes(this.getConfig(), options.host, options.scope).includes("default")
    ) {
      const item = this.localContext?.active().find((row) => row.id === id && row.kind === "skill");
      if (item) return { id, found: true, origin: "local", content: item.value };
    }
    const [first] = await this.expand([id], options);
    if (!first || !first.found) {
      throw new ContextError("NOT_FOUND", first?.message ?? `Skill "${id}" not found.`, 404);
    }
    return first;
  }

  traverse(
    pathOrId: string,
    options: { host?: string; scope?: Scope; depth?: number } = {},
  ): { root?: TraverseNode; neighbors: TraverseNode[] } {
    const cfg = this.getConfig();
    const scopes = resolveAllowedScopes(cfg, options.host, options.scope);
    return this.index.traverse(pathOrId, scopes, options.depth ?? 1);
  }

  async curate(req: CurateRequest): Promise<CurateResponse> {
    const text = req.text.trim();
    if (!text) {
      throw new ContextError("INVALID_INPUT", "Curate text must not be empty.", 400);
    }

    const cfg = this.getConfig();
    const targetScope = req.scope ?? cfg.scopes.default;
    // Enforce scope authorization
    resolveAllowedScopes(cfg, req.host, targetScope);

    const kind = req.kind ?? "daily";
    const jobKey = cfg.v3
      ? sha256Text(
          JSON.stringify([
            kind,
            targetScope,
            text,
            req.title,
            req.source,
            req.host,
            req.files,
            req.summary,
            req.tags,
            req.links,
            req.localOnly,
            req.verifiedSelf,
          ]),
        )
      : `curate:${kind}:${targetScope}:${sha256Text(text).slice(0, 12)}`;

    return this.queue.enqueue(jobKey, async () => {
      if (this.allowCapture?.(kind, req.host) === false)
        throw new ContextError("SCOPE_DENIED", "Collection disabled / 来源已停止采集", 403);
      let id: string;
      let relPath: string;

      // Only original curate calls can grant automatic ingestion. Never scan
      // the wiki directory or re-import a projection written by Dream.
      const original =
        cfg.v3 &&
        !req.localOnly &&
        targetScope === "default" &&
        !req.source &&
        !req.links?.length &&
        ![req.title, req.summary, ...(req.tags ?? []), ...(req.files ?? [])].some(
          (value) =>
            !!value &&
            (excludedFromArchive(value, cfg) ||
              /^(private|derived|dream|recall|temporary|local-only|draft)$/iu.test(value)),
        ) &&
        !archiveRestriction(text);
      if (kind === "daily") {
        const segmentId = cfg.v3 ? randomUUID() : undefined;
        const res = this.mdStore.appendDailyEntry({
          segmentId,
          text,
          scope: targetScope,
          title: req.title,
          source: req.source ?? (req.host ? `agent:${req.host}` : "cli"),
          files: req.files,
        });
        relPath = res.relPath;
        id = `daily:${segmentId ?? sha256Text(text).slice(0, 8)}`;
        if (segmentId && original && !/^### /mu.test(text)) {
          if (/^(关注事项|关注|兴趣|画像|技能)[：:]/u.test(text)) {
            if (req.verifiedSelf === true && !req.host && !req.files?.length)
              await this.localContext?.capture(relPath, segmentId, text);
          } else
            await this.recordDaily?.(
              relPath,
              segmentId,
              text,
              req.verifiedSelf === true && !req.host,
              req.host,
            );
        }
      } else {
        const doc = this.mdStore.writeDigestEntry({
          fileName: cfg.v3 ? randomUUID() : undefined,
          kind,
          title: req.title ?? text.slice(0, 40),
          summary: req.summary ?? (text.length > 80 ? `${text.slice(0, 80)}...` : text),
          content: text,
          scope: targetScope,
          source:
            req.source ??
            (req.files?.length ? `file:${req.files.join(",")}` : `agent:${req.host ?? "cli"}`),
          trust: "agent",
          tags: req.tags,
          links: req.links,
          skillName: req.skillName,
          skillDescription: req.skillDescription,
          skillTags: req.skillTags,
        });
        id = doc.id;
        relPath = doc.relPath;
        if (
          kind === "wiki" &&
          original &&
          !req.files?.length &&
          this.recordWiki &&
          !/(?:https?:\/\/|\[\[|(?:来源|转载|摘自|转述|参考文献|原文|出处)[:：]|(?:^|\n)>|\/(?:Users|home|private|var)\/)/imu.test(
            text,
          )
        ) {
          await this.recordWiki(
            text,
            () => this.mdStore.loadDocument(doc.absPath).raw === doc.raw,
            req.host,
          );
        }
      }

      if (
        this.managedProject &&
        req.host &&
        targetScope === "default" &&
        !req.source &&
        !req.links?.length &&
        !archiveRestriction(text)
      ) {
        const host =
          req.host === "claude-code" ? "claude" : req.host === "agy" ? "antigravity" : req.host;
        this.bindMaterial?.(host, this.managedProject, relPath, id, kind, text);
      }
      this.reindex();
      this.safeRecordTrace({
        traceId: randomUUID(),
        timestamp: new Date().toISOString(),
        kind: "curate",
        host: req.host,
        scopes: [targetScope],
        tier: "N/A",
        hitCount: 1,
        sources: [relPath],
        latencyMs: 0,
        approxTokens: estimateTokens(text),
      });

      return { id, relPath, scope: targetScope, kind };
    });
  }

  getTraces(options: { date?: string; limit?: number } = {}): TraceRecord[] {
    return this.sidecar.readTraces(options);
  }

  getLogs(
    options: { date?: string; level?: LogLevel; module?: string; limit?: number } = {},
  ): LogRecord[] {
    return this.logger.readLogs(options);
  }

  getLogStorageStats(): CacheStorageStats {
    return inspectCacheStorage(this.stateStore.paths.home);
  }

  cleanLogs(options: CleanCacheOptions = {}): CleanCacheResult {
    return cleanCacheLogs(this.stateStore.paths.home, options);
  }

  getStats(): StatsSidecar {
    return this.sidecar.readStats();
  }

  private localDocToCandidate(
    doc: LocalMemoryDocument,
    score: number,
    inlinks: string[],
    outlinks: string[],
  ): RetrievalCandidate {
    return {
      id: doc.id,
      origin: "local",
      kind: doc.kind,
      scope: doc.scope,
      title: doc.title,
      summary: doc.summary,
      fullContent: doc.body,
      score,
      valid_from: doc.frontmatter.valid_from,
      valid_until: doc.frontmatter.valid_until,
      superseded_by: doc.frontmatter.superseded_by,
      source: doc.frontmatter.source,
      relPath: doc.relPath,
      inlinks,
      outlinks,
      skillName: doc.frontmatter.skill_name,
      skillDescription: doc.frontmatter.skill_description,
      skillTags: doc.frontmatter.skill_tags,
    };
  }

  private recordRetrievalSidecars(response: QueryResponse, queryText: string, host?: string): void {
    this.safeRecordTrace({
      traceId: response.traceId,
      timestamp: new Date().toISOString(),
      kind: "query",
      host,
      scopes: response.scopes,
      mode: response.mode,
      query: this.allowCloudHit ? undefined : queryText,
      tier: response.tier,
      hitCount: response.items.length,
      sources: [...new Set(response.items.map((i) => i.origin))],
      latencyMs: response.latencyMs,
      approxTokens: response.approxTokens,
    });
    try {
      this.sidecar.recordHits(response.items.map((i) => i.id));
    } catch {
      // sidecar failures never break query path
    }
  }

  private safeRecordTrace(record: TraceRecord): void {
    try {
      this.sidecar.appendTrace(record);
    } catch {
      // sidecar failures never break request path
    }
  }
}
