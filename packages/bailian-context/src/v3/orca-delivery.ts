import { homedir } from "node:os";
import { join } from "node:path";
import { realpathSync, lstatSync, readdirSync } from "node:fs";
import { keyOf, type Catalog } from "./store.ts";
import { agentSource, access, pathScopes, scopeId, readPolicy } from "./source-policy.ts";
import { policy } from "./host-policy.ts";
import { isCaptureDisabledByEnv, isExcludedCapturePath, type PctxConfig } from "../shared/index.ts";
import { byteLimit, eligibleName } from "./document-check.ts";
import { isOrcaDispatchedWorkerSession } from "../cli/orca-origin.ts";

const directory = () => join(homedir(), "Library/Application Support/Orca");
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu;
function owned(path: string, folder = false) {
  const info = lstatSync(path);
  if (
    realpathSync(path) !== path ||
    info.mode & 0o022 ||
    info.uid !== process.getuid?.() ||
    (folder ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)
  )
    throw Error("unsafe_claim");
  return info;
}
function open(name: string) {
  const file = join(directory(), name);
  owned(file);
  return new (process.getBuiltinModule("node:sqlite").DatabaseSync)(file, {
    readOnly: true,
    allowExtension: false,
  });
}
export type Claim = {
  upload: string;
  chat: string;
  at: number;
  host: string;
  project: string;
  binding: string;
  group: string;
  root: string;
  alias: string;
  version: number;
};
export function claimParents(store: Catalog, claim: Claim) {
  return [
    ...pathScopes(store, "agents.documents", claim.project),
    ...pathScopes(store, "agents.documents", join(claim.root, claim.alias)),
  ];
}
// The comment is never a path source. A host-generated upload UUID determines
// the sole directory that may be inspected, after matching the local bot event.
export function claims(store: Catalog, cfg: PctxConfig, since: number, only?: string) {
  if (isCaptureDisabledByEnv()) return [];
  const found: Claim[] = [];
  const journal = open("agent-session-domain.db");
  try {
    const items = open("bot-items.sqlite");
    try {
      const events =
        items.prepare(`SELECT items.uid, item_events.id,item_events.created_at AS eventTime,
        instr(data,?) AS linked FROM item_events JOIN items ON items.uid=item_events.item_uid
        WHERE items.chat_id=? AND item_events.kind='commented'
        AND json_extract(actor,'$.kind')='bot' AND json_extract(actor,'$.botId')=items.owner_bot_id
        AND json_extract(actor,'$.chatId')=items.chat_id AND item_events.created_at BETWEEN ? AND ?
        AND items.status NOT IN ('cancelled','canceled') AND instr(data,?)>0 LIMIT 2`);
      const rows = journal
        .prepare(`SELECT upload_id,session_id,claimed_at,json_extract(record_json,'$.provider') AS provider,
        json_extract(record_json,'$.launchDirectory') AS project
        FROM agent_session_attachment_claims JOIN agent_session_records USING(session_id)
        WHERE claimed_at>? AND claimed_at<=? AND (? IS NULL OR upload_id=?)
        AND json_extract(record_json,'$.location.executionHostId')='local'
        AND json_extract(record_json,'$.location.workspaceKind')='folder' ORDER BY claimed_at LIMIT 64`)
        .all(since, store.now(), only ?? null, only ?? null);
      for (const row of rows)
        try {
          const upload = String(row.upload_id),
            chat = String(row.session_id),
            at = Number(row.claimed_at),
            host = String(row.provider),
            project = String(row.project);
          if (
            !uuid.test(upload) ||
            !uuid.test(chat) ||
            !["codex", "antigravity", "qoder", "claude", "cursor"].includes(host) ||
            !project.startsWith(join(homedir(), ".orca/bots") + "/") ||
            realpathSync(project) !== project ||
            isExcludedCapturePath(project, cfg, { storeHome: store.home }) ||
            isOrcaDispatchedWorkerSession(host, chat, chat) ||
            cfg.scopes.default === "private"
          )
            continue;
          const binding = store.get<{ token: string }>("hostInstall", host)?.token;
          if (!binding || !policy(store, host, cfg).documents) continue;
          const source = agentSource(host);
          const chatAccess = access(store, source, [
            ...pathScopes(store, source, project),
            scopeId(store, source, host, project),
            scopeId(store, source, host, chat),
          ]);
          const rights = access(
            store,
            "agents.documents",
            pathScopes(store, "agents.documents", project),
          );
          if (!chatAccess.sync || chatAccess.private || !rights.sync || rights.private) continue;
          const matches = events.all(
            "agent-session-attachments/" + upload + "/",
            chat,
            at,
            at + 2000,
            upload,
          );
          if (matches.length !== 1 || !matches[0]?.linked) continue;
          const root = join(directory(), "agent-session-attachments", upload);
          owned(root, true);
          const names = readdirSync(root);
          const alias = names[0];
          if (names.length !== 1 || !alias || !eligibleName(alias)) continue;
          const info = owned(join(root, alias));
          if (
            info.size <= 0 ||
            info.size > byteLimit ||
            Math.abs(info.birthtimeMs - at) > 60000 ||
            info.mtimeMs > at + 2000 ||
            info.ctimeMs > at + 2000
          )
            continue;
          const group = keyOf(store.scope, host, project, chat, matches[0].uid, matches[0].id);
          const claim = {
            upload,
            chat,
            at,
            host,
            project,
            binding,
            group,
            root,
            alias,
            version: readPolicy(store).version,
          };
          const grant = access(store, "agents.documents", claimParents(store, claim));
          if (grant.sync && !grant.private) found.push(claim);
        } catch {
          continue;
        }
    } finally {
      items.close();
    }
  } finally {
    journal.close();
  }
  return found;
}
export function currentClaim(store: Catalog, cfg: PctxConfig, claim: Claim) {
  const current = claims(store, cfg, claim.at - 1, claim.upload);
  if (current.length !== 1 || keyOf(current[0]) !== keyOf(claim)) throw Error("revoked_delivery");
}
