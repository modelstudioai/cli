import { lstatSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { keyOf, type Catalog } from "../v3/store.ts";
import type { Install } from "./agents.ts";

type Data = Record<string, unknown>;
const uuid = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const extended = new RegExp(
  "^rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-(" + uuid + ")_" + uuid + "\\.jsonl$",
  "iu",
);

export function extendedRollout(path: string, id: string) {
  return extended.exec(basename(path))?.[1] === id;
}

export function verifyThread(install: Install, id: string, path: string) {
  const dbFile = join(install.dir, "state_5.sqlite");
  try {
    const info = lstatSync(dbFile);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      realpathSync(dbFile) !== dbFile ||
      (process.getuid && info.uid !== process.getuid())
    )
      throw Error();
    const sqlite = process.getBuiltinModule("node:sqlite");
    const db = new sqlite.DatabaseSync(dbFile, { readOnly: true, allowExtension: false });
    try {
      const row = db
        .prepare(
          "SELECT rollout_path FROM threads WHERE id=? AND archived=0 AND thread_source='user'",
        )
        .get(id);
      if (row?.rollout_path !== path) throw Error();
    } finally {
      db.close();
    }
  } catch {
    throw Error("thread_mapping");
  }
}

export function excludedBlock(data: Data) {
  return (
    data.private ||
    data.scope === "private" ||
    data.isMeta ||
    data.is_meta ||
    data.isSidechain ||
    data.is_sidechain ||
    data.agentId ||
    data.agent_id ||
    data.subagent_id ||
    data.parent_tool_use_id ||
    data.parent_conversation_id ||
    data.parent_thread_id ||
    data.subagent ||
    data.source === "subagent" ||
    (typeof data.source === "object" && data.source !== null && "subagent" in data.source)
  );
}

export function verifyHeader(line: string, id: string, cwd: string, required: boolean) {
  let row: Data;
  try {
    row = JSON.parse(line);
  } catch {
    if (!required) return false;
    throw Error("session_metadata");
  }
  if (row?.type !== "session_meta" && !required) return false;
  const meta = row?.payload as Data;
  if (
    row?.type !== "session_meta" ||
    !meta ||
    meta.id !== id ||
    excludedBlock(meta) ||
    excludedBlock(row) ||
    (meta.cwd !== undefined && meta.cwd !== cwd)
  )
    throw Error("session_metadata");
  return true;
}

export function injected(text: string) {
  return /<(?:system|developer|environment_context|instructions|tool_result|pctx_bootstrap|turn_aborted|permissions|user_instructions|skill|collaboration_mode|subagent_notification|user_action|context|image|app-context)|^# AGENTS\.md|^You are working inside Orca,\s*a multi-agent IDE|^\[Agent mail\.|^──── From: (?:ORCA_SESSION_ID:|[^\r\n]+ \((?:worker_done|handoff|status|escalation|question|reply|task_update|check_in)\) ────)/imu.test(
    text,
  );
}

type Health = {
  source: string;
  session: string;
  updatedAt: number;
  hook: string;
  transcript: string;
  failure?: string;
  failedAt?: number;
  recoveredAt?: number;
};
function source(store: Catalog, token: string) {
  return keyOf("codex", token, store.get("hostGeneration", "codex"));
}
export function recordHealth(
  store: Catalog,
  token: string,
  key: string,
  hook: string,
  transcript: string,
  failure?: string,
) {
  const previous = store.get<Health>("codexHealth", key);
  const now = store.now();
  const item: Health = {
    ...previous,
    source: source(store, token),
    session: key.slice(0, 12),
    updatedAt: now,
    hook,
    transcript,
  };
  if (failure) {
    item.failure = failure;
    item.failedAt = now;
    delete item.recoveredAt;
  } else if (previous?.failedAt && !previous.recoveredAt && transcript === "active")
    item.recoveredAt = now;
  store.put("codexHealth", key, item);
}
export function diagnostics(store: Catalog, token: string) {
  const rows = store
    .all<Health>("codexHealth", source(store, token))
    .sort((left, right) => right.updatedAt - left.updatedAt);
  const sessions = rows.map(
    ({ session, updatedAt, hook, transcript, failure, failedAt, recoveredAt }) => ({
      session,
      updatedAt,
      hook,
      transcript,
      failure,
      failedAt,
      recoveredAt,
    }),
  );
  const unresolved = sessions.filter((item) => item.failure && !item.recoveredAt).length;
  return {
    sessions,
    unresolved,
    detail: sessions.length ? "session" : "升级前无逐会话详情 / no session details yet",
  };
}
