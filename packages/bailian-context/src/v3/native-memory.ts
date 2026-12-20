import { z } from "zod";
import {
  memoryEndpoint,
  memoryNodePath,
  userProfilePath,
  memorySkillExportPath,
  type UserProfileResponse,
  type MemoryNode,
  type MemoryEvent,
} from "bailian-cli-core";
import type { PctxConfig } from "../shared/index.ts";
import type { BailianTransport } from "../adapters/bailian/client.ts";
import { binding, fields, memoryScope, type RuleKind } from "./memory-rules.ts";
import { keyOf, digest } from "./store.ts";
import { unsafeText, personalSignal, matchesSensitive } from "./privacy.ts";
import { automation, targetOf } from "./permissions.ts";
import type { Archive } from "./runtime.ts";
import type { Evidence } from "./registry.ts";
import type { Job, Receipt } from "./jobs.ts";
import type { Reference } from "./gateway.ts";

const ident = z
  .string()
  .regex(/^[\w.-]{1,96}$/u)
  .refine((s) => !unsafeText(s) && !/(?:token|password|secret|api.?key|\d{11})/iu.test(s));
const clean = z
  .string()
  .trim()
  .min(1)
  .max(1600)
  .refine(
    (s) =>
      !unsafeText(s) &&
      !/(?:私有|保密|机密|仅供内部|https?:|[A-Z]:\\|\/(?:Users|home|private|var|tmp|root|etc)\/|\bBearer\s+|[\w.-]+@[\w.-]+\.|(?:token|cookie|password|secret|api.?key|凭据|密钥)|\d{11}|\n.*\n.*\n.*\n.*\n)/iu.test(
        s,
      ),
  );
const taskSchema = z
  .object({
    task: ident,
    revision: z.number().int().positive(),
    completed: z.boolean(),
    verified: z.boolean(),
    reusable: z.boolean(),
    scope: z.literal("default"),
    messages: z
      .array(
        z.discriminatedUnion("role", [
          z.object({ role: z.literal("user"), content: clean }).strict(),
          z
            .object({
              role: z.literal("assistant"),
              content: clean,
              tool_calls: z
                .array(
                  z
                    .object({
                      id: ident,
                      type: z.literal("function"),
                      function: z.object({ name: ident, arguments: z.string().max(4096) }).strict(),
                    })
                    .strict(),
                )
                .min(1)
                .max(8)
                .optional(),
            })
            .strict(),
          z.object({ role: z.literal("tool"), content: clean, tool_call_id: ident }).strict(),
        ]),
      )
      .min(4)
      .max(32),
  })
  .strict();

type NativeEvent = { kind?: RuleKind; state: string; changes: number; resource?: string };
type Outgoing = {
  scope: string;
  job: string;
  kinds: RuleKind[];
  policy: string;
  time: number;
  until: number;
  costMilli: number;
  task?: boolean;
};
type Interest = {
  scope: string;
  key: string;
  proof: string;
  topic: string;
  time: number;
  source: string;
  hash: string;
};
const interest =
  /^(?:我|本人)(?:最近|近期|正在)?(?:关注|研究|在学|在看|对)([^。！？，,]{2,40}?)(?:感兴趣)?[。！]?$/u;
const temporary =
  /(?:转述|据说|代拟|同事说|他说|她说|[“”「」"]|这一次|这次|本次|临时|今天先|撤回|待定|未确认|身份证|病史|手机号|账号|银行卡|住址|宗教|性取向|工资|薪资)/u;
const validateTask = (raw: unknown) => {
  const parsed = taskSchema.safeParse(raw);
  if (!parsed.success) return;
  const t = parsed.data,
    first = t.messages[0],
    last = t.messages.at(-1);
  if (
    !t.completed ||
    !t.verified ||
    !t.reusable ||
    first.role !== "user" ||
    last?.role !== "assistant" ||
    last.tool_calls
  )
    return;
  const seen = new Set<string>(),
    pending = new Set<string>();
  for (const m of t.messages) {
    if (m.role === "tool") {
      if (!pending.delete(m.tool_call_id)) return;
    } else if (pending.size) return;
    else if (m.role === "assistant" && m.tool_calls) {
      for (const call of m.tool_calls) {
        if (seen.has(call.id) || !clean.safeParse(call.function.name).success) return;
        seen.add(call.id);
        pending.add(call.id);
        // No original arguments are sent or persisted.
        call.function.arguments = "{}";
      }
    }
  }
  if (pending.size || !seen.size || (seen.size < 2 && !/(?:记住|复用|下次也)/u.test(first.content)))
    return;
  return t;
};
export class NativeMemory {
  constructor(
    readonly archive: Archive,
    readonly config: () => PctxConfig,
    readonly transport: BailianTransport,
    readonly target: string,
    readonly ready: () => boolean,
  ) {}
  private get store() {
    return this.archive.store;
  }
  private cfg(write = false) {
    const cfg = this.config();
    if (
      !this.ready() ||
      (write && cfg.scopes.default === "private") ||
      targetOf(cfg) !== this.target ||
      automation(cfg) === "local" ||
      (write && automation(cfg) === "search") ||
      !this.archive.registry.scopeValid() ||
      !cfg.bailian.memory.userId ||
      !cfg.bailian.memory.libraryId
    )
      throw Error("memory_unavailable");
    return cfg;
  }
  private policy(cfg: PctxConfig, kinds: RuleKind[]) {
    return keyOf(
      memoryScope(cfg),
      kinds.map((k) => binding(cfg, k)),
    );
  }
  private ensure(cfg: PctxConfig, kinds: RuleKind[]) {
    if (!kinds.length || kinds.some((k) => !binding(cfg, k))) throw Error("rules_unverified");
  }
  // One local transaction with approveMessages. The only durable payload is a set of digests.
  reserve(job: Job, parts: string[], kinds: RuleKind[], task = false) {
    const cfg = this.cfg(true);
    this.ensure(cfg, kinds);
    const scope = memoryScope(cfg),
      policy = this.policy(cfg, kinds);
    const existing = this.store.get<Outgoing>("nativeSend", job.key);
    if (existing) {
      if (existing.policy !== policy) throw Error("review_required");
      return;
    }
    const time = this.store.now();
    const costMilli = kinds.reduce(
      (v, k) => v + (k === "profile" ? 25 : k === "skill" ? 300 : 18),
      0,
    );
    const limit = cfg.bailian.memory.rules?.monthlyLimitFen;
    if (limit !== undefined) {
      const month = new Date(time).toISOString().slice(0, 7);
      const spent = this.store
        .all<Outgoing>("nativeSend")
        .filter((r) => r.scope === scope && new Date(r.time).toISOString().startsWith(month))
        .reduce((n, r) => n + r.costMilli, 0);
      if (spent + costMilli > limit * 10) throw Error("budget_exceeded");
    }
    for (const text of parts) {
      const slot = keyOf(scope, digest(text));
      const held = this.store.get<{ until: number }>("pendingTaskPart", slot);
      if (!task && held && held.until > this.store.now()) throw Error("task_pending");
      const prior = this.store.get<string>("nativePart", slot);
      if (prior && prior !== job.key) throw Error("already_submitted");
      this.store.put("nativePart", slot, job.key);
    }
    this.store.put<Outgoing>("nativeSend", job.key, {
      job: job.key,
      kinds,
      scope,
      policy,
      time,
      costMilli,
      until: time + 180 * 86400000,
      task,
    });
  }
  noteInterest(proof: Evidence, text: string) {
    const cfg = this.config(),
      m = cfg.bailian.memory,
      match = interest.exec(text);
    if (
      !m.profileEnabled ||
      !binding(cfg, "profile") ||
      !match ||
      proof.self !== "self" ||
      !proof.speaker ||
      proof.speaker !== proof.subject ||
      !clean.safeParse(text).success ||
      temporary.test(text)
    )
      return;
    this.archive.registry.verify(proof, ["read", "retain"]);
    const scope = memoryScope(cfg),
      topic = keyOf(scope, match[1].trim()),
      key = keyOf(topic, proof.key);
    if (!this.store.get("interestHint", key))
      this.store.put<Interest>("interestHint", key, {
        scope,
        topic,
        key,
        proof: proof.key,
        source: proof.source,
        time: this.store.now(),
        hash: proof.hash,
      });
  }
  private interestReviews(scope: string) {
    const topics = new Map<string, Interest[]>();
    for (const hint of this.store.all<Interest>("interestHint")) {
      if (
        hint.scope !== scope ||
        hint.time < this.store.now() - 14 * 86400000 ||
        this.store.get("nativePart", keyOf(scope, hint.hash))
      )
        continue;
      try {
        this.archive.registry.verify(this.store.require<Evidence>("evidence", hint.proof), [
          "read",
          "retain",
        ]);
      } catch {
        continue;
      }
      const rows = topics.get(hint.topic) ?? [];
      if (!rows.some((r) => r.source === hint.source || r.hash === hint.hash)) rows.push(hint);
      topics.set(hint.topic, rows);
    }
    return Array.from(topics.values())
      .filter(
        (rows) => new Set(rows.map((r) => Math.floor((r.time + 28800000) / 86400000))).size >= 2,
      )
      .map((rows) => ({
        topic: rows[0].topic,
        proofs: rows.map((r) => r.proof),
        state: "confirmation_required",
      }));
  }
  prepare(job: Job, payload: Buffer, auto: boolean, profile: boolean | undefined, fact: boolean) {
    const cfg = this.cfg(true),
      m = cfg.bailian.memory;
    if (matchesSensitive(payload.toString(), cfg)) throw Error("restricted");
    if (!m.rules && !profile && !m.profileEnabled) {
      if (auto && cfg.controls?.facts === "manual") throw Error("fact_approval_required");
      return;
    }
    const parts = JSON.parse(payload.toString()) as string[];
    if (parts.some((t) => !clean.safeParse(t).success || temporary.test(t)))
      throw Error("review_required");
    if (auto && parts.some((t) => interest.test(t))) throw Error("interest_confirmation_required");
    const kinds: RuleKind[] = [];
    const selfParts = parts.filter((t) => personalSignal.test(t) || (!auto && interest.test(t)));
    if (auto && m.profileEnabled && selfParts.length) {
      if (selfParts.length !== parts.length) throw Error("mixed_scope");
      profile = true;
      fact = false;
    }
    if (profile) {
      if (
        !m.profileEnabled ||
        selfParts.length !== parts.length ||
        parts.some((t) => /同事|别人|转告|他人|提议|猜测/u.test(t))
      )
        throw Error("profile_review");
      kinds.push("profile");
    }
    if (auto && fact && cfg.controls?.facts === "manual") throw Error("fact_approval_required");
    if (fact) kinds.push("fact");
    this.reserve(job, parts, kinds);
  }
  body(job: Job, values: string[]) {
    const cfg = this.cfg(true),
      m = cfg.bailian.memory;
    const intent = this.store.get<Outgoing>("nativeSend", job.key);
    if (values.some((v) => matchesSensitive(v, cfg))) throw Error("restricted");
    const messages = values.map((content) => ({ role: "user", content }));
    if (!intent) {
      if (m.rules || !m.obsProjectId || m.profileEnabled) throw Error("review_required");
      return { messages, project_ids: [m.obsProjectId] };
    }
    this.ensure(cfg, intent.kinds);
    if (
      !this.valid(intent) ||
      intent.policy !== this.policy(cfg, intent.kinds) ||
      intent.until <= this.store.now()
    )
      throw Error("binding_changed");
    const projects = intent.kinds.filter((k) => k !== "profile").map((k) => binding(cfg, k)!.id);
    const task = intent.task ? validateTask(JSON.parse(values[0])) : undefined;
    if (intent.task && (!task || intent.kinds.length !== 1 || intent.kinds[0] !== "skill"))
      throw Error("invalid_task");
    return {
      messages: task?.messages ?? messages,
      ...(projects.length ? { project_ids: projects } : { extract_mode: "profile_only" }),
      ...(intent.kinds.includes("profile") ? { profile_schema: binding(cfg, "profile")!.id } : {}),
    };
  }
  recordEvent(id: string, state: string, event: MemoryEvent) {
    const cfg = this.cfg(),
      scope = memoryScope(cfg);
    const type = event.resource_type ?? event.result?.[0]?.memory_type;
    const kind =
      type === "user_profile"
        ? "profile"
        : type === "observation"
          ? "fact"
          : type === "skill"
            ? "skill"
            : undefined;
    const resource = event.resource_id ? keyOf(scope, event.resource_id) : undefined;
    if (kind && resource && binding(cfg, kind) && resource !== keyOf(scope, binding(cfg, kind)!.id))
      throw Error("unmatched_project");
    this.store.put<NativeEvent>("nativeEvent", keyOf(scope, id), {
      kind,
      state,
      resource,
      changes: event.result?.length ?? 0,
    });
  }
  allows(key: string) {
    const intent = this.store.get<Outgoing>("nativeSend", key);
    return !intent || (!intent.task && this.valid(intent) && intent.kinds.includes("fact"));
  }
  async approvedSkill(node: string) {
    const refs = this.store
      .all<Reference>("ref")
      .filter(
        (r) =>
          r.kind === "memory" &&
          r.target === this.target &&
          r.remote === node &&
          this.store.get("nativeApproval", keyOf(r.key, node)),
      );
    if (refs.length !== 1) return;
    try {
      const data = await this.skill(refs[0].key, node, "use");
      if ("content" in data && data.content)
        return { content: data.content, title: data.name ?? node };
    } catch {
      /* A failed live check never returns a cached skill. */
    }
  }
  private valid(intent: Outgoing) {
    try {
      const cfg = this.cfg();
      if (
        intent.scope !== memoryScope(cfg) ||
        intent.policy !== this.policy(cfg, intent.kinds) ||
        intent.until <= this.store.now() ||
        this.store.get("nativeBlock", intent.job)
      )
        return false;
      if (intent.task) {
        const origin = this.store.require<{ object: string; revision: number }>(
          "taskOrigin",
          intent.job,
        );
        if (
          this.store.require<{ revision: number }>("taskHead", origin.object).revision !==
          origin.revision
        )
          return false;
      }
      const job = this.store.require<Job>("job", intent.job);
      for (const key of job.evidence)
        this.archive.registry.verify(this.store.require<Evidence>("evidence", key), ["read"]);
      return true;
    } catch {
      return false;
    }
  }
  private checkProfile() {
    const cfg = this.cfg(),
      b = binding(cfg, "profile");
    if (
      !b ||
      cfg.scopes.default === "private" ||
      this.store
        .all<Outgoing>("nativeSend")
        .some((r) => r.scope === memoryScope(cfg) && r.kinds.includes("profile") && !this.valid(r))
    )
      throw Error("profile_blocked");
    return { cfg, b };
  }
  async profile() {
    const { cfg, b } = this.checkProfile(),
      m = cfg.bailian.memory;
    const url =
      memoryEndpoint(cfg.bailian.workspaceId!, userProfilePath(b.id)) +
      "?" +
      new URLSearchParams({ user_id: m.userId!, memory_library_id: m.libraryId! });
    const result = await this.transport.requestJson<
      UserProfileResponse & {
        user_id?: string;
        memory_library_id?: string;
        profile_schema_id?: string;
      }
    >({ url, method: "GET", meter: { kind: "memory", operation: "profile.get" } });
    if (
      keyOf(this.checkProfile().b) !== keyOf(b) ||
      (result.user_id && result.user_id !== m.userId) ||
      (result.memory_library_id && result.memory_library_id !== m.libraryId) ||
      (result.profile_schema_id && result.profile_schema_id !== b.id) ||
      (result.profile?.schema_name && result.profile.schema_name !== b.name)
    )
      throw Error("profile_mismatch");
    const rows = result.profile?.attributes ?? [];
    return fields.map(([group, name]) => {
      const remote = b.mapping ? b.mapping[name] : name;
      const values = rows.filter((r) => r.name === remote);
      const value = values.length === 1 ? values[0].value : undefined;
      return {
        group,
        name,
        value: remote ? (typeof value === "string" && value.trim() ? value : "暂无") : "不可用",
      };
    });
  }
  async task(raw: unknown, approve: boolean, isolated = true) {
    const cfg = this.cfg(true),
      t = validateTask(raw);
    if (!t) {
      const pending = z
        .object({
          task: ident,
          revision: z.number().int().positive(),
          scope: z.literal("default"),
          completed: z.literal(false),
        })
        .safeParse(raw);
      if (pending.success) {
        const scope = memoryScope(cfg),
          ref = keyOf(scope, "incomplete", pending.data.task, pending.data.revision);
        this.store.put("pendingTask", ref, { scope, ref, until: this.store.now() + 86400000 });
        return { state: "skipped", reason: "completion_unconfirmed", ref };
      }
      return { state: "skipped" };
    }
    const { store, registry, jobs, gateway } = this.archive;
    if (
      t.messages.some((m) => matchesSensitive(m.content, cfg)) ||
      matchesSensitive(JSON.stringify(t), cfg)
    )
      return { state: "skipped", reason: "restricted" };
    const automatic =
      !approve && isolated && automation(cfg) === "auto" && cfg.controls?.skillReview === "auto";
    approve ||= automatic;
    const object = keyOf(memoryScope(cfg), "completed-task", t.task);
    const text = JSON.stringify(t);
    const hash = digest(text);
    const ref = keyOf(object, t.revision);
    // Turning on automatic submission does not release previously held tasks.
    if (automatic && store.get<{ manual?: boolean }>("taskCandidate", ref)?.manual)
      return { state: "review", ref };
    const row = store.atomic(() => {
      const latest = store.get<{ revision: number; hash: string }>("taskHead", object);
      if (
        latest &&
        (latest.revision > t.revision || (latest.revision === t.revision && latest.hash !== hash))
      )
        throw Error("stale_task");
      store.drop("pendingTask", keyOf(memoryScope(cfg), "incomplete", t.task, t.revision));
      store.put("taskHead", object, { revision: t.revision, hash });
      store.put("taskCandidate", ref, {
        manual: !approve || !isolated,
        scope: memoryScope(cfg),
        ref,
        object,
        revision: t.revision,
        hash,
      });
      for (const part of t.messages) {
        if (part.role !== "user") continue;
        const slot = keyOf(memoryScope(cfg), digest(part.content));
        const hold = store.get<{ object: string; until: number }>("pendingTaskPart", slot);
        if (hold && hold.object !== object && hold.until > store.now()) throw Error("task_pending");
        if (!approve || !isolated) {
          if (!store.get("nativePart", slot) && !hold)
            store.put("pendingTaskPart", slot, { object, until: store.now() + 86400000 });
        } else if (hold?.object === object) store.drop("pendingTaskPart", slot);
      }
      if (!approve || !isolated) return;
      this.ensure(cfg, ["skill"]);
      const actor = keyOf(memoryScope(cfg), "owner");
      const { source } = registry.register("agent", object, {
        target: this.target,
        readers: [store.principal],
        rights: ["read", "retain", "messages", "search"],
        until: Number.MAX_SAFE_INTEGER,
      });
      const rev = registry.revise(source, hash, undefined, undefined, String(t.revision));
      const proof = registry.evidence(rev, text, "approved-task", undefined, {
        self: "self",
        speaker: actor,
        subject: actor,
      });
      const payload = Buffer.from(JSON.stringify([text]));
      const job = jobs.approve(
        "messages",
        [proof],
        digest(payload),
        store.principal,
        store.now() + 86400000,
      );
      this.reserve(
        job,
        t.messages.filter((m) => m.role === "user").map((m) => m.content),
        ["skill"],
        true,
      );
      store.put("taskOrigin", job.key, { object, revision: t.revision });
      return { job, payload };
    });
    if (!row) return { state: "review", ref };
    if (!gateway) throw Error("unavailable");
    const key = row.job.key;
    await gateway.send(key, () => {
      const live = this.cfg(true);
      if (automatic && (automation(live) !== "auto" || live.controls?.skillReview !== "auto"))
        throw Error("review_required");
      return row.payload;
    });
    if (store.require<Job>("job", key).state === "pending")
      await gateway.poll(key).catch(() => undefined);
    return this.status(key);
  }
  status(key?: string) {
    const cfg = this.cfg();
    const rows = this.store
      .all<Outgoing>("nativeSend")
      .filter((i) => i.scope === memoryScope(cfg) && (!key || key === i.job));
    const results = rows.map((i) => {
      const job = this.store.require<Job & { receipt?: Receipt }>("job", i.job);
      const outcomes =
        job.receipt?.ids
          .map((id) => this.store.get<NativeEvent>("nativeEvent", keyOf(i.scope, id)))
          .filter((e) => !!e) ?? [];
      const profileChanged = outcomes.some(
        (e) => e?.state === "SUCCEEDED" && e.kind === "profile" && e.changes > 0,
      );
      const verifiedState = job.state === "empty" && profileChanged ? "done" : job.state;
      const nodes =
        job.state === "done" && i.task && this.valid(i) ? (job.receipt?.nodes ?? []) : [];
      return {
        job: i.job,
        kinds: i.kinds,
        state: this.valid(i) ? verifiedState : "blocked",
        outcomes: outcomes.map((e) => ({
          kind: e?.kind ?? "unknown",
          state: e?.state,
          changes: e?.changes,
        })),
        remoteCleanup: this.store.get("nativeBlock", i.job) ? "pending" : undefined,
        events: job.receipt?.ids.length ?? 0,
        nodes,
        reviewAt: new Date(i.until - 7 * 86400000).toISOString(),
      };
    });
    if (key) return results[0];
    return {
      results,
      awaitingCompletion: this.store
        .all<{ scope: string; ref: string; until: number }>("pendingTask")
        .filter((item) => item.scope === memoryScope(cfg) && item.until > this.store.now())
        .map((item) => item.ref),
      interestReviews: binding(cfg, "profile") ? this.interestReviews(memoryScope(cfg)) : [],
      candidates: this.store
        .all<{ scope: string }>("taskCandidate")
        .filter((a) => a.scope === memoryScope(cfg)).length,
      submitted: rows.filter((i) => i.task).length,
      generated: results.reduce((n, r) => n + r.nodes.length, 0),
      approvals: this.store
        .all<{ scope: string }>("nativeApproval")
        .filter((a) => a.scope === memoryScope(cfg)).length,
    };
  }
  revoke(key: string) {
    const cfg = this.cfg(),
      intent = this.store.require<Outgoing>("nativeSend", key);
    if (intent.scope !== memoryScope(cfg)) throw Error("scope_mismatch");
    this.store.atomic(() => {
      this.store.put("nativeBlock", key, true);
      for (const ref of this.store.all<Reference>("ref"))
        if (ref.key === key) this.store.drop("nativeApproval", keyOf(key, ref.remote));
      const job = this.store.require<Job>("job", key);
      for (const item of job.evidence) this.archive.registry.withdraw(item);
    });
    return { state: "blocked", remoteCleanup: "pending" };
  }
  private skillAccess(key: string, id: string) {
    const intent = this.store.require<Outgoing>("nativeSend", key);
    const ref = this.store.require<Reference>("ref", keyOf(key, id));
    const origin = this.store.require<{ object: string; revision: number }>("taskOrigin", key);
    if (
      this.config().scopes.default === "private" ||
      !intent.task ||
      !this.valid(intent) ||
      !this.archive.gateway?.visible(ref) ||
      this.store.require<{ revision: number }>("taskHead", origin.object).revision !==
        origin.revision
    )
      throw Error("blocked");
    return this.cfg();
  }
  async skill(
    key: string,
    id: string,
    mode: "review" | "approve" | "use" | "export",
    expected?: string,
  ) {
    const cfg = this.skillAccess(key, id),
      m = cfg.bailian.memory;
    const url =
      memoryEndpoint(cfg.bailian.workspaceId!, memoryNodePath(id)) +
      "?" +
      new URLSearchParams({ user_id: m.userId!, memory_library_id: m.libraryId! });
    const data = await this.transport.requestJson<{ memory_node: MemoryNode }>({
      url,
      method: "GET",
      meter: { kind: "memory", operation: "node.show" },
    });
    this.skillAccess(key, id);
    const n = data.memory_node;
    if (
      !n ||
      n.memory_node_id !== id ||
      (n.user_id && n.user_id !== m.userId) ||
      n.memory_type !== "skill" ||
      n.project_id !== binding(cfg, "skill")?.id ||
      n.status !== "valid" ||
      (n.meta_data?.scope !== undefined && n.meta_data.scope !== "default") ||
      !n.content ||
      unsafeText(n.content)
    )
      throw Error("invalid_skill");
    const meta = n.meta_data ?? {};
    const detail = {
      content: n.content,
      name: typeof meta.skill_name === "string" ? meta.skill_name : null,
      description: typeof meta.skill_description === "string" ? meta.skill_description : null,
      tags: Array.isArray(meta.skill_tags)
        ? meta.skill_tags.filter((t) => typeof t === "string")
        : null,
    };
    const version = keyOf(memoryScope(cfg), key, id, n.updated_at, detail);
    const slot = keyOf(key, id);
    const approved = this.store.get<{ version: string }>("nativeApproval", slot);
    if (approved && approved.version !== version) this.store.drop("nativeApproval", slot);
    if (mode === "review") return { version, ...detail };
    if (mode === "approve") {
      this.cfg(true);
      if (expected !== version) throw Error("version_changed");
      this.store.put("nativeApproval", slot, { scope: memoryScope(cfg), version });
      return { version, state: "approved" };
    }
    if (this.store.get<{ version: string }>("nativeApproval", slot)?.version !== version)
      throw Error("approval_required");
    if (mode === "export") {
      const result = await this.transport.requestJson<{
        memory_node?: { content: string; memory_node_id: string };
      }>({
        url: memoryEndpoint(cfg.bailian.workspaceId!, memorySkillExportPath(id)),
        method: "GET",
        meter: { kind: "memory", operation: "skill.export" },
      });
      this.skillAccess(key, id);
      if (
        result.memory_node?.content !== detail.content ||
        result.memory_node.memory_node_id !== id
      )
        throw Error("version_changed");
    }
    return detail;
  }
}
