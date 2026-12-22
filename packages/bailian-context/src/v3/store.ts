import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export const keyOf = (...parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const digest = (data: string | Uint8Array) =>
  createHash("sha256").update(data).digest("hex");
export const id = () => randomUUID() as string;

/** One database per trusted local principal and workspace. Transactions never span I/O. */
export class Catalog {
  readonly db: DatabaseSync;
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
    if (!this.get("identity", "scope")) this.put("identity", "scope", this.scope);
    if (this.get("identity", "scope") !== this.scope) {
      this.close();
      throw Error("wrong_scope");
    }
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
    if (parts.size === 1) return this.hasDwsRevision(digest(text));
    return !!this.db
      .prepare(`SELECT 1 FROM records revision JOIN records source
      ON source.kind='source' AND source.id=json_extract(revision.value,'$.source')
      WHERE revision.kind='revision' AND json_extract(revision.value,'$.hash') IN (SELECT value FROM json_each(?))
      AND json_extract(source.value,'$.origin')='dws' LIMIT 1`)
      .get(JSON.stringify([...parts].map((part) => digest(part))));
  }
  hasDwsRevision(hash: string) {
    return !!this.db
      .prepare(`SELECT 1 FROM records revision JOIN records source
      ON source.kind='source' AND source.id=json_extract(revision.value,'$.source')
      WHERE revision.kind='revision' AND json_extract(revision.value,'$.hash')=?
      AND json_extract(source.value,'$.origin')='dws' LIMIT 1`)
      .get(hash);
  }
  get<Row>(kind: string, key: string): Row | undefined {
    const row = this.db.prepare("SELECT value FROM records WHERE kind=? AND id=?").get(kind, key);
    return row ? JSON.parse(String(row.value)) : undefined;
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
