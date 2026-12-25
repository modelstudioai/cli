import { access, scopeId } from "./source-policy.ts";
import { Registry, type Grant, type Evidence } from "./registry.ts";
import { digest, keyOf } from "./store.ts";

export interface DwsMessage {
  chat: string;
  kind: "group" | "private" | "unknown";
  message: string;
  version: number;
  sent: number;
  senderId?: string;
  isSelf?: boolean;
  identityUnknown?: boolean;
  subjectId?: string;
  replyTo?: string;
  quoted?: boolean;
  blocked?: boolean;
  withdrawn?: boolean;
  text: string;
}
export interface DwsPolicy {
  tenant: string;
  account: string;
  allowed: string[];
  /** Explicitly inherit the built-in collector's unscoped subscription after its own filters. */
  allChats?: boolean;
  ignored: string[];
  allowPrivate?: boolean;
  autoMinutes: string[];
  grant: Grant;
}
export interface Artifact {
  id: string;
  chat: string;
  kind: "document" | "minutes" | "attachment";
  shortcut?: string;
}
export interface ResolvedArtifact {
  version: string;
  hash: string;
  grant: Grant;
  safe: boolean;
}
interface QueuedArtifact extends Artifact {
  key: string;
  state: string;
  canonical?: string;
}
export class DwsIngress {
  constructor(
    readonly registry: Registry,
    readonly policy: DwsPolicy,
  ) {}
  get store() {
    return this.registry.store;
  }
  accepts(chat: string, kind: DwsMessage["kind"]) {
    const policy = this.policy;
    return (
      !!chat &&
      policy.grant.rights.includes("read") &&
      policy.grant.rights.includes("retain") &&
      policy.grant.until > this.store.now() &&
      policy.grant.readers.includes(this.store.principal) &&
      kind !== "unknown" &&
      (kind === "group" || (kind === "private" && !!policy.allowPrivate)) &&
      !policy.ignored.includes(chat) &&
      ((policy.allChats === true && !policy.allowed.length && policy.grant.target === "local") ||
        policy.allowed.includes(chat))
    );
  }
  async backfill(
    chat: string,
    kind: DwsMessage["kind"],
    from: number,
    to: number,
    read: (cursor: string) => Promise<{ items: DwsMessage[]; next?: string }>,
  ) {
    if (
      !this.accepts(chat, kind) ||
      !(from < to) ||
      !this.policy.grant.rights.includes("read") ||
      this.policy.grant.until <= this.store.now()
    )
      return [];
    const window = keyOf(this.policy.tenant, this.policy.account, chat, from, to);
    const collected: Evidence[] = [];
    for (;;) {
      const cursor = this.store.get<string>("cursor", window) ?? "";
      if (cursor === "done") return collected;
      const { items, next } = await read(cursor);
      this.store.atomic(() => {
        if (
          (this.store.get<string>("cursor", window) ?? "") !== cursor ||
          (next &&
            (next === cursor ||
              next === "done" ||
              this.store.get("cursorSeen", keyOf(window, next))))
        )
          throw Error("cursor_gap");
        for (const message of items) {
          if (
            message.chat !== chat ||
            message.kind !== kind ||
            message.sent < from ||
            message.sent >= to
          )
            continue;
          const evidence = this.ingest(message);
          if (evidence) collected.push(evidence);
        }
        this.store.put("cursorSeen", keyOf(window, cursor), true);
        this.store.put("cursor", window, next ?? "done");
      });
    }
  }
  canSummarize(chat: string, message: string, version: number, text: string) {
    const key = keyOf(this.policy.tenant, this.policy.account, chat, message);
    const row = this.store.get<{ version: number; evidence: string }>("message", key);
    if (!row || row.version !== version || this.store.get("retracted", key)) return false;
    const evidence = this.store.require<Evidence>("evidence", row.evidence);
    if (evidence.hash !== digest(text)) return false;
    try {
      this.registry.verify(evidence, ["read", "retain", "summary"]);
      return true;
    } catch {
      return false;
    }
  }
  ingest(message: DwsMessage) {
    const { tenant, account, grant } = this.policy;
    if (
      !this.accepts(message.chat, message.kind) ||
      !message.message ||
      !Number.isSafeInteger(message.version)
    )
      return;
    const sourceName = message.kind === "private" ? "dingtalk.direct" : "dingtalk.group";
    if (
      !message.withdrawn &&
      !access(this.store, sourceName, [scopeId(this.store, sourceName, account, message.chat)])
        .collect
    )
      return;
    const key = keyOf(tenant, account, message.chat, message.message);
    return this.store.atomic(() => {
      const prior = this.store.get<{
        version: number;
        source: string;
        evidence: string;
        kind?: string;
        blocked?: boolean;
      }>("message", key);
      // Changing an envelope timestamp cannot convert local-only content into a new grant.
      if (
        prior &&
        !message.withdrawn &&
        !message.blocked &&
        !message.quoted &&
        (prior.kind !== message.kind ||
          this.store.get<Evidence>("evidence", prior.evidence)?.hash === digest(message.text))
      )
        return;
      if (prior && prior.version >= message.version && !message.withdrawn) return;
      if (message.withdrawn) {
        if (prior && prior.version <= message.version) this.registry.revoke(prior.source, true);
        if (!prior || prior.version <= message.version) this.store.put("retracted", key, true);
        return;
      }
      if (this.store.get("retracted", key) || !message.text.trim()) return;
      const { source } = this.registry.register("dws", key, grant);
      const ref = (who?: string) => (who ? keyOf(tenant, who) : undefined);
      const speaker = ref(message.senderId);
      const subject = message.quoted ? undefined : ref(message.subjectId);
      const rev = this.registry.revise(
        source,
        digest(message.text),
        String(message.version),
        undefined,
        keyOf(
          speaker,
          subject,
          message.quoted,
          message.replyTo,
          message.identityUnknown,
          message.isSelf,
        ),
      );
      const evidence = this.registry.evidence(rev, message.text, key, undefined, {
        speaker,
        subject,
        self:
          !speaker || message.identityUnknown || message.quoted
            ? "unknown"
            : (message.isSelf ?? message.senderId === account)
              ? "self"
              : "other",
      });
      this.store.put("message", key, {
        source,
        version: message.version,
        speaker,
        subject,
        reply: message.replyTo && keyOf(tenant, account, message.chat, message.replyTo),
        kind: message.kind,
        blocked: message.blocked || message.quoted || undefined,
        sent: message.sent,
        evidence: evidence.key,
      });
      return evidence;
    });
  }
  decision(
    evidence: Evidence,
    topic: string,
    status: "proposal" | "opposition" | "confirmed" | "revoked",
    authorized: boolean,
  ) {
    this.registry.verify(evidence);
    if (!authorized || !evidence.speaker || !["confirmed", "revoked"].includes(status)) return;
    const key = keyOf(this.policy.tenant, this.policy.account, topic);
    return this.store.atomic(() => {
      const previous = this.store.get<string>("resolution", key);
      if (previous && previous !== evidence.key) this.registry.withdraw(previous);
      if (status === "revoked") this.store.drop("resolution", key);
      else this.store.put("resolution", key, evidence.key);
    });
  }
  enqueue(artifact: Artifact) {
    if (!this.accepts(artifact.chat, "group") || !/^[a-zA-Z0-9_-]{1,256}$/.test(artifact.id))
      return;
    const key = keyOf(
      this.policy.tenant,
      this.policy.account,
      artifact.chat,
      artifact.kind,
      artifact.id,
    );
    if (!this.store.get("artifact", key))
      this.store.put("artifact", key, { ...artifact, key, state: "ready" });
    return key;
  }
  /** Recheck file ACL independently of chat membership before fetching any bytes. */
  async prepare(
    key: string,
    resolve: (artifact: Artifact) => Promise<ResolvedArtifact>,
    read: (artifact: Artifact, version: string) => Promise<string>,
  ) {
    const item = this.store.require<QueuedArtifact>("artifact", key);
    if (
      !["eligible", "review"].includes(item.state) ||
      !item.canonical ||
      !this.accepts(item.chat, "group")
    )
      throw Error("review_required");
    const artifact: Artifact = { id: item.canonical, chat: item.chat, kind: item.kind };
    const first = await resolve(artifact);
    const policy = this.policy.grant;
    const grant = first.grant;
    if (
      !this.registry.scopeValid() ||
      !this.accepts(item.chat, "group") ||
      !first.safe ||
      !first.version ||
      grant.target !== policy.target ||
      !grant.readers.includes(this.store.principal) ||
      !policy.readers.every((reader) => grant.readers.includes(reader)) ||
      !(grant.until > this.store.now()) ||
      !["read", "retain", "publish"].every(
        (right) =>
          grant.rights.some((value) => value === right) &&
          policy.rights.some((value) => value === right),
      )
    )
      throw Error("forbidden");
    const object = keyOf(this.policy.tenant, this.policy.account, item.kind, item.canonical);
    const source = this.registry.register("dws", object, {
      ...grant,
      rights: grant.rights.filter((right) => policy.rights.includes(right)),
      readers: policy.readers,
      until: Math.min(grant.until, policy.until),
      onlineOnly: true,
    });
    this.registry.check(source.source, ["read", "retain", "publish"]);
    const text = await read(artifact, first.version);
    if (
      !text.trim() ||
      digest(text) !== first.hash ||
      keyOf(first) !== keyOf(await resolve(artifact)) ||
      !this.accepts(item.chat, "group")
    )
      throw Error("stale_artifact");
    return this.store.atomic(() => {
      const revision = this.registry.revise(source.source, first.hash, first.version);
      const evidence = this.registry.evidence(revision, text, "document");
      return { evidence, payload: Buffer.from(text), approval: item.state };
    });
  }
  async documents(
    resolve: (item: Artifact) => Promise<{ allowed: boolean; shortcut?: string; safe: boolean }>,
  ) {
    const pending = this.store
      .all<Artifact & { key: string; state: string }>("artifact")
      .filter((item) => item.state === "ready")
      .slice(0, 12);
    for (const item of pending) {
      const seen = new Set<string>();
      let current = item.id,
        state = "denied";
      while (this.accepts(item.chat, "group") && !seen.has(current) && seen.size <= 8) {
        seen.add(current);
        const result = await resolve({ ...item, id: current });
        if (!result.allowed || !result.safe || !this.accepts(item.chat, "group")) break;
        if (result.shortcut) {
          if (!/^[a-zA-Z0-9_-]{1,256}$/.test(result.shortcut)) break;
          current = result.shortcut;
          continue;
        }
        state =
          item.kind === "minutes" &&
          this.policy.autoMinutes.includes(item.chat) &&
          this.policy.grant.rights.includes("publish")
            ? "eligible"
            : "review";
        break;
      }
      this.store.put("artifact", item.key, { ...item, state, canonical: current });
    }
    return pending.length;
  }
}
