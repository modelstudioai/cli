/**
 * Offline error-code routing over the installed docs wiki.
 *
 * Routing is purely structural: authoritative entries are the `### <code/alias…>`
 * heading sections under `## <http>` headings. Quick-table rows and cross
 * references are not headings and never compete. The doc is read in full inside
 * the skills root sandbox; nothing here interprets or rewrites server text.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { getSkillsDir } from "../advisor/engine/skills/loader.ts";
import type { BilingualText, ErrorRouteEntry, ErrorRouteResult } from "./types.ts";

export const WIKI_SKILL_NAME = "bailian-docs-llm-wiki";
export const WIKI_ERROR_DOC_RELATIVE =
  "bailian-docs-llm-wiki/raw/model-api-reference/preparations/error-code.md";

/** Heading normalization: undo markdown-escaped underscores, trim. */
export function normalizeHeading(text: string): string {
  return text.replace(/\\_/g, "_").trim();
}

/**
 * First 4xx/5xx status mentioned in free text ("调用模型出现429怎么办" → 429).
 * Letters/digits on either side disqualify a match so model ids like
 * `qwen3-405b-instruct` never masquerade as a status code.
 */
export function extractHttpStatus(text: string): number | undefined {
  const match = /(?:^|[^0-9a-z])([45][0-9]{2})(?![0-9a-z])/i.exec(text);
  return match ? Number(match[1]) : undefined;
}

/**
 * Error code mentioned in free text: a leading `Code:` prefix, a dotted code
 * anywhere (`Throttling.RateQuota`), or a whole message that is a single
 * code-like token (`InvalidApiKey`). Model ids with hyphens never match.
 */
export function extractErrorCode(text: string): string | undefined {
  const leading = /^([A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_]+)*)\s*[:：]/.exec(text.trim());
  if (leading) return leading[1];
  // Each dotted segment must start with a letter: version-like tokens such as
  // WAN3.0 or qwen2.5 are model names, not error codes.
  const dotted = /\b[A-Z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9_]*)+\b/.exec(text);
  if (dotted) return dotted[0];
  const trimmed = text.trim();
  return /^[A-Za-z][A-Za-z0-9]*$/.test(trimmed) ? trimmed : undefined;
}

/** Request id (UUID shape) mentioned in free text, for failed-request lookup. */
export function extractRequestId(text: string): string | undefined {
  const match = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.exec(text);
  return match?.[0];
}

/** Parse `## <http>` / `### <code/alias…>` heading structure (document order). */
export function parseErrorRouteDoc(markdown: string): ErrorRouteEntry[] {
  const entries: ErrorRouteEntry[] = [];
  let http: number | null = null;
  const lines = markdown.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (line.startsWith("## ")) {
      const rest = line.slice(3).trim();
      http = /^\d+$/.test(rest) ? Number(rest) : null;
    } else if (line.startsWith("### ")) {
      const title = normalizeHeading(line.slice(4));
      const aliases = title
        .split("/")
        .map((alias) => normalizeHeading(alias))
        .filter((alias) => alias.length > 0);
      entries.push({ code: aliases[0] ?? title, http, line: index + 1, aliases });
    }
  }
  return entries;
}

/** True when the doc still exposes the expected heading structure. */
export function hasErrorRouteStructure(entries: readonly ErrorRouteEntry[]): boolean {
  return entries.some((entry) => entry.http !== null);
}

function buildIndex(entries: readonly ErrorRouteEntry[]): Map<string, ErrorRouteEntry[]> {
  const index = new Map<string, ErrorRouteEntry[]>();
  for (const entry of entries) {
    for (const alias of entry.aliases) {
      const key = alias.toLowerCase();
      const bucket = index.get(key);
      if (bucket) bucket.push(entry);
      else index.set(key, [entry]);
    }
  }
  return index;
}

/** Exact alias match (case-insensitive). */
export function routeFull(entries: readonly ErrorRouteEntry[], code: string): ErrorRouteEntry[] {
  return buildIndex(entries).get(normalizeHeading(code).toLowerCase()) ?? [];
}

/** Prefix family: the code itself plus `code.*` children (heading entries only). */
export function routePrefix(
  entries: readonly ErrorRouteEntry[],
  prefix: string,
): ErrorRouteEntry[] {
  const target = normalizeHeading(prefix).toLowerCase();
  const matched: ErrorRouteEntry[] = [];
  for (const entry of entries) {
    for (const alias of entry.aliases) {
      const lowered = alias.toLowerCase();
      if (
        lowered === target ||
        (lowered.startsWith(target) &&
          lowered.length > target.length &&
          lowered[target.length] === ".")
      ) {
        matched.push(entry);
        break;
      }
    }
  }
  return matched;
}

/** All entries under an `## <http>` heading, in document order. */
export function routeHttp(entries: readonly ErrorRouteEntry[], http: number): ErrorRouteEntry[] {
  return entries.filter((entry) => entry.http === http);
}

/** Verbatim heading sections for the matched entries (no interpretation). */
export function extractAuthoritativeSections(
  markdown: string,
  entries: readonly ErrorRouteEntry[],
): string {
  const lines = markdown.split("\n");
  const sections: string[] = [];
  for (const entry of entries) {
    const start = entry.line - 1;
    let end = lines.length;
    for (let index = start + 1; index < lines.length; index++) {
      if (lines[index]!.startsWith("## ") || lines[index]!.startsWith("### ")) {
        end = index;
        break;
      }
    }
    sections.push(lines.slice(start, end).join("\n").trimEnd());
  }
  return sections.join("\n\n");
}

/**
 * Route priority: full alias match → prefix family → HTTP bucket → unknown.
 * `code` + `http` together: code wins; the caller warns on disagreement.
 */
export function routeError(
  entries: readonly ErrorRouteEntry[],
  query: { code?: string; http?: number },
  markdown?: string,
): ErrorRouteResult {
  let matched: ErrorRouteEntry[] = [];
  let mode: ErrorRouteResult["mode"] = "unknown";
  if (query.code) {
    matched = routeFull(entries, query.code);
    if (matched.length > 0) mode = "full";
    else {
      matched = routePrefix(entries, query.code);
      if (matched.length > 0) mode = "prefix";
    }
  }
  if (mode === "unknown" && query.http !== undefined) {
    matched = routeHttp(entries, query.http);
    if (matched.length > 0) mode = "http";
  }
  return {
    mode,
    entries: matched,
    ...(markdown !== undefined && matched.length > 0
      ? { authoritativeExcerpt: extractAuthoritativeSections(markdown, matched) }
      : {}),
  };
}

export type WikiErrorDocLoad =
  | { status: "ok"; markdown: string; path: string }
  | { status: "missing"; path: string }
  | { status: "outside-root"; path: string };

/**
 * Read the wiki error doc in full, sandboxed to the skills root. The advisor
 * sandbox truncates at 64KB which is too small for this doc, so read fully but
 * still refuse any path that resolves outside the root.
 */
export function loadWikiErrorDoc(skillsDir: string = getSkillsDir()): WikiErrorDocLoad {
  const path = join(skillsDir, WIKI_ERROR_DOC_RELATIVE);
  if (!existsSync(path)) return { status: "missing", path };
  const root = realpathSync(skillsDir);
  const resolved = realpathSync(path);
  if (resolved !== root && !resolved.startsWith(root + sep)) {
    return { status: "outside-root", path };
  }
  return { status: "ok", markdown: readFileSync(resolved, "utf-8"), path };
}

export interface WikiAnchor {
  contentHash?: string;
  publishedAt?: string;
}

/** Pin the wiki skill revision from skill-lock.json (tolerant of absence). */
export function readWikiAnchor(skillsDir: string = getSkillsDir()): WikiAnchor {
  try {
    const lock = JSON.parse(readFileSync(join(skillsDir, "skill-lock.json"), "utf-8")) as {
      skills?: Record<string, { contentHash?: string; publishedAt?: string }>;
    };
    const entry = lock.skills?.[WIKI_SKILL_NAME] ?? {};
    return {
      ...(entry.contentHash ? { contentHash: entry.contentHash } : {}),
      ...(entry.publishedAt ? { publishedAt: entry.publishedAt } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Minimal built-in HTTP → common-cause fallback used only when the wiki skill
 * is not installed. It routes to a human next step; it never explains a code.
 */
export const ERROR_HTTP_FALLBACK: Readonly<Record<number, BilingualText>> = {
  400: {
    "en-US": "Invalid request: check parameters, model name and request format.",
    "zh-CN": "请求无效：检查参数、模型名与请求格式。",
  },
  401: {
    "en-US": "Authentication failed: check the API key and its workspace binding.",
    "zh-CN": "鉴权失败：检查 API Key 及其业务空间绑定。",
  },
  403: {
    "en-US": "Access denied: check model authorization, arrears and workspace permissions.",
    "zh-CN": "访问被拒绝：检查模型授权、欠费与业务空间权限。",
  },
  404: {
    "en-US": "Not found: check the model name, endpoint and request path.",
    "zh-CN": "未找到：检查模型名、接入点与请求路径。",
  },
  429: {
    "en-US": "Throttled: check RPM/TPM quota and concurrency; retry with backoff.",
    "zh-CN": "限流：检查 RPM/TPM 配额与并发，退避后重试。",
  },
  500: {
    "en-US": "Internal server error: retry later; keep the request id for support.",
    "zh-CN": "服务端内部错误：稍后重试，保留 request id 以便支持排查。",
  },
  503: {
    "en-US": "Service overloaded or unavailable: retry with backoff.",
    "zh-CN": "服务过载或不可用：退避后重试。",
  },
};
