import { digest, keyOf, type Catalog } from "./store.ts";
import type { Evidence } from "./registry.ts";
import type { Item } from "./recall.ts";

export type Layout = { format: "inline-v1"; citations: string[][] } | { format: "footer-v1" };
export type DreamOutput = { evidence: string; layout?: Layout };
export function dreamBody(claims: string[], notes: string[], layout: Layout) {
  if (!claims.length || !notes.length || claims.some((c) => !c.trim() || /[\n\r]/u.test(c)))
    throw Error("invalid_claim");
  const lines = ["# Dream 知识归纳"];
  if (layout.format === "footer-v1") {
    lines.push(
      ...claims.map((c) => "- " + c),
      "依据 " + notes.map((n) => n.slice(0, 12)).join("、"),
    );
  } else if (layout.format === "inline-v1" && layout.citations.length === claims.length) {
    claims.forEach((claim, i) => {
      const ids = layout.citations[i];
      if (
        ids.length < 2 ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => !notes.includes(id))
      )
        throw Error("invalid_citation");
      lines.push("- " + claim + " （依据 " + ids.map((n) => n.slice(0, 12)).join("、") + "）");
    });
  } else throw Error("invalid_layout");
  return lines.join("\n");
}
export function dreamPayload(text: string, e: Evidence) {
  return Buffer.from(text + "\n\npctx-ref-" + e.key.slice(0, 24) + "\n");
}
// Historical automatic writes kept only the claims locally. Read citation IDs
// from the exact cloud file. Only the original two digests can accept this map.
export function recoveredLayout(
  claims: string[],
  notes: string[],
  chunks: string[],
): Layout | undefined {
  const prefixes = new Map(notes.map((n) => [n.slice(0, 12), n]));
  if (prefixes.size !== notes.length) return;
  const citations: string[][] = [];
  for (const claim of claims) {
    const choices = new Set<string>();
    for (const chunk of chunks) {
      const pieces = chunk.split(claim);
      for (const tail of pieces.slice(1)) {
        const ids = tail.match(/^\s*（依据\s*([a-f0-9]{12}(?:、[a-f0-9]{12})+)）/u)?.[1];
        if (ids) choices.add(ids);
      }
    }
    if (choices.size !== 1) return;
    const ids = [...choices][0].split("、").map((i) => prefixes.get(i) ?? "");
    if (ids.includes("")) return;
    citations.push(ids);
  }
  return { format: "inline-v1", citations };
}
export function dreamItem(proof: string, claim: string): Item {
  return {
    ref: "pctx-ref-" + keyOf("dream-v1", proof, digest(claim)),
    text: claim,
    score: 0,
    source: "dream",
  };
}
export function cloudMatches(items: Item[], fragment: string) {
  return items
    .filter((i) => fragment.includes(i.text))
    .map((i) => ({ ...i, source: "knowledge", score: 2 }));
}
export type Exposure = {
  trace: string;
  host: string;
  project: string;
  ref: string;
  at: number;
  channel: "automatic" | "active";
  cloud: boolean;
  returned: boolean;
  written?: boolean;
  receiptGrant?: string;
  until?: number;
  received?: boolean;
  agentCited?: boolean;
  agentUsed?: boolean;
  injected?: boolean;
  cited?: boolean;
  used?: boolean;
};
export function dreamStats(store: Catalog, host?: string) {
  const rows = store.all<Exposure>("dreamExposure").filter((e) => !host || e.host === host);
  return {
    matched: rows.length,
    cloud: rows.filter((e) => e.cloud).length,
    returned: rows.filter((e) => e.returned).length,
    hook: rows.filter((e) => e.returned && e.channel === "automatic").length,
    written: rows.filter((e) => e.written).length,
    received: rows.filter((e) => e.received).length,
    agentCited: rows.filter((e) => e.agentCited).length,
    agentUsed: rows.filter((e) => e.agentUsed).length,
    injected: rows.filter((e) => e.injected || (e.channel === "automatic" && e.received)).length,
    cited: rows.filter((e) => e.cited).length,
    used: rows.filter((e) => e.used).length,
  };
}
