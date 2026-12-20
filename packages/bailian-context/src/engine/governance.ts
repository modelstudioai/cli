import { kbCommand } from "../v3/meter.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertPathWithinDir,
  ContextError,
  resolveAllowedScopes,
  slugify,
  sha256Text,
  type InboxItem,
  type PctxInbox,
  type Scope,
} from "../shared/index.ts";
import type { ContextEngine, PointerResolver } from "./context-engine.ts";
import type {
  BailianKnowledgeAdapter,
  BailianMemoryAdapter,
  KbSyncResult,
} from "../adapters/bailian/index.ts";

export interface ForgetCandidate {
  id: string;
  origin: "local" | "bailian_memory";
  title: string;
  scope: Scope;
  relPath?: string;
  summary: string;
}

export interface ForgetResult {
  dryRun: boolean;
  query: string;
  candidates: ForgetCandidate[];
  invalidatedIds: string[];
}

export class GovernanceEngine {
  private readonly engine: ContextEngine;
  private readonly bailianMemory?: BailianMemoryAdapter;
  private readonly bailianKnowledge?: BailianKnowledgeAdapter;
  private pointerResolver?: PointerResolver;

  constructor(options: {
    engine: ContextEngine;
    bailianMemory?: BailianMemoryAdapter;
    bailianKnowledge?: BailianKnowledgeAdapter;
    pointerResolver?: PointerResolver;
  }) {
    this.engine = options.engine;
    this.bailianMemory = options.bailianMemory;
    this.bailianKnowledge = options.bailianKnowledge;
    this.pointerResolver = options.pointerResolver;
  }

  setPointerResolver(resolver: PointerResolver): void {
    this.pointerResolver = resolver;
  }

  listInbox(): PctxInbox {
    return this.engine.stateStore.loadInbox();
  }

  async approveInboxItem(id: string): Promise<{ item: InboxItem; applied: unknown }> {
    return this.engine.queue.enqueue(`inbox:approve:${id}`, async () => {
      const inbox = this.engine.stateStore.loadInbox();
      const item = inbox.items.find((x) => x.id === id);
      if (!item) {
        throw new ContextError("NOT_FOUND", `Inbox item "${id}" not found.`, 404);
      }
      if (item.status !== "pending") {
        throw new ContextError(
          "INVALID_INPUT",
          `Inbox item "${id}" is already "${item.status}".`,
          400,
        );
      }

      let applied: unknown = {};

      if (item.kind === "profile_update") {
        const nextText = item.payload.after ?? "";
        const existing = this.engine.mdStore.readProfile();
        this.engine.mdStore.writeProfile(
          nextText.startsWith("---")
            ? nextText
            : `${existing.trimEnd()}\n\n<!-- approved:${item.id} -->\n${nextText.trim()}\n`,
        );
        applied = { target: "profile.md" };
      } else if (item.kind === "skill_update") {
        const metaSummary = item.payload.metadata?.["summary"];
        let doc = this.engine.mdStore.writeDigestEntry({
          kind: "skill",
          title: item.title,
          summary: typeof metaSummary === "string" ? metaSummary : item.title,
          content: item.payload.after ?? "",
          scope: item.scope,
          source: item.source,
          trust: "user",
        });
        const cfg = this.engine.getConfig();
        if (
          (item.scope !== "private" || cfg.bailian.syncPrivate) &&
          this.bailianMemory?.isConfigured()
        ) {
          const synced = await this.bailianMemory
            .addMemory({
              content: doc.body,
              summary: doc.summary,
              scope: item.scope,
              source: item.source,
              kind: "skill",
              skillName: doc.frontmatter.skill_name ?? doc.title,
              skillDescription: doc.frontmatter.skill_description ?? doc.summary,
              skillTags: doc.frontmatter.skill_tags ?? [],
            })
            .catch((err: unknown) => {
              this.engine.logger.warn({
                module: "governance",
                event: "inbox.cloud_sync_failed",
                message: `Cloud sync failed while approving skill "${item.id}" (saved locally): ${err instanceof Error ? err.message : String(err)}`,
                meta: { inboxId: item.id, docId: doc.id },
              });
              return undefined;
            });
          if (synced?.memoryNodeId) {
            doc = this.engine.mdStore.setDocumentCloudNodeId(doc.absPath, synced.memoryNodeId);
          }
        }
        applied = {
          id: doc.id,
          relPath: doc.relPath,
          cloudNodeId: doc.frontmatter.cloud_node_id,
        };
      } else if (item.kind === "digest_derive") {
        const rawKind = item.payload.metadata?.["targetKind"];
        const kind =
          rawKind === "personal" || rawKind === "procedure" || rawKind === "wiki"
            ? rawKind
            : "wiki";
        const metaSummary = item.payload.metadata?.["summary"];
        let doc = this.engine.mdStore.writeDigestEntry({
          kind,
          title: item.title,
          summary: typeof metaSummary === "string" ? metaSummary : item.title,
          content: item.payload.after ?? "",
          scope: item.scope,
          source: item.source,
          trust: "user",
        });
        const cfg = this.engine.getConfig();
        if (
          (item.scope !== "private" || cfg.bailian.syncPrivate) &&
          this.bailianMemory?.isConfigured()
        ) {
          const synced = await this.bailianMemory
            .addMemory({
              content: doc.body,
              summary: doc.summary,
              scope: item.scope,
              source: item.source,
            })
            .catch((err: unknown) => {
              this.engine.logger.warn({
                module: "governance",
                event: "inbox.cloud_sync_failed",
                message: `Cloud sync failed while approving digest "${item.id}" (saved locally): ${err instanceof Error ? err.message : String(err)}`,
                meta: { inboxId: item.id, docId: doc.id },
              });
              return undefined;
            });
          if (synced?.memoryNodeId) {
            doc = this.engine.mdStore.setDocumentCloudNodeId(doc.absPath, synced.memoryNodeId);
          }
        }
        applied = { id: doc.id, relPath: doc.relPath, cloudNodeId: doc.frontmatter.cloud_node_id };
      } else if (item.kind === "kb_candidate") {
        if (!this.bailianKnowledge) {
          throw new ContextError(
            "BAILIAN_ERROR",
            "Bailian knowledge adapter is not configured.",
            400,
          );
        }
        if (item.payload.filePath) {
          applied = await this.bailianKnowledge.syncFile({
            filePath: item.payload.filePath,
            logicalKey: item.payload.uri ?? item.payload.filePath,
            scope: item.scope,
            categoryId: item.payload.categoryId,
          });
        } else if (item.payload.uri) {
          if (!this.pointerResolver) {
            throw new ContextError(
              "PLUGIN_ERROR",
              `Cannot resolve pointer "${item.payload.uri}": plugin pointer resolver is not attached.`,
              400,
            );
          }
          const resolved = await this.pointerResolver.resolvePointer(item.payload.uri);
          if (!resolved || resolved.unavailable) {
            throw new ContextError(
              "PLUGIN_ERROR",
              resolved?.message ?? `Failed to resolve pointer "${item.payload.uri}".`,
              400,
            );
          }

          const original = item.id.startsWith("inbox_dws_");
          const current = this.engine.getConfig();
          if (
            original &&
            (!current.bailian.enabled ||
              !current.plugins["dingtalk-dws"]?.enabled ||
              current.plugins["dingtalk-dws"]?.scope !== item.scope ||
              item.id !==
                "inbox_dws_" + sha256Text(JSON.stringify([item.payload.uri, resolved.text])))
          ) {
            throw new ContextError(
              "SCOPE_DENIED",
              "DWS source changed or sync disabled / 来源已变更或同步已关闭",
              403,
            );
          }
          const tmpDir = mkdtempSync(join(tmpdir(), "pctx-kb-approve-"));
          try {
            let uploadPath = resolved.tempFilePath;
            const safeName = `${slugify(resolved.title || item.title || "document")}.md`;
            if (!uploadPath) {
              if (!resolved.text) {
                throw new ContextError(
                  "PLUGIN_ERROR",
                  `Pointer "${item.payload.uri}" returned empty content.`,
                  400,
                );
              }
              uploadPath = assertPathWithinDir(tmpDir, safeName);
              writeFileSync(
                uploadPath,
                original
                  ? resolved.text
                  : `# ${resolved.title || item.title}\n\n${resolved.text}\n`,
                "utf-8",
              );
            }
            applied = await this.bailianKnowledge.syncFile({
              filePath: uploadPath,
              logicalKey: item.payload.uri,
              fileNameOverride: safeName,
              scope: item.scope,
              categoryId: item.payload.categoryId,
            });
          } finally {
            rmSync(tmpDir, { recursive: true, force: true });
            if (resolved.tempFilePath) {
              rmSync(resolved.tempFilePath, { force: true });
            }
          }
        } else {
          throw new ContextError(
            "INVALID_INPUT",
            `Inbox kb_candidate "${id}" has neither a local filePath nor a resolvable uri.`,
            400,
          );
        }
      }

      item.status = "approved";
      item.decidedAt = new Date().toISOString();
      this.engine.stateStore.saveInbox(inbox);
      this.engine.reindex();
      this.engine.logger.info({
        module: "governance",
        event: "inbox.approved",
        message: `Approved inbox item "${item.id}" (${item.kind})`,
        meta: { id: item.id, kind: item.kind, scope: item.scope },
      });

      return { item, applied };
    });
  }

  async rejectInboxItem(id: string): Promise<InboxItem> {
    return this.engine.queue.enqueue(`inbox:reject:${id}`, async () => {
      const inbox = this.engine.stateStore.loadInbox();
      const item = inbox.items.find((x) => x.id === id);
      if (!item) {
        throw new ContextError("NOT_FOUND", `Inbox item "${id}" not found.`, 404);
      }
      item.status = "rejected";
      item.decidedAt = new Date().toISOString();
      this.engine.stateStore.saveInbox(inbox);
      return item;
    });
  }

  async syncKnowledge(req: {
    filePath: string;
    logicalKey?: string;
    fileNameOverride?: string;
    scope?: Scope;
    categoryId?: string;
    indexId?: string;
    dryRun?: boolean;
  }): Promise<KbSyncResult> {
    if (!this.bailianKnowledge) {
      throw new ContextError("BAILIAN_ERROR", "Bailian knowledge adapter is not configured.", 400);
    }
    return this.engine.queue.enqueue(`kb:sync:${req.logicalKey ?? req.filePath}`, () =>
      kbCommand(() => this.bailianKnowledge!.syncFile(req)),
    );
  }

  async forgetSemantic(req: {
    query: string;
    scope?: Scope;
    host?: string;
    dryRun?: boolean;
  }): Promise<ForgetResult> {
    const queryText = req.query.trim();
    if (!queryText) {
      throw new ContextError("INVALID_INPUT", "Forget query must not be empty.", 400);
    }
    const dryRun = req.dryRun !== false;
    const cfg = this.engine.getConfig();
    const scopes = resolveAllowedScopes(cfg, req.host, req.scope);

    const localHits = this.engine.index.search(queryText, {
      allowedScopes: scopes,
      topK: 10,
    });
    const candidates: ForgetCandidate[] = localHits.map((h) => ({
      id: h.doc.id,
      origin: "local",
      title: h.doc.title,
      scope: h.doc.scope,
      relPath: h.doc.relPath,
      summary: h.doc.summary,
    }));

    if (this.bailianMemory?.isConfigured()) {
      const cloudHits = await this.bailianMemory
        .searchMemory(queryText, scopes, 10)
        .catch((err: unknown) => {
          this.engine.logger.warn({
            module: "governance",
            event: "forget.cloud_search_degraded",
            message: `Bailian Memory search failed during forget (continuing with local matches): ${err instanceof Error ? err.message : String(err)}`,
          });
          return [];
        });
      for (const ch of cloudHits) {
        if (!ch.valid_until) {
          candidates.push({
            id: ch.id,
            origin: "bailian_memory",
            title: ch.title,
            scope: ch.scope,
            summary: ch.summary,
          });
        }
      }
    }

    if (dryRun) {
      return { dryRun: true, query: queryText, candidates, invalidatedIds: [] };
    }

    const now = new Date().toISOString();
    const invalidatedIds: string[] = [];

    await this.engine.queue.enqueue(`forget:${queryText}`, async () => {
      for (const cand of candidates) {
        if (cand.origin === "local") {
          const doc = this.engine.index.getById(cand.id);
          if (doc) {
            this.engine.mdStore.markDocumentSuperseded(doc.absPath, null, now);
            invalidatedIds.push(cand.id);
            if (doc.frontmatter.cloud_node_id && this.bailianMemory?.isConfigured()) {
              await this.bailianMemory
                .softInvalidate(doc.frontmatter.cloud_node_id, doc.summary, now, null)
                .catch(() => undefined);
            }
          }
        } else if (cand.origin === "bailian_memory" && this.bailianMemory?.isConfigured()) {
          await this.bailianMemory
            .softInvalidate(cand.id, cand.summary, now, null)
            .catch(() => undefined);
          invalidatedIds.push(cand.id);
        }
      }
      this.engine.reindex();
    });

    return { dryRun: false, query: queryText, candidates, invalidatedIds };
  }
}
