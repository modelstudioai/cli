import { isAbsolute } from "node:path";
import { Catalog } from "../v3/store.ts";
import { recordDocument } from "../v3/originals.ts";
import { documentAuto } from "../v3/permissions.ts";
import type { PctxConfig } from "../shared/index.ts";
type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {};
export function documentEvent(input: unknown, host: string) {
  const p = obj(input),
    cwd = p.cwd;
  if (
    typeof cwd !== "string" ||
    !isAbsolute(cwd) ||
    (p.hook_event_name ?? p.hookEventName) !== "PostToolUse" ||
    p.error ||
    p.is_error
  )
    return;
  const response = obj(p.tool_response);
  if (
    response.error ||
    response.is_error ||
    response.success === false ||
    Number(response.exit_code ?? 0) !== 0
  )
    return;
  const files: string[] = [];
  if (host === "codex" && p.tool_name === "apply_patch") {
    const result =
      typeof p.tool_response === "string" ? p.tool_response : (response.output ?? response.stdout);
    if (typeof result !== "string" || !/^Success\. Updated the following files:\r?\n/u.test(result))
      return;
    const command = obj(p.tool_input).command;
    const declared =
      typeof command === "string"
        ? new Set(
            Array.from(
              command.matchAll(/^\*\*\* (?:Add File|Update File|Move to): (.+)$/gmu),
              (m) => m[1],
            ),
          )
        : undefined;
    for (const [, path] of result.matchAll(/^[AM] (.+)$/gmu))
      if (path && declared?.has(path)) files.push(path);
  } else if (
    host === "claude" &&
    ["Write", "Edit", "MultiEdit"].includes(String(p.tool_name)) &&
    p.tool_response != null &&
    p.tool_response !== false &&
    !(typeof p.tool_response === "string" && /^\s*(?:error|failed)\b/iu.test(p.tool_response))
  ) {
    const file = obj(p.tool_input).file_path;
    if (typeof file === "string") files.push(file);
  } else if (host === "agy") {
    const call = obj(p.toolCall),
      args = obj(call.args);
    if (
      !/^(write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content)$/u.test(
        String(call.name),
      ) ||
      call.error ||
      p.result == null ||
      obj(p.result).error ||
      obj(p.result).success === false ||
      (typeof p.result === "string" && /^error\b/iu.test(p.result))
    )
      return;
    const file = args.file_path ?? args.path ?? args.TargetFile ?? args.AbsolutePath;
    if (typeof file === "string") files.push(file);
  }
  return { cwd, files: [...new Set(files)] };
}
export async function hookInput() {
  if (process.stdin.isTTY) return;
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size <= 2 * 1024 * 1024) chunks.push(chunk);
  }
  if (!size || size > 2 * 1024 * 1024) return;
  return obj(JSON.parse(Buffer.concat(chunks).toString()));
}
export async function fromStdin(host: string) {
  return documentEvent(await hookInput(), host);
}
export function enqueueDocuments(
  home: string,
  cfg: PctxConfig,
  cwd: string,
  files: string[],
  final: boolean,
) {
  if (!cfg.v3 || !documentAuto(cfg, "agent")) return 0;
  const catalog = new Catalog(home, cfg.v3.tenant, cfg.v3.principal);
  let queued = 0;
  try {
    for (const file of files)
      try {
        if (recordDocument(catalog, cfg, home, cwd, file, final)) queued++;
      } catch {
        /* Unreadable or out-of-scope paths stay local. */
      }
  } finally {
    catalog.close();
  }
  return queued;
}
