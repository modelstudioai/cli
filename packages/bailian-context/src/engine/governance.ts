import {
  ContextError,
  resolveAllowedScopes,
  type InboxItem,
  type PctxInbox,
  type Scope,
} from "../shared/index.ts";
import type { ContextEngine } from "./context-engine.ts";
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

  constructor(options: {
    engine: ContextEngine;
    bailianMemory?: BailianMemoryAdapter;
    bailianKnowledge?: BailianKnowledgeAdapter;
  }) {
    this.engine = options.engine;
    this.bailianMemory = options.bailianMemory;
    this.bailianKnowledge = options.bailianKnowledge;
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
        const doc = this.engine.mdStore.writeDigestEntry({
          kind: "skill",
          title: item.title,
          summary: typeof metaSummary === "string" ? metaSummary : item.title,
          content: item.payload.after ?? "",
          scope: item.scope,
          source: item.source,
          trust: "user",
        });
        applied = { id: doc.id, relPath: doc.relPath };
      } else if (item.kind === "digest_derive") {
        const rawKind = item.payload.metadata?.["targetKind"];
        const kind =
          rawKind === "personal" || rawKind === "procedure" || rawKind === "wiki"
            ? rawKind
            : "wiki";
        const metaSummary = item.payload.metadata?.["summary"];
        const doc = this.engine.mdStore.writeDigestEntry({
          kind,
          title: item.title,
          summary: typeof metaSummary === "string" ? metaSummary : item.title,
          content: item.payload.after ?? "",
          scope: item.scope,
          source: item.source,
          trust: "user",
        });
        applied = { id: doc.id, relPath: doc.relPath };
      } else if (item.kind === "kb_candidate") {
        if (!this.bailianKnowledge) {
          throw new ContextError(
            "BAILIAN_ERROR",
            "Bailian knowledge adapter is not configured.",
            400,
          );
        }
        if (!item.payload.filePath) {
          throw new ContextError(
            "INVALID_INPUT",
            `Inbox kb_candidate "${id}" has no local filePath to upload.`,
            400,
          );
        }
        applied = await this.bailianKnowledge.syncFile({
          filePath: item.payload.filePath,
          scope: item.scope,
          categoryId: item.payload.categoryId,
        });
      }

      item.status = "approved";
      item.decidedAt = new Date().toISOString();
      this.engine.stateStore.saveInbox(inbox);
      this.engine.reindex();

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
    scope?: Scope;
    categoryId?: string;
    dryRun?: boolean;
  }): Promise<KbSyncResult> {
    if (!this.bailianKnowledge) {
      throw new ContextError("BAILIAN_ERROR", "Bailian knowledge adapter is not configured.", 400);
    }
    return this.engine.queue.enqueue(`kb:sync:${req.filePath}`, () =>
      this.bailianKnowledge!.syncFile(req),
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
        .catch(() => []);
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
