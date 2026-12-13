import { MAX_CUSTOM_CONTENT_LENGTH as LIMIT } from "../shared.ts";
import { Lexer } from "marked";
import { parse as parseYaml } from "yaml";
import { UsageError } from "bailian-cli-core";

export interface Document {
  source: string;
  text: string;
  markdown: boolean;
  line: number;
  record?: string | number;
  scope?: string;
  frontmatter?: string;
}

export function parseDocuments(
  source: string,
  content: string,
  extension: string,
  ruleProject?: string,
): Document[] {
  const base = { source, line: 1, markdown: false };
  if (extension === ".json" || extension === ".jsonl") {
    const readRecord = (value: unknown, index: number, line: number): Document => {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const entry = value as Record<string, unknown>;
        const text =
          typeof entry.memory === "string"
            ? entry.memory
            : entry.type === "memory"
              ? entry.content
              : undefined;
        if (typeof text === "string")
          return { ...base, text: text.replaceAll("\r\n", "\n"), record: index + 1, line };
      }
      throw new UsageError(
        source + " #" + (index + 1) + ": Invalid memory record / 无效的记忆记录",
      );
    };
    const json = (input: string, line: number): unknown => {
      try {
        return JSON.parse(input);
      } catch {
        throw new UsageError(source + ":" + line + ": Invalid JSON / JSON 格式错误");
      }
    };
    if (extension === ".jsonl") {
      const documents: Document[] = [];
      for (const [index, line] of content.split("\n").entries()) {
        if (line.trim())
          documents.push(readRecord(json(line, index + 1), documents.length, index + 1));
      }
      return documents;
    }
    const value = json(content, 1);
    return (Array.isArray(value) ? value : [value]).map((entry, index) =>
      readRecord(entry, index, 1),
    );
  }
  if (!ruleProject && extension !== ".mdc")
    return [{ ...base, text: content, markdown: extension !== ".txt" }];
  const header = /^---[ \t]*\n([\s\S]*?)^---[ \t]*(?:\n|$)/m.exec(content);
  if (!header || header.index !== 0) {
    if (ruleProject || /^---[ \t]*(?:\n|$)/.test(content))
      throw new UsageError(source + ": Invalid rule header / 无效的规则文件头");
    return [{ ...base, markdown: true, text: content }];
  }
  let fields;
  try {
    fields = parseYaml(header[1]) ?? {};
  } catch {
    throw new UsageError(source + ": Invalid YAML / YAML 格式错误");
  }
  if (typeof fields !== "object" || Array.isArray(fields))
    throw new UsageError(source + ": Invalid rule fields / 无效的规则字段");
  const scope: string[] = ruleProject ? ["Project: " + ruleProject] : [];
  if (
    ruleProject &&
    (!["always_on", "glob", "model_decision", "manual"].includes(fields.trigger) ||
      (fields.trigger === "glob" &&
        !(
          typeof (fields.globs ?? fields.glob) === "string" && (fields.globs ?? fields.glob).trim()
        )) ||
      (fields.trigger === "model_decision" &&
        !(typeof fields.description === "string" && fields.description.trim())))
  )
    throw new UsageError(source + ": Invalid rule trigger / 无效的规则触发条件");
  for (const key of ["trigger", "globs", "glob", "description", "alwaysApply"]) {
    if (fields[key] !== undefined)
      scope.push(
        key + ": " + (Array.isArray(fields[key]) ? fields[key].join(", ") : String(fields[key])),
      );
  }
  return [
    {
      ...base,
      markdown: true,
      scope: scope.join("\n"),
      frontmatter: header[1],
      text: content.slice(header[0].length),
      line: 1 + (header[0].match(/\n/g)?.length ?? 0),
    },
  ];
}

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

function lastAtMost(points: number[], limit: number) {
  let low = 0,
    high = points.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (points[mid] <= limit) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

export function splitDocument(doc: Document, extract: boolean) {
  const parts: { content: string; line_start: number; line_end: number }[] = [];
  if (!doc.text.trim()) return parts;
  const full = (doc.scope ? doc.scope + "\n" : "") + doc.text;
  const newline = [...doc.text.matchAll(/\n/g)].map((match) => match.index!);
  const lineAt = (offset: number) => doc.line + lastAtMost(newline, offset - 1) + 1;
  if (extract || full.length <= LIMIT)
    return [{ content: full, line_start: doc.line, line_end: lineAt(doc.text.length - 1) }];

  const headings: { start: number; end: number; path: string[] }[] = [];
  const levels: number[][] = Array.from({ length: 6 }, () => []);
  const blocks: number[] = [],
    rows: number[] = [],
    sentenceEnds: number[] = [],
    spaces: number[] = [];
  if (doc.markdown) {
    let cursor = 0;
    const stack: { depth: number; text: string }[] = [];
    for (const token of Lexer.lex(doc.text)) {
      const start = doc.text.indexOf(token.raw, cursor);
      if (start < 0) continue;
      cursor = start + token.raw.length;
      if (token.type === "space") continue;
      blocks.push(start);
      if (token.type === "heading") {
        while (stack.length && stack[stack.length - 1].depth >= token.depth) stack.pop();
        stack.push({ depth: token.depth, text: token.text });
        levels[token.depth - 1].push(start);
        headings.push({ start, end: cursor, path: stack.map((item) => item.text) });
      } else if (token.type === "code" || token.type === "table") {
        for (const match of token.raw.matchAll(/\n/g)) rows.push(start + match.index! + 1);
      } else if (token.type === "list") {
        let next = start;
        for (const item of token.items) {
          const position = doc.text.indexOf(item.raw, next);
          if (position < 0 || position >= cursor) break;
          blocks.push(position);
          next = position + item.raw.length;
        }
      }
    }
  } else {
    for (const match of doc.text.matchAll(/\n[ \t]*\n+/g))
      blocks.push(match.index! + match[0].length);
  }
  for (const segment of sentences.segment(doc.text))
    sentenceEnds.push(segment.index + segment.segment.length);
  for (const match of doc.text.matchAll(/\s+/gu)) spaces.push(match.index! + match[0].length);
  const headingStarts = headings.map((item) => item.start);
  for (let start = 0; start < doc.text.length;) {
    const heading = headings[lastAtMost(headingStarts, start)];
    const context = [
      doc.scope,
      ...(heading ? (start >= heading.end ? heading.path : heading.path.slice(0, -1)) : []),
    ]
      .filter(Boolean)
      .join("\n");
    let prefix = context ? context + "\n" : "";
    // Oversized context is already present in source order for headings. Emit an
    // oversized external scope once, then leave room for the original body.
    if (prefix.length > LIMIT - 2) {
      prefix = doc.scope && doc.scope.length <= LIMIT - 3 ? doc.scope + "\n" : "";
      if (!prefix && start === 0 && doc.scope) {
        for (const piece of splitDocument(
          { ...doc, scope: undefined, text: doc.scope, markdown: false },
          false,
        )) {
          parts.push({ ...piece, line_start: doc.line, line_end: doc.line });
        }
      }
    }
    let end = Math.min(start + LIMIT - prefix.length, doc.text.length);
    if (end < doc.text.length) {
      for (const bounds of [...levels, blocks, rows, sentenceEnds, spaces]) {
        const boundary = bounds[lastAtMost(bounds, end)];
        if (boundary > start) {
          end = boundary;
          break;
        }
      }
      if (/[\uD800-\uDBFF]/.test(doc.text[end - 1]) && /[\uDC00-\uDFFF]/.test(doc.text[end])) end--;
    }
    parts.push({
      content: prefix + doc.text.slice(start, end),
      line_start: lineAt(start),
      line_end: lineAt(end - 1),
    });
    start = end;
  }
  return parts;
}
