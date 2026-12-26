import {
  isBiTemporalValid,
  isScopeAllowed,
  normalizeWikilink,
  type Scope,
} from "../shared/index.ts";
import type { LocalMemoryDocument } from "./markdown-store.ts";

const CJK_REGEX = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/**
 * Bilingual CJK + code-aware tokenizer:
 * - Splits English words & snake_case / kebab-case / camelCase identifiers
 * - Emits both unigrams and bigrams for CJK sequences so Chinese phrase queries rank accurately
 */
export function tokenizeText(text: string): string[] {
  if (!text) return [];
  const tokens: string[] = [];
  // Split camelCase boundaries before lowercasing
  const expanded = text.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();

  let cjkBuf = "";
  let asciiBuf = "";

  const flushAscii = () => {
    if (asciiBuf.length > 0) {
      tokens.push(asciiBuf);
      asciiBuf = "";
    }
  };

  const flushCjk = () => {
    if (cjkBuf.length === 0) return;
    const chars = Array.from(cjkBuf);
    for (const ch of chars) {
      tokens.push(ch);
    }
    for (let i = 0; i < chars.length - 1; i += 1) {
      tokens.push(`${chars[i]}${chars[i + 1]}`);
    }
    cjkBuf = "";
  };

  for (const ch of expanded) {
    if (CJK_REGEX.test(ch)) {
      flushAscii();
      cjkBuf += ch;
    } else if (/[a-z0-9]/.test(ch)) {
      flushCjk();
      asciiBuf += ch;
    } else {
      flushAscii();
      flushCjk();
    }
  }
  flushAscii();
  flushCjk();

  return tokens;
}

interface IndexedDoc {
  doc: LocalMemoryDocument;
  key: string;
  termFreqs: Map<string, number>;
  length: number;
}

export interface LocalSearchHit {
  doc: LocalMemoryDocument;
  score: number;
  inlinks: string[];
  outlinks: string[];
}

export interface TraverseNode {
  key: string;
  id: string;
  title: string;
  summary: string;
  scope: Scope;
  inlinks: string[];
  outlinks: string[];
}

export class LocalMemoryIndex {
  private docsByKey = new Map<string, IndexedDoc>();
  private docsById = new Map<string, IndexedDoc>();
  private docFreq = new Map<string, number>();
  private outlinks = new Map<string, Set<string>>();
  private inlinks = new Map<string, Set<string>>();
  private avgDocLength = 1;
  private _version = 0;

  get version(): number {
    return this._version;
  }

  get size(): number {
    return this.docsByKey.size;
  }

  rebuild(docs: LocalMemoryDocument[]): void {
    this.docsByKey.clear();
    this.docsById.clear();
    this.docFreq.clear();
    this.outlinks.clear();
    this.inlinks.clear();

    let totalLen = 0;

    for (const doc of docs) {
      const key = normalizeWikilink(doc.relPath);
      const tf = new Map<string, number>();

      const addWeighted = (text: string, weight: number) => {
        for (const tok of tokenizeText(text)) {
          tf.set(tok, (tf.get(tok) ?? 0) + weight);
        }
      };

      addWeighted(doc.title, 3);
      if (doc.frontmatter.skill_name) addWeighted(doc.frontmatter.skill_name, 3);
      addWeighted(doc.summary, 2);
      if (doc.frontmatter.tags.length) addWeighted(doc.frontmatter.tags.join(" "), 2);
      if (doc.frontmatter.skill_tags?.length) {
        addWeighted(doc.frontmatter.skill_tags.join(" "), 2);
      }
      addWeighted(doc.body, 1);

      let docLen = 0;
      for (const [term, freq] of tf) {
        docLen += freq;
        this.docFreq.set(term, (this.docFreq.get(term) ?? 0) + 1);
      }

      const indexed: IndexedDoc = { doc, key, termFreqs: tf, length: Math.max(1, docLen) };
      this.docsByKey.set(key, indexed);
      this.docsById.set(doc.id, indexed);
      totalLen += indexed.length;

      const outs = new Set<string>(doc.wikilinks.map(normalizeWikilink));
      this.outlinks.set(key, outs);
      for (const target of outs) {
        let ins = this.inlinks.get(target);
        if (!ins) {
          ins = new Set<string>();
          this.inlinks.set(target, ins);
        }
        ins.add(key);
      }
    }

    this.avgDocLength = docs.length > 0 ? totalLen / docs.length : 1;
    this._version += 1;
  }

  getById(idOrKey: string): LocalMemoryDocument | undefined {
    const byId = this.docsById.get(idOrKey);
    if (byId) return byId.doc;
    const byKey = this.docsByKey.get(normalizeWikilink(idOrKey));
    return byKey?.doc;
  }

  listAll(): LocalMemoryDocument[] {
    return [...this.docsByKey.values()].map((item) => item.doc);
  }

  getLinks(keyOrPath: string): { inlinks: string[]; outlinks: string[] } {
    const key = normalizeWikilink(keyOrPath);
    return {
      inlinks: [...(this.inlinks.get(key) ?? [])],
      outlinks: [...(this.outlinks.get(key) ?? [])],
    };
  }

  search(
    query: string,
    options: {
      allowedScopes: readonly Scope[];
      topK?: number;
      asOf?: string;
      kinds?: readonly string[];
      onMatches?: (count: number) => void;
    },
  ): LocalSearchHit[] {
    const qTokens = tokenizeText(query);
    if (qTokens.length === 0 || this.docsByKey.size === 0) {
      options.onMatches?.(0);
      return [];
    }

    const uniqueQueryTerms = [...new Set(qTokens)];
    const N = this.docsByKey.size;
    const k1 = 1.5;
    const b = 0.75;
    const hits: LocalSearchHit[] = [];

    for (const item of this.docsByKey.values()) {
      const { doc } = item;
      if (!isScopeAllowed(options.allowedScopes, doc.scope)) continue;
      if (options.kinds && !options.kinds.includes(doc.kind)) continue;
      if (!isBiTemporalValid(doc.frontmatter, options.asOf)) continue;

      let score = 0;
      for (const term of uniqueQueryTerms) {
        const tf = item.termFreqs.get(term);
        if (!tf) continue;
        const df = this.docFreq.get(term) ?? 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        const denom = tf + k1 * (1 - b + (b * item.length) / this.avgDocLength);
        score += idf * ((tf * (k1 + 1)) / denom);
      }

      if (score > 0) {
        const links = this.getLinks(item.key);
        hits.push({
          doc,
          score,
          inlinks: links.inlinks.slice(0, 6),
          outlinks: links.outlinks.slice(0, 6),
        });
      }
    }

    hits.sort((a, bHit) => bHit.score - a.score);
    options.onMatches?.(hits.length);
    return hits.slice(0, options.topK ?? 10);
  }

  traverse(
    startKeyOrId: string,
    allowedScopes: readonly Scope[],
    depth = 1,
  ): { root?: TraverseNode; neighbors: TraverseNode[] } {
    const rootDoc = this.getById(startKeyOrId);
    if (!rootDoc || !isScopeAllowed(allowedScopes, rootDoc.scope)) {
      return { neighbors: [] };
    }

    const rootKey = normalizeWikilink(rootDoc.relPath);
    const toNode = (doc: LocalMemoryDocument): TraverseNode => {
      const key = normalizeWikilink(doc.relPath);
      const links = this.getLinks(key);
      return {
        key,
        id: doc.id,
        title: doc.title,
        summary: doc.summary,
        scope: doc.scope,
        inlinks: links.inlinks,
        outlinks: links.outlinks,
      };
    };

    const visited = new Set<string>([rootKey]);
    let frontier = [rootKey];
    const neighbors: TraverseNode[] = [];

    for (let step = 0; step < Math.max(1, Math.min(depth, 3)); step += 1) {
      const nextFrontier: string[] = [];
      for (const cur of frontier) {
        const links = this.getLinks(cur);
        for (const adj of [...links.outlinks, ...links.inlinks]) {
          if (visited.has(adj)) continue;
          visited.add(adj);
          const adjDoc = this.docsByKey.get(adj)?.doc;
          if (!adjDoc || !isScopeAllowed(allowedScopes, adjDoc.scope)) continue;
          neighbors.push(toNode(adjDoc));
          nextFrontier.push(adj);
        }
      }
      frontier = nextFrontier;
    }

    return { root: toNode(rootDoc), neighbors };
  }
}
