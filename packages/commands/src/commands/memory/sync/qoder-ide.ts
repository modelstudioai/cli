import { readFile, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import JSON5 from "json5";
import { UsageError } from "bailian-cli-core";
import { exists, missingSource, type Sources } from "./files.ts";

type Statement = {
  all(...values: string[]): Record<string, unknown>[];
  get(): unknown;
};
async function openSnapshot(path: string): Promise<{
  exec(sql: string): void;
  prepare(sql: string): Statement;
  close(): void;
}> {
  if (process.versions.bun) {
    const moduleName = "bun:sqlite";
    const { Database } = await import(moduleName);
    return new Database(path, { readonly: true });
  }
  const { DatabaseSync } = await import("node:sqlite");
  return new DatabaseSync(path, { readOnly: true });
}

async function matchesProject(scope: string, project: string) {
  const path = scope.startsWith("file:") ? fileURLToPath(scope) : scope;
  if (!isAbsolute(path)) return false;
  if (resolve(path) === project) return true;
  if (!path.endsWith(".code-workspace") && basename(path) !== "workspace.json") return false;
  if (!(await exists(path))) return false;
  const workspace = JSON5.parse(await readFile(path, "utf8"));
  if (!Array.isArray(workspace.folders) || workspace.folders.length !== 1) return false;
  const folder = workspace.folders[0];
  return typeof folder?.path === "string" && resolve(dirname(path), folder.path) === project;
}
export async function readIdeMemory(
  home: string,
  project: string,
  sourceOwner?: string,
): Promise<Sources> {
  const location = join(
    home,
    "Library/Application Support/Qoder/SharedClientCache/cache/db/local.db",
  );
  if (!(await exists(location))) return missingSource(location);
  if (
    (await realpath(location)) !==
    join(
      await realpath(home),
      "Library/Application Support/Qoder/SharedClientCache/cache/db/local.db",
    )
  )
    return missingSource(location);
  const db = await openSnapshot(location);
  const result: Sources = { location, scope: project, documents: [], skipped: [] };
  try {
    db.exec("PRAGMA query_only=ON; BEGIN");
    const columns = db
      .prepare("PRAGMA table_info(agent_memory)")
      .all()
      .map((row) => row.name);
    if (
      !["id", "title", "content", "status", "type", "scope", "scope_id", "user_id"].every((name) =>
        columns.includes(name),
      )
    )
      return missingSource(location);
    if (!db.prepare("SELECT 1 FROM agent_memory LIMIT 1").get()) return result;
    if (!sourceOwner)
      throw new UsageError(
        "Cannot identify the Qoder IDE source account. Open the memory folder in Qoder App and select a topic with --file. / 无法确定 Qoder IDE 来源账号，请在 Qoder App 打开记忆目录，用 --file 选择主题。",
      );
    const rows = db
      .prepare(
        "SELECT id,title,content,scope_id FROM agent_memory WHERE user_id=? AND status='active' AND type='long_term_memory' AND scope<>'global' ORDER BY id",
      )
      .all(sourceOwner);
    const owners = new Map<string, boolean>();
    for (const row of rows) {
      if (
        typeof row.scope_id !== "string" ||
        typeof row.content !== "string" ||
        !row.content.trim()
      )
        continue;
      if (!owners.has(row.scope_id))
        owners.set(row.scope_id, await matchesProject(row.scope_id, project));
      if (owners.get(row.scope_id))
        result.documents.push({
          source: "agent_memory",
          record: String(row.id),
          line: 1,
          markdown: true,
          scope: typeof row.title === "string" ? row.title : undefined,
          text: row.content.replaceAll("\r\n", "\n"),
        });
    }
    return result;
  } finally {
    db.close();
  }
}
