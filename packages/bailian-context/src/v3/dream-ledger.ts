import { type Catalog, keyOf, id, digest } from "./store.ts";
import type { Job, Receipt } from "./jobs.ts";
import type { Registry } from "./registry.ts";
import type { SourceName } from "./source-policy.ts";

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
  host?: string;
  sent?: number;
  sequence?: number;
  mode?: "active" | "reference";
  attempts?: number;
  due?: number;
  reason?: string;
  run?: string;
}
export type Input = { note: Note; text: string };
export type Run = {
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
    jointRequests?: number;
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
    explicit: explicit ? normal(explicit[1] ?? explicit[2] ?? explicit[3]) : undefined,
    terms: words(text),
  };
}
export function related(first: ReturnType<typeof topic>, other: ReturnType<typeof topic>) {
  if (first.explicit && other.explicit) return first.explicit === other.explicit;
  return [...first.terms].some((term) => other.terms.has(term));
}
// Preserve case, separators, signs, decimals and questions in factual evidence.
const fact = (text: string) => text.replace(/。$/u, "");
export function factHashes(text: string) {
  const value = fact(text);
  return [digest(value), digest(value + "。")];
}
export function evidenceKey({ note, text }: Input) {
  return keyOf(
    note.grant,
    note.audience ?? "default",
    note.sourceName ?? "daily",
    note.generation ?? 0,
    note.auth,
    fact(text),
  );
}
// A joint batch must have one shared topic across all members. A chain of
// pairwise matches or proximity in time is not a cross-channel topic.
function jointTopic(items: Input[], cache: Map<Input, Set<string>>) {
  const labels = items.map(({ text }) => {
    const tagged = topicPrefix.exec(text);
    return tagged && (tagged[1] ?? tagged[2] ?? tagged[3]).normalize("NFKC").trim().toLowerCase();
  });
  if (labels.every(Boolean)) return new Set(labels).size === 1;
  if (new Set(labels.filter(Boolean)).size > 1) return false;
  const phrases = items.map((item) => {
    const hit = cache.get(item);
    if (hit) return hit;
    const { text } = item;
    const normalized = text.normalize("NFKC").toLowerCase();
    const terms = words(text);
    const keys = new Set([...terms].filter((term) => /^[a-z][a-z0-9_-]{4,}$/u.test(term)));
    for (const match of normalized.matchAll(/(?=([\p{Script=Han}]{4}))/gu)) {
      const phrase = match[1];
      if ([0, 1, 2].every((i) => terms.has(phrase.slice(i, i + 2)))) keys.add(phrase);
    }
    cache.set(item, keys);
    return keys;
  });
  const common = [...phrases[0]].filter((term) => phrases.every((set) => set.has(term)));
  // One generic English word (e.g. "please") is too weak on its own.
  return common.length >= 2 || common.some((term) => /[\p{Script=Han}0-9]/u.test(term));
}
export function groupTopics(
  inputs: Input[],
  duplicates: Note[] = [],
  reserved = new Set<string>(),
  canJoin?: (note: Note) => boolean,
) {
  const groups: { audience: string; members: Input[]; common: ReturnType<typeof topic> }[] = [];
  const seen = new Set(reserved);
  const time = (input: Input) => input.note.sent ?? input.note.at;
  for (const input of [...inputs].sort((left, right) => time(left) - time(right))) {
    const audience = input.note.audience ?? "default";
    const fingerprint = evidenceKey(input);
    if (seen.has(fingerprint)) {
      duplicates.push(input.note);
      continue;
    }
    seen.add(fingerprint);
    const subject = topic(input.text);
    let group: (typeof groups)[number] | undefined;
    let best = 0;
    for (const item of groups) {
      const last = item.members.at(-1)!;
      if (
        item.audience !== audience ||
        last.note.grant !== input.note.grant ||
        item.members.some((member) => fact(member.text) === fact(input.text)) ||
        !related(item.common, subject)
      )
        continue;
      const exact = item.common.explicit && item.common.explicit === subject.explicit;
      const overlap = [...item.common.terms].filter((term) => subject.terms.has(term));
      const near =
        time(input) - time(last) <= 30 * 60000 &&
        ((last.note.journal === input.note.journal &&
          input.note.journal.startsWith("daily/") &&
          last.note.sourceName === input.note.sourceName) ||
          (input.note.journal === "agent" &&
            !!input.note.parents?.at(-2) &&
            last.note.parents?.at(-2) === input.note.parents.at(-2)) ||
          (input.note.journal === "dws" && last.note.journal === "dws" && !!audience));
      if (!exact && overlap.length < 2 && !overlap.some((term) => term.length >= 5) && !near)
        continue;
      const score = (exact ? 10000 : 0) + overlap.length + Number(near);
      if (score > best) {
        group = item;
        best = score;
      }
    }
    if (!group) groups.push({ audience, members: [input], common: subject });
    else {
      group.members.push(input);
      group.common = {
        explicit: group.common.explicit ?? subject.explicit,
        terms: new Set([...group.common.terms].filter((term) => subject.terms.has(term))),
      };
    }
  }
  if (canJoin) {
    // Keep local groups intact and never bridge two unrelated chats or projects.
    const eligible = new Map<Note, boolean>();
    const cache = new Map<Input, Set<string>>();
    const permitted = ({ note }: Input) => {
      if (!eligible.has(note)) eligible.set(note, canJoin(note));
      return eligible.get(note);
    };
    for (let i = 0; i < groups.length; i++) {
      const a = groups[i];
      if (!a.members.every(permitted)) continue;
      for (let j = i + 1; j < groups.length; j++) {
        const b = groups[j];
        if (
          a.audience === b.audience ||
          a.members[0].note.grant !== b.members[0].note.grant ||
          a.members[0].note.journal === b.members[0].note.journal ||
          a.members.length + b.members.length > 8 ||
          !b.members.every(permitted)
        )
          continue;
        const combined = [...a.members, ...b.members];
        if (
          !jointTopic(combined, cache) ||
          new Set(combined.map(({ text }) => normal(text.replace(topicPrefix, "")))).size !==
            combined.length
        )
          continue;
        a.members = combined.sort((x, y) => time(x) - time(y));
        groups.splice(j, 1);
        break;
      }
    }
  }
  const queues = new Map<string, Input[][]>();
  for (const { members } of groups) {
    const source = members[0].note.sourceName ?? "daily";
    if (!queues.has(source)) queues.set(source, []);
    queues.get(source)!.push(members);
  }
  const ordered: Input[][] = [];
  for (let round = 0; ordered.length < groups.length; round++)
    for (const queue of queues.values()) if (queue[round]) ordered.push(queue[round]);
  return ordered;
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
    .filter((row) => row.scope === store.scope && row.target === target && row.epoch === epoch)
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
