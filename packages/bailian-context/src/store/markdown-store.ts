import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
  assertPathWithinDir,
  formatDateYmd,
  getPctxPaths,
  InterestsSchema,
  normalizeWikilink,
  parseMarkdownWithFrontmatter,
  serializeMarkdownWithFrontmatter,
  slugify,
  writeFileAtomic,
  type DocumentKind,
  type InterestsFile,
  type MemoryFrontmatter,
  type PctxPaths,
  type Scope,
  type TrustLevel,
} from "../shared/index.ts";
import type { ActiveSignal } from "../plugins/contract.ts";

export interface LocalMemoryDocument {
  id: string;
  relPath: string;
  absPath: string;
  title: string;
  kind: DocumentKind;
  scope: Scope;
  summary: string;
  body: string;
  raw: string;
  frontmatter: MemoryFrontmatter;
  wikilinks: string[];
  mtimeMs: number;
}

function inferKind(relPath: string, fm: MemoryFrontmatter): DocumentKind {
  if (fm.kind) return fm.kind;
  const normalized = relPath.replace(/\\/g, "/");
  if (normalized.startsWith("skills/")) return "skill";
  if (normalized.startsWith("daily/")) return "daily";
  if (normalized.startsWith("digest/personal/")) return "personal";
  if (normalized.startsWith("digest/procedure/")) return "procedure";
  return "wiki";
}

function extractFirstHeading(body: string): string | undefined {
  const match = body.match(/^#\s+(.+)$/m);
  return match?.[1]?.trim();
}

function deriveSummary(fm: MemoryFrontmatter, body: string): string {
  if (fm.summary?.trim()) return fm.summary.trim();
  if (fm.skill_description?.trim()) return fm.skill_description.trim();
  const cleanLines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && !line.startsWith(">"));
  const joined = cleanLines.join(" ").trim();
  return joined.length > 140 ? `${joined.slice(0, 140)}...` : joined;
}

function walkMarkdownFiles(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdownFiles(full, acc);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      acc.push(full);
    }
  }
  return acc;
}

export class MarkdownStore {
  readonly paths: PctxPaths;

  constructor(homeOverride?: string) {
    this.paths = getPctxPaths(homeOverride);
  }

  readProfile(): string {
    if (!existsSync(this.paths.profile)) return "";
    return readFileSync(this.paths.profile, "utf-8");
  }

  writeProfile(content: string): void {
    writeFileAtomic(this.paths.profile, content);
  }

  readActive(): string {
    if (!existsSync(this.paths.active)) return "";
    return readFileSync(this.paths.active, "utf-8");
  }

  writeActive(content: string): void {
    writeFileAtomic(this.paths.active, content);
  }

  readInterests(): InterestsFile {
    if (!existsSync(this.paths.interests)) {
      return { topics: [] };
    }
    try {
      const parsed = parseYaml(readFileSync(this.paths.interests, "utf-8"));
      return InterestsSchema.parse(parsed ?? {});
    } catch {
      return { topics: [] };
    }
  }

  writeInterests(topics: string[]): InterestsFile {
    const unique = [...new Set(topics.map((t) => t.trim()).filter(Boolean))].slice(0, 20);
    const data: InterestsFile = { updatedAt: new Date().toISOString(), topics: unique };
    writeFileAtomic(this.paths.interests, stringifyYaml(data));
    return data;
  }

  upsertActiveSignal(signal: ActiveSignal): void {
    const existing = this.readActive();
    const marker = `<!-- signal:${signal.id} -->`;
    const duePart = signal.dueAt ? ` (due: ${signal.dueAt})` : "";
    const detailPart = signal.detail ? ` — ${signal.detail}` : "";
    const sourcePart = signal.sourceUri ? ` [${signal.sourceUri}]` : "";
    const line = `- **[${signal.category}]** ${signal.title}${duePart}${detailPart}${sourcePart} ${marker}`;

    const lines = existing.split(/\r?\n/);
    const idx = lines.findIndex((l) => l.includes(marker));
    if (idx >= 0) {
      lines[idx] = line;
    } else {
      const cleaned = lines.filter((l) => !l.includes("(No active items yet)"));
      cleaned.push(line);
      this.writeActive(`${cleaned.join("\n").trimEnd()}\n`);
      return;
    }
    this.writeActive(`${lines.join("\n").trimEnd()}\n`);
  }

  dailyMessageKeys(day: string): Set<string> {
    const path = join(this.paths.dailyDir, `${day}.md`);
    const keys = new Set<string>();
    if (existsSync(path)) {
      for (const match of readFileSync(path, "utf-8").matchAll(
        /^<!-- pctx-im ([a-f0-9 ]+) -->$/gm,
      )) {
        for (const key of match[1]!.split(" ")) keys.add(key);
      }
    }
    return keys;
  }

  appendDailyEntry(entry: {
    segmentId?: string;
    text: string;
    scope: Scope;
    source?: string;
    files?: string[];
    date?: Date;
    title?: string;
  }): { filePath: string; relPath: string } {
    const dateStr = formatDateYmd(entry.date);
    // V3 indexes documents by scope. Never mix private segments into a readable daily file.
    const dayKey = entry.segmentId && entry.scope === "private" ? `${dateStr}.private` : dateStr;
    const filePath = join(this.paths.dailyDir, `${dayKey}.md`);
    const relPath = `daily/${dayKey}.md`;
    mkdirSync(this.paths.dailyDir, { recursive: true });

    const ts = (entry.date ?? new Date()).toISOString();
    const header = entry.title ? `### ${entry.title} (${ts})` : `### Entry (${ts})`;
    const metaParts = [`scope: ${entry.scope}`];
    if (entry.segmentId) metaParts.push(`segmentId: ${entry.segmentId}`);
    if (entry.source) metaParts.push(`source: ${entry.source}`);
    if (entry.files?.length) metaParts.push(`files: ${entry.files.join(", ")}`);

    const block = `\n${header}\n> ${metaParts.join(" | ")}\n\n${entry.text.trim()}\n`;

    if (!existsSync(filePath)) {
      const initial = serializeMarkdownWithFrontmatter(
        {
          id: `daily-${dayKey}`,
          scope: entry.scope,
          kind: "daily",
          summary: `Daily context log for ${dateStr}`,
          valid_from: ts,
          ingested_at: ts,
        },
        `# Daily Log — ${dateStr}\n${block}`,
      );
      writeFileAtomic(filePath, initial);
    } else {
      const prev = readFileSync(filePath, "utf-8");
      writeFileAtomic(filePath, `${prev.trimEnd()}\n${block}`);
    }

    return { filePath, relPath };
  }

  writeDigestEntry(input: {
    id?: string;
    kind: "personal" | "procedure" | "wiki" | "skill";
    title: string;
    summary: string;
    content: string;
    scope: Scope;
    source?: string;
    trust?: TrustLevel;
    tags?: string[];
    links?: string[];
    validFrom?: string;
    validUntil?: string | null;
    supersededBy?: string | null;
    skillName?: string;
    skillDescription?: string;
    skillTags?: string[];
    cloudNodeId?: string;
    fileName?: string;
  }): LocalMemoryDocument {
    const now = new Date().toISOString();
    const id = input.id ?? `${input.kind}_${slugify(input.title)}_${Date.now().toString(36)}`;
    const safeFileStem = input.fileName
      ? slugify(basename(input.fileName, ".md"))
      : slugify(input.title);
    const baseName = `${safeFileStem}.md`;
    const dir =
      input.kind === "skill"
        ? this.paths.skillsDir
        : input.kind === "personal"
          ? this.paths.digestPersonalDir
          : input.kind === "procedure"
            ? this.paths.digestProcedureDir
            : this.paths.digestWikiDir;

    mkdirSync(dir, { recursive: true });
    const absPath = assertPathWithinDir(dir, baseName);

    const fm: Partial<MemoryFrontmatter> = {
      id,
      title: input.title,
      scope: input.scope,
      kind: input.kind,
      summary: input.summary,
      valid_from: input.validFrom ?? now,
      valid_until: input.validUntil ?? null,
      superseded_by: input.supersededBy ?? null,
      ingested_at: now,
      source: input.source,
      trust: input.trust,
      tags: input.tags ?? [],
      links: input.links ?? [],
      skill_name: input.kind === "skill" ? (input.skillName ?? input.title) : undefined,
      skill_description:
        input.kind === "skill" ? (input.skillDescription ?? input.summary) : undefined,
      skill_tags: input.kind === "skill" ? (input.skillTags ?? input.tags ?? []) : undefined,
      cloud_node_id: input.cloudNodeId,
    };

    const body = input.content.trimStart().startsWith("#")
      ? input.content
      : `# ${input.title}\n\n${input.content}`;
    const raw = serializeMarkdownWithFrontmatter(fm, body);
    writeFileAtomic(absPath, raw);

    return this.loadDocument(absPath);
  }

  markDocumentSuperseded(
    absPath: string,
    supersededBy: string | null,
    validUntil: string = new Date().toISOString(),
  ): LocalMemoryDocument {
    const doc = this.loadDocument(absPath);
    const updatedFm: Partial<MemoryFrontmatter> = {
      ...doc.frontmatter,
      valid_until: validUntil,
      superseded_by: supersededBy,
    };
    const raw = serializeMarkdownWithFrontmatter(updatedFm, doc.body);
    writeFileAtomic(absPath, raw);
    return this.loadDocument(absPath);
  }

  setDocumentCloudNodeId(absPath: string, cloudNodeId: string): LocalMemoryDocument {
    const doc = this.loadDocument(absPath);
    const updatedFm: Partial<MemoryFrontmatter> = {
      ...doc.frontmatter,
      cloud_node_id: cloudNodeId,
    };
    const raw = serializeMarkdownWithFrontmatter(updatedFm, doc.body);
    writeFileAtomic(absPath, raw);
    return this.loadDocument(absPath);
  }

  appendToDocument(
    absPath: string,
    addition: string,
    extraLinks: string[] = [],
  ): LocalMemoryDocument {
    const doc = this.loadDocument(absPath);
    const mergedLinks = [...new Set([...doc.frontmatter.links, ...extraLinks])];
    const updatedFm: Partial<MemoryFrontmatter> = {
      ...doc.frontmatter,
      links: mergedLinks,
      ingested_at: new Date().toISOString(),
    };
    const updatedBody = `${doc.body.trimEnd()}\n\n${addition.trim()}\n`;
    const raw = serializeMarkdownWithFrontmatter(updatedFm, updatedBody);
    writeFileAtomic(absPath, raw);
    return this.loadDocument(absPath);
  }

  loadDocument(absPath: string): LocalMemoryDocument {
    const raw = readFileSync(absPath, "utf-8");
    const parsed = parseMarkdownWithFrontmatter(raw);
    const relPath = relative(this.paths.home, absPath).replace(/\\/g, "/");
    const kind = inferKind(relPath, parsed.frontmatter);
    const title =
      parsed.frontmatter.skill_name ??
      parsed.frontmatter.title ??
      extractFirstHeading(parsed.body) ??
      basename(absPath, ".md");
    const id = parsed.frontmatter.id ?? normalizeWikilink(relPath);
    const summary = deriveSummary(parsed.frontmatter, parsed.body);
    const mtimeMs = statSync(absPath).mtimeMs;

    return {
      id,
      relPath,
      absPath,
      title,
      kind,
      scope: parsed.frontmatter.scope,
      summary,
      body: parsed.body,
      raw,
      frontmatter: parsed.frontmatter,
      wikilinks: parsed.wikilinks,
      mtimeMs,
    };
  }

  listAllDocuments(): LocalMemoryDocument[] {
    const files = [
      ...walkMarkdownFiles(this.paths.digestDir),
      ...walkMarkdownFiles(this.paths.skillsDir),
      ...walkMarkdownFiles(this.paths.dailyDir),
    ];
    return files.map((filePath) => this.loadDocument(filePath));
  }

  listDailyDocumentsSince(
    sinceIso: string | null,
    scanDays: number,
    nowMs: number = Date.now(),
  ): LocalMemoryDocument[] {
    const files = walkMarkdownFiles(this.paths.dailyDir).sort();
    const cutoffMs = nowMs - scanDays * 24 * 60 * 60 * 1000;
    const sinceMs = sinceIso ? Date.parse(sinceIso) : Number.NaN;
    const hasSince = !Number.isNaN(sinceMs);

    return files
      .map((f) => this.loadDocument(f))
      .filter((doc) => doc.mtimeMs >= cutoffMs && (!hasSince || doc.mtimeMs > sinceMs));
  }

  resolveRelativePath(relOrLink: string): string | undefined {
    const normalized = normalizeWikilink(relOrLink);
    const candidates = [
      assertPathWithinDir(this.paths.home, `${normalized}.md`),
      assertPathWithinDir(this.paths.home, normalized),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
    return undefined;
  }

  writeRawRelative(relPath: string, content: string): string {
    const absPath = assertPathWithinDir(this.paths.home, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileAtomic(absPath, content);
    return absPath;
  }
}
