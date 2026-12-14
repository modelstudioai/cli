import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { BailianError, ExitCode, UsageError } from "bailian-cli-core";
import { parseDocuments, type Document } from "./text.ts";

export interface Sources {
  documents: Document[];
  skipped: { source: string; reason: string }[];
  location: string;
  scope?: string;
}
export interface FileSource {
  path: string;
  directory?: boolean;
  kind?: "topics" | "rules";
  project?: string;
  index?: "skip-links" | "skip";
  scope?: string;
  exclude?: string[];
  only?: string[];
}
export const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
export async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}
export function missingSource(path: string): never {
  throw new UsageError(
    "Memory source unavailable / 无法定位记忆来源: " +
      path +
      ". Use --file or --dir / 请显式选择文件或目录。",
  );
}

const extensions = new Set([".md", ".mdc", ".markdown", ".txt", ".json", ".jsonl"]);
const excluded = new Set([".git", "node_modules", ".bailian"]);
function changed(path: string) {
  return new BailianError(
    "Source changed during scan / 扫描期间来源已改变: " + path,
    ExitCode.GENERAL,
  );
}

export async function collectFiles(input: FileSource): Promise<Sources> {
  const selected = resolve(input.path);
  const initial = await lstat(selected).catch((error) => {
    if (isMissing(error)) return missingSource(selected);
    throw error;
  });
  if (initial.isSymbolicLink() || (input.directory ? !initial.isDirectory() : !initial.isFile()))
    throw new UsageError("Invalid source type / 来源类型错误: " + selected);
  const root = await realpath(selected);
  const output: Sources = { location: selected, documents: [], skipped: [], scope: input.scope };
  async function read(path: string, name: string) {
    const source = input.directory ? relative(root, path).split(sep).join("/") : name;
    const info = await lstat(path);
    if (
      info.isSymbolicLink() ||
      (input.directory && (excluded.has(name.toLowerCase()) || input.exclude?.includes(name)))
    ) {
      output.skipped.push({ source, reason: info.isSymbolicLink() ? "symlink" : "excluded" });
      return;
    }
    if ((await realpath(path)) !== path) throw changed(path);
    if (info.isDirectory()) {
      if (input.kind === "rules") return;
      for (const child of (await readdir(path)).sort()) await read(join(path, child), child);
      if ((await realpath(path)) !== path) throw changed(path);
      return;
    }
    const ext = extname(name).toLowerCase();
    if (!info.isFile() || !extensions.has(ext) || (input.kind && ext !== ".md")) {
      if (!input.directory) throw new UsageError("Unsupported file / 文件格式不支持: " + source);
      output.skipped.push({ source, reason: "unsupported" });
      return;
    }
    if (input.index === "skip" && source === "MEMORY.md") return;
    const file = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    let bytes;
    try {
      const opened = await file.stat();
      if (
        !opened.isFile() ||
        info.dev !== opened.dev ||
        info.ino !== opened.ino ||
        (await realpath(path)) !== path
      )
        throw changed(path);
      bytes = await file.readFile();
      const after = await file.stat();
      if (after.mtimeMs !== opened.mtimeMs || after.size !== opened.size) throw changed(path);
    } finally {
      await file.close();
    }
    try {
      let text;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replaceAll("\r\n", "\n");
      } catch {
        throw new UsageError(source + ": Invalid UTF-8 / 需要 UTF-8 编码");
      }
      if (input.index === "skip-links" && source === "MEMORY.md") {
        text = text
          .split("\n")
          .map((line) => (/^\s*(?:[-*+]\s+)?\[[^\]]+\]\([^)]+\)\s*$/.test(line) ? "" : line))
          .join("\n");
        if (!text.split("\n").some((line) => line.trim() && !/^\s*#/.test(line))) return;
      }
      for (const document of parseDocuments(
        source,
        text,
        ext,
        input.kind === "rules" ? input.project : undefined,
      ))
        output.documents.push(document);
    } catch (error) {
      if (!input.directory || !(error instanceof UsageError)) throw error;
      output.skipped.push({ source, reason: error.message });
    }
  }
  if (input.directory) {
    for (const child of (await readdir(root)).sort()) {
      if (!input.only || input.only.includes(child)) await read(join(root, child), child);
    }
  } else await read(root, basename(root));
  output.documents.sort((left, right) =>
    left.source < right.source ? -1 : left.source > right.source ? 1 : 0,
  );
  return output;
}
