import { Catalog, keyOf, id, digest } from "./store.ts";

export type Right =
  | "read"
  | "retain"
  | "split"
  | "route"
  | "synthesis"
  | "messages"
  | "custom"
  | "publish"
  | "search"
  | "query"
  | "delete"
  | "cache"
  | "summary";
export type Origin = "agent" | "dws" | "daily" | "manual";
export interface Grant {
  /** Optional intersection supplied by a trusted source adapter, never parsed from text. */
  recallAudience?: { project: string; host: string; audience: string; epoch: number };
  rights: Right[];
  until: number;
  target: string;
  readers: string[];
  onlineOnly?: boolean;
}
export interface Source extends Grant {
  source: string;
  origin: Origin;
  epoch: number;
  desired: number;
  active?: number;
  hidden?: boolean;
  revoked?: boolean;
}
export interface Revision {
  source: string;
  version: number;
  parent: number;
  hash: string;
  epoch: number;
  upstream: string;
  policy: string;
  target: string;
  fork: boolean;
}
export interface Evidence {
  source: string;
  version: number;
  epoch: number;
  key: string;
  segment: string;
  hash: string;
  span: [number, number];
  speaker?: string;
  self?: "self" | "other" | "unknown";
  subject?: string;
  until: number;
}
export interface Task {
  key: string;
  source: string;
  epoch: number;
  version: number;
  state: string;
  due: number;
  lease: number;
  expires: number;
}
export class Registry {
  constructor(
    readonly store: Catalog,
    readonly online: (source: Source) => boolean = () => false,
    readonly scopeValid: () => boolean = () => true,
  ) {}
  register(origin: Origin, object: string, grant: Grant) {
    return this.store.atomic(() => {
      const binding = keyOf(origin, object);
      if (!object || this.store.get("tombstone", binding)) throw Error("deleted");
      const prior = this.store.get<string>("binding", binding);
      if (prior) return this.store.require<Source>("source", prior);
      const source = id();
      this.store.put("binding", binding, source);
      return this.store.put<Source>("source", source, {
        ...grant,
        source,
        origin,
        epoch: 1,
        desired: 0,
      });
    });
  }
  check(source: string, rights: Right[], epoch?: number) {
    const row = this.store.require<Source>("source", source);
    if (
      !this.scopeValid() ||
      row.revoked ||
      !row.readers.includes(this.store.principal) ||
      row.hidden ||
      !(row.until > this.store.now()) ||
      (epoch !== undefined && epoch !== row.epoch) ||
      (this.store.get("mode", "writer") === "readonly" &&
        rights.some((right) => right !== "read" && right !== "search")) ||
      !rights.every((right) => row.rights.includes(right)) ||
      (row.onlineOnly && !this.online(row))
    )
      throw Error("forbidden");
    return row;
  }
  replaceGrant(source: string, grant: Grant, expected: number) {
    return this.store.atomic(() => {
      const prior = this.store.require<Source>("source", source);
      if (prior.revoked || prior.epoch !== expected) throw Error("stale_grant");
      this.redactTraces(source);
      this.cancel(source);
      this.store.put("cleanup", keyOf(source, prior.epoch), {
        source,
        epoch: prior.epoch,
        state: "pending",
      });
      return this.store.put<Source>("source", source, {
        ...prior,
        ...grant,
        epoch: prior.epoch + 1,
        active: undefined,
      });
    });
  }
  revise(source: string, hash: string, upstream?: string, parent?: number, policy = "1") {
    return this.store.atomic(() => {
      const row = this.check(source, ["read", "retain"]);
      if (!/^[a-f0-9]{64}$/.test(hash)) throw Error("invalid_hash");
      const prior = this.store.get<Revision>("revision", keyOf(source, row.desired));
      const remote =
        upstream &&
        this.store.get<Revision>("upstream", keyOf(source, upstream, row.epoch, policy));
      if (remote) {
        if (remote.hash !== hash) throw Error("revision_collision");
        return remote;
      }
      if (
        prior?.hash === hash &&
        prior.epoch === row.epoch &&
        prior.policy === policy &&
        (parent === undefined || parent === row.desired)
      ) {
        if (upstream) this.store.put("upstream", keyOf(source, upstream, row.epoch, policy), prior);
        return prior;
      }
      const fork = parent !== undefined && parent !== row.desired;
      const version = (this.store.get<number>("generation", source) ?? 0) + 1;
      const revision: Revision = {
        source,
        version,
        hash,
        epoch: row.epoch,
        parent: parent ?? row.desired,
        upstream: upstream ?? String(version),
        policy,
        target: row.target,
        fork,
      };
      this.store.put("generation", source, version);
      this.store.put("revision", keyOf(source, version), revision);
      if (upstream)
        this.store.put("upstream", keyOf(source, upstream, row.epoch, policy), revision);
      if (fork)
        this.store.put("review", keyOf(source, version), { source, version, reason: "fork" });
      else {
        this.cancel(source);
        this.store.put("source", source, { ...row, desired: version });
      }
      return revision;
    });
  }
  current(rev: Revision, rights: Right[] = ["read"]) {
    const row = this.check(rev.source, rights, rev.epoch);
    const saved = this.store.require<Revision>("revision", keyOf(rev.source, rev.version));
    if (
      this.store.get("dirty", rev.source) ||
      row.desired !== rev.version ||
      rev.fork ||
      saved.hash !== rev.hash ||
      saved.policy !== rev.policy ||
      row.target !== rev.target
    )
      throw Error("stale_revision");
    return row;
  }
  evidence(
    rev: Revision,
    text: string,
    segment: string,
    span: [number, number] = [0, Array.from(text).length],
    actor: Pick<Evidence, "speaker" | "subject" | "self"> = {},
  ) {
    return this.store.atomic(() => {
      const row = this.current(rev, ["read", "retain"]);
      const points = Array.from(text);
      if (
        !segment ||
        !span.every(Number.isSafeInteger) ||
        span[0] < 0 ||
        span[1] <= span[0] ||
        span[1] > points.length ||
        digest(text) !== rev.hash
      )
        throw Error("invalid_evidence");
      const hash = digest(points.slice(...span).join(""));
      const key = keyOf(row.source, rev.version, segment, span, hash);
      const prior = this.store.get<Evidence>("evidence", key);
      if (prior) return prior;
      return this.store.put<Evidence>("evidence", key, {
        ...actor,
        source: row.source,
        version: rev.version,
        epoch: rev.epoch,
        key,
        span,
        hash,
        segment,
        until: row.until,
      });
    });
  }
  verify(evidence: Evidence, rights: Right[] = ["read"]) {
    const stored = this.store.require<Evidence>("evidence", evidence.key);
    const fact = this.store.get<{
      parent: string;
      state: string;
      original?: string;
      fields?: { effective?: unknown };
    }>("knowledge", evidence.key);
    if (fact) {
      if (fact.original && fact.original !== evidence.key) {
        const original = this.store.require<Evidence>("evidence", fact.original);
        if (this.store.get("withdrawn", original.key) || original.until <= this.store.now())
          throw Error("invalid_evidence");
        this.current(this.store.require("revision", keyOf(original.source, original.version)), [
          "read",
          "retain",
        ]);
      }
      if (fact.parent !== evidence.key && this.store.get("withdrawn", fact.parent))
        throw Error("invalid_evidence");
      if (
        (fact.state !== "active" || fact.fields?.effective) &&
        rights.some((right) => ["messages", "publish", "custom", "query", "search"].includes(right))
      )
        throw Error("invalid_evidence");
    }
    if (
      JSON.stringify(stored) !== JSON.stringify(evidence) ||
      this.store.get("withdrawn", evidence.key) ||
      !(stored.until > this.store.now())
    )
      throw Error("invalid_evidence");
    const revision = this.store.require<Revision>("revision", keyOf(stored.source, stored.version));
    this.current(revision, rights);
    return revision;
  }
  private cancel(source: string) {
    for (const job of this.store.all<Task>("job", source)) {
      if (["ready", "delay", "leased", "hold"].includes(job.state))
        this.store.put("job", job.key, { ...job, state: "cancelled" });
    }
  }
  private redactTraces(source: string) {
    for (const link of this.store.all<{ traceId: string }>("traceSource", source)) {
      this.store.put("hiddenTrace", link.traceId, true);
      this.store.drop("traceSource", keyOf(source, link.traceId));
    }
  }
  private forgetDreamBody(source: string, evidence?: string) {
    for (const note of this.store.all<import("./dream-ledger.ts").Note>("dreamNote")) {
      if (note.journal !== "dws" || !note.evidence) continue;
      if (
        evidence
          ? note.evidence === evidence
          : this.store.get<Evidence>("evidence", note.evidence)?.source === source
      )
        this.store.drop("dreamBody", note.key);
    }
  }
  withdraw(key: string) {
    this.store.atomic(() => {
      const evidence = this.store.require<Evidence>("evidence", key);
      this.redactTraces(evidence.source);
      this.forgetDreamBody(evidence.source, key);
      this.store.put("withdrawn", key, { source: evidence.source, at: this.store.now() });
      for (const job of this.store.all<Task & { evidence: string[] }>("job", evidence.source)) {
        if (job.evidence.includes(key) && ["ready", "delay", "leased", "hold"].includes(job.state))
          this.store.put("job", job.key, { ...job, state: "cancelled" });
      }
      this.store.put("cleanup", key, { source: evidence.source, evidence: key, state: "pending" });
      if (!this.store.historyFallback) {
        try {
          this.store.db
            .prepare(
              "DELETE FROM recall_terms WHERE id IN (SELECT id FROM recall_prepared WHERE evidence_key=?)",
            )
            .run(key);
        } catch {
          // Legacy catalogs without recall_prepared/recall_terms skip cleanup.
        }
      }
    });
  }
  revoke(source: string, deleted = false) {
    return this.store.atomic(() => {
      const row = this.store.require<Source>("source", source);
      if (row.revoked && !deleted) return;
      this.forgetDreamBody(source);
      this.redactTraces(source);
      this.cancel(source);
      this.store.put("source", source, {
        ...row,
        epoch: row.epoch + 1,
        revoked: true,
        active: undefined,
      });
      if (deleted) {
        for (const binding of this.store.db
          .prepare("SELECT id FROM records WHERE kind='binding' AND value=?")
          .all(JSON.stringify(source)))
          this.store.put("tombstone", String(binding.id), { source, epoch: row.epoch + 1 });
      }
      this.store.put("cleanup", keyOf(source, row.epoch), {
        source,
        epoch: row.epoch,
        state: "pending",
        deleted,
      });
      if (!this.store.historyFallback) {
        try {
          this.store.db
            .prepare(
              "DELETE FROM recall_terms WHERE id IN (SELECT id FROM recall_prepared WHERE source_id=?)",
            )
            .run(source);
        } catch {
          // Legacy catalogs without recall_prepared/recall_terms skip cleanup.
        }
      }
    });
  }
}
