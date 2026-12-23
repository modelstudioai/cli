/**
 * LLM-driven documentation retrieval over the installed docs wiki skill.
 *
 * The wiki SKILL.md is injected as context and the LLM drives a bounded
 * search_files / read_file loop over the sandboxed skill directory, reading
 * only the sections it needs on demand. Each retrieved section becomes
 * verbatim evidence plus a line-anchored citation; answering the question is
 * the synthesizer's job, not this loop's. There is no deterministic lexical
 * matcher and no offline fallback — without an LLM the caller degrades honestly.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  Degradation,
  LLMClient,
  Message,
  ToolCall,
  ToolDef,
} from "../advisor/engine/types.ts";
import { sandboxedReadFile, sandboxedSearch } from "../advisor/engine/skills/fs.ts";
import { getSkillsDir } from "../advisor/engine/skills/loader.ts";
import { evidenceQuery, type EvidenceStore } from "./evidence.ts";
import { readWikiAnchor, WIKI_SKILL_NAME } from "./knowledge.ts";
import type { Citation, Evidence } from "./types.ts";

export interface DocsRetrievalResult {
  evidence: Evidence;
  citations: Citation[];
  hits: number;
  degradations: Degradation[];
}

/** Bounded loop: turns and total read/search calls are capped independently. */
const MAX_TURNS = 8;
const MAX_READ_CALLS = 16;
const MAX_HITS = 8;
const MAX_CITATIONS = 12;
const EXCERPT_LIMIT = 1200;

const DOCS_TOOLS: ToolDef[] = [
  {
    type: "function",
    function: {
      name: "search_files",
      description:
        "Search a file inside the docs wiki skill for a keyword (case-insensitive substring) and return the matching lines with line numbers. PREFERRED over read_file for large data files like models/models.jsonl — those are truncated when read whole, but search scans the full file. Example: search_files(path='models/models.jsonl', pattern='qwen-image').",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path relative to the skill base directory" },
          pattern: {
            type: "string",
            description: "Keyword to search for (case-insensitive substring)",
          },
        },
        required: ["path", "pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description:
        "Read a file inside the docs wiki skill directory. Use relative paths as instructed by the skill's SKILL.md (e.g. 'wiki/index.md'). By default reads from the file head (first ~64KB). To read a specific section, pass startLine (1-based) — typically the line number search_files reported — and optionally lineCount (default 120, max 400). search_files returns ONLY the lines containing the keyword (often just a heading); the definition you need usually sits in the lines AFTER it, so follow a search hit with read_file(startLine=<hit line>) to capture the full section.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path relative to the skill base directory" },
          startLine: {
            type: "number",
            description: "1-based first line to read; omit to read from the file head",
          },
          lineCount: {
            type: "number",
            description: "Number of lines to read from startLine (default 120, max 400)",
          },
        },
        required: ["path"],
      },
    },
  },
];

interface RetrievedHit {
  relativePath: string;
  line: number;
  title: string;
  excerpt: string;
}

function truncateExcerpt(text: string): string {
  const trimmed = text.trimEnd();
  return trimmed.length > EXCERPT_LIMIT
    ? `${trimmed.slice(0, EXCERPT_LIMIT)}…[truncated]`
    : trimmed;
}

/**
 * Center a search match's excerpt on the keyword. Raw reference docs often pack
 * a whole parameter table into one multi-kilobyte line, so the keyword can sit
 * far past the excerpt cap; head-truncating would drop the definition entirely.
 * Short lines are kept whole; long lines yield a window around the first match.
 */
function centeredMatchExcerpt(match: string, pattern: string): string {
  const separator = match.indexOf(": ");
  const prefix = separator >= 0 ? match.slice(0, separator + 2) : "";
  const body = separator >= 0 ? match.slice(separator + 2) : match;
  if (body.length <= EXCERPT_LIMIT) return match;
  const index = body.toLowerCase().indexOf(pattern.toLowerCase());
  if (index < 0) return `${prefix}${body.slice(0, EXCERPT_LIMIT)}…`;
  const before = Math.min(index, Math.floor(EXCERPT_LIMIT / 4));
  const start = index - before;
  const end = Math.min(start + EXCERPT_LIMIT, body.length);
  return `${prefix}${start > 0 ? "…" : ""}${body.slice(start, end)}${end < body.length ? "…" : ""}`;
}

/** Citation path relative to the skills root, e.g. bailian-docs-llm-wiki/wiki/… */
function relativeDocPath(pathInput: string): string {
  const normalized = pathInput.replace(/\\/g, "/").replace(/^\.\//, "");
  return `${WIKI_SKILL_NAME}/${normalized}`;
}

const SOURCE_URL_RE = /^source_url:\s*(\S+)\s*$/m;
/** A markdown link from a synthesized wiki doc into the raw source layer. */
const RAW_LINK_RE = /\]\((?:\.\.\/)*(raw\/[^)#\s]+\.md)[^)]*\)/;

/**
 * Resolve a cited doc's official help.aliyun.com URL. Raw docs carry it in their
 * `source_url` frontmatter; synthesized wiki docs do not, so follow their first
 * raw/ reference to the source doc and read it there. Index pages (llms.txt,
 * models/index.md) have no source_url and yield undefined. Local reads only.
 */
function resolveOfficialUrl(
  pathInput: string,
  wikiDir: string,
  skillsDir: string,
): string | undefined {
  const head = sandboxedReadFile(pathInput, wikiDir, skillsDir);
  if (!head.ok || !head.content) return undefined;
  const direct = SOURCE_URL_RE.exec(head.content);
  if (direct) return direct[1];
  const link = RAW_LINK_RE.exec(head.content);
  if (!link) return undefined;
  const rawHead = sandboxedReadFile(link[1]!, wikiDir, skillsDir);
  if (!rawHead.ok || !rawHead.content) return undefined;
  return SOURCE_URL_RE.exec(rawHead.content)?.[1];
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Positive integer from a number or numeric string; undefined when absent/invalid. */
function numberValue(value: unknown): number | undefined {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : undefined;
}

function collectSearchHit(
  collected: Map<string, RetrievedHit>,
  pathInput: string,
  pattern: string,
  matches: readonly string[],
): void {
  const relativePath = relativeDocPath(pathInput);
  if (collected.has(relativePath) || collected.size >= MAX_HITS || matches.length === 0) return;
  const firstLine = /^(\d+):/.exec(matches[0]!);
  collected.set(relativePath, {
    relativePath,
    line: firstLine ? Number(firstLine[1]) : 1,
    title: pattern,
    excerpt: truncateExcerpt(
      matches.map((match) => centeredMatchExcerpt(match, pattern)).join("\n"),
    ),
  });
}

function collectReadHit(
  collected: Map<string, RetrievedHit>,
  pathInput: string,
  content: string,
  startLine: number,
): void {
  const relativePath = relativeDocPath(pathInput);
  const existing = collected.get(relativePath);
  if (existing) {
    // A keyword-centered search hit is the most question-relevant evidence for a
    // file; never displace it with a read. Only a line-targeted read may upgrade
    // an earlier head-only read of the same path.
    const existingIsHeadRead = existing.title === existing.relativePath && existing.line === 1;
    if (!existingIsHeadRead || startLine <= 1) return;
  }
  if (!existing && collected.size >= MAX_HITS) return;
  collected.set(relativePath, {
    relativePath,
    line: startLine,
    title: relativePath,
    excerpt: truncateExcerpt(content),
  });
}

function buildSystemPrompt(skillInstructions: string): string {
  return [
    "You retrieve documentation to answer a user's question about the Alibaba Cloud Bailian (DashScope / Model Studio) platform.",
    "The installed docs wiki skill's instructions follow. Use search_files to locate files and matching lines by keyword, and read_file to read a specific file. Read only what you need on demand; prefer search_files for large data files such as models/models.jsonl.",
    "search_files returns ONLY the lines that contain the keyword — usually a heading, not the definition. After a search hit, call read_file with startLine set to the reported line number to read the full section that follows it. Searching the synthesized wiki/ first is fastest; if it lacks the detail, search the raw/ source documents the same way.",
    "All paths are relative to the skill base directory. Report only what the files actually contain — never invent documentation. Keep topic terms in their original language.",
    "When you have gathered enough relevant sections to answer, stop calling tools and reply with a brief note of what you found.",
    "",
    "<skill_instructions>",
    skillInstructions,
    "</skill_instructions>",
  ].join("\n");
}

/**
 * Run the bounded retrieval loop. Never throws: an LLM failure or a missing
 * wiki skill degrades to empty hits with a reason, keeping whatever was
 * already gathered. Sandbox reads are rooted at `skillsDir`.
 */
export async function retrieveDocs(
  question: string,
  llm: LLMClient,
  store: EvidenceStore,
  opts: { skillsDir?: string; signal?: AbortSignal } = {},
): Promise<DocsRetrievalResult> {
  const skillsDir = opts.skillsDir ?? getSkillsDir();
  const wikiDir = join(skillsDir, WIKI_SKILL_NAME);
  const query = evidenceQuery("knowledge wiki-search", { question });
  const degradations: Degradation[] = [];
  const collected = new Map<string, RetrievedHit>();

  const finalize = (missingWhenEmpty: string[]): DocsRetrievalResult => {
    const hits = [...collected.values()].slice(0, MAX_HITS);
    const citations: Citation[] = hits.slice(0, MAX_CITATIONS).map((hit, index) => {
      const pathInput = hit.relativePath.slice(WIKI_SKILL_NAME.length + 1);
      const url = resolveOfficialUrl(pathInput, wikiDir, skillsDir);
      return {
        id: `cite-${index + 1}`,
        sourcePointer: `wiki:${hit.relativePath}#L${hit.line}`,
        kind: "wiki",
        ...(url ? { url } : {}),
      };
    });
    const evidence = store.add(
      {
        tool: "knowledge.wiki-search",
        status: hits.length > 0 ? "ok" : "no_data",
        raw: {
          question,
          hits: hits.map((hit, index) => ({
            ...hit,
            ...(citations[index] ? { citationId: citations[index].id } : {}),
          })),
          anchor: readWikiAnchor(skillsDir),
        },
        query,
      },
      hits.length === 0 ? { missing: missingWhenEmpty } : undefined,
    );
    return { evidence, citations, hits: hits.length, degradations };
  };

  if (!existsSync(wikiDir)) {
    degradations.push({
      stage: "knowledge",
      fallback: "no-docs",
      kind: "wiki_unavailable",
      message: `docs wiki skill missing: ${wikiDir}`,
    });
    return finalize(["wiki-skill"]);
  }
  let skillInstructions: string;
  try {
    skillInstructions = readFileSync(join(wikiDir, "SKILL.md"), "utf-8");
  } catch (error) {
    degradations.push({
      stage: "knowledge",
      fallback: "no-docs",
      kind: "wiki_unavailable",
      message: `docs wiki SKILL.md unreadable: ${(error as Error).message}`,
    });
    return finalize(["wiki-skill"]);
  }

  const messages: Message[] = [
    { role: "system", content: buildSystemPrompt(skillInstructions) },
    { role: "user", content: question },
  ];
  let readCalls = 0;
  try {
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      if (opts.signal?.aborted) break;
      const response = await llm.chatWithTools(messages, DOCS_TOOLS, {
        stage: "doctor-docs-retrieval",
        signal: opts.signal,
        temperature: 0,
      });
      if (response.toolCalls.length === 0) break;
      messages.push({
        role: "assistant",
        content: response.content,
        tool_calls: response.toolCalls,
      });
      for (const call of response.toolCalls) {
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify(dispatchDocsTool(call, wikiDir, skillsDir, collected, readCalls)),
        });
        if (call.function.name === "search_files" || call.function.name === "read_file") {
          readCalls += 1;
        }
      }
    }
  } catch (error) {
    degradations.push({
      stage: "knowledge",
      fallback: "no-docs",
      kind: "llm_unavailable",
      message: `docs retrieval LLM failed: ${(error as Error).message}`,
    });
  }
  return finalize(["data"]);
}

/** Execute one retrieval tool call against the sandbox; returns the LLM payload. */
function dispatchDocsTool(
  call: ToolCall,
  wikiDir: string,
  skillsDir: string,
  collected: Map<string, RetrievedHit>,
  readCalls: number,
): unknown {
  const name = call.function.name;
  if (name !== "search_files" && name !== "read_file") {
    return { error: `unknown tool: ${name}` };
  }
  if (readCalls >= MAX_READ_CALLS) {
    return { error: "read budget exhausted; answer from what you already retrieved" };
  }
  const args = parseArgs(call.function.arguments);
  const pathInput = stringValue(args.path);
  if (!pathInput) return { error: "missing file path" };

  if (name === "search_files") {
    const pattern = stringValue(args.pattern);
    if (!pattern) return { error: "missing search pattern" };
    const result = sandboxedSearch(pathInput, pattern, wikiDir, skillsDir);
    if (!result.ok) return { error: result.error };
    collectSearchHit(collected, pathInput, pattern, result.matches ?? []);
    return {
      type: "search_results",
      path: pathInput,
      pattern,
      totalMatches: result.totalMatches,
      returned: result.matches?.length ?? 0,
      matches: result.matches,
    };
  }

  const startLine = numberValue(args.startLine);
  const lineCount = numberValue(args.lineCount);
  const range =
    startLine !== undefined
      ? { startLine, ...(lineCount !== undefined ? { lineCount } : {}) }
      : undefined;
  const result = sandboxedReadFile(pathInput, wikiDir, skillsDir, range);
  if (!result.ok) return { error: result.error };
  collectReadHit(collected, pathInput, result.content ?? "", result.startLine ?? 1);
  return {
    type: "file_content",
    path: pathInput,
    startLine: result.startLine ?? 1,
    truncated: result.truncated ?? false,
    content: result.content,
  };
}
