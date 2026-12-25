import { z } from "zod";
import { Catalog, id, keyOf } from "./store.ts";
import { ContextError } from "../shared/errors.ts";

// A private write capability is shared only by pctx's execution layer, never accepted from the wire.
export const pctxWriter = Symbol("pctx.writer");
export const memoryOps =
  "add search list node.show update delete skill.export event.get profile.create profile.list profile.show profile.update profile.delete profile.get library.list library.create project.list project.show project.create".split(
    " ",
  );
const tag = z
  .string()
  .regex(/^[a-zA-Z0-9_.-]{1,96}$/)
  .refine((value) => !/^sk-/i.test(value));
const counter = z.number().int().nonnegative();
const tokens = z
  .object({
    input: counter.nullish(),
    output: counter.nullish(),
    total: counter.nullish(),
    cachedInput: counter.nullish(),
    reasoning: counter.nullish(),
  })
  .strict();
type Tokens = z.infer<typeof tokens>;
const fields = ["input", "output", "total", "cachedInput", "reasoning"] as const;
export class UsageFrames {
  private frames = new Map<number, Tokens>();
  private final?: Tokens;
  private missing = false;
  constructor(readonly mode: "delta" | "cumulative" | "final") {}
  push(sequence: number | undefined, value: Tokens, final = false) {
    const frame = tokens.parse(value);
    if (final) {
      this.final = frame;
      return;
    }
    if (sequence === undefined) {
      this.missing = true;
      return;
    }
    const prior = this.frames.get(sequence);
    if (prior && keyOf(prior) !== keyOf(frame)) this.missing = true;
    this.frames.set(sequence, frame);
  }
  result(complete: boolean): Tokens {
    if (this.final) return this.final;
    if (!complete || !this.frames.size || this.missing || this.mode === "final") return {};
    if (this.mode === "cumulative") return this.frames.get(Math.max(...this.frames.keys()))!;
    const values = [...this.frames.values()];
    return Object.fromEntries(
      fields.map((field) => [
        field,
        values.every((item) => item[field] != null)
          ? values.reduce((sum, item) => sum + item[field]!, 0)
          : null,
      ]),
    );
  }
}
const state = z.enum([
  "success",
  "failed",
  "interrupted",
  "pending",
  "unknown",
  "denied",
  "review",
  "skipped",
]);
const attemptSchema = z
  .object({
    id: tag,
    sentAt: counter,
    status: state,
    retryOf: tag.optional(),
    pollFor: tag.optional(),
    ms: counter.optional(),
    tokens: tokens.optional(),
    finish: z.enum(["stop", "length", "content_filter", "other", "missing"]).optional(),
  })
  .strict();
const eventSchema = z
  .object({
    id: tag,
    traceId: tag,
    parent: tag.optional(),
    kind: z.enum(["model", "memory", "knowledge", "source", "decision"]),
    startedAt: counter,
    status: state,
    operation: tag,
    extraction: z
      .array(z.enum(["fact", "skill", "profile"]))
      .max(3)
      .optional(),
    source: tag,
    model: tag.optional(),
    requested: tag.optional(),
    purpose: tag.optional(),
    reasons: z.array(tag).max(32).optional(),
    command: tag.optional(),
    invocation: tag.optional(),

    cache: z.boolean().optional(),
    attempts: z.array(attemptSchema),
    revision: counter,
    producer: tag,
    event: tag,
  })
  .strict();
export type UsageEvent = z.infer<typeof eventSchema>;
export type Attempt = z.infer<typeof attemptSchema>;
type Window = { start: number; end: number; tz: string };
type Snapshot = Window & { seq: number; until: number; epoch: number };
type Page = { snapshot: string; params: Record<string, string>; last: [number, string] };
const bad = (status = 400): never => {
  throw new ContextError(
    "INVALID_INPUT",
    "Invalid or expired usage query / 用量参数无效或已过期",
    status,
  );
};
function calendar(time: number, tz: string) {
  try {
    return new Intl.DateTimeFormat("sv-SE", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(time);
  } catch {
    return bad();
  }
}
function midnight(day: string, tz: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return bad();
  let high = Date.parse(day + "T00:00:00Z") + 86400000,
    low = high - 172800000;
  if (!Number.isFinite(high)) return bad();
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (calendar(mid, tz) < day) low = mid;
    else high = mid;
  }
  if (calendar(high, tz) !== day) return bad();
  return high;
}
function instant(value: string, tz: string) {
  if (!value.includes("T")) return midnight(value, tz);
  if (
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(
      value,
    ) ||
    !Number.isFinite(Date.parse(value))
  )
    return bad();
  midnight(value.slice(0, 10), "UTC");
  return Date.parse(value);
}
function windowOf(params: Record<string, string>, now: number): Window {
  const tz = params.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = calendar(now, tz);
  const start = instant(params.from ?? today, tz);
  const next = new Date(Date.parse(today + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
  const end = instant(params.to ?? next, tz);
  if (end <= start || end - start > 90 * 86400000 + 3600000) return bad();
  return { start, end, tz };
}
const failed = (value: string) => ["failed", "denied", "interrupted"].includes(value);
function summarize(items: UsageEvent[]) {
  const attempts = items.flatMap((row) => row.attempts);
  const models = items.filter((row) => row.kind === "model");
  const modelAttempts = models.flatMap((row) => row.attempts);
  const known = Object.fromEntries(
    fields.map((field) => {
      const values = modelAttempts
        .map((attempt) => attempt.tokens?.[field])
        .filter((value) => value != null);
      return [
        field,
        {
          sum: values.length ? values.reduce((sum, value) => sum + value, 0) : null,
          known: values.length,
          missing: modelAttempts.length - values.length,
        },
      ];
    }),
  );
  const full = models.filter(
    (row) => row.attempts.length && row.attempts.every((attempt) => attempt.tokens?.total != null),
  ).length;
  const unknown = models.filter(
    (row) =>
      !row.attempts.some((attempt) => fields.some((field) => attempt.tokens?.[field] != null)),
  ).length;
  return {
    calls: items.length,
    attempts: attempts.length,
    failed: items.filter((row) => failed(row.status)).length,
    sendFailed: attempts.filter((row) => failed(row.status)).length,
    retries: attempts.filter((row) => row.retryOf).length,
    polls: attempts.filter((row) => row.pollFor).length,
    cache: items.filter((row) => row.cache).length,
    known,
    full,
    partial: models.length - full - unknown,
    unknown,
  };
}
export class UsageLedger {
  gaps = 0;
  constructor(
    readonly store: Catalog,
    readonly access = () => ({ epoch: 1, detail: true, aggregate: true }),
  ) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS pctx_usage(
 seq INTEGER PRIMARY KEY AUTOINCREMENT, producer TEXT, event TEXT, span TEXT, rev INTEGER, started INTEGER, body TEXT,
 UNIQUE(producer,event), UNIQUE(span,rev));
 CREATE INDEX IF NOT EXISTS pctx_usage_time ON pctx_usage(started,span,rev);
 CREATE INDEX IF NOT EXISTS pctx_usage_trace ON pctx_usage(json_extract(body,'$.traceId'));
 CREATE INDEX IF NOT EXISTS pctx_usage_model ON pctx_usage(json_extract(body,'$.model'),started);
 CREATE TABLE IF NOT EXISTS pctx_attempt_owner(id TEXT PRIMARY KEY,span TEXT);`);
  }
  record(event: UsageEvent, writer?: typeof pctxWriter) {
    if (writer !== pctxWriter) return false;
    try {
      return this.store.atomic(() => {
        const value = eventSchema.parse(event);
        if (new Set(value.attempts.map((item) => item.id)).size !== value.attempts.length)
          throw Error("duplicate_attempt");
        const inserted = this.store.db
          .prepare(
            "INSERT OR IGNORE INTO pctx_usage(producer,event,span,rev,started,body) VALUES(?,?,?,?,?,?)",
          )
          .run(
            value.producer,
            value.event,
            value.id,
            value.revision,
            value.startedAt,
            JSON.stringify(value),
          );
        if (!inserted.changes) return false;
        for (const attempt of value.attempts) {
          this.store.db
            .prepare("INSERT OR IGNORE INTO pctx_attempt_owner VALUES(?,?)")
            .run(attempt.id, value.id);
          if (
            this.store.db.prepare("SELECT span FROM pctx_attempt_owner WHERE id=?").get(attempt.id)
              ?.span !== value.id
          )
            throw Error("conflicting_attempt");
        }
        return true;
      });
    } catch {
      this.gaps++;
      return false;
    }
  }
  prior(span: string, writer: typeof pctxWriter): UsageEvent | undefined {
    if (writer !== pctxWriter) return;
    try {
      const row = this.store.db
        .prepare("SELECT body FROM pctx_usage WHERE span=? ORDER BY rev DESC LIMIT 1")
        .get(span);
      if (row) return JSON.parse(String(row.body));
    } catch {
      this.gaps++;
    }
  }
  *history(): Generator<UsageEvent> {
    if (!this.access().detail) return;
    for (const row of this.store.db
      .prepare(`SELECT body FROM pctx_usage AS current
 WHERE NOT EXISTS(SELECT 1 FROM pctx_usage AS newer WHERE newer.span=current.span AND newer.rev>current.rev)
 AND NOT EXISTS(SELECT 1 FROM records WHERE kind='hiddenTrace' AND id=json_extract(current.body,'$.traceId'))`)
      .iterate()) {
      yield eventSchema.parse(JSON.parse(String(row.body)));
    }
  }
  private funnel() {
    const count = (kind: string, condition = "1") =>
      Number(
        this.store.db
          .prepare("SELECT COUNT(*) AS count FROM records WHERE kind=? AND " + condition)
          .get(kind)?.count ?? 0,
      );
    const reasons = this.store.db
      .prepare(
        "SELECT json_extract(value,'$.reason') AS reason,count(*) AS total FROM records WHERE (kind IN ('decision','hostFiltered','documentSkip') OR (kind='review' AND json_extract(value,'$.reason') IN ('document_requires_new_declaration','document_changed_or_restricted'))) GROUP BY 1 ORDER BY 2 DESC",
      )
      .all()
      .map((row) => ({
        reason:
          typeof row.reason === "string" &&
          /^[a-z_]{1,48}$/u.test(row.reason) &&
          row.reason !== "inference_or_validation"
            ? row.reason
            : "unknown",
        count: Number(row.total),
      }));
    return {
      collected: count("hostMessage") + count("message"),
      speakers: ["self", "other", "unknown"].map((kind) =>
        Number(
          this.store.db
            .prepare(
              `SELECT count(*) AS total FROM records entry JOIN records proof ON proof.kind='evidence' AND proof.id=json_extract(entry.value,'$.evidence') WHERE entry.kind IN ('hostMessage','message') AND coalesce(json_extract(proof.value,'$.self'),'unknown')=?`,
            )
            .get(kind)?.total ?? 0,
        ),
      ),
      personal: count(
        "decision",
        "json_extract(value,'$.choice')='B' AND json_extract(value,'$.gate')='candidate'",
      ),
      memories: count("job", "json_extract(value,'$.action')='messages'"),
      remembered: count(
        "job",
        "json_extract(value,'$.action')='messages' AND json_extract(value,'$.state')='done'",
      ),
      groups: count("deliveryGroup"),
      declared: count("agentLatest"),
      waiting: count("agentPending"),
      documents: count("originalExt"),
      indexed: count(
        "job",
        "json_extract(value,'$.state')='done' AND id IN (SELECT id FROM records WHERE kind='originalExt')",
      ),
      projected: count("projection"),
      filtered: count("hostFiltered"),
      runs: count("run"),
      facts: count("candidate"),
      routed: count("decision", "json_extract(value,'$.choice') IS NOT NULL"),
      candidates: count("decision", "json_extract(value,'$.gate')='candidate'"),
      attempted: count("job", "json_extract(value,'$.attempts')>0"),
      done: count("job", "json_extract(value,'$.state')='done'"),
      review: count("decision", "json_extract(value,'$.gate')='review'"),
      reasons,
    };
  }
  query(mode: "summary" | "list" | "show", input: URLSearchParams, span?: string) {
    const auth = this.access();
    if (!auth.aggregate || (mode !== "summary" && !auth.detail)) return bad(403);
    let params: Record<string, string> = {};
    for (const [key, value] of input) {
      if (
        !"from to tz snapshot cursor kind source status operation command model purpose view limit activity trace"
          .split(" ")
          .includes(key) ||
        Object.hasOwn(params, key) ||
        !value ||
        value.length > 128 ||
        (!["from", "to", "tz"].includes(key) && !tag.safeParse(value).success)
      )
        return bad();
      params[key] = value;
    }
    let page: Page | undefined;
    if (params.cursor) {
      page = this.store.get<Page>("pctxUsagePage", params.cursor);
      if (
        !page ||
        Object.keys(params).some((key) => key !== "cursor" && params[key] !== page?.params[key])
      )
        return bad();
      params = page.params;
    }
    const kind = params.kind ?? "all",
      view = params.view ?? (kind === "decision" ? "decision" : "operation");
    const limit = Number(params.limit ?? 50);
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !["model", "memory", "knowledge", "source", "all", "decision"].includes(kind) ||
      !["operation", "command", "attempt", "decision"].includes(view) ||
      (kind !== "model" && (params.model !== undefined || params.purpose !== undefined)) ||
      (kind === "model" &&
        params.operation &&
        !["split", "synthesis", "route", "privacy", "other"].includes(params.operation)) ||
      (kind === "model" && view === "command") ||
      (view === "decision" && !["all", "decision"].includes(kind)) ||
      (params.purpose && !["split", "route", "synthesis", "privacy"].includes(params.purpose)) ||
      (params.command && kind !== "knowledge" && view !== "command") ||
      (params.operation &&
        ((kind === "memory" && !memoryOps.includes(params.operation)) ||
          (kind === "knowledge" &&
            ![
              "search",
              "syncFile",
              "job.status",
              "doc.list",
              "upload",
              "delete",
              "addFile",
              "parse",
              "put",
              "lease",
              "append",
              "category.list",
              "category.add",
              "index.list",
              "index.create",
              "service.list",
              "service.create",
              "service.update",
              "service.deploy",
            ].includes(params.operation))))
    )
      return bad();
    const now = this.store.now();
    const snapshot = params.snapshot ?? id();
    let snap = this.store.get<Snapshot>("pctxUsageSnapshot", snapshot);
    if (params.snapshot) {
      if (!snap || snap.until <= now) return bad(410);
      if (snap.epoch !== auth.epoch) return bad(403);
      if (params.from || params.to || params.tz) {
        const window = windowOf(params, now);
        if (window.start !== snap.start || window.end !== snap.end || window.tz !== snap.tz)
          return bad();
      }
    } else {
      snap = {
        ...windowOf(params, now),
        seq: Number(
          this.store.db.prepare("SELECT MAX(seq) AS seq FROM pctx_usage").get()?.seq ?? 0,
        ),
        epoch: auth.epoch,
        until: now + 900000,
      };
      this.store.atomic(() => {
        this.store.db
          .prepare(
            "DELETE FROM records WHERE kind='pctxUsageSnapshot' AND json_extract(value,'$.until')<=?",
          )
          .run(now);
        this.store.db.exec(
          "DELETE FROM records WHERE kind='pctxUsagePage' AND json_extract(value,'$.snapshot') NOT IN (SELECT id FROM records WHERE kind='pctxUsageSnapshot')",
        );
        this.store.put("pctxUsageSnapshot", snapshot, snap);
      });
    }
    const bounds = view === "attempt" ? "" : "AND started>=? AND started<?";
    const denied = new Set(
      this.store.db
        .prepare("SELECT id FROM records WHERE kind='hiddenTrace'")
        .all()
        .map((row) => String(row.id)),
    );
    const rows = this.store.db
      .prepare(`SELECT body FROM pctx_usage AS current WHERE seq<=? ${bounds}
    AND NOT EXISTS(SELECT 1 FROM pctx_usage AS newer WHERE newer.span=current.span AND newer.rev>current.rev AND newer.seq<=?)`)
      .all(snap.seq, ...(bounds ? [snap.start, snap.end] : []), snap.seq)
      .map((row) => JSON.parse(String(row.body)) as UsageEvent)
      .filter((row) => !denied.has(row.traceId));
    const modelName = (row: UsageEvent) => row.model ?? row.requested ?? "__unknown__";
    let items = rows.filter(
      (row) =>
        (kind === "all" || row.kind === kind) &&
        (view === "decision" ? row.kind === "decision" : row.kind !== "decision") &&
        (!params.trace || row.traceId === params.trace) &&
        (!params.model || modelName(row) === params.model) &&
        (!params.purpose || row.purpose === params.purpose) &&
        (!params.operation || row.operation === params.operation) &&
        (!params.source || row.source === params.source) &&
        (!params.command || row.command === params.command),
    );
    if (view === "attempt")
      items = items.flatMap((row) =>
        row.attempts
          .filter((item) => item.sentAt >= snap.start && item.sentAt < snap.end)
          .map((item) => ({
            ...row,
            id: item.id,
            parent: row.id,
            startedAt: item.sentAt,
            status: item.status,
            attempts: [item],
          })),
      );
    if (view === "command") {
      const grouped = new Map<string, UsageEvent>();
      for (const row of items) {
        if (!row.invocation || !row.command) continue;
        const existing = grouped.get(row.invocation);
        if (existing) {
          existing.attempts.push(...row.attempts);
          existing.startedAt = Math.min(row.startedAt, existing.startedAt);
          if (failed(row.status)) existing.status = row.status;
        } else
          grouped.set(row.invocation, { ...row, id: row.invocation, attempts: [...row.attempts] });
      }
      items = [...grouped.values()];
    }
    if (params.status) items = items.filter((row) => row.status === params.status);
    if (params.activity) {
      if (!["retry", "poll", "cache", "failed"].includes(params.activity)) return bad();
      items = items.filter((row) => {
        if (params.activity === "cache") return row.cache;
        if (params.activity === "failed") return failed(row.status);
        return row.attempts.some((attempt) =>
          params.activity === "retry" ? attempt.retryOf : attempt.pollFor,
        );
      });
    }
    if (mode === "show") {
      const match = items.find((row) => row.id === span);
      if (!match) return bad(404);
      items = [match];
    }
    const summary = summarize(items);
    const trace =
      mode === "show"
        ? rows
            .filter((row) => row.traceId === items[0].traceId)
            .map((row) => ({
              id: row.id,
              parent: row.parent,
              kind: row.kind,
              operation: row.operation,
              reasons: row.reasons,
              attempts: row.attempts.length,
              status: row.status,
            }))
        : undefined;
    const matched = items.length;
    const groups: Record<string, ReturnType<typeof summarize>> = Object.create(null);
    if (mode === "summary") {
      const buckets = new Map<string, UsageEvent[]>();
      for (const row of items) {
        const label = [
          row.kind,
          row.source,
          row.status,
          row.operation,
          row.command,
          row.kind === "model" ? modelName(row) : "",
          row.purpose,
        ].join("|");
        if (!buckets.has(label)) buckets.set(label, []);
        buckets.get(label)!.push(row);
      }
      for (const [label, bucket] of buckets) groups[label] = summarize(bucket);
    }
    items =
      mode === "summary"
        ? []
        : items.filter(
            (item) =>
              !page ||
              item.startedAt < page.last[0] ||
              (item.startedAt === page.last[0] && item.id < page.last[1]),
          );
    items.sort((left, right) => right.startedAt - left.startedAt || (left.id < right.id ? 1 : -1));
    let nextCursor: string | undefined;
    if (items.length > limit) {
      items = items.slice(0, limit);
      const last = items[limit - 1];
      nextCursor = id();
      this.store.put<Page>("pctxUsagePage", nextCursor, {
        snapshot,
        params: { ...params, snapshot },
        last: [last.startedAt, last.id],
      });
    }
    return {
      snapshot,
      window: { start: snap.start, end: snap.end, tz: snap.tz },
      nextCursor,
      matched,
      funnel: mode === "summary" && auth.detail ? this.funnel() : undefined,
      summary,
      groups,
      trace,
      detail: auth.detail,
      view,
      items,
      gaps: this.gaps,
      coverage: "pctx_only",
    };
  }
}
