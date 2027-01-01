import { isAbsolute, relative, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { Catalog } from "../v3/store.ts";
import { recordDocument, deliveryWatch } from "../v3/originals.ts";
import { documentAuto } from "../v3/permissions.ts";
import {
  isAutomatedHookPayload,
  isAutomatedSessionEnv,
  isCaptureDisabledByEnv,
  isExcludedCapturePath,
  type PctxConfig,
} from "../shared/index.ts";
import { canonical, policy } from "./agents.ts";
type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {};
export function documentEvent(input: unknown, host: string) {
  if (isCaptureDisabledByEnv() || isAutomatedSessionEnv()) return;
  const p = obj(input),
    cwd = p.cwd;
  if (
    isAutomatedHookPayload(p) ||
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
    if (
      typeof result !== "string" ||
      p.private ||
      p.scope === "private" ||
      p.success === false ||
      [p.exit_code, response.exit_code].some(
        (code) => code !== undefined && code !== 0 && code !== "0",
      )
    )
      return;
    const lines = result.split(/\r?\n/u);
    if (lines.at(-1) === "") lines.pop();
    // Codex CLI wraps the patch summary in a process result. Never search arbitrary output.
    let offset = 0;
    if (lines[0] === "Exit code: 0") {
      if (!/^Wall time: \d+(?:\.\d+)? seconds$/u.test(lines[1]) || lines[2] !== "Output:") return;
      offset = 3;
    }
    if (lines[offset] !== "Success. Updated the following files:" || !lines[offset + 1]) return;
    const command = obj(p.tool_input).command;
    const declared =
      typeof command === "string"
        ? new Set(
            Array.from(
              command.matchAll(/^\*\*\* (?:Add File|Update File|Move to): (.+)$/gmu),
              (match) => match[1],
            ),
          )
        : undefined;
    for (const line of lines.slice(offset + 1)) {
      if (!/^[AMD] [^\r\n\0]+$/u.test(line)) return;
      const path = line.slice(2);
      if (line.startsWith("D ") || !declared?.has(path)) continue;
      const local = relative(cwd, resolve(cwd, path));
      if (local && local !== ".." && !local.startsWith("../") && !isAbsolute(local))
        files.push(path);
    }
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
  const event = documentEvent(await hookInput(), host);
  if (event && realpathSync(event.cwd) === realpathSync(process.cwd())) return event;
}
export function enqueueDocuments(
  home: string,
  cfg: PctxConfig,
  cwd: string,
  files: string[],
  final: boolean,
  legacyHost?: string,
  explicitHost?: string,
  watch?: "watch" | "unwatch",
) {
  if (!watch && (isCaptureDisabledByEnv() || isAutomatedSessionEnv())) return 0;
  if (!watch && isExcludedCapturePath(cwd, cfg, { storeHome: home })) return 0;
  if (!cfg.v3 || (watch !== "unwatch" && !documentAuto(cfg, "agent"))) return 0;
  const catalog = new Catalog(home, cfg.v3.tenant, cfg.v3.principal);
  let queued = 0;
  try {
    if (watch) {
      if (!explicitHost || files.length !== 1 || legacyHost || final) return 0;
      return Number(
        deliveryWatch(catalog, cfg, cwd, files[0], canonical(explicitHost), watch === "unwatch"),
      );
    }
    if (
      explicitHost !== undefined &&
      explicitHost !== "external" &&
      !policy(catalog, canonical(explicitHost), cfg).documents
    )
      return 0;
    if (legacyHost !== undefined) {
      const host = canonical(legacyHost);
      if (
        catalog.get("legacyDenied", host) ||
        catalog.get("hostInstall", host) ||
        !policy(catalog, host, cfg).documents
      )
        return 0;
    }
    for (const file of files)
      try {
        if (
          recordDocument(
            catalog,
            cfg,
            home,
            cwd,
            file,
            final,
            explicitHost && explicitHost !== "external" ? canonical(explicitHost) : undefined,
          )
        )
          queued++;
      } catch {
        /* Unreadable or out-of-scope paths stay local. */
      }
  } finally {
    catalog.close();
  }
  return queued;
}
