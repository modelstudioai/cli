import { hash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { assertEvalIsolation, assertNonDefaultHomeIsolation } from "../shared/isolation.ts";

export const keyOf = (...parts: unknown[]) => hash("sha256", JSON.stringify(parts));
export const digest = (data: string | Uint8Array) => hash("sha256", data);
export const id = () => randomUUID() as string;

const RECALL_SCHEMA_VERSION = "recall-schema-v2";

const NON_EXTRAS_KINDS = new Set([
  "recallStats",
  "recallRanks",
  "recallFlight",
  "recallSeen",
  "recallEcho",
  "recallTurnClue",
  "recallCited",
  "dreamExposure",
  "dreamTurn",
  "dreamFiltered",
  "pctxUsageSnapshot",
  "pctxUsagePage",
  "hostSession",
  "hostSeen",
  "hostCount",
  "hostPair",
  "hostFiltered",
  "hostQueue",
  "dreamHostQueue",
  "hostHealth",
  "codexTurn",
  "codexItem",
  "codexUnscoped",
  "codexHealth",
  "ownerProof",
  "binding",
  "generation",
  "objectLabel",
  "documentSkip",
  "cloudBudget",
  "window",
  "review",
  "traceSource",
  "hiddenTrace",
  "dreamRun",
  "dreamLock",
]);

/** One database per trusted local principal and workspace. Transactions never span I/O. */
export class Catalog {
  readonly db: DatabaseSync;
  private lookup?: import("node:sqlite").StatementSync;
  private bumpExtrasRevStmt?: import("node:sqlite").StatementSync;
  private readExtrasRevStmt?: import("node:sqlite").StatementSync;
  readonly scope: string;
  readonly home: string;
  constructor(
    home: string,
    tenant: string,
    readonly principal: string,
    readonly now = () => Date.now(),
  ) {
    if (!home || !tenant || !principal) throw Error("missing_scope");
    assertNonDefaultHomeIsolation(home);
    assertEvalIsolation({ targetHome: home });
    this.home = home;
    this.scope = keyOf(tenant, principal);
    const dir = join(home, "v3", this.scope);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const sqlite = process.getBuiltinModule("node:sqlite");
    this.db = new sqlite.DatabaseSync(join(dir, "catalog.sqlite"));
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS records (
      kind TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL CHECK(json_valid(value)),
      PRIMARY KEY(kind,id)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS by_source ON records(kind,json_extract(value,'$.source'));
    CREATE INDEX IF NOT EXISTS revision_hash ON records(json_extract(value,'$.hash')) WHERE kind='revision';
    CREATE INDEX IF NOT EXISTS by_state ON records(kind,json_extract(value,'$.state'),json_extract(value,'$.due'));`);
    try {
      this.db.exec(`CREATE INDEX IF NOT EXISTS history_scope ON records(
        json_extract(value,'$.host'),json_extract(value,'$.project'),json_extract(value,'$.role'),id
      ) WHERE kind='hostMessage';
      CREATE TABLE IF NOT EXISTS recall_text (hash TEXT PRIMARY KEY, accepted INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS recall_prep_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
      const schemaRow = this.db
        .prepare("SELECT value FROM recall_prep_state WHERE key='schema_version'")
        .get() as { value: string } | undefined;
      const needsSchemaUpgrade = schemaRow?.value !== RECALL_SCHEMA_VERSION;
      if (needsSchemaUpgrade) {
        this.db.exec(`DROP TRIGGER IF EXISTS recall_prep_ins;
        DROP TRIGGER IF EXISTS recall_prep_upd;
        DROP TRIGGER IF EXISTS recall_prep_del;
        DROP TABLE IF EXISTS recall_terms;
        DROP TABLE IF EXISTS recall_prepared;
        DROP TABLE IF EXISTS recall_prep_dirty;
        DELETE FROM recall_prep_state WHERE key IN ('backfilled','rule_version','policy_hash','all') OR key LIKE 'scope:%';`);
      }
      this.db.exec(`CREATE TABLE IF NOT EXISTS recall_prepared (
        id TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        host TEXT NOT NULL,
        role TEXT NOT NULL,
        text_hash TEXT NOT NULL,
        rule_version TEXT NOT NULL,
        policy_hash TEXT NOT NULL,
        trace_only INTEGER NOT NULL,
        noise_category TEXT,
        evidence_key TEXT NOT NULL,
        source_id TEXT NOT NULL,
        at INTEGER,
        msg_version TEXT,
        ordinary_ok INTEGER NOT NULL,
        candidate_ok INTEGER NOT NULL,
        recent_topic_ok INTEGER NOT NULL,
        chunks_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS recall_prepared_scope
        ON recall_prepared(host, project, role, trace_only, candidate_ok, at DESC);
      CREATE INDEX IF NOT EXISTS recall_prepared_noise
        ON recall_prepared(host, project, role, trace_only, at DESC, noise_category);
      CREATE INDEX IF NOT EXISTS recall_prepared_evidence
        ON recall_prepared(evidence_key);
      CREATE INDEX IF NOT EXISTS recall_prepared_source
        ON recall_prepared(source_id);
      CREATE INDEX IF NOT EXISTS recall_prepared_version
        ON recall_prepared(host, project, msg_version);
      CREATE INDEX IF NOT EXISTS recall_prepared_recent
        ON recall_prepared(host, project, role, recent_topic_ok, at DESC);
      CREATE TABLE IF NOT EXISTS recall_terms (
        host TEXT NOT NULL,
        project TEXT NOT NULL,
        term TEXT NOT NULL,
        at INTEGER NOT NULL,
        id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        PRIMARY KEY(host, project, term, at DESC, id, chunk_index)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS recall_terms_id ON recall_terms(id);
      CREATE INDEX IF NOT EXISTS recall_terms_at ON recall_terms(at);
      CREATE TABLE IF NOT EXISTS recall_prep_dirty (id TEXT PRIMARY KEY);
      CREATE TRIGGER IF NOT EXISTS recall_prep_ins AFTER INSERT ON records
      WHEN NEW.kind = 'hostMessage' AND json_extract(NEW.value, '$.role') = 'user'
      BEGIN
        INSERT INTO recall_prep_dirty(id) VALUES (NEW.id) ON CONFLICT(id) DO NOTHING;
      END;
      CREATE TRIGGER IF NOT EXISTS recall_prep_upd AFTER UPDATE ON records
      WHEN (NEW.kind = 'hostMessage' AND json_extract(NEW.value, '$.role') = 'user')
        OR (OLD.kind = 'hostMessage' AND json_extract(OLD.value, '$.role') = 'user')
      BEGIN
        DELETE FROM recall_prepared
          WHERE id = OLD.id
            AND NOT (NEW.kind = 'hostMessage' AND json_extract(NEW.value, '$.role') = 'user');
        DELETE FROM recall_terms
          WHERE id = OLD.id
            AND NOT (NEW.kind = 'hostMessage' AND json_extract(NEW.value, '$.role') = 'user');
        DELETE FROM recall_prep_dirty
          WHERE id = OLD.id
            AND NOT (NEW.kind = 'hostMessage' AND json_extract(NEW.value, '$.role') = 'user');
        INSERT INTO recall_prep_dirty(id)
          SELECT NEW.id
          WHERE NEW.kind = 'hostMessage' AND json_extract(NEW.value, '$.role') = 'user'
          ON CONFLICT(id) DO NOTHING;
      END;
      CREATE TRIGGER IF NOT EXISTS recall_prep_del AFTER DELETE ON records
      WHEN OLD.kind = 'hostMessage'
      BEGIN
        DELETE FROM recall_prepared WHERE id = OLD.id;
        DELETE FROM recall_terms WHERE id = OLD.id;
        DELETE FROM recall_prep_dirty WHERE id = OLD.id;
      END;`);
      if (needsSchemaUpgrade) {
        const hasExistingHistory = this.db
          .prepare(
            "SELECT 1 FROM records WHERE kind='hostMessage' AND json_extract(value,'$.role')='user' LIMIT 1",
          )
          .get();
        if (!hasExistingHistory) {
          this.db
            .prepare("INSERT OR REPLACE INTO recall_prep_state(key, value) VALUES ('all', ?)")
            .run(JSON.stringify({ backfilled: true }));
        }
        this.db
          .prepare(
            "INSERT OR REPLACE INTO recall_prep_state(key, value) VALUES ('schema_version', ?)",
          )
          .run(RECALL_SCHEMA_VERSION);
      }
    } catch {
      // Older catalogs can still use the original query and direct checks.
      this.historyFallback = true;
    }
    if (!this.get("identity", "scope")) this.put("identity", "scope", this.scope);
    if (this.get("identity", "scope") !== this.scope) {
      this.close();
      throw Error("wrong_scope");
    }
  }
  historyFallback = false;
  private historyReadsConfigured = false;
  ensureReadPragmas() {
    if (!this.historyReadsConfigured && !this.db.isTransaction) {
      // The proof walk performs many random reads across the same catalog.
      // SQLite still controls snapshots and WAL visibility. This is only a
      // connection-local upper bound on file-backed pages, not a heap cache.
      try {
        this.db.exec("PRAGMA mmap_size=134217728");
      } catch {
        // Builds without memory mapping keep the ordinary pager.
      }
      this.historyReadsConfigured = true;
    }
  }
  userHistory(project: string, host: string) {
    this.ensureReadPragmas();
    const query = (index: string) =>
      this.db.prepare(
        `SELECT id,value FROM records ${index} WHERE kind='hostMessage' AND json_extract(value,'$.project')=? AND json_extract(value,'$.host')=? AND json_extract(value,'$.role')='user' ORDER BY id`,
      );
    if (!this.historyFallback) {
      try {
        return query("INDEXED BY history_scope").iterate(project, host);
      } catch {
        this.historyFallback = true;
      }
    }
    return query("").iterate(project, host);
  }
  // Only immutable text decisions. No grants, message ids or raw text.
  textChecks() {
    const pending = new Map<string, boolean>();
    const database = this.db;
    let misses = 0;
    let lookup: import("node:sqlite").StatementSync | undefined;
    try {
      if (!this.historyFallback)
        lookup = database.prepare("SELECT accepted FROM recall_text WHERE hash=?");
    } catch {
      this.historyFallback = true;
    }
    return {
      check(hash: string, evaluate: () => boolean) {
        const known = pending.get(hash);
        if (known !== undefined) return known;
        try {
          const found = lookup?.get(hash);
          if (found) return found.accepted === 1;
        } catch {
          lookup = undefined;
        }
        misses++;
        const accepted = evaluate();
        if (lookup && pending.size < 8192) pending.set(hash, accepted);
        return accepted;
      },
      get misses() {
        return misses;
      },
      flush: () => {
        if (!pending.size) return;
        // Never upgrade the history reader's snapshot during iteration.
        try {
          this.atomic(() => {
            const insert = database.prepare("INSERT OR IGNORE INTO recall_text VALUES (?,?)");
            for (const [hash, accepted] of pending) insert.run(hash, Number(accepted));
            database.exec(
              "DELETE FROM recall_text WHERE rowid IN (SELECT rowid FROM recall_text ORDER BY rowid DESC LIMIT -1 OFFSET 8192)",
            );
          });
        } catch {
          this.historyFallback = true;
        }
      },
    };
  }
  close() {
    this.db.close();
  }
  atomic<Result>(work: () => Result): Result {
    const point = "tx_" + id().replaceAll("-", "");
    const nested = this.db.isTransaction;
    this.db.exec(nested ? "SAVEPOINT " + point : "BEGIN IMMEDIATE");
    try {
      const result = work();
      if (result instanceof Promise) throw Error("async_transaction");
      this.db.exec(nested ? "RELEASE " + point : "COMMIT");
      return result;
    } catch (error) {
      this.db.exec(nested ? "ROLLBACK TO " + point + "; RELEASE " + point : "ROLLBACK");
      throw error;
    }
  }
  containsDwsCopy(text: string) {
    const parts = new Set([
      text,
      text.trim(),
      ...text
        .split(/\r?\n/u)
        .map((line) => line.replace(/^\s*>\s*/u, "").trim())
        .filter((line) => line.length >= 6),
    ]);
    // IN (SELECT ... json_each) made SQLite scan every revision per turn.
    for (const part of parts) if (this.hasDwsRevision(digest(part))) return true;
    return false;
  }
  private revisionLookup?: import("node:sqlite").StatementSync;
  hasDwsRevision(hash: string) {
    const statement = (this.revisionLookup ??= this.db.prepare(
      "SELECT 1 FROM records revision JOIN records source ON source.kind='source' AND source.id=json_extract(revision.value,'$.source') WHERE revision.kind='revision' AND json_extract(revision.value,'$.hash')=? AND json_extract(source.value,'$.origin')='dws' LIMIT 1",
    ));
    return !!statement.get(hash);
  }
  rawValue(kind: string, key: string) {
    if (!this.lookup) {
      this.lookup = this.db.prepare("SELECT value FROM records WHERE kind=? AND id=?");
      // Avoid allocating a named row for each evidence/permission check.
      this.lookup.setReturnArrays?.(true);
    }
    const row = this.lookup.get(kind, key);
    return row ? String(row[0] ?? row.value) : undefined;
  }
  get<Row>(kind: string, key: string): Row | undefined {
    const raw = this.rawValue(kind, key);
    return raw === undefined ? undefined : JSON.parse(raw);
  }
  require<Row>(kind: string, key: string): Row {
    const row = this.get<Row>(kind, key);
    if (!row) throw Error("unknown_" + kind);
    return row;
  }
  all<Row>(kind: string, source?: string): Row[] {
    const rows =
      source === undefined
        ? this.db.prepare("SELECT value FROM records WHERE kind=?").all(kind)
        : this.db
            .prepare("SELECT value FROM records WHERE kind=? AND json_extract(value,'$.source')=?")
            .all(kind, source);
    return rows.map((row) => JSON.parse(String(row.value)));
  }
  private shouldBumpExtrasForPut(kind: string, key: string, value: unknown): boolean {
    if (NON_EXTRAS_KINDS.has(kind)) return false;
    if (kind === "hostMessage") {
      return this.rawValue("hostMessage", key) !== undefined;
    }
    const record =
      value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
    if (kind === "source") {
      if (!record) return true;
      const prevRaw = this.rawValue("source", key);
      if (prevRaw !== undefined) {
        try {
          const prev = JSON.parse(prevRaw) as Record<string, unknown>;
          const isInitialAgentRevision =
            prev.origin === "agent" &&
            record.origin === "agent" &&
            prev.desired === 0 &&
            record.desired === 1 &&
            prev.epoch === 1 &&
            record.epoch === 1 &&
            !prev.revoked &&
            !record.revoked &&
            !prev.hidden &&
            !record.hidden &&
            prev.active === record.active &&
            prev.until === record.until &&
            JSON.stringify(prev.rights) === JSON.stringify(record.rights) &&
            JSON.stringify(prev.readers) === JSON.stringify(record.readers);
          return !isInitialAgentRevision;
        } catch {
          return true;
        }
      }
      return (
        record.origin === "dws" ||
        Boolean(record.revoked) ||
        Boolean(record.hidden) ||
        (typeof record.epoch === "number" && record.epoch > 1) ||
        (typeof record.desired === "number" && record.desired > 1) ||
        (typeof record.until === "number" && record.until <= this.now())
      );
    }
    if (kind === "revision") {
      if (!record || this.rawValue("revision", key) !== undefined) return true;
      if (typeof record.version === "number" && record.version > 1) return true;
      if (typeof record.source === "string") {
        const source = this.get<{ origin?: string }>("source", record.source);
        return source?.origin === "dws";
      }
      return true;
    }
    if (kind === "evidence") {
      if (!record || this.rawValue("evidence", key) !== undefined) return true;
      if (
        (typeof record.version === "number" && record.version > 1) ||
        (typeof record.epoch === "number" && record.epoch > 1)
      ) {
        return true;
      }
      if (typeof record.source === "string") {
        const source = this.get<{ origin?: string }>("source", record.source);
        return source?.origin === "dws";
      }
      return true;
    }
    return true;
  }
  private cachedMinExpiry?: { rev: string; minUntil: number };
  earliestSourceEvidenceExpiry(now: number, rev: string): number {
    if (
      this.cachedMinExpiry &&
      this.cachedMinExpiry.rev === rev &&
      now < this.cachedMinExpiry.minUntil
    ) {
      return this.cachedMinExpiry.minUntil;
    }
    try {
      const row = this.db
        .prepare(
          `SELECT MIN(CAST(json_extract(value, '$.until') AS INTEGER)) AS min_until
           FROM records
           WHERE kind IN ('source', 'evidence')
             AND json_extract(value, '$.until') IS NOT NULL
             AND CAST(json_extract(value, '$.until') AS INTEGER) > ?
             AND CAST(json_extract(value, '$.until') AS INTEGER) < 9000000000000000`,
        )
        .get(now) as { min_until: number | null } | undefined;
      const minUntil =
        row && typeof row.min_until === "number" && Number.isFinite(row.min_until)
          ? row.min_until
          : Infinity;
      this.cachedMinExpiry = { rev, minUntil };
      return minUntil;
    } catch {
      return Infinity;
    }
  }
  bumpExtrasRevision() {
    if (this.historyFallback) return;
    try {
      const statement = (this.bumpExtrasRevStmt ??= this.db.prepare(
        `INSERT INTO recall_prep_state(key, value) VALUES ('extras_rev', '1')
         ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
      ));
      statement.run();
    } catch {
      // Older catalogs without recall_prep_state fall back cleanly.
    }
  }
  extrasRevision(): string {
    if (this.historyFallback) return "";
    try {
      const statement = (this.readExtrasRevStmt ??= this.db.prepare(
        "SELECT value FROM recall_prep_state WHERE key='extras_rev'",
      ));
      const row = statement.get() as { value: string } | undefined;
      return row ? String(row.value) : "0";
    } catch {
      return "";
    }
  }
  put<Row>(kind: string, key: string, value: Row) {
    const write = () => {
      const bumpExtras = this.shouldBumpExtrasForPut(kind, key, value);
      this.db
        .prepare(
          "INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value",
        )
        .run(kind, key, JSON.stringify(value));
      if (bumpExtras) this.bumpExtrasRevision();
    };
    if (this.db.isTransaction) write();
    else this.atomic(write);
    return value;
  }
  drop(kind: string, key: string) {
    const remove = () => {
      this.db.prepare("DELETE FROM records WHERE kind=? AND id=?").run(kind, key);
      if (!NON_EXTRAS_KINDS.has(kind)) this.bumpExtrasRevision();
    };
    if (this.db.isTransaction) remove();
    else this.atomic(remove);
  }
}
