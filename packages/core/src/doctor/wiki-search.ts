/**
 * General knowledge search over the installed docs wiki skill.
 *
 * The wiki is a first-class knowledge source for free-form questions, not
 * just the error-code routing table: the synthesized `wiki/` layer and the
 * structured `models/models.jsonl` catalog are scanned for question tokens
 * and the best-matching sections are returned verbatim as evidence. Purely
 * structural and offline — nothing here interprets or answers the question.
 */
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { getSkillsDir } from "../advisor/engine/skills/loader.ts";
import { WIKI_SKILL_NAME } from "./knowledge.ts";

export interface WikiSearchHit {
  /** Path relative to the skills root, e.g. bailian-docs-llm-wiki/wiki/… */
  relativePath: string;
  /** 1-based line of the section heading (or the JSONL record). */
  line: number;
  title: string;
  /** Verbatim section text, truncated for prompt budget. */
  excerpt: string;
  score: number;
}

export type WikiSearchOutcome =
  | { status: "ok"; hits: WikiSearchHit[] }
  | { status: "missing"; path: string }
  | { status: "outside-root"; path: string };

const MAX_HITS = 6;
/** Catalog slots reserved so model records are never crowded out by sections. */
const MIN_CATALOG_HITS = 2;
const EXCERPT_LIMIT = 1200;
const FILE_SIZE_LIMIT = 512 * 1024;

/** CJK filler words that carry no retrieval signal in a question. */
const CJK_STOP_WORDS = new Set([
  "吗",
  "呢",
  "吧",
  "啊",
  "的",
  "了",
  "是",
  "我",
  "你",
  "他",
  "它",
  "请问",
  "一下",
  "一个",
  "这个",
  "那个",
  "怎么",
  "怎样",
  "如何",
  "什么",
  "为什么",
  "是否",
  "能不能",
  "可以吗",
  "支持吗",
  "有哪些",
  "哪些",
  "多少",
  "帮我",
  "告诉我",
]);

/**
 * Question tokens: ASCII words (model ids like qwen4-max stay intact) plus
 * CJK runs; filler words are dropped so scoring reflects real intent.
 */
export function tokenizeQuery(question: string): string[] {
  const tokens = question.toLowerCase().match(/[a-z0-9][a-z0-9._-]*|[\u4e00-\u9fff]+/g) ?? [];
  const unique: string[] = [];
  for (const rawToken of tokens) {
    // CJK runs keep trailing modal particles attached ("模式吗"); strip them.
    const token = rawToken.replace(/[吗呢吧啊]+$/g, "");
    if (token.length < 2 && !/[\u4e00-\u9fff]/.test(token)) continue;
    if (!token || CJK_STOP_WORDS.has(token)) continue;
    if (!unique.includes(token)) unique.push(token);
  }
  return unique;
}

/**
 * Generic CJK words that appear in nearly every document: matching only
 * these does not make a section relevant to the question.
 */
const WEAK_CJK_TOKENS = new Set([
  "支持",
  "模式",
  "使用",
  "调用",
  "配置",
  "参数",
  "模型",
  "接口",
  "请求",
  "返回",
  "示例",
  "文档",
  "功能",
]);

/** Distinct-token score: heading hits weigh more than body hits. */
function scoreText(tokens: readonly string[], title: string, body: string): number {
  const loweredTitle = title.toLowerCase();
  const loweredBody = body.toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (loweredTitle.includes(token)) score += 3;
    else if (loweredBody.includes(token)) score += 1;
  }
  return score;
}

function truncateExcerpt(text: string): string {
  const trimmed = text.trimEnd();
  return trimmed.length > EXCERPT_LIMIT
    ? `${trimmed.slice(0, EXCERPT_LIMIT)}…[truncated]`
    : trimmed;
}

interface Section {
  title: string;
  line: number;
  text: string;
}

/** Split markdown into `#`/`##`/`###` heading sections (document order). */
function splitSections(markdown: string): Section[] {
  const lines = markdown.split("\n");
  const sections: Section[] = [];
  let current: Section | undefined;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const heading = /^#{1,3} (.+)$/.exec(line);
    if (heading) {
      if (current) sections.push(current);
      current = { title: heading[1]!.trim(), line: index + 1, text: line };
    } else if (current) {
      current.text += `\n${line}`;
    } else if (line.trim()) {
      // Preamble before the first heading still belongs to the document.
      current = { title: "(document start)", line: 1, text: line };
    }
  }
  if (current) sections.push(current);
  return sections;
}

function collectMarkdownFiles(directory: string, files: string[]): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) collectMarkdownFiles(path, files);
    else if (entry.isFile() && entry.name.endsWith(".md")) files.push(path);
  }
}

/** Match structured model records by id/name/family tokens. */
function searchModelCatalog(
  catalogPath: string,
  tokens: readonly string[],
  relativePath: string,
): WikiSearchHit[] {
  const hits: WikiSearchHit[] = [];
  const lines = readFileSync(catalogPath, "utf-8").split("\n");
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    let record: { model?: string; name?: string; family?: string; familyName?: string };
    try {
      record = JSON.parse(line) as typeof record;
    } catch {
      continue;
    }
    const identity = [record.model, record.name, record.family, record.familyName]
      .filter((field): field is string => typeof field === "string")
      .join(" ")
      .toLowerCase();
    const score = tokens.filter((token) => identity.includes(token)).length * 4;
    if (score === 0) continue;
    hits.push({
      relativePath,
      line: index + 1,
      title: record.model ?? record.name ?? `record ${index + 1}`,
      excerpt: truncateExcerpt(line),
      score,
    });
  }
  return hits;
}

/**
 * Search the wiki skill for question tokens. Sandboxed to the skills root:
 * any path resolving outside it is refused, never followed.
 */
export function searchWikiDocs(
  question: string,
  skillsDir: string = getSkillsDir(),
): WikiSearchOutcome {
  const wikiRoot = join(skillsDir, WIKI_SKILL_NAME);
  if (!existsSync(wikiRoot)) return { status: "missing", path: wikiRoot };
  const root = realpathSync(skillsDir);
  const resolvedRoot = realpathSync(wikiRoot);
  if (resolvedRoot !== root && !resolvedRoot.startsWith(root + sep)) {
    return { status: "outside-root", path: wikiRoot };
  }
  const tokens = tokenizeQuery(question);
  if (tokens.length === 0) return { status: "ok", hits: [] };
  // A hit must match at least one distinctive token; generic-word-only
  // matches are noise. Questions made purely of generic words keep them all.
  const strongTokens = tokens.filter((token) => !WEAK_CJK_TOKENS.has(token));
  const anchorTokens = strongTokens.length > 0 ? strongTokens : tokens;

  const hits: WikiSearchHit[] = [];
  const wikiLayer = join(wikiRoot, "wiki");
  if (existsSync(wikiLayer)) {
    const files: string[] = [];
    collectMarkdownFiles(wikiLayer, files);
    for (const path of files.sort()) {
      const resolved = realpathSync(path);
      if (!resolved.startsWith(root + sep)) continue;
      const content = readFileSync(resolved);
      if (content.length > FILE_SIZE_LIMIT) continue;
      const markdown = content.toString("utf-8");
      const relativePath = relative(root, resolved).split(sep).join("/");
      for (const section of splitSections(markdown)) {
        const haystack = `${section.title}\n${section.text}`.toLowerCase();
        if (!anchorTokens.some((token) => haystack.includes(token))) continue;
        const score = scoreText(tokens, section.title, section.text);
        if (score === 0) continue;
        hits.push({
          relativePath,
          line: section.line,
          title: section.title,
          excerpt: truncateExcerpt(section.text),
          score,
        });
      }
    }
  }
  const catalogPath = join(wikiRoot, "models", "models.jsonl");
  const catalogHits: WikiSearchHit[] = [];
  if (existsSync(catalogPath)) {
    const resolved = realpathSync(catalogPath);
    if (resolved.startsWith(root + sep)) {
      catalogHits.push(
        ...searchModelCatalog(
          resolved,
          anchorTokens,
          relative(root, resolved).split(sep).join("/"),
        ),
      );
    }
  }
  hits.sort((first, second) => second.score - first.score);
  catalogHits.sort((first, second) => second.score - first.score);
  // Reserve catalog slots: "is model X in the supported list" questions need
  // the structured records even when wiki sections score higher.
  const reserved = catalogHits.slice(0, MIN_CATALOG_HITS);
  const merged = [...hits.slice(0, MAX_HITS - reserved.length), ...reserved];
  merged.sort((first, second) => second.score - first.score);
  return { status: "ok", hits: merged };
}
