import { z } from "zod";
import { isCandidateText } from "./recall-preprocess.ts";
import type { Evidence, Registry } from "./registry.ts";
import { keyOf, digest } from "./store.ts";

export const fragment = z
  .object({
    quote: z.string().min(1),
    kind: z.enum([
      "fact",
      "decision",
      "constraint",
      "preference",
      "revision",
      "proposal",
      "exception",
      "history",
      "result",
      "unknown",
    ]),
    actor: z.string().default(""),
    scope: z.string().default(""),
    object: z.string().default(""),
    event: z.string().default(""),
    reason: z.string().default(""),
    effective: z.string().default(""),
    previous: z.string().default(""),
    value: z.string().default(""),
  })
  .strict();
export type Fragment = z.output<typeof fragment>;
type Position = [number, number];
interface Entry {
  original?: string;
  source: string;
  evidence: string;
  parent: string;
  group?: string;
  event?: string;
  kind: Fragment["kind"];
  fields: Record<string, Position>;
  at: number;
  state: "active" | "history" | "pending" | "conflict" | "replaced";
  replaces?: string;
  replacedBy?: string;
  localOnly?: boolean;
}
export function supported(registry: Registry, row: Entry) {
  try {
    for (const ref of new Set([row.parent, row.evidence, ...(row.original ? [row.original] : [])]))
      registry.verify(registry.store.require<Evidence>("evidence", ref), ["read", "retain"]);
    return true;
  } catch {
    return false;
  }
}
// Store offsets and opaque keys only. Text is resolved inside an already authorized read.
export function recordFragment(
  registry: Registry,
  parent: Evidence,
  item: Evidence,
  data: Fragment,
  accepted: boolean,
) {
  const { store } = registry;
  return store.atomic(() => {
    registry.verify(item, ["read", "retain"]);
    const prior = store.get<Entry>("knowledge", item.key);
    if (prior) return prior;
    const fields: Record<string, Position> = {};
    for (const [name, value] of Object.entries(data)) {
      if (!value || name === "kind" || name === "quote") continue;
      const start = data.quote.indexOf(value);
      if (start < 0) throw Error("unverified_span");
      fields[name] = [start, start + value.length];
    }
    const { actor, scope, object, event, kind } = data;
    const original =
      store.get<{ evidence?: string }>("hostOrigin", item.source)?.evidence ??
      store.get<{ original: string }>("dwsLink", item.source)?.original;
    const origin = original ? store.get<Evidence>("evidence", original) : undefined;
    const hostObject = origin
      ? store.get<{ object?: string }>("hostOrigin", item.source)?.object
      : undefined;
    const message =
      origin && hostObject
        ? store.get<{ parents: string[]; at?: number; project?: string }>("hostMessage", hostObject)
        : undefined;
    const domain = message?.project ?? message?.parents?.[0];
    const group =
      actor && scope && object && data.value
        ? keyOf(
            actor,
            scope,
            object,
            item.subject ?? item.speaker,
            domain,
            store.require<{ target: string }>("source", item.source).target,
          )
        : undefined;
    const localOnly = !accepted && !["history", "proposal", "unknown"].includes(kind);
    const row: Entry = {
      localOnly,
      source: item.source,
      parent: parent.key,
      evidence: item.key,
      fields,
      group,
      event: event ? keyOf(event) : undefined,
      kind,
      at: message?.at ?? store.now(),
      state: kind === "proposal" ? "pending" : accepted && !data.effective ? "active" : "history",
    };
    if (origin) {
      row.original = origin.key;
      if (parent.hash === origin.hash) store.put("knowledgeParent", origin.key, parent.key);
    }
    if (group && row.state === "active") {
      const others = store
        .all<Entry>("knowledge")
        .filter(
          (other) =>
            other.group === group &&
            ["active", "conflict"].includes(other.state) &&
            supported(registry, other),
        );
      const value = keyOf(data.value);
      const different = others.filter(
        (other) => store.get("knowledgeValue", other.evidence) !== value,
      );
      if (different.length) {
        const old = different[0];
        if (
          kind === "revision" &&
          different.length === 1 &&
          old.state === "active" &&
          old.at <= row.at &&
          data.previous &&
          store.get("knowledgeValue", old.evidence) === keyOf(data.previous) &&
          !data.effective
        ) {
          row.replaces = old.evidence;
          store.put("knowledge", old.evidence, { ...old, state: "replaced", replacedBy: item.key });
        } else {
          row.state = "conflict";
          for (const other of others)
            store.put("knowledge", other.evidence, { ...other, state: "conflict" });
        }
      }
      store.put("knowledgeValue", item.key, value);
    }
    return store.put("knowledge", item.key, row);
  });
}
type Viewed = Entry & { quote: string; span: Position; review: boolean; incomplete?: boolean };
export function knowledgeView(
  registry: Registry,
  proof: Evidence,
  text: string,
  mode: "archive" | "lookup" = "archive",
): Viewed[] | undefined {
  const { store } = registry;
  if (digest(text) !== proof.hash) return;
  const parent = store.get<string>("knowledgeParent", proof.key) ?? proof.key;
  const decisions = store.get<{ evidence: string; gate: string }[]>(
    "result",
    keyOf(parent, "infer", "v3.1"),
  );
  if (!decisions) {
    const run = store.get<{ state: string; reason?: string }>(
      "run",
      keyOf(parent, "infer", "v3.1"),
    );
    // A split that lost context supplies no facts. Only a direct local read
    // may recover the complete original under both live grants.
    if (mode === "lookup" && run?.state === "failed" && run.reason === "lost_context") {
      const original = store.get<Evidence>("evidence", parent);
      if (!original || original.hash !== proof.hash) return [];
      const row: Viewed = {
        source: proof.source,
        evidence: proof.key,
        parent,
        fields: {},
        kind: "history",
        state: "history",
        at: 0,
        quote: text,
        span: proof.span,
        review: false,
        localOnly: true,
      };
      return supported(registry, row) ? [row] : [];
    }
    // A legacy record has no run. A failed or unfinished extraction must
    // never silently become an ordinary unstructured automatic candidate.
    if (knowledgeSupport(registry, proof.key) === false) return [];
    return;
  }
  const rows = decisions.map(({ evidence }) => store.get<Entry>("knowledge", evidence));
  if (!rows.some(Boolean)) return;
  const visible = rows.flatMap<Viewed>((row, position) => {
    if (
      !row ||
      row.parent !== parent ||
      (parent !== proof.key && row.original !== proof.key) ||
      !supported(registry, row)
    )
      return [];
    const item = store.require<Evidence>("evidence", row.evidence);
    const quote = Array.from(text)
      .slice(...item.span)
      .join("");
    const decision = decisions[position];
    return digest(quote) === item.hash
      ? [
          {
            ...row,
            state:
              row.fields.effective && row.state === "active" ? ("history" as const) : row.state,
            quote,
            span: item.span,
            review: decision?.gate === "review",
          },
        ]
      : [];
  });
  if (visible.length !== rows.length) for (const member of visible) member.incomplete = true;
  return visible;
}

// Keep the original qualifiers next to their decision. Rank each focus separately.
export function recallPassages(
  facts: NonNullable<ReturnType<typeof knowledgeView>>,
  mode: "lookup" | "automatic" | "archive" = "archive",
) {
  const passages: { text: string; members: typeof facts; decision: boolean; focus?: Viewed }[] = [];
  if (mode !== "archive") {
    if (
      mode === "automatic" &&
      facts.every((fact) => fact.kind === "history" || fact.kind === "unknown") &&
      !isCandidateText(facts.map((fact) => fact.quote).join(""))
    )
      return passages;
    for (const [index, focus] of facts.entries()) {
      if (focus.review || focus.state === "conflict") continue;
      if (
        mode === "automatic" &&
        (focus.incomplete ||
          focus.fields.effective ||
          (focus.state !== "active" &&
            !(
              focus.state === "history" &&
              (focus.kind === "history"
                ? !focus.localOnly
                : focus.localOnly || focus.kind === "unknown")
            )))
      )
        continue;
      const members = [focus];
      // Rank each assertion on its own words. Attach contiguous qualifiers
      // only at display time and never cross a withdrawn or disputed span.
      for (const direction of [-1, 1]) {
        for (let cursor = index + direction; facts[cursor]; cursor += direction) {
          const neighbour = facts[cursor];
          const edge = direction < 0 ? members[0] : members[members.length - 1];
          if (
            neighbour.review ||
            neighbour.state === "conflict" ||
            neighbour.state === "replaced" ||
            neighbour.fields.effective ||
            focus.state === "replaced" ||
            focus.fields.effective ||
            (direction < 0
              ? neighbour.span[1] !== edge.span[0]
              : edge.span[1] !== neighbour.span[0]) ||
            (neighbour.event &&
              members.some((member) => member.event && member.event !== neighbour.event)) ||
            (neighbour.state === "pending" && mode === "automatic") ||
            (neighbour.kind === "decision" &&
              neighbour.state === "active" &&
              members.some((member) => member.kind === "decision" && member.state === "active")) ||
            members.reduce((length, member) => length + member.quote.length, 0) +
              neighbour.quote.length >
              800
          )
            break;
          if (direction < 0) members.unshift(neighbour);
          else members.push(neighbour);
        }
      }
      passages.push({
        focus,
        members,
        text: members.map((member) => member.quote).join(""),
        decision: focus.state === "active" && !focus.fields.effective,
      });
    }
    return passages;
  }
  let previousEnd = -1;
  for (const fact of facts) {
    if (fact.review || fact.state === "conflict" || fact.state === "replaced") continue;
    let passage = passages.at(-1);
    if (!passage || previousEnd !== fact.span[0] || passage.text.length + fact.quote.length > 800) {
      passage = { text: "", members: [], decision: false };
      passages.push(passage);
    }
    passage.members.push(fact);
    passage.text += fact.quote;
    passage.decision ||=
      fact.state === "active" &&
      !fact.fields.effective &&
      ["decision", "revision", "constraint", "exception", "preference"].includes(fact.kind);
    previousEnd = fact.span[1];
  }
  return passages;
}

export function knowledgeSupport(registry: Registry, key: string) {
  const { store } = registry;
  const parent = store.get<string>("knowledgeParent", key) ?? key;
  const run = keyOf(parent, "infer", "v3.1");
  const decisions = store.get<{ evidence: string; gate: string }[]>("result", run);
  if (!decisions) {
    if (
      store.get("run", run) ||
      store.get<{ gate: string }>("decision", keyOf(run, parent))?.gate === "review"
    )
      return false;
    return;
  }
  if (decisions.some((decision) => decision.gate === "review")) return false;
  const facts = decisions?.flatMap(({ evidence }) => store.get<Entry>("knowledge", evidence) ?? []);
  if (!facts?.length) return;
  return (
    facts.every(
      (fact) =>
        supported(registry, fact) &&
        !fact.localOnly &&
        !fact.fields.effective &&
        !["replaced", "conflict"].includes(fact.state),
    ) && facts.some((fact) => fact.state === "active")
  );
}

// A topic is not an event. Only explicit event handles or original lineage join records.
export function episode(registry: Registry, proof: Evidence, text: string) {
  const facts = knowledgeView(registry, proof, text);
  if (!facts) return;
  const handles = new Set(facts.flatMap((row) => (row.event ? [row.event] : [])));
  const sections = {
    background: [] as string[],
    process: [] as string[],
    decisions: [] as string[],
    results: [] as string[],
    unknown: [] as string[],
  };
  for (const row of facts) {
    if (
      row.review ||
      row.state === "replaced" ||
      row.state === "conflict" ||
      row.kind === "history"
    )
      continue;
    const section =
      row.state !== "active"
        ? "unknown"
        : row.kind === "result"
          ? "results"
          : row.kind === "fact"
            ? "background"
            : row.kind === "revision"
              ? "process"
              : "decisions";
    sections[section].push(row.quote);
  }
  return {
    handle: handles.size === 1 ? [...handles][0] : undefined,
    sections,
    trace: facts.map(({ evidence, state, kind, quote, at, event }) => ({
      evidence,
      state,
      kind,
      quote,
      at,
      event,
    })),
  };
}
