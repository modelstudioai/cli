import { cloudMatches } from "./dream-reuse.ts";
import { searchLeg } from "../engine/query-cloud.ts";
import { budgetTransport, BudgetDenied } from "./budget.ts";
import { directoryReader } from "./catalog-read.ts";
import { NativeMemory } from "./native-memory.ts";
import {
  memoryEndpoint,
  memoryAddAsyncPath,
  memorySearchPath,
  memoryEventPath,
  knowledgeSearchEndpoint,
  ragEndpoint,
  RAG_PATHS,
  type MemoryAddAsyncResponse,
  type MemoryEventResponse,
  type RagIndexJobStatusResponse,
  type RagDescribeFileResponse,
} from "bailian-cli-core";
import {
  BailianMemoryAdapter,
  BailianKnowledgeAdapter,
  FetchBailianTransport,
  type BailianTransport,
  type BailianHttpRequest,
} from "../adapters/bailian/index.ts";
import type { ContextEngine, StashedFullItem } from "../engine/index.ts";
import {
  assertEvalIsolation,
  ContextError,
  isCaptureDisabledByEnv,
  type PctxConfig,
} from "../shared/index.ts";
import type { ManualArchive } from "./manual.ts";
import { keyOf, digest } from "./store.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Item } from "./recall.ts";
import type { Evidence } from "./registry.ts";
import { access, agentSource, classify } from "./source-policy.ts";
import { policy as hostPolicy } from "./host-policy.ts";
import { unsafeText, archiveRestriction, matchesSensitive, credentialRisk } from "./privacy.ts";
import { dwsGuard, validDws } from "./dws-cloud.ts";
import { Originals } from "./originals.ts";
import { CloudDream } from "./cloud-dream.ts";
import { drainHost } from "./host-policy.ts";
import type { Source } from "./registry.ts";
import type { Archive } from "./runtime.ts";
import { RejectedSend, type Reference, type Remote } from "./gateway.ts";
import type { Stages } from "./staged.ts";
import { createModelSender, observeSend } from "./ports.ts";
import { automation, targetOf } from "./permissions.ts";
import type { PctxMeter } from "./meter.ts";

const denied = () =>
  new ContextError(
    "SCOPE_DENIED",
    "Cloud access is unavailable or has changed / 云端授权不可用或已变更",
    403,
  );
/** Only the local CLI's explicit manual mode can construct this bridge. Never open the legacy transport. */
export function manualBridge(
  engine: ContextEngine,
  initial: PctxConfig,
  apiKey: () => string | undefined,
  injected?: BailianTransport,
) {
  const { memory, knowledge, workspaceId } = initial.bailian;
  if (!workspaceId || !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(workspaceId)) return;
  assertEvalIsolation({ targetHome: engine.stateStore.paths.home, config: initial });
  const target = targetOf(initial);
  const mode = automation(initial);
  const recallLimit = new AsyncLocalStorage<{ until: number; valid: () => boolean }>();
  let dream: CloudDream | undefined;
  let bound: Archive | undefined;
  const origin = new URL(memoryEndpoint(workspaceId, "/")).origin;
  const current = () => {
    const cfg = engine.getConfig();
    return (
      mode !== "local" &&
      automation(cfg) === mode &&
      targetOf(cfg) === target &&
      cfg.bailian.memory.obsProjectId === memory.obsProjectId &&
      cfg.bailian.memory.skillProjectId === memory.skillProjectId &&
      JSON.stringify(cfg.bailian.memory.rules) === JSON.stringify(memory.rules) &&
      cfg.bailian.memory.profileEnabled === memory.profileEnabled
    );
  };
  const check = () => {
    assertEvalIsolation({ targetHome: engine.stateStore.paths.home, config: engine.getConfig() });
    if (!current() || dwsGuard.getStore()?.() === false) throw denied();
  };
  // Keep errors, service bodies and signed upload URLs out of app logs.
  const raw = budgetTransport(
    injected ?? new FetchBailianTransport(apiKey, { observe: observeSend, redirect: "error" }),
    () => engine.getConfig(),
    () => bound?.store,
  );
  const transport: BailianTransport = {
    async requestJson<T>(req: BailianHttpRequest) {
      check();
      if (
        credentialRisk(JSON.stringify(req.body ?? {})) ||
        (req.rawBody && credentialRisk(Buffer.from(req.rawBody).toString())) ||
        new URL(req.url).origin !== origin
      )
        throw denied();
      if (
        mode === "search" &&
        !(
          req.url === knowledgeSearchEndpoint(workspaceId) ||
          req.url === memoryEndpoint(workspaceId, memorySearchPath()) ||
          (req.method === "GET" && new URL(req.url).pathname.endsWith("/user_profile"))
        )
      )
        throw denied();
      try {
        const limit = recallLimit.getStore();
        if (limit && (!limit.valid() || Date.now() >= limit.until)) throw denied();
        const result = await raw.requestJson<T>({
          ...req,
          observe: observeSend,
          ...(limit ? { timeoutMs: Math.max(1, limit.until - Date.now()) } : {}),
        });
        check();
        if (
          !result ||
          typeof result !== "object" ||
          ("success" in result && result.success === false)
        )
          throw Error("invalid_response");
        return result;
      } catch (error) {
        if (error instanceof BudgetDenied) {
          throw error;
        }
        const status = error instanceof ContextError ? error.statusCode : 502;
        if (
          error instanceof ContextError &&
          error.code === "BAILIAN_ERROR" &&
          (status === 401 || status === 403) &&
          req.url === memoryEndpoint(workspaceId, memoryAddAsyncPath())
        )
          throw new RejectedSend("denied");
        throw new ContextError(
          "BAILIAN_ERROR",
          "Bailian request failed / 百炼请求失败 (HTTP " + status + ")",
          status,
          error instanceof ContextError ? error.details : undefined,
        );
      }
    },
    async putRaw(url, data, headers) {
      check();
      if (mode === "search" || credentialRisk(Buffer.from(data).toString())) throw denied();
      const dst = new URL(url);
      if (
        dst.protocol !== "https:" ||
        !dst.hostname.endsWith(".aliyuncs.com") ||
        dst.username ||
        dst.password
      )
        throw denied();
      await raw.putRaw(url, data, headers);
      check();
    },
  };
  const getConfig = () => ({ ...initial, bailian: { ...initial.bailian, syncPrivate: false } });
  const options = { getConfig, getWorkspaceId: () => workspaceId, stateStore: engine.stateStore };
  const uploader = new BailianKnowledgeAdapter({ ...options, transport });
  const sendModel = createModelSender(transport, workspaceId);
  const remote: Remote = {
    async submit(action, bytes, job) {
      if (
        action !== "messages" ||
        job.target !== target ||
        !memory.userId ||
        !memory.libraryId ||
        !bound?.native
      )
        throw denied();
      const texts = JSON.parse(Buffer.from(bytes).toString("utf8")) as string[];
      const result = await transport.requestJson<MemoryAddAsyncResponse>({
        url: memoryEndpoint(workspaceId, memoryAddAsyncPath()),
        method: "POST",
        body: {
          user_id: memory.userId,
          memory_library_id: memory.libraryId,
          ...bound.native.body(job, texts),
          meta_data: { scope: "default", source: "pctx-v3:" + job.key },
        },
      });
      const events = result.events ?? [];
      if (events.some((e) => !e.event_id)) throw Error("incomplete_receipt");
      return [
        ...new Set(
          [result.event_id, ...events.map((e) => e.event_id)].filter(
            (x): x is string => typeof x === "string" && !!x,
          ),
        ),
      ];
    },
    async event(id) {
      const result = await transport.requestJson<MemoryEventResponse>({
        method: "GET",
        url: memoryEndpoint(workspaceId, memoryEventPath(id)),
      });
      const event = result.events?.find((item) => item.event_id === id);
      if (
        !event ||
        (event.user_id && event.user_id !== memory.userId) ||
        (event.memory_library_id && event.memory_library_id !== memory.libraryId)
      )
        throw Error("unmatched_event");
      const state = event.status === "SUCCESS" ? "SUCCEEDED" : event.status;
      if (
        state !== "SUCCEEDED" &&
        state !== "FAILED" &&
        state !== "UNRECORDED" &&
        state !== "PENDING" &&
        state !== "RUNNING"
      )
        throw Error("unknown_event");
      bound?.native?.recordEvent(id, state, event);
      return {
        state,
        nodes: (event.result ?? []).flatMap((item) =>
          item.event !== "DELETE" && item.memory_node_id ? [item.memory_node_id] : [],
        ),
      };
    },
    async file() {
      throw denied();
    },
    async remove() {
      throw denied();
    },
  };
  const stages: Stages = {
    async upload(bytes, job) {
      if (
        job.target !== target ||
        !knowledge.indexId ||
        !knowledge.agentId ||
        !knowledge.categoryId
      )
        throw denied();
      bound?.originals?.check(job);
      const extension = bound?.originals?.extension(job) ?? ".md";
      const result = await uploader.uploadBytes(Buffer.from(bytes), {
        workspaceId,
        fileName: "pctx-" + job.payload.slice(0, 24) + extension,
        recheck: () => {
          check();
          bound?.originals?.check(job);
          dream?.checkUpload(job.source);
        },
        categoryId: knowledge.categoryId,
        tags: ["pctx", "default"],
      });
      return result.fileId;
    },
    async describe(file) {
      const { data } = await transport.requestJson<RagDescribeFileResponse>({
        url: ragEndpoint(workspaceId, RAG_PATHS.describeFile),
        method: "POST",
        body: { fileId: file },
      });
      if (data?.fileId !== file) throw Error("wrong_file");
      const status = data.status;
      return status === "SUCCESS" ? "PARSE_SUCCESS" : (status ?? "UNKNOWN");
    },
    async append(file, destination) {
      if (destination !== target || !knowledge.indexId) throw denied();
      const result = await transport.requestJson<{
        data?: { id?: string; jobId?: string; ingestionId?: string; ingestion_id?: string };
      }>({
        url: ragEndpoint(workspaceId, RAG_PATHS.indexJobCreate),
        method: "POST",
        body: { indexId: knowledge.indexId, sourceType: "DATA_CENTER_FILE", docIds: [file] },
      });
      return (
        result.data?.ingestionId ??
        result.data?.ingestion_id ??
        result.data?.jobId ??
        result.data?.id ??
        ""
      );
    },
    async status(ticket, cursor) {
      if (!knowledge.indexId) throw denied();
      const url = new URL(ragEndpoint(workspaceId, RAG_PATHS.indexJobStatus));
      const page = Number(cursor ?? 1);
      url.search = new URLSearchParams({
        index_id: knowledge.indexId,
        job_id: ticket,
        page_size: "100",
        page_number: String(page),
      }).toString();
      const { data } = await transport.requestJson<RagIndexJobStatusResponse>({
        url: url.href,
        method: "GET",
      });
      const rows = data?.rows ?? [];
      const count = data?.total_count;
      if (
        !data ||
        !Number.isSafeInteger(count) ||
        !count ||
        rows.length !== Math.min(100, count - (page - 1) * 100)
      )
        return { state: "PENDING", documents: [] };
      return {
        state: data.ingestion_status ?? "UNKNOWN",
        next: page * 100 < count ? String(page + 1) : undefined,
        documents: rows.map((row) => ({
          file: row.doc_id ?? "",
          state: [row.code, row.status].some((s) => s?.includes("FAILED"))
            ? "FAILED"
            : (row.code ?? row.status ?? "UNKNOWN"),
        })),
      };
    },
    async probe(file, destination, job) {
      if (!job || destination !== target || !knowledge.agentId) throw denied();
      const ext = bound?.originals?.extension(job);
      const marker = ext
        ? (bound?.originals?.feature(job) ?? "pctx-" + job.payload.slice(0, 24) + ext)
        : "pctx-ref-" + job.evidence[0].slice(0, 24);
      const result = await transport.requestJson<{ data?: { nodes?: Hit[] }; nodes?: Hit[] }>({
        url: knowledgeSearchEndpoint(workspaceId),
        method: "POST",
        body: { agent_id: knowledge.agentId, query: marker },
      });
      return (result.data?.nodes ?? result.nodes ?? []).some(
        (n) => n.metadata?.doc_id === file && (ext ? !!n.text?.trim() : n.text?.includes(marker)),
      )
        ? file
        : undefined;
    },
  };
  type Hit = { text?: string; metadata?: { doc_id?: string } };
  return {
    target,
    check,
    options: {
      manualTarget: target,
      verifyOnline: (row: Source) =>
        current() &&
        (bound?.store.get("originalBinding", row.source)
          ? !!bound.originals?.valid(row)
          : row.origin === "dws"
            ? !!bound && validDws(bound, engine.getConfig(), row)
            : !!dream?.valid(row)),
      remote,
      stages,
      modelSender: (async (purpose, body) => {
        const cfg = engine.getConfig();
        if (
          purpose === "synthesis"
            ? !dream?.enabled()
            : !cfg.models || !cfg.split?.enabled || !cfg.route?.enabled
        )
          throw denied();
        if (matchesSensitive(JSON.stringify(body), cfg)) throw denied();
        return sendModel(purpose, body);
      }) as typeof sendModel,
    },
    attach(archive: Archive, meter: PctxMeter, manual?: ManualArchive) {
      bound = archive;
      if (mode === "auto")
        archive.originals = new Originals(
          archive,
          () => engine.getConfig(),
          engine.mdStore.paths.home,
          target,
          () => current() && !!apiKey(),
        );
      const cloud = new CloudDream(archive, engine, target);
      archive.cloudDream = dream = cloud;
      if (mode === "auto" && manual) {
        archive.drainHost = async () => {
          if (current() && apiKey())
            await drainHost(archive, manual, () => engine.stateStore.loadConfig());
        };
        engine.recordWiki = async (text, unchanged, host) => {
          if (isCaptureDisabledByEnv()) return;
          const valid = () =>
            current() &&
            !!apiKey() &&
            engine.getConfig().scopes.default === "default" &&
            (!host ||
              (access(archive.store, agentSource(host)).sync &&
                hostPolicy(archive.store, host, engine.getConfig()).chat &&
                hostPolicy(archive.store, host, engine.getConfig()).mode === "auto")) &&
            engine.getConfig().controls?.wiki !== "local" &&
            !matchesSensitive(text, engine.getConfig()) &&
            unchanged();
          try {
            if (!valid() || archiveRestriction(text) || Buffer.byteLength(text) > 8192) return;
            // Share note identity with daily ingestion but never enable Memory
            // or synthesis for a wiki card.
            await manual.autoDaily(text, false, valid, { source: "wiki", object: keyOf(text) });
          } catch {
            engine.logger.warn({
              module: "engine",
              event: "wiki.review",
              message:
                "Wiki saved locally, check archive status / 知识卡已保存在本地，请核对归档状态",
            });
          }
        };
      }
      engine.recordDaily = async (journal, segment, text, self, host) => {
        if (isCaptureDisabledByEnv()) return;
        try {
          if (!current() || mode === "search" || engine.getConfig().scopes.default === "private")
            return;
          const source = host ? agentSource(host) : "daily";
          const material = { source, object: segment };
          const limits = access(archive.store, source);
          const permitted = () =>
            current() &&
            !!apiKey() &&
            cloud.validateDaily(journal, segment, text) &&
            (!host ||
              (hostPolicy(archive.store, host, engine.getConfig()).mode === mode &&
                hostPolicy(archive.store, host, engine.getConfig()).chat));
          if (!limits.sync || !permitted()) {
            if (limits.dream !== "off") cloud.filteredDaily();
            return;
          }
          if (limits.dream !== "off" && cloud.enabled()) {
            const decision = await classify(archive, engine.getConfig(), material, text, permitted);
            if (decision.allow && decision.row.result === "ordinary")
              cloud.register(journal, segment, text, host);
          }
          if (
            mode === "auto" &&
            manual &&
            apiKey() &&
            engine.getConfig().controls?.daily !== "local"
          )
            await manual.autoDaily(
              text,
              !!self,
              () =>
                current() &&
                engine.getConfig().scopes.default === "default" &&
                engine.getConfig().controls?.daily !== "local" &&
                permitted(),
              material,
            );
        } catch {
          engine.logger.warn({
            module: "dream",
            event: "registration.failed",
            message: "Automatic archive needs review. Check archive status.",
          });
        }
      };
      const readTransport = meter.bind(transport);
      archive.native = new NativeMemory(
        archive,
        () => engine.getConfig(),
        readTransport,
        target,
        () => current() && !!apiKey(),
      );
      const mem = new BailianMemoryAdapter({ ...options, transport: readTransport });
      const kb = new BailianKnowledgeAdapter({ ...options, transport: readTransport });
      cloud.readMarker = async (marker, remote) => {
        if (!current() || !apiKey() || !/^pctx-ref-[a-f0-9]{24}$/u.test(marker)) throw denied();
        const hits = await kb.searchKnowledge(marker, ["default"], 20);
        return hits
          .filter(
            (h) =>
              h.source === "bailian:kb:" + remote &&
              h.scope === "default" &&
              !h.superseded_by &&
              !h.valid_until,
          )
          .map((h) => h.fullContent);
      };
      function visible(hit: Pick<StashedFullItem, "id" | "origin" | "source" | "scope">) {
        if (
          ("kind" in hit && hit.kind === "skill" && hit.origin !== "bailian_rag") ||
          hit.scope !== "default" ||
          !current()
        )
          return false;
        const kind = hit.origin === "bailian_rag" ? "knowledge" : "memory";
        const remoteId = kind === "knowledge" ? hit.source?.replace(/^bailian:kb:/u, "") : hit.id;
        if (!remoteId || /^kb_\d+_/u.test(remoteId)) return false;
        const refs = archive.store
          .all<Reference>("ref")
          .filter((r) => r.remote === remoteId && r.kind === kind);
        // Derived knowledge is reconstructed claim by claim. Never return a cloud
        // document with its embedded evidence markers through general search.
        if (
          refs.some(
            (ref) =>
              archive.store.get("taskOrigin", ref.key) ||
              archive.store.get("dreamOrigin", ref.source) ||
              archive.store.get("hostOrigin", ref.source),
          )
        )
          return false;
        if (refs.length)
          return refs.some(
            (ref) =>
              ref.target === target &&
              (kind !== "memory" || archive.native?.allows(ref.key)) &&
              archive.gateway?.visible(ref),
          );
        // Existing, authorized pre-V3 data may be queried. Never expose pending V3 uploads.
        if (
          kind === "knowledge" &&
          archive.store.all<{ file: string }>("ticket").some((t) => t.file === remoteId)
        )
          return false;
        return !hit.source?.startsWith("pctx-v3:");
      }
      cloud.lookup = async (term, kind) => {
        const cfg = engine.getConfig();
        if (!cloud.enabled() || !current() || !apiKey() || unsafeText(term, cfg)) return [];
        const allowed = (ref: Reference) => {
          if (
            ref.kind !== kind ||
            ref.target !== target ||
            !archive.gateway?.visible(ref) ||
            (kind === "memory" &&
              (!archive.native?.allows(ref.key) ||
                (!archive.store.get("nativeSend", ref.key) &&
                  (cfg.bailian.memory.rules ||
                    cfg.bailian.memory.profileEnabled ||
                    !cfg.bailian.memory.obsProjectId))))
          )
            return false;
          const origin =
            archive.store.get<import("./dream-ledger.ts").Index>("dreamReference", ref.key) ??
            archive.store.get<
              Pick<
                import("./dream-ledger.ts").Index,
                "source" | "generation" | "parents" | "sent"
              > & { audience?: string }
            >("dreamReceipt", ref.key);
          if (!origin || (origin.audience && origin.audience !== "default")) return false;
          const finding = origin.parents?.at(-1);
          if (
            !finding ||
            archive.store.get<{ result: string }>("privacyRecord", finding)?.result !== "ordinary"
          )
            return false;
          const limits = access(archive.store, origin.source, origin.parents, origin.sent);
          return (
            limits.sync &&
            !limits.private &&
            limits.dream !== "off" &&
            limits.generation === origin.generation
          );
        };
        const eligible = archive.store.all<Reference>("ref").filter(allowed);
        if (!eligible.length) return [];
        const hits =
          kind === "memory"
            ? await mem.searchMemory(term, ["default"], 3)
            : await kb.searchKnowledge(term, ["default"], 3);
        return hits.filter(visible).flatMap((hit) => {
          const remote = kind === "knowledge" ? hit.source?.replace(/^bailian:kb:/u, "") : hit.id;
          const ref = eligible.find((entry) => entry.remote === remote);
          if (!ref || !hit.fullContent || unsafeText(hit.fullContent, cfg) || !allowed(ref))
            return [];
          return [{ key: ref.key, content: hit.fullContent.slice(0, 512) }];
        });
      };
      engine.allowCloudHit = visible;
      engine.projectCloud = (proofs, host, project, parents, views) => {
        if (!current() || !apiKey()) return;
        const store = archive.store;
        const identity = keyOf(apiKey(), target);
        const permission = hostPolicy(store, host, engine.getConfig());
        // A remote id alone never grants access. Resolve only references whose
        // complete lineage terminates in verified project inputs.
        type Reason = keyof NonNullable<import("../engine/query-cloud.ts").SearchCounts["rows"]>;
        const reasons = new Map<string, Reason>();
        function eligible() {
          const rows = new Map<string, Item[]>();
          const refs = store.all<Reference>("ref");
          for (const ref of refs) {
            if (
              ref.target !== target ||
              !ref.evidence.length ||
              refs.filter((other) => other.kind === ref.kind && other.remote === ref.remote)
                .length !== 1
            )
              continue;
            const parent = store.get<{ evidence: string }>("hostOrigin", ref.source);
            if (store.get("dreamOrigin", ref.source)) {
              if (
                project &&
                parents &&
                ref.kind === "knowledge" &&
                store.get("dreamOutput", ref.key)
              ) {
                const items = cloud.projectClaims(ref);
                if (items.length) rows.set(keyOf(ref.kind, ref.remote), items);
              }
              continue;
            }
            const slot = keyOf(ref.kind, ref.remote);
            const view =
              parent && ref.kind === "knowledge" ? views?.get(parent.evidence) : undefined;
            if (typeof view === "string") {
              reasons.set(slot, view);
              continue;
            }
            if (view) {
              const job = store.get<import("./jobs.ts").Job>("job", ref.key);
              if (!job || job.state !== "done") {
                reasons.set(slot, "receipt");
                continue;
              }
              if (
                job.key !== ref.key ||
                job.source !== ref.source ||
                job.target !== ref.target ||
                job.version !== ref.version ||
                job.epoch !== ref.epoch ||
                keyOf(job.evidence) !== keyOf(ref.evidence) ||
                keyOf(store.get("ref", keyOf(ref.key, ref.remote))) !== keyOf(ref)
              ) {
                reasons.set(slot, "mapping");
                continue;
              }
            }
            const original = parent && (view?.original ?? proofs.get(parent.evidence));
            if (!original || (parent && ref.kind === "knowledge" && !view)) {
              if (parent) reasons.set(slot, "authorization");
              continue;
            }
            reasons.set(
              slot,
              store.get<{ state: string }>("job", ref.key)?.state === "done"
                ? "authorization"
                : "receipt",
            );
            if (
              !archive.gateway?.visible(ref) ||
              (ref.kind === "memory" && !archive.native?.allows(ref.key))
            )
              continue;
            try {
              const items = ref.evidence.map((key) => {
                const proof = store.require<Evidence>("evidence", key);
                const revision = archive.registry.verify(proof, ["read", "query", "search"]);
                if (revision.source !== ref.source || revision.version !== ref.version)
                  throw denied();
                if (original && digest(original) === revision.hash) {
                  const excerpt = Array.from(original)
                    .slice(...proof.span)
                    .join("");
                  if (digest(excerpt) === proof.hash) return { excerpt, span: proof.span };
                }
                throw denied();
              });
              if (view?.passages) {
                const projected = view.passages.flatMap((candidate) => {
                  const parts = candidate.fact!.parts!;
                  const start = parts[0].span[0],
                    end = parts.at(-1)!.span[1];
                  if (
                    !items.some((item) => item.span[0] <= start && item.span[1] >= end) ||
                    Array.from(original).slice(start, end).join("") !== candidate.text
                  )
                    return [];
                  return [
                    {
                      ...candidate,
                      ref:
                        "pctx-ref-" +
                        keyOf(
                          ref,
                          candidate.parentRef,
                          candidate.fact!.span,
                          digest(candidate.text),
                        ),
                    },
                  ];
                });
                if (projected.length) rows.set(slot, projected);
                else reasons.set(slot, "content");
                continue;
              }
              // Legacy receipts can prove an excerpt, never an unstructured whole parent.
              if (
                view &&
                (items.length !== 1 ||
                  items
                    .map((item) => item.excerpt)
                    .join("")
                    .trim() === original.trim())
              ) {
                reasons.set(slot, "empty");
                continue;
              }
              rows.set(keyOf(ref.kind, ref.remote), [
                {
                  ref: "pctx-ref-" + keyOf(ref),
                  source: ref.kind,
                  text: items.map((item) => item.excerpt).join("\n"),
                  score: 2,
                },
              ]);
            } catch {
              continue;
            }
          }
          return rows;
        }
        // A verified manual slice, a derived native fact and an approved skill
        // can travel without project history. Never fall back to a raw chat hit.
        const checks: (() => boolean)[] = [];
        const publicHit = async (hit: import("../engine/rrf.ts").RetrievalCandidate) => {
          const memoryHit = hit.origin === "bailian_memory";
          const remote = memoryHit ? hit.id : hit.source?.replace(/^bailian:kb:/u, "");
          const refs = store
            .all<Reference>("ref")
            .filter(
              (ref) => ref.kind === (memoryHit ? "memory" : "knowledge") && ref.remote === remote,
            );
          const ref = refs[0];
          if (
            refs.length !== 1 ||
            !ref ||
            ref.target !== target ||
            !ref.evidence.length ||
            store.get("dreamOrigin", ref.source)
          )
            return [];
          const skill = hit.kind === "skill";
          const slot = keyOf(ref.key, ref.remote);
          const approval = store.get<{ version: string }>("nativeApproval", slot)?.version;
          if (
            skill &&
            (!memoryHit ||
              !approval ||
              (await archive.native?.approvedSkill(ref.remote))?.content !== hit.fullContent)
          )
            return [];
          const text = hit.fullContent.replace(/\s*pctx-ref-[a-f0-9]{24}\s*$/u, "").trim();
          const valid = () => {
            try {
              if (
                !text ||
                unsafeText(text, engine.getConfig()) ||
                store.containsDwsCopy(text) ||
                !archive.gateway?.visible(ref) ||
                keyOf(store.get("ref", slot)) !== keyOf(ref)
              )
                return false;
              if (skill)
                return (
                  !!approval &&
                  store.get<{ version: string }>("nativeApproval", slot)?.version === approval
                );
              const source = store.require<Source>("source", ref.source);
              if (
                source.origin !== "manual" ||
                store.get("hostOrigin", ref.source) ||
                store.get("originalBinding", ref.source)
              )
                return false;
              const proofs = ref.evidence.map((key) => {
                const proof = store.require<Evidence>("evidence", key);
                const revision = archive.registry.verify(proof, ["read", "query", "search"]);
                if (revision.version !== ref.version || revision.source !== ref.source)
                  throw denied();
                return proof;
              });
              if (memoryHit)
                return !!store.get("nativeSend", ref.key) && !!archive.native?.allows(ref.key);
              return (
                store.get("manualKnowledge", keyOf(ref.source, ref.version, target)) === ref.key &&
                proofs.some((proof) => proof.hash === digest(text))
              );
            } catch {
              return false;
            }
          };
          if (!valid()) return [];
          checks.push(valid);
          return [
            {
              ref: "pctx-ref-" + keyOf(ref, digest(text)),
              text,
              score: 2,
              source: skill ? "skill" : ref.kind,
            },
          ];
        };
        const rows = eligible();
        // Receipts govern which hits can be returned, not whether a search is authorized.
        const version = keyOf(identity, [...rows]);
        const valid = () =>
          current() &&
          archive.registry.scopeValid() &&
          engine.recallRead(
            () =>
              checks.every((check) => check()) &&
              keyOf(keyOf(apiKey(), target), [...eligible()]) === version,
          );
        return {
          version,
          valid,
          resolve: (refs) =>
            [...rows.values()]
              .flat()
              .filter((item) => refs.includes(item.ref))
              .map((item) =>
                item.source === "dream" ? { ...item, score: 2, source: "knowledge" } : item,
              ),
          search: (term, queryMode, status, diagnostics) =>
            recallLimit.run({ until: Date.now() + permission.limits.cloudMs, valid }, async () => {
              const timeout = Math.max(1, permission.limits.cloudMs - 10);
              const batches = await Promise.all([
                searchLeg(
                  status,
                  "memory",
                  queryMode !== "chunks" && memory.libraryId && memory.userId && memory.obsProjectId
                    ? () =>
                        mem.searchMemory(
                          term,
                          ["default"],
                          permission.limits.results,
                          diagnostics?.memory,
                        )
                    : undefined,
                  timeout,
                ),
                searchLeg(
                  status,
                  "knowledge",
                  queryMode !== "memories" && knowledge.indexId && knowledge.agentId
                    ? () =>
                        kb.searchKnowledge(
                          term,
                          ["default"],
                          // The service already returned the rows. Verify before limiting.
                          Number.MAX_SAFE_INTEGER,
                          diagnostics?.knowledge,
                        )
                    : undefined,
                  timeout,
                ),
              ]);

              return (
                await Promise.all(
                  batches.map(async (batch, index) => {
                    const kind = index === 0 ? "memory" : "knowledge";
                    const counts = diagnostics?.[kind];
                    const stages =
                      counts && status[kind] === "success"
                        ? (counts.rows = { adapter: counts.filtered ?? 0 } as NonNullable<
                            typeof counts.rows
                          >)
                        : undefined;
                    const reject = (reason: Reason) => {
                      if (stages) stages[reason] = (stages[reason] ?? 0) + 1;
                    };
                    let rejected = 0;
                    let invalid = 0;
                    const results = (
                      await Promise.all(
                        batch.map(async (hit) => {
                          if (
                            hit.scope !== "default" ||
                            hit.superseded_by ||
                            hit.valid_until ||
                            (hit.valid_from && !(Date.parse(hit.valid_from) <= store.now()))
                          ) {
                            rejected++;
                            reject(hit.scope === "default" ? "time" : "authorization");
                            if (hit.scope === "default") invalid++;
                            return [];
                          }
                          const item =
                            hit.origin === "bailian_memory"
                              ? rows.get(keyOf("memory", hit.id))
                              : rows.get(
                                  keyOf("knowledge", hit.source?.replace(/^bailian:kb:/u, "")),
                                );
                          if (
                            kind === "knowledge" &&
                            item?.[0]?.parentRef &&
                            (unsafeText(hit.fullContent, engine.getConfig()) ||
                              store.containsDwsCopy(hit.fullContent))
                          ) {
                            rejected++;
                            invalid++;
                            reject("safety");
                            return [];
                          }
                          const verified = !hit.fullContent
                            ? []
                            : !item || hit.kind === "skill"
                              ? await publicHit(hit)
                              : item[0]?.source === "dream"
                                ? cloudMatches(item, hit.fullContent)
                                : item.filter((entry) => hit.fullContent.includes(entry.text));
                          if (!verified.length) {
                            rejected++;
                            reject(
                              item
                                ? "content"
                                : (reasons.get(
                                    keyOf("knowledge", hit.source?.replace(/^bailian:kb:/u, "")),
                                  ) ?? "mapping"),
                            );
                            if (item) invalid++;
                          }
                          return verified;
                        }),
                      )
                    ).flat();
                    if (counts && status[kind] === "success") {
                      if (counts.filtered !== undefined) {
                        counts.filtered += rejected;
                        counts.invalid = invalid;
                      }
                      counts.accepted =
                        kind === "knowledge" ? batch.length - rejected : results.length;
                      if (stages) counts.fragments = { accepted: results.length };
                    }
                    return results;
                  }),
                )
              ).flat();
            }),
        };
      };
      archive.directory = directoryReader(
        readTransport,
        () => {
          check();
          const cfg = engine.getConfig();
          if (
            !apiKey() ||
            mode === "search" ||
            cfg.scopes.default === "private" ||
            !archive.registry.scopeValid()
          )
            throw denied();
          return cfg;
        },
        (id, knowledge, source) =>
          visible({
            id,
            origin: knowledge ? "bailian_rag" : "bailian_memory",
            scope: "default",
            source: knowledge ? "bailian:kb:" + id : source,
          }),
        (node) => archive.native!.approvedSkill(node),
      );
      engine.setCloudProviders({
        cloudMemory: {
          isConfigured: () =>
            current() &&
            archive.registry.scopeValid() &&
            !!apiKey() &&
            mem.isConfigured() &&
            !!memory.libraryId,
          searchMemory: async (q, scopes, k, counts) => {
            if (!scopes.includes("default") || unsafeText(q, engine.getConfig())) return [];
            const hits = await mem.searchMemory(q, ["default"], k, counts);
            const selected = [];
            for (const hit of hits) {
              if (hit.kind !== "skill") {
                if (
                  visible(hit) &&
                  !unsafeText(hit.fullContent, engine.getConfig()) &&
                  !archive.store.containsDwsCopy(hit.fullContent)
                )
                  selected.push(hit);
                continue;
              }
              if (hit.scope !== "default") continue;
              const approved = await archive.native?.approvedSkill(hit.id);
              if (approved && approved.content === hit.fullContent)
                selected.push({
                  ...hit,
                  title: approved.title,
                  summary: approved.content.slice(0, 128),
                  source: "pctx-v3:approved",
                  fullContent: approved.content,
                });
            }
            return selected;
          },
          exportSkill: async (id) => {
            const item = await archive.native?.approvedSkill(id);
            return item
              ? {
                  id,
                  scope: "default",
                  kind: "skill",
                  origin: "bailian_memory",
                  source: "pctx-v3:approved",
                  ...item,
                }
              : undefined;
          },
        },
        cloudKnowledge: {
          isConfigured: () =>
            current() &&
            archive.registry.scopeValid() &&
            !!apiKey() &&
            kb.isConfigured() &&
            !!knowledge.indexId,
          searchKnowledge: async (q, scopes, k, counts) =>
            scopes.includes("default") && !unsafeText(q, engine.getConfig())
              ? (await kb.searchKnowledge(q, ["default"], k, counts)).filter(
                  (hit) =>
                    visible(hit) &&
                    !unsafeText(hit.fullContent, engine.getConfig()) &&
                    !archive.store.containsDwsCopy(hit.fullContent) &&
                    !hit.fullContent.includes("pctx-ref-"),
                )
              : [],
        },
      });
    },
  };
}
