import { access, type SourceName } from "./source-policy.ts";
import { BudgetDenied } from "./budget.ts";
import { Jobs, type Job, type Receipt } from "./jobs.ts";
import type { Evidence, Source } from "./registry.ts";
import { digest, keyOf } from "./store.ts";

export interface Remote {
  submit(
    action: "knowledge" | "messages" | "custom",
    payload: Uint8Array,
    job: Job,
  ): Promise<string[]>;
  event(
    id: string,
    trace?: string,
  ): Promise<{
    state: "PENDING" | "RUNNING" | "UNRECORDED" | "SUCCEEDED" | "FAILED";
    nodes: string[];
  }>;
  file(
    id: string,
    trace?: string,
  ): Promise<{ parse: string; job: string; document: string; file: string; probe?: string }>;
  remove(id: string, kind?: "memory" | "knowledge"): Promise<boolean>;
}
export interface Reference {
  key: string;
  source: string;
  version: number;
  epoch: number;
  remote: string;
  evidence: string[];
  target: string;
  kind: "knowledge" | "memory";
}
interface Result {
  remote: string;
  kind: Reference["kind"];
  text: string;
}

export class Gateway {
  constructor(
    readonly jobs: Jobs,
    readonly remote: Remote,
  ) {}
  get store() {
    return this.jobs.store;
  }
  async send(key: string, load: () => Uint8Array) {
    const lease = this.jobs.claim(key);
    if (!lease) return;
    const { action } = lease;
    if (action !== "knowledge" && action !== "messages" && action !== "custom")
      throw Error("invalid_destination");
    let payload: Uint8Array;
    try {
      payload = load();
      if (digest(payload) !== lease.payload) throw Error("payload_changed");
      if (action === "messages") {
        const messages = JSON.parse(Buffer.from(payload).toString());
        if (
          !Array.isArray(messages) ||
          messages.length !== lease.evidence.length ||
          keyOf(messages.map((text) => digest(text)).sort()) !==
            keyOf(
              lease.evidence
                .map((item) => this.store.require<Evidence>("evidence", item).hash)
                .sort(),
            )
        )
          throw Error("unapproved_span");
      }
    } catch {
      this.jobs.fail(lease, "invalid");
      return;
    }
    const job = this.jobs.begin(lease);
    let ids: string[];
    try {
      ids = await this.remote.submit(action, payload, job);
    } catch (error) {
      if (error instanceof BudgetDenied) {
        this.store.put("review", key, { source: job.source, reason: "budget_exceeded" });
        this.jobs.fail(job, "invalid");
        return;
      }
      if (error instanceof RejectedSend) {
        this.jobs.fail(job, error.reason, error.retryAt);
        return;
      }
      this.jobs.finish(job, { ids: [], state: "unknown" });
      return;
    }
    this.jobs.finish(job, {
      ids: [...new Set(ids)],
      state: ids.length && ids.every(Boolean) ? "pending" : "unknown",
    });
  }
  async poll(key: string) {
    const job = this.store.require<Job & { receipt?: Receipt }>("job", key);
    if (job.state !== "pending" || !job.receipt?.ids.length) return;
    const ids = job.receipt.ids;
    let result: Receipt = { state: "pending", ids };
    if (job.action === "knowledge") {
      if (ids.length !== 1) result.state = "unknown";
      else {
        const file = await this.remote.file(ids[0], job.traceId);
        if (file.file) result.file = file.file;
        if (file.job === "UNKNOWN") result.state = "unknown";
        else if (
          ["PARSE_FAILED", "SAFE_CHECK_FAILED"].includes(file.parse) ||
          [file.job, file.document].includes("FAILED")
        )
          result.state = "failed";
        else if (
          file.parse === "PARSE_SUCCESS" &&
          file.job === "COMPLETED" &&
          file.document === "FINISH" &&
          file.file &&
          file.probe === file.file
        )
          result = { ids, state: "done", file: file.file };
      }
    } else {
      const events = await Promise.all(ids.map((event) => this.remote.event(event, job.traceId)));
      const nodes = [...new Set(events.flatMap((event) => event.nodes).filter(Boolean))];
      const states = events.map((event) => event.state);
      result = {
        ids,
        nodes,
        state: states.includes("FAILED")
          ? "failed"
          : states.includes("UNRECORDED")
            ? "unrecorded"
            : states.every((state) => state === "SUCCEEDED")
              ? nodes.length
                ? "done"
                : job.action === "custom"
                  ? "unknown"
                  : "empty"
              : "pending",
      };
    }
    return this.store.atomic(() => {
      if (this.store.require<Job>("job", key).state !== "pending") return;
      const accepted = this.jobs.finish(job, result);
      if (result.state !== "done" && !result.nodes?.length && !result.file)
        return accepted ? result.state : "obsolete";
      // Retain opaque handles even after a revocation or a partial multi-event failure.
      // These handles are cleanup obligations and cannot become searchable.
      if (!accepted || result.state === "failed" || result.state === "unrecorded") {
        this.store.put("cleanup", keyOf("orphan", key), {
          source: job.source,
          key,
          state: "pending",
        });
      }
      for (const remote of result.file ? [result.file] : (result.nodes ?? [])) {
        const ref: Reference = {
          key,
          remote,
          kind: result.file ? "knowledge" : "memory",
          source: job.source,
          version: job.version,
          epoch: job.epoch,
          evidence: job.evidence,
          target: job.target,
        };
        this.store.put("ref", keyOf(key, remote), ref);
      }
      return accepted ? result.state : "obsolete";
    });
  }
  visible(ref: Reference) {
    try {
      const source = this.jobs.registry.check(ref.source, ["read", "search"], ref.epoch);
      if (!ref.evidence.every((item) => !this.store.get("withdrawn", item))) return false;
      const job = this.store.require<Job>("job", ref.key);
      if (job.state !== "done" || this.store.get("dreamSuperseded", job.key)) return false;
      const scope = this.store.get<{
        source: SourceName;
        parents?: string[];
        sent?: number;
        generation: number;
      }>("dreamReceipt", job.key);
      if (scope) {
        const limits = access(this.store, scope.source, scope.parents, scope.sent);
        if (!limits.sync || limits.private || limits.generation !== scope.generation) return false;
      }
      if (job.dependency) {
        const parent = this.store.require<Job>("job", job.dependency);
        if (
          this.jobs.registry.check(parent.source, ["read", "search"], parent.epoch).active !==
            parent.version ||
          parent.evidence.some((key) => this.store.get("withdrawn", key))
        )
          return false;
      }
      return ref.kind === "knowledge"
        ? source.active === ref.version
        : source.desired === ref.version;
    } catch {
      return false;
    }
  }
  expand(key: string, remote: string) {
    const ref = this.store.require<Reference>("ref", keyOf(key, remote));
    if (!this.visible(ref)) throw Error("withdrawn");
    return ref;
  }
  async rollback(
    key: string,
    expectedActive: number,
    probe: (file: string, target: string) => Promise<boolean>,
  ) {
    const job = this.store.require<Job & { receipt?: Receipt }>("job", key);
    const file = job.receipt?.file;
    if (
      !file ||
      job.action !== "knowledge" ||
      job.state !== "done" ||
      job.version >= expectedActive
    )
      throw Error("invalid_rollback");
    const check = () => {
      const row = this.jobs.registry.check(
        job.source,
        ["read", "publish", "search", "query"],
        job.epoch,
      );
      const retirement = this.store.get<{ state: string; due: number }>(
        "cleanup",
        keyOf(job.source, job.version),
      );
      if (
        row.active !== expectedActive ||
        row.desired !== expectedActive ||
        this.store.get("dirty", job.source) ||
        !retirement ||
        retirement.state !== "pending" ||
        retirement.due <= this.store.now() ||
        !this.store.get("ref", keyOf(key, file)) ||
        job.evidence.some((item) => this.store.get("withdrawn", item))
      )
        throw Error("stale_rollback");
      return row;
    };
    check();
    if (!(await probe(file, job.target))) throw Error("unavailable");
    this.store.atomic(() => {
      const row = check();
      this.store.drop("cleanup", keyOf(job.source, job.version));
      this.store.put("source", job.source, { ...row, active: job.version });
      this.store.put("cleanup", keyOf(job.source, expectedActive), {
        source: job.source,
        version: expectedActive,
        state: "pending",
        due: this.store.now() + 86400000,
      });
    });
  }
  async search(
    local: Result[],
    providers: Array<{ source: string; query: () => Promise<Result[]> }>,
  ) {
    const lists = await Promise.allSettled(
      providers.map(async (provider) => {
        const scope = this.jobs.registry.check(provider.source, ["read", "search", "query"]);
        const hits = await provider.query();
        this.jobs.registry.check(scope.source, ["read", "search", "query"], scope.epoch);
        return hits.map((hit) => ({ hit, source: scope.source }));
      }),
    );
    const refs = this.store.all<Reference>("ref").filter((ref) => this.visible(ref));
    const scores = new Map<string, { hit: Result; ref: Reference; score: number }>();
    const batches: Array<Array<{ hit: Result; source?: string }>> = [
      local.map((hit) => ({ hit })),
      ...lists.flatMap((list) => (list.status === "fulfilled" ? [list.value] : [])),
    ];
    for (const batch of batches) {
      let rank = 0;
      const seen = new Set<string>();
      for (const { hit, source } of batch) {
        const matches = refs.filter(
          (ref) =>
            ref.remote === hit.remote &&
            ref.kind === hit.kind &&
            (!source || ref.source === source),
        );
        if (matches.length !== 1) continue;
        const ref = matches[0],
          key = keyOf(ref.evidence);
        if (seen.has(key)) continue;
        seen.add(key);
        const prior = scores.get(key);
        scores.set(key, {
          hit: prior?.hit ?? hit,
          ref: prior?.ref ?? ref,
          score: (prior?.score ?? 0) + 1 / (60 + ++rank),
        });
      }
    }
    return {
      hits: [...scores.values()].sort((left, right) => right.score - left.score),
      degraded: lists.some((list) => list.status === "rejected"),
    };
  }
  async cleanup() {
    for (const request of this.store.all<{
      source: string;
      state: string;
      evidence?: string;
      version?: number;
      key?: string;
      epoch?: number;
      due?: number;
      copy?: string;
    }>("cleanup")) {
      if (request.state !== "pending" || request.copy || (request.due ?? 0) > this.store.now())
        continue;
      if (!this.jobs.registry.scopeValid()) return;
      const source = this.store.require<Source>("source", request.source);
      const refs = this.store.all<Reference>("ref");
      for (const ref of refs.filter(
        (item) =>
          item.source === source.source &&
          (!request.key || request.key === item.key) &&
          (request.version === undefined || request.version === item.version) &&
          (request.epoch === undefined || request.epoch === item.epoch) &&
          (!request.evidence || item.evidence.includes(request.evidence)),
      )) {
        if (this.visible(ref)) continue;
        const key = keyOf(ref.key, ref.remote);
        const shared = refs.some(
          (item) =>
            item.key !== ref.key &&
            item.remote === ref.remote &&
            item.target === ref.target &&
            item.kind === ref.kind &&
            this.visible(item),
        );
        if (shared) {
          this.store.drop("ref", key);
          continue;
        }
        let state = "blocked";
        if (
          source.rights.includes("delete") &&
          source.target === ref.target &&
          source.until > this.store.now() &&
          this.store.get("mode", "writer") !== "readonly"
        ) {
          try {
            state = (await this.remote.remove(ref.remote, ref.kind)) ? "removed" : "pending";
          } catch {
            state = "pending";
          }
        }
        this.store.put("deletion", key, { source: ref.source, state });
        if (state === "removed") this.store.drop("ref", key);
      }
    }
  }
}

/** Only adapters with positive evidence of rejection may use this error. */
export class RejectedSend extends Error {
  constructor(
    readonly reason: "denied" | "temporary" | "invalid",
    readonly retryAt = 0,
  ) {
    super(reason);
  }
}
