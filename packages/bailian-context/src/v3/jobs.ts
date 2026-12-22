import { Registry, type Task, type Evidence, type Right } from "./registry.ts";
import { keyOf, id } from "./store.ts";

export type Action =
  | "knowledge"
  | "messages"
  | "custom"
  | "segment"
  | "split"
  | "route"
  | "synthesis";
export interface Job extends Task {
  privacyVersion?: number;
  traceId: string;
  operationId: string;
  action: Action;
  evidence: string[];
  target: string;
  payload: string;
  domain: string;
  attempts: number;
  deadline: number;
  dependency?: string;
}
export interface Receipt {
  ids: string[];
  state: "pending" | "unknown" | "done" | "empty" | "failed" | "unrecorded";
  nodes?: string[];
  file?: string;
}
const rights: Record<Action, Right[]> = {
  knowledge: ["read", "publish"],
  messages: ["read", "messages"],
  custom: ["read", "custom"],
  segment: ["read", "retain"],
  split: ["read", "split"],
  route: ["read", "route"],
  synthesis: ["read", "synthesis"],
};
export class Jobs {
  constructor(
    readonly registry: Registry,
    readonly jitter = () => Math.random(),
  ) {}
  get store() {
    return this.registry.store;
  }
  clearReconcile(job: Job & { receipt?: Receipt }) {
    if (!["knowledge", "messages", "custom"].includes(job.action)) return;
    if (job.state !== "done" && job.state !== "empty") return;
    const receipt = job.receipt;
    if (receipt?.state !== job.state || !receipt.ids?.length) return;
    if (job.action === "knowledge") {
      if (job.state !== "done" || !receipt.file || receipt.ids.length !== 1) return;
    } else if ((job.state === "done") !== Boolean(receipt.nodes?.length)) return;
    const review = this.store.get<{ reason: string; source: string }>("review", job.key);
    if (review?.reason === "reconcile" && review.source === job.source)
      this.store.drop("review", job.key);
    this.store.drop("nextPoll", job.key);
  }
  approve(
    action: Action,
    evidence: Evidence[],
    payload: string,
    actor: string,
    until: number,
    dependency?: string,
  ) {
    return this.store.atomic(() => {
      if (
        !actor ||
        !evidence.length ||
        !Number.isFinite(until) ||
        until <= this.store.now() ||
        !/^[0-9a-f]{64}$/.test(payload)
      )
        throw Error("invalid_approval");
      const first = evidence[0];
      const revision = this.registry.verify(first, rights[action]);
      const memory = action === "messages" || action === "custom";
      for (const item of evidence) {
        const current = this.registry.verify(item, rights[action]);
        if (
          current.target !== revision.target ||
          (action !== "synthesis" && item.source !== first.source)
        )
          throw Error("scope_mismatch");
        if (memory && (item.self !== "self" || !item.speaker || item.subject !== item.speaker))
          throw Error("unverified_subject");
      }
      const keys = [...new Set(evidence.map((item) => item.key))].sort();
      const key = keyOf(
        first.source,
        first.version,
        revision.target,
        action,
        payload,
        action === "knowledge" ? null : keys,
      );
      const existing = this.store.get<Job>("job", key);
      if (existing) return existing;
      if (memory) {
        // Reserve the canonical message revision, independent of the submitting entry point or project.
        const slot = keyOf(first.source, first.version, revision.target);
        if (this.store.get("memoryLock", slot)) throw Error("already_reserved");
        this.store.put("memoryLock", slot, key);
      }
      const traceId = this.store.get<string>("evidenceTrace", first.key) ?? id();
      this.store.put("traceSource", keyOf(first.source, traceId), {
        source: first.source,
        traceId,
      });
      const job: Job = {
        privacyVersion: this.store.get<{ version: number }>("settings", "privacy-v1")?.version ?? 0,
        operationId: id(),
        key,
        action,
        source: first.source,
        version: first.version,
        epoch: first.epoch,
        domain: keyOf(revision.target, action),
        evidence: keys,
        payload,
        target: revision.target,
        state: "ready",
        lease: 0,
        expires: 0,
        due: this.store.now(),
        attempts: 0,
        deadline: Math.min(until, ...evidence.map((item) => item.until)),
        dependency,
        traceId,
      };
      this.store.put("approval", key, { ...job, actor, policy: revision.policy });
      return this.store.put("job", key, job);
    });
  }
  check(job: Job) {
    if (this.store.get("mode", "writer") === "readonly") throw Error("readonly");
    if (
      (job.privacyVersion ?? 0) !==
      (this.store.get<{ version: number }>("settings", "privacy-v1")?.version ?? 0)
    )
      throw Error("privacy_changed");
    if (job.deadline <= this.store.now()) throw Error("expired");
    if (job.dependency) {
      const parent = this.store.require<Job>("job", job.dependency);
      const source = this.registry.check(parent.source, ["read", "search"], parent.epoch);
      if (
        parent.state !== "done" ||
        source.active !== parent.version ||
        parent.evidence.some((key) => this.store.get("withdrawn", key))
      )
        throw Error("inactive_dependency");
    }
    for (const key of job.evidence)
      this.registry.verify(this.store.require("evidence", key), rights[job.action]);
  }
  claim(key: string, ttl = 60000) {
    return this.store.atomic(() => {
      if (this.store.get("mode", "writer") === "readonly") return;
      const job = this.store.require<Job>("job", key);
      const now = this.store.now();
      if (job.state === "sent" && job.expires <= now) {
        this.store.put("job", key, { ...job, state: "unknown" });
        return;
      }
      if (
        !(
          ["ready", "delay"].includes(job.state) ||
          (job.state === "leased" && job.expires <= now)
        ) ||
        job.due > now ||
        ttl <= 0
      )
        return;
      const pause = this.store.get<string>("pause", job.domain);
      if (pause && pause !== key) return;
      if (job.dependency && this.store.get<Job>("job", job.dependency)?.state !== "done") return;
      try {
        this.check(job);
      } catch {
        this.store.put("job", key, { ...job, state: "hold" });
        return;
      }
      return this.store.put("job", key, {
        ...job,
        state: "leased",
        lease: job.lease + 1,
        expires: now + ttl,
      });
    });
  }
  fence(lease: Job, ...states: string[]) {
    const job = this.store.require<Job>("job", lease.key);
    if (!states.includes(job.state) || job.lease !== lease.lease || job.expires <= this.store.now())
      throw Error("lost_lease");
    return job;
  }
  renew(lease: Job, ttl: number) {
    return this.store.atomic(() => {
      const job = this.fence(lease, "leased", "sent");
      this.check(job);
      if (!(ttl > 0 && Number.isSafeInteger(ttl))) throw Error("invalid_lease");
      return this.store.put("job", job.key, {
        ...job,
        expires: Math.min(job.deadline, this.store.now() + ttl),
      });
    });
  }
  begin(lease: Job) {
    return this.store.atomic(() => {
      const job = this.fence(lease, "leased");
      this.check(job);
      const attempt = { ...job, attempts: job.attempts + 1, state: "sent" };
      this.store.put("attempt", keyOf(job.key, job.lease), {
        key: job.key,
        lease: job.lease,
        at: this.store.now(),
        attempt: attempt.attempts,
      });
      return this.store.put("job", job.key, attempt);
    });
  }
  finish(lease: Job, receipt: Receipt) {
    return this.store.atomic(() => {
      const job = this.store.require<Job>("job", lease.key);
      const attempt = keyOf(job.key, lease.lease);
      this.store.put("receipt", keyOf(attempt, receipt), {
        source: job.source,
        attempt,
        key: job.key,
        receipt,
      });
      if (
        job.lease !== lease.lease ||
        !["leased", "sent", "pending", "unknown"].includes(job.state)
      )
        return false;
      if (job.state === "leased" && job.action !== "segment") return false;
      if (["leased", "sent"].includes(job.state) && job.expires <= this.store.now()) {
        if (job.state === "sent") this.store.put("job", job.key, { ...job, state: "unknown" });
        return false;
      }
      try {
        this.check(job);
      } catch {
        this.store.put("job", job.key, { ...job, state: "obsolete" });
        this.store.put("cleanup", attempt, { source: job.source, key: job.key, state: "pending" });
        return false;
      }
      const state = receipt.state;
      if (state === "done" && job.action === "knowledge") {
        if (!receipt.file) return false;
        const source = this.registry.check(job.source, ["publish"], job.epoch);
        if (source.active !== undefined && source.active !== job.version) {
          this.store.put("cleanup", keyOf(job.source, source.active), {
            source: job.source,
            version: source.active,
            state: "pending",
            due: this.store.now() + 86400000,
          });
        }
        const replacement = this.store.get<{ slot: string; previous?: string }>(
          "dreamReplacement",
          job.key,
        );
        if (replacement) {
          const { slot, previous } = replacement;
          if (
            this.store.get("dreamReplacing", slot) !== job.key ||
            this.store.get("dreamHead", slot) !== previous
          )
            return false;
          if (previous) this.store.put("dreamSuperseded", previous, job.key);
          this.store.put("dreamHead", slot, job.key);
          this.store.drop("dreamReplacing", slot);
        }
        this.store.put("source", job.source, { ...source, active: job.version });
      }
      if (this.store.get("pause", job.domain) === job.key && ["done", "empty"].includes(state))
        this.store.drop("pause", job.domain);
      const updated = this.store.put("job", job.key, { ...job, state, receipt });
      this.clearReconcile(updated);
      return true;
    });
  }
  fail(lease: Job, reason: "denied" | "temporary" | "invalid" | "unknown", retryAt = 0) {
    return this.store.atomic(() => {
      const job = this.fence(lease, "leased", "sent");
      const count = job.attempts + Number(job.state === "leased");
      const minutes = [1, 5, 15, 60][count - 1];
      if (reason === "denied") this.store.put("pause", job.domain, "paused");
      const delay = reason === "temporary" && !!minutes;
      return this.store.put("job", job.key, {
        ...job,
        attempts: count,
        reason,
        state: reason === "unknown" ? "unknown" : delay ? "delay" : "hold",
        due: delay
          ? Math.max(
              retryAt,
              this.store.now() + Math.ceil(minutes * 60000 * (1 + this.jitter() * 0.2)),
            )
          : job.due,
      });
    });
  }
  releaseProbe(key: string) {
    this.store.atomic(() => {
      const job = this.store.require<Job>("job", key);
      if (job.state !== "hold" || this.store.get("pause", job.domain) !== "paused")
        throw Error("not_paused");
      this.check(job);
      this.store.put("pause", job.domain, key);
      this.store.put("job", key, { ...job, state: "ready" });
    });
  }
}
