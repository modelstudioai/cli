import { hash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export const keyOf = (...parts: unknown[]) => hash("sha256", JSON.stringify(parts));
export const digest = (data: string | Uint8Array) => hash("sha256", data);
export const id = () => randomUUID() as string;

/** One database per trusted local principal and workspace. Transactions never span I/O. */
export class Catalog {
  readonly db: DatabaseSync;
  private lookup?: import("node:sqlite").StatementSync;
  readonly scope: string;
  constructor(
    home: string,
    tenant: string,
    readonly principal: string,
    readonly now = () => Date.now(),
  ) {
    if (!home || !tenant || !principal) throw Error("missing_scope");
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
      CREATE TABLE IF NOT EXISTS recall_text (hash TEXT PRIMARY KEY, accepted INTEGER NOT NULL);`);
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
  userHistory(project: string, host: string) {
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
  put<Row>(kind: string, key: string, value: Row) {
    this.db
      .prepare(
        "INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value",
      )
      .run(kind, key, JSON.stringify(value));
    return value;
  }
  drop(kind: string, key: string) {
    this.db.prepare("DELETE FROM records WHERE kind=? AND id=?").run(kind, key);
  }
}
