import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { FrontmatterSchema, type MemoryFrontmatter } from "./schemas.ts";

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const WIKILINK_REGEX = /\[\[([^\]]+)\]\]/g;

export interface ParsedMarkdownDoc {
  frontmatter: MemoryFrontmatter;
  body: string;
  wikilinks: string[];
}

export function extractWikilinks(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(WIKILINK_REGEX)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    const target = raw.split("|")[0]?.trim();
    if (target) {
      found.add(normalizeWikilink(target));
    }
  }
  return [...found];
}

export function normalizeWikilink(link: string): string {
  const stripped = link
    .replace(/^\[\[/, "")
    .replace(/\]\]$/, "")
    .split("|")[0]
    ?.trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\.md$/i, "");
  return stripped ?? link;
}

export function parseMarkdownWithFrontmatter(raw: string): ParsedMarkdownDoc {
  const match = raw.match(FRONTMATTER_REGEX);
  let rawMeta: Record<string, unknown> = {};
  let body = raw;

  if (match) {
    const yamlBlock = match[1] ?? "";
    body = match[2] ?? "";
    const parsed = parseYaml(yamlBlock);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      rawMeta = parsed as Record<string, unknown>;
    }
  }

  const frontmatter = FrontmatterSchema.parse(rawMeta);
  const inlineLinks = extractWikilinks(body);
  const fmLinks = frontmatter.links.map(normalizeWikilink);
  const wikilinks = [...new Set([...fmLinks, ...inlineLinks])];

  return { frontmatter, body, wikilinks };
}

export function serializeMarkdownWithFrontmatter(
  frontmatter: Partial<MemoryFrontmatter>,
  body: string,
): string {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(frontmatter)) {
    if (value === undefined) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    clean[key] = value;
  }

  const yamlText = stringifyYaml(clean).trimEnd();
  const normalizedBody = body.startsWith("\n") ? body.slice(1) : body;
  return `---\n${yamlText}\n---\n\n${normalizedBody.trimEnd()}\n`;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Rough mixed CJK + ASCII heuristic (~1.5 chars per token for CJK, ~4 for ASCII)
  let cjk = 0;
  let ascii = 0;
  for (const ch of text) {
    if (ch.charCodeAt(0) > 127) cjk += 1;
    else ascii += 1;
  }
  return Math.ceil(cjk / 1.5 + ascii / 4);
}
