import { type Catalog, keyOf, id, digest } from "./store.ts";
import type { Job, Receipt } from "./jobs.ts";
import type { Registry } from "./registry.ts";
import type { SourceName } from "./source-policy.ts";
import { events, role, lineage } from "./dream-proof.ts";

export interface Note {
  key: string;
  journal: string;
  segment: string;
  hash: string;
  grant: string;
  at: number;
  state:
    | "waiting"
    | "processing"
    | "review"
    | "submitted"
    | "excluded"
    | "linked"
    | "delay"
    | "paused";
  job?: string;
  sourceName?: SourceName;
  generation?: number;
  parents?: string[];
  audience?: string;
  evidence?: string;
  confirmation?: string;
  auth?: string;
  originalRight?: "synthesis" | "publish";
  host?: string;
  sent?: number;
  reply?: string;
  message?: string;
  sequence?: number;
  mode?: "active" | "reference";
  attempts?: number;
  due?: number;
  reason?: string;
  run?: string;
}
export type Input = {
  episodeKey?: string;
  note: Note;
  text: string;
  root?: string;
  event?: { id: string; start: number; names: string[]; title: string };
};
// Keep only opaque, grant-scoped handles. Never persist a topic label or a source path.
export interface Step {
  events?: {
    family: number;
    selected: boolean;
    compressed: boolean;
    cited?: boolean;
    facts?: { evidence: string; state: string; kind: string; disposition: string }[];
  }[];
  basis: string;
  outcome: string;
  size: number;
  materials: string[];
  historical: number;
  sentPositions: number[];
  requests: number;
  sent: number;
  rejected: number;
  accepted: number;
  checks: string[];
  jobIndex?: number;
}
export function traceGroup(
  run: Run,
  notes: Note[],
  basis: string,
  outcome: string,
): Step | undefined {
  const rows = (run.steps ??= []);
  // Leave room for actual model groups even with a large review backlog.
  if (rows.length >= (outcome === "unknown" ? 288 : 256)) {
    run.omitted = (run.omitted ?? 0) + notes.length;
    return;
  }
  const step = {
    basis,
    outcome,
    size: notes.length,
    materials: notes
      .slice(0, 64)
      .map((note) => keyOf("dream-material", note.grant, note.key).slice(0, 16)),
    historical: notes.filter((note) => note.reason === "insufficient").length,
    sentPositions: [] as number[],
    requests: 0,
    sent: 0,
    rejected: 0,
    accepted: 0,
    checks: [] as string[],
    jobIndex: undefined as number | undefined,
  };
  rows.push(step);
  return step;
}

export type Run = {
  grant?: string;
  steps?: Step[];
  omitted?: number;
  id: string;
  scope: string;
  target: string;
  epoch: number;
  at: number;
  ended?: number;
  window?: string;
  state: string;
  sources: Record<string, number>;
  eligibleBySource?: Record<string, number>;
  legacyBySource?: Record<string, number>;
  coveredBySource?: Record<string, number>;
  duplicateBySource?: Record<string, number>;
  sentBySource?: Record<string, number>;
  waitingBySource?: Record<string, number>;
  reasons: Record<string, number>;
  diagnostics?: Record<string, string>[];
  validation?: Record<string, string>[];
  jobs: string[];
  counts: {
    discovered: number;
    eligible: number;
    topics: number;
    jointCandidates?: number;
    jointRequests?: number;
    jointClaims?: number;
    incidents?: number;
    relatedCopies?: number;
    references: number;
    linked: number;
    model: number;
    review: number;
  };
};
type Lock = { owner: string; until: number };
const normal = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\s]/gu, "");
const words = (text: string) => {
  const result = new Set<string>();
  const clean = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(
      /团队|已经|项目|本次|确认|提议|最终|计划|需要|目前|决定|讨论|会议|我们|采用|要求|同意|更新|后续|统一|完成/gu,
      " ",
    );
  for (const word of clean.match(/[a-z][a-z0-9_-]{2,}|[\p{Script=Han}]{2,}/gu) ?? []) {
    if (/^[a-z]/u.test(word)) {
      if (!["and", "the", "for", "with", "this", "that", "from"].includes(word)) result.add(word);
      continue;
    }
    for (let offset = 0; offset + 1 < word.length; offset++)
      result.add(word.slice(offset, offset + 2));
  }
  return result;
};
const topicPrefix =
  /^(?:【([^】]{1,60})】|\[([^\]]{1,60})\]|(?:项目|话题)[：:]([^，。；\s]{1,50}))/u;
export function topic(text: string) {
  const explicit = topicPrefix.exec(text);
  return {
    explicit: explicit
      ? (explicit[1] ?? explicit[2] ?? explicit[3]).normalize("NFKC").trim().toLowerCase()
      : undefined,
    terms: words(text),
  };
}
// Preserve case, separators, signs, decimals and questions in factual evidence.
const fact = (text: string) => text.replace(/。$/u, "");
export function factHashes(text: string) {
  const value = fact(text);
  return [digest(value), digest(value + "。")];
}
export function evidenceKey({ note, text }: Input) {
  // A source or generation change cannot turn a copy into independent evidence.
  return keyOf(note.grant, fact(text));
}
export function mixed(notes: Note[]) {
  return (
    new Set(notes.map((note) => keyOf(note.sourceName ?? "daily", note.host, note.audience))).size >
    1
  );
}

const commonWords = new Set(
  "please check export update status project review confirm issue request change deploy release build implementation requirements feature design standard general default related information details configuration system service process example analysis discussion meeting report development version testing documentation following relevant agent codex dingtalk support current should would could about there these using after before other".split(
    " ",
  ),
);
function anchors(text: string) {
  const body = text.replace(topicPrefix, "").normalize("NFKC").toLowerCase();
  const phrases = new Set<string>();
  const english = new Set<string>();
  for (const term of words(body)) {
    if (!/^[a-z][a-z0-9_-]{4,}$/u.test(term) || commonWords.has(term)) continue;
    if (/[0-9_-]/u.test(term)) phrases.add(term);
    else english.add(term);
  }
  const clean = body.replace(
    /团队|已经|项目|本次|确认|提议|最终|计划|需要|目前|决定|讨论|会议|我们|采用|要求|同意|更新|后续|统一|完成|请问|问题|处理|相关|测试通过|部署完成|发布流程|使用说明|解决方案|注意事项|具体内容|详细信息/gu,
    " ",
  );
  for (const match of clean.matchAll(/(?=([\p{Script=Han}]{4}))/gu)) phrases.add(match[1]);
  const title = topic(text).explicit ?? null;
  return {
    phrases,
    english,
    title,
    language: title && /[+#]/u.test(title) ? title : null,
    terms: new Set(
      [...words(clean)].filter(
        (term) => !commonWords.has(term) && (!/^[a-z]/u.test(term) || term.length >= 5),
      ),
    ),
  };
}
type Anchors = ReturnType<typeof anchors>;
const intersect = (left: Set<string>, right: Set<string>) =>
  new Set([...left].filter((term) => right.has(term)));
function shared(left: Anchors, right: Anchors): Anchors {
  return {
    phrases: intersect(left.phrases, right.phrases),
    english: intersect(left.english, right.english),
    terms: intersect(left.terms, right.terms),
    title: left.title === right.title ? left.title : null,
    language:
      left.language && right.language && left.language !== right.language
        ? ""
        : (left.language ?? right.language),
  };
}
// Each accepted member narrows the intersection. A bridge cannot grow a
// candidate using a different keyword than the rest of the batch.
function named(common: Anchors) {
  const title = common.title;
  if (
    !title ||
    commonWords.has(title) ||
    /^(?:通知|日常|其他|测试|项目|会议|进展|周报|工作|讨论|更新|消息|公告|群聊|私聊|日记|钉钉|claude|qoder|cursor|antigravity)$/iu.test(
      title,
    )
  )
    return false;
  return (
    common.terms.size > 0 ||
    (title.length >= 4 &&
      !/(?:项目|计划|会议|工作|通知|进展|周报|讨论|更新|需求|问题|公告|日常|同步)$/u.test(title))
  );
}
function strength(common: Anchors) {
  if (common.language === "") return 0;
  return (
    (common.terms.size >= 3 ? 3 : 0) +
    common.phrases.size * 10 +
    (common.english.size >= 2 ? common.english.size * 5 : 0) +
    (named(common) ? 5 : 0)
  );
}
function subjectOf(item: Input) {
  const result = anchors(item.event?.title ?? item.text);
  if (item.event) {
    for (const name of item.event.names) result.phrases.add(name);
  } else {
    for (const term of item.text.match(/[a-zA-Z]{5,}/gu) ?? [])
      if (/[a-z][A-Z]/u.test(term) && result.english.has(term.toLowerCase()))
        result.phrases.add(term.toLowerCase());
  }
  return result;
}
export function groupBasis(inputs: Input[]) {
  if (inputs.some((item) => item.event)) return "incident";
  if (inputs.length < 2) return "isolated";
  const common = inputs.map(subjectOf).reduce(shared);
  if (!strength(common)) return "unknown";
  if (named(common)) return "shared_title";
  if (common.phrases.size) return "shared_phrase";
  return common.english.size >= 2 ? "shared_keywords" : "shared_terms";
}
export function sharedTopic(inputs: Input[]) {
  if (inputs.length < 2) return;
  const common = inputs.map(subjectOf).reduce(shared);
  if (!strength(common)) return;
  if (named(common)) return common.title!;
  if (common.phrases.size) return [...common.phrases].sort()[0];
  if (common.english.size >= 2) return [...common.english].sort().slice(0, 2).join(" ");
  return [...common.terms].sort().slice(0, 3).join(" ");
}
export function originalFact(text: string) {
  return fact(text.replace(topicPrefix, "").trim()).replace(/\s+/gu, " ");
}
export function independent(inputs: Input[]) {
  const originals = inputs.filter(
    (item) => !item.event && !["relay", "receipt"].includes(role(item.text)),
  );
  const resolved = originals.every((item) => item.root) ? originals : lineage(originals);
  return (
    new Set(resolved.map((item) => item.root)).size >= 2 &&
    new Set(inputs.map((item) => item.note.evidence ?? item.note.segment)).size === inputs.length &&
    new Set(inputs.map((item) => originalFact(item.text))).size === inputs.length
  );
}
export function groupTopics(
  inputs: Input[],
  duplicates: Note[] = [],
  reserved = new Set<string>(),
  canJoin?: (note: Note) => boolean,
) {
  const groups: { grant: string; members: Input[]; common: Anchors; bodies: Set<string> }[] = [];
  const seen = new Set(reserved);
  for (const input of events(inputs.filter((item) => !canJoin || canJoin(item.note)))) {
    const fingerprint = evidenceKey(input);
    if (seen.has(fingerprint)) {
      duplicates.push(input.note);
      continue;
    }
    seen.add(fingerprint);
    const subject = subjectOf(input);
    let best: (typeof groups)[number] | undefined;
    let score = 0;
    for (const group of groups) {
      if (group.grant !== input.note.grant) continue;
      if (
        input.event &&
        group.members.some((member) => member.event && member.event.id !== input.event?.id)
      )
        continue;
      const common = shared(group.common, subject);
      const weight =
        (input.episodeKey &&
          group.members.some((member) => member.episodeKey === input.episodeKey)) ||
        (input.event && group.members.some((member) => member.event?.id === input.event?.id))
          ? Infinity
          : strength(common);
      if (weight > score) {
        best = group;
        score = weight;
      }
    }
    const body = originalFact(input.text);
    if (!best)
      groups.push({
        grant: input.note.grant,
        members: [input],
        common: subject,
        bodies: new Set([body]),
      });
    else {
      if (best.bodies.has(body)) {
        duplicates.push(input.note);
        continue;
      }
      best.bodies.add(body);
      best.members.push(input);
      best.common = shared(best.common, subject);
    }
  }
  return groups.map((group) => lineage(group.members));
}
export function recordNote(store: Catalog, note: Note, body?: string) {
  return store.atomic(() => {
    if (store.get("dreamNote", note.key)) return;
    const sequence = (store.get<number>("cursor", "dreamDiscovery") ?? 0) + 1;
    if (body !== undefined) store.put("dreamBody", note.key, { source: note.evidence, body });
    store.put("dreamNote", note.key, { ...note, sequence });
    store.put("cursor", "dreamDiscovery", sequence);
  });
}

// Reconsider only surviving siblings of a delivery that lost support. Never
// reschedule the missing source or create a new authorization from an old job.
export function reconsiderSupport(notes: Note[], status: (note: Note) => boolean | undefined) {
  const affected = new Set<string>();
  const live = new Set<string>();
  for (const note of notes) {
    if (
      !note.job ||
      !note.evidence ||
      note.mode !== "active" ||
      !["submitted", "linked"].includes(note.state)
    )
      continue;
    const usable = status(note);
    if (usable === false) affected.add(note.job);
    if (usable === true) live.add(note.key);
  }
  return notes.map((note) =>
    note.job && affected.has(note.job) && live.has(note.key)
      ? { ...note, job: undefined, state: "waiting" as const, reason: "support_changed" }
      : note,
  );
}
export function beginRun(store: Catalog, target: string, epoch: number, window?: string) {
  return store.atomic(() => {
    const at = store.now();
    const lock = store.get<Lock>("dreamLock", target);
    if (lock && lock.until > at) return;
    if (window && store.get("dreamWindow", keyOf(target, window))) return;
    if (lock) {
      const abandoned = store.get<Run>("dreamRun", lock.owner);
      if (abandoned)
        store.put("dreamRun", lock.owner, { ...abandoned, ended: at, state: "interrupted" });
      for (const note of store.all<Note>("dreamNote"))
        if (note.run === lock.owner && note.state === "processing") {
          store.put("dreamNote", note.key, { ...note, state: "review", reason: "interrupted" });
        }
    }
    const run: Run = {
      id: id(),
      scope: store.scope,
      target,
      epoch,
      at,
      window,
      state: "running",
      steps: [],
      sources: {},
      eligibleBySource: {},
      sentBySource: {},
      waitingBySource: {},
      reasons: {},
      jobs: [],
      counts: {
        discovered: 0,
        eligible: 0,
        topics: 0,
        jointCandidates: 0,
        jointRequests: 0,
        jointClaims: 0,
        references: 0,
        linked: 0,
        model: 0,
        review: 0,
      },
    };
    store.put("dreamLock", target, { owner: run.id, until: at + 300000 });
    return store.put("dreamRun", run.id, run);
  });
}
export function owned(store: Catalog, run: Run) {
  const lock = store.get<Lock>("dreamLock", run.target);
  return lock?.owner === run.id && lock.until > store.now();
}
export function endRun(store: Catalog, run: Run) {
  store.atomic(() => {
    if (!owned(store, run)) return;
    store.put("dreamRun", run.id, { ...run, ended: store.now() });
    const detailed = store
      .all<Run>("dreamRun")
      .filter((row) => row.steps && row.ended)
      .sort((left, right) => right.at - left.at);
    for (const row of detailed.slice(50)) {
      delete row.steps;
      delete row.omitted;
      store.put("dreamRun", row.id, row);
    }
    if (run.window && run.state !== "failed")
      store.put("dreamWindow", keyOf(run.target, run.window), run.id);
    store.drop("dreamLock", run.target);
    const gaps = store
      .all<Note>("dreamNote")
      .filter(
        (note) =>
          note.sequence &&
          note.mode !== "reference" &&
          (["waiting", "delay", "processing", "review", "paused"].includes(note.state) ||
            (note.state === "submitted" &&
              (!note.job || store.get<Job>("job", note.job)?.state !== "done"))),
      );
    store.put(
      "cursor",
      "dreamCompleted",
      gaps.length
        ? Math.min(...gaps.map((note) => note.sequence!)) - 1
        : (store.get<number>("cursor", "dreamDiscovery") ?? 0),
    );
  });
}
// Only the accepted receipt of this lease can settle a submission. Earlier polls
// remain in the audit ledger, including pending replies for the same ticket.
export function deliveryView(registry: Registry, key: string, target: string) {
  const store = registry.store;
  const unknown = { state: "unknown", receiptState: "unknown" };
  try {
    const job = store.require<Job & { receipt?: Receipt }>("job", key);
    const output = store.require<{ evidence: string }>("dreamOutput", key);
    const approval = store.require<Job>("approval", key);
    if (
      job.key !== key ||
      job.target !== target ||
      approval.epoch !== job.epoch ||
      job.action !== "knowledge" ||
      job.operationId !== approval.operationId ||
      job.evidence.length !== 1 ||
      job.evidence[0] !== output.evidence ||
      store.get("hiddenTrace", job.traceId) ||
      store.get("dreamSuperseded", key)
    )
      return unknown;
    const revision = registry.verify(store.require("evidence", output.evidence));
    if (
      revision.source !== job.source ||
      revision.version !== job.version ||
      revision.target !== target
    )
      return unknown;
    const { receipt, attempts, action } = job;
    const state = job.state;
    const detail = { attempts, action, jobState: state, receiptState: receipt?.state ?? "unknown" };
    if (state === "done" && receipt?.state !== "done") return { ...detail, state: "unknown" };
    if (state !== "done")
      return { ...detail, state: receipt?.state === "done" ? "unknown" : state };
    const attempt = keyOf(key, job.lease);
    const sent = store.require<{ key: string; attempt: number }>("attempt", attempt);
    const audit = store.require<{ key: string; attempt: string; source: string; receipt: Receipt }>(
      "receipt",
      keyOf(attempt, receipt),
    );
    const ref = store.require<import("./gateway.ts").Reference>("ref", keyOf(key, receipt?.file));
    const valid =
      receipt?.state === "done" &&
      receipt.file &&
      receipt.ids.length === 1 &&
      receipt.ids[0] &&
      sent.key === key &&
      sent.attempt === attempts &&
      attempts > 0 &&
      audit.key === key &&
      audit.attempt === attempt &&
      audit.source === job.source &&
      keyOf(audit.receipt) === keyOf(receipt) &&
      ref.key === key &&
      ref.remote === receipt.file &&
      ref.kind === "knowledge" &&
      ref.target === target &&
      ref.source === job.source &&
      ref.epoch === job.epoch &&
      ref.version === job.version &&
      keyOf(ref.evidence) === keyOf(job.evidence) &&
      registry.check(job.source, ["read", "search"], job.epoch).active === job.version;
    return { ...detail, state: valid ? "done" : "unknown" };
  } catch {
    return unknown;
  }
}

export function history(
  registry: Registry,
  target: string,
  epoch: number,
  grant: string,
  latest = false,
) {
  const store = registry.store;
  const notes = store.all<Note>("dreamNote").filter((note) => note.grant === grant);
  const bySource: Record<string, Record<string, number>> = {};
  const submitted = new Map(
    notes
      .filter((note) => note.job && note.run && note.state === "submitted")
      .map((note) => [note.job, note.run]),
  );
  const views = new Map<string, ReturnType<typeof deliveryView>>();
  function view(key: string) {
    if (!views.has(key)) views.set(key, deliveryView(registry, key, target));
    return views.get(key)!;
  }
  for (const note of notes) {
    const totals = (bySource[note.sourceName ?? "daily"] ??= {});
    const state =
      note.mode === "reference"
        ? "reference"
        : note.state === "submitted" && note.job
          ? view(note.job).state
          : (note.state === "excluded" || note.state === "waiting") && note.reason
            ? note.reason
            : note.state;
    totals[state] = (totals[state] ?? 0) + 1;
  }
  const gaps = notes.filter(
    (note) =>
      note.sequence &&
      note.mode !== "reference" &&
      (["waiting", "delay", "processing", "review", "paused"].includes(note.state) ||
        (note.state === "submitted" && (!note.job || view(note.job).state !== "done"))),
  );
  const runs = store
    .all<Run>("dreamRun")
    .filter(
      (row) =>
        row.scope === store.scope &&
        row.target === target &&
        row.epoch === epoch &&
        (!row.grant || row.grant === grant),
    )
    .sort((left, right) => right.at - left.at);
  const items = runs
    .slice(0, latest ? 1 : 50)
    .map(
      ({
        id,
        at,
        ended,
        epoch,
        state: originalState,
        window,
        counts,
        reasons,
        sources,
        eligibleBySource,
        duplicateBySource,
        coveredBySource,
        legacyBySource,
        sentBySource,
        waitingBySource,
        jobs,
        diagnostics,
        validation,
        steps,
        omitted,
      }) => {
        const deliveries = jobs.map((key) =>
          submitted.get(key) === id ? view(key) : { state: "unknown", receiptState: "unknown" },
        );
        let state = originalState;
        if (originalState === "done" && (!ended || !jobs.length)) state = "unknown";
        if (
          ended &&
          jobs.length &&
          ["done", "pending", "sent", "leased", "ready", "partial"].includes(originalState)
        ) {
          const states = new Set(deliveries.map((item) => item.state));
          state =
            counts.review ||
            counts.topics !== jobs.length ||
            states.size > 1 ||
            originalState === "partial"
              ? "partial"
              : new Set(jobs).size !== jobs.length
                ? "unknown"
                : deliveries[0].state;
        }
        return {
          originalState,
          steps: steps ?? null,
          omitted,
          diagnostics,
          validation,
          id,
          at,
          ended,
          epoch,
          state,
          window,
          counts,
          reasons,
          sources,
          eligibleBySource,
          duplicateBySource,
          coveredBySource,
          legacyBySource,
          sentBySource,
          waitingBySource,
          jobs: deliveries,
        };
      },
    );
  return {
    items,
    bySource,
    discovered: store.get<number>("cursor", "dreamDiscovery") ?? 0,
    completed: gaps.length
      ? Math.min(...gaps.map((note) => note.sequence!)) - 1
      : (store.get<number>("cursor", "dreamDiscovery") ?? 0),
  };
}
// Older indexes erased signs and decimal points. Their hashes cannot prove
// exact coverage, even when the new input itself contains no punctuation.
const fragmentKey = (text: string) => keyOf("dream-fact-v2", fact(text));
export function referenceIndex(
  store: Catalog,
  job: Job,
  text: string,
  source: SourceName,
  generation: number,
  audience = "default",
  parents?: string[],
  sent?: number,
) {
  if (job.state !== "done" || job.action !== "knowledge") return;
  const fragments = text
    .split(/[\n。]+|(?<=[！？])/u)
    .map((value) => value.trim())
    .filter((value) => value.length >= 4 && value.length <= 320);
  // Persist only hashes. No document body can be recovered via the Dream index.
  const hashes = [...new Set(fragments.map(fragmentKey))];
  const excerpts = fragments.flatMap((fragment) => {
    const label = topic(fragment).explicit;
    return label && fragment.length <= 240
      ? [{ topic: digest(label), hash: digest(fragment) }]
      : [];
  });
  store.put("dreamReference", job.key, {
    job: job.key,
    source,
    generation,
    audience,
    parents,
    sent,
    hashes,
    excerpts,
  });
}
export type Index = {
  parents?: string[];
  sent?: number;
  job: string;
  source: SourceName;
  generation: number;
  audience: string;
  hashes: string[];
  excerpts?: { topic: string; hash: string }[];
};
export function legacyCoverage(text: string, hashes: string[]) {
  const parts = text
    .split(/[\n。！？]+/u)
    .map((value) => value.trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every((value) => hashes.includes(digest(normal(value))));
}
export function covered(text: string, hashes: string[]) {
  const parts = text
    .split(/[\n。]+|(?<=[！？])/u)
    .map((value) => value.trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every((value) => hashes.includes(fragmentKey(value)));
}
