import { isBiTemporalValid, type Scope } from "../shared/index.ts";
import type { TtlLruCache } from "./lru-cache.ts";

export type RetrievalOrigin = "dingtalk" | "local" | "bailian_memory" | "bailian_rag";

export interface RetrievalCandidate {
  id: string;
  origin: RetrievalOrigin;
  kind: "observation" | "skill" | "chunk" | "personal" | "procedure" | "wiki" | "daily";
  scope: Scope;
  title: string;
  summary: string;
  fullContent: string;
  score: number;
  valid_from?: string;
  valid_until?: string | null;
  superseded_by?: string | null;
  source?: string;
  relPath?: string;
  inlinks?: string[];
  outlinks?: string[];
  skillName?: string;
  skillDescription?: string;
  skillTags?: string[];
}

export interface CompactRecallItem {
  recorded?: string;
  fact?: { parts?: { span: [number, number]; state: string; status?: string }[] };
  applicability?: "scope_unverified" | "related_only";
  id: string;
  origin: RetrievalOrigin;
  kind: RetrievalCandidate["kind"];
  scope: Scope;
  title: string;
  score: number;
  expandable: boolean;
  content?: string;
  preview?: string;
  skill?: {
    name: string;
    description: string;
    tags: string[];
  };
  validFrom?: string;
  source?: string;
  relPath?: string;
  inlinks?: string[];
  outlinks?: string[];
  parentRef?: string;
  chunk?: {
    index: number;
    total: number;
    start: number;
    end: number;
  };
}

export interface StashedFullItem {
  id: string;
  origin: RetrievalOrigin;
  kind: RetrievalCandidate["kind"];
  scope: Scope;
  title: string;
  content: string;
  source?: string;
  relPath?: string;
  inlinks?: string[];
  outlinks?: string[];
  parentRef?: string;
  chunk?: {
    index: number;
    total: number;
    start: number;
    end: number;
  };
}

export function rrfFuse(
  rankedLists: readonly (readonly RetrievalCandidate[])[],
  k = 60,
): RetrievalCandidate[] {
  const scores = new Map<string, number>();
  const bestItem = new Map<string, RetrievalCandidate>();

  for (const list of rankedLists) {
    list.forEach((candidate, idx) => {
      const rank = idx + 1;
      const contrib = 1 / (k + rank);
      scores.set(candidate.id, (scores.get(candidate.id) ?? 0) + contrib);
      const existing = bestItem.get(candidate.id);
      if (!existing || candidate.fullContent.length > existing.fullContent.length) {
        bestItem.set(candidate.id, candidate);
      }
    });
  }

  return [...bestItem.entries()]
    .map(([id, item]) => ({
      ...item,
      score: scores.get(id) ?? item.score,
    }))
    .sort((a, b) => b.score - a.score);
}

export function filterBiTemporalCandidates(
  items: readonly RetrievalCandidate[],
  asOf?: string,
): RetrievalCandidate[] {
  return items.filter((item) => isBiTemporalValid(item, asOf));
}

/**
 * BFF progressive disclosure cropping:
 * - Short observations/facts (<= shortContentMaxChars): returned verbatim to avoid wasteful extra round-trips.
 * - Skills: return catalog metadata only; full body stashed in BFF expand cache.
 * - Long notes / RAG chunks: return summary/preview + ID; full body stashed in BFF expand cache.
 */
export function cropCandidatesForLlm(
  candidates: readonly RetrievalCandidate[],
  expandCache: TtlLruCache<string, StashedFullItem>,
  shortContentMaxChars = 240,
): CompactRecallItem[] {
  return candidates.map((item) => {
    const base = {
      id: item.id,
      origin: item.origin,
      kind: item.kind,
      scope: item.scope,
      title: item.title,
      score: Number(item.score.toFixed(4)),
      validFrom: item.valid_from,
      source: item.source,
      relPath: item.relPath,
      inlinks: item.inlinks?.length ? item.inlinks : undefined,
      outlinks: item.outlinks?.length ? item.outlinks : undefined,
    };

    // Never materialize private or derived text in an expansion cache.
    if (item.scope === "private" || (item.origin === "local" && item.id.startsWith("pctx-ref-")))
      return {
        ...base,
        source: undefined,
        relPath: undefined,
        inlinks: undefined,
        outlinks: undefined,
        expandable: false,
        content: item.fullContent.trim(),
      };
    if (item.kind === "skill") {
      expandCache.set(item.id, {
        id: item.id,
        origin: item.origin,
        kind: item.kind,
        scope: item.scope,
        title: item.title,
        content: item.fullContent,
        source: item.source,
        relPath: item.relPath,
        inlinks: item.inlinks,
        outlinks: item.outlinks,
      });
      return {
        ...base,
        expandable: true,
        skill: {
          name: item.skillName ?? item.title,
          description: item.skillDescription ?? item.summary,
          tags: item.skillTags ?? [],
        },
      };
    }

    const body = item.fullContent.trim();
    const isShortFact = item.kind !== "chunk" && body.length <= shortContentMaxChars;
    if (isShortFact) {
      return {
        ...base,
        expandable: false,
        content: body,
      };
    }

    expandCache.set(item.id, {
      id: item.id,
      origin: item.origin,
      kind: item.kind,
      scope: item.scope,
      title: item.title,
      content: body,
      source: item.source,
      relPath: item.relPath,
      inlinks: item.inlinks,
      outlinks: item.outlinks,
    });

    const preview = item.summary?.trim() || (body.length > 120 ? `${body.slice(0, 120)}...` : body);
    return {
      ...base,
      expandable: true,
      preview,
    };
  });
}
