import { homedir } from "node:os";
import { join } from "node:path";
import { lstatSync, realpathSync } from "node:fs";

// The Codex user role also carries delegated worker turns. Require an independent,
// accepted personal submission from the owner's device, tied to this exact turn.
export function ownerSubmission(
  host: string,
  thread: string,
  turn: string | undefined,
  raw: string,
  now: number,
  project: string,
) {
  const file = join(homedir(), "Library/Application Support/Orca/agent-session-domain.db");
  let canonicalProject = project;
  try {
    canonicalProject = realpathSync(project);
  } catch {
    canonicalProject = project;
  }
  try {
    const stat = lstatSync(file);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      realpathSync(file) !== file ||
      stat.uid !== process.getuid?.() ||
      stat.mode & 0o022
    )
      return false;
    const sqlite = process.getBuiltinModule("node:sqlite");
    const database = new sqlite.DatabaseSync(file, { readOnly: true, allowExtension: false });
    try {
      const hasCodexTurn = host === "codex" && typeof turn === "string" && turn.length > 0;
      const rows = database
        .prepare(`SELECT attempt.message_id,
        attempt.current=1 AND attempt.dispatch_state='accepted' AND attempt.admitted_personal=1
        AND attempt.recovered=0 AND attempt.queued=0 AND attempt.signed_out=0
        AND attempt.submitted_at BETWEEN ? AND ?
        AND json_extract(attempt.payload_json,'$.origin')='client'
        AND json_extract(attempt.payload_json,'$.source.kind')='user'
        AND item.root=1 AND item.hidden=0 AND item.message_role='user'
        AND json_extract(item.payload_json,'$.body.typedBy.by')='device'
        AND json_extract(item.payload_json,'$.body.typedBy.own')=1
        AND json_extract(item.payload_json,'$.body.sentAs') IS NULL
        AND json_extract(item.payload_json,'$.body.command') IS NULL
        AND json_array_length(item.payload_json,'$.body.blocks')=1
        AND json_extract(item.payload_json,'$.body.blocks[0].type')='text'
        AND json_extract(item.payload_json,'$.body.blocks[0].text')=? AS verified
        FROM journal_submission_attempts attempt LEFT JOIN journal_items item USING(session_id,epoch,item_id)
        JOIN agent_session_records session ON session.session_id=attempt.session_id
        WHERE json_extract(record_json,'$.provider')=?
        AND json_extract(record_json,'$.launchDirectory') IN (?, ?)
        AND json_extract(record_json,'$.location.executionHostId')='local'
        AND json_extract(item.payload_json,'$.body.blocks[0].text')=?
        AND ((?='codex' AND attempt.codex_thread_id=? AND ((?=1 AND attempt.codex_turn_id=?) OR (?=0 AND attempt.submitted_at BETWEEN ? AND ?)))
          OR (?<>'codex' AND json_extract(record_json,'$.providerHandleChain[#-1].handle.agent')=?
            AND json_extract(record_json,'$.providerHandleChain[#-1].handle.nativeId')=?
            AND attempt.submitted_at BETWEEN ? AND ?))
        LIMIT 2`)
        .all(
          now - 3600000,
          now,
          raw,
          host,
          project,
          canonicalProject,
          raw,
          host,
          thread,
          hasCodexTurn ? 1 : 0,
          turn ?? null,
          hasCodexTurn ? 1 : 0,
          now - 30000,
          now,
          host,
          host,
          thread,
          now - 30000,
          now,
        );
      return (
        rows.length === 1 &&
        rows[0]?.verified === 1 &&
        typeof rows[0].message_id === "string" &&
        rows[0].message_id
      );
    } finally {
      database.close();
    }
  } catch {
    return false;
  }
}

/**
 * Checks the local Orca session journal to determine if `thread` (native conversation/thread ID)
 * or `orcaSessionId` is a machine-dispatched background Worker session (i.e. has accepted agent/host
 * dispatch attempts and zero `admitted_personal = 1` human owner turns).
 * Human coordinator chats always have `admitted_personal = 1` entries and return `false`.
 */
export function isOrcaDispatchedWorkerSession(
  host: string,
  thread: string,
  orcaSessionId?: string,
): boolean {
  const file = join(homedir(), "Library/Application Support/Orca/agent-session-domain.db");
  try {
    const stat = lstatSync(file);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      realpathSync(file) !== file ||
      stat.uid !== process.getuid?.() ||
      stat.mode & 0o022
    ) {
      return false;
    }
    const sqlite = process.getBuiltinModule("node:sqlite");
    const database = new sqlite.DatabaseSync(file, { readOnly: true, allowExtension: false });
    try {
      const row = database
        .prepare(`SELECT
          SUM(CASE WHEN attempt.admitted_personal=1 THEN 1 ELSE 0 END) AS personal_count,
          SUM(CASE WHEN attempt.admitted_personal=0 AND (
            json_extract(attempt.payload_json,'$.source.kind')='agent'
            OR (attempt.submitted_sequence=1 AND json_extract(attempt.payload_json,'$.origin')='host')
          ) THEN 1 ELSE 0 END) AS agent_dispatch_count
          FROM agent_session_records session
          JOIN journal_submission_attempts attempt ON attempt.session_id=session.session_id
          WHERE (? IS NOT NULL AND session.session_id=?)
             OR (json_extract(session.record_json,'$.provider')=? AND (
               (?='codex' AND attempt.codex_thread_id=?)
               OR (?<>'codex' AND json_extract(session.record_json,'$.providerHandleChain[#-1].handle.agent')=?
                   AND json_extract(session.record_json,'$.providerHandleChain[#-1].handle.nativeId')=?)
             ))`)
        .get(
          orcaSessionId ?? null,
          orcaSessionId ?? null,
          host,
          host,
          thread,
          host,
          host,
          thread,
        ) as { personal_count?: number | null; agent_dispatch_count?: number | null } | undefined;
      const personalCount = Number(row?.personal_count ?? 0);
      const agentDispatchCount = Number(row?.agent_dispatch_count ?? 0);
      return personalCount === 0 && agentDispatchCount > 0;
    } finally {
      database.close();
    }
  } catch {
    return false;
  }
}
