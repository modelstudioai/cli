import { Catalog, keyOf, digest } from "./store.ts";
import { Registry } from "./registry.ts";
import { existsSync } from "node:fs";
import type { Source } from "./registry.ts";

export class Migration {
  constructor(readonly store: Catalog) {}
  inventory(items: Iterable<{ object: string; hash: string; remote?: string; source?: string }>) {
    return Array.from(items, (item) => ({
      object: keyOf(item.object),
      hash: item.hash,
      remote: item.remote && digest(item.remote),
      state: item.source && this.store.get<Source>("source", item.source) ? "verify" : "unclaimed",
    }));
  }
  async backup(path: string) {
    if (existsSync(path)) throw Error("target_exists");
    if (this.store.all("copy").length) throw Error("clear_ephemeral_copies_first");
    const { DatabaseSync, backup } = process.getBuiltinModule("node:sqlite");
    await backup(this.store.db, path);
    const copy = new DatabaseSync(path, { readOnly: true });
    try {
      if (copy.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok")
        throw Error("integrity");
      return Number(copy.prepare("SELECT count(*) AS count FROM records").get()?.count);
    } finally {
      copy.close();
    }
  }
  // Restore only verified local metadata. Never copy publication pointers, grants or pending sends.
  reconcile(path: string) {
    if (!path) throw Error("invalid_path");
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const copy = new DatabaseSync(path, { readOnly: true });
    try {
      const identity = copy
        .prepare("SELECT value FROM records WHERE kind='identity' AND id='scope'")
        .get();
      if (identity?.value !== JSON.stringify(this.store.scope)) throw Error("wrong_scope");
      const entries = copy
        .prepare(
          "SELECT kind,id,value FROM records WHERE kind IN ('tombstone','withdrawn','memoryLock','receipt','source','revision') ORDER BY kind",
        )
        .all();
      this.store.atomic(() => {
        for (const entry of entries) {
          const kind = String(entry.kind),
            key = String(entry.id);
          if (kind === "tombstone") {
            const source = this.store.get<string>("binding", key);
            if (source) new Registry(this.store).revoke(source, true);
          }
          if (kind === "source" || kind === "revision") {
            this.store.put("legacyReview", keyOf(kind, key), { kind, key, state: "verify" });
          } else if (!this.store.get(kind, key))
            this.store.put(kind, key, JSON.parse(String(entry.value)));
        }
        this.store.put("mode", "writer", "readonly");
      });
    } finally {
      copy.close();
    }
  }
  rollback() {
    this.store.put("mode", "writer", "readonly");
  }
}
