import {
  openSync,
  closeSync,
  fstatSync,
  readSync,
  realpathSync,
  constants,
  lstatSync,
} from "node:fs";
import { basename, join, relative, isAbsolute, sep, resolve } from "node:path";
import { Catalog, keyOf, digest } from "../v3/store.ts";
import { externalChatReference, hardRestriction, unsafeText } from "../v3/privacy.ts";
import { Registry } from "../v3/registry.ts";
import { prepareRecall, logRecall, recordSkip, type Request } from "../v3/recall.ts";
import {
  classifyNoise,
  markAllPreparedState,
  prepareHostMessageRecord,
  readPreparedState,
  writePreparedHostMessage,
} from "../v3/recall-preprocess.ts";
import { isOrcaDispatchedWorkerSession, ownerSubmission } from "./orca-origin.ts";
import { originalTurn } from "../v3/origin.ts";
import { queryBoundary } from "../v3/query-boundary.ts";
import { recordDocument } from "../v3/originals.ts";
import {
  isAutomatedHookPayload,
  isAutomatedSessionEnv,
  isAutomatedTurnText,
  isCaptureDisabledByEnv,
  isExcludedCapturePath,
  isWorkerSessionDispatchText,
  type PctxConfig,
} from "../shared/index.ts";
import { agentSource, access, scopeId, pathScopes, rememberObject } from "../v3/source-policy.ts";
import { policy, hostGrant } from "../v3/host-policy.ts";
import { targetOf } from "../v3/permissions.ts";
import { documentEvent } from "./document-hook.ts";
import type { Install } from "./agents.ts";

import {
  extendedRollout,
  verifyThread,
  verifyHeader,
  excludedBlock,
  injected,
  recordHealth,
} from "./codex-transcript.ts";

type Data = Record<string, unknown>;
type Session = {
  automated?: boolean;
  automatedEventTurn?: boolean;
  automatedLogTurn?: boolean;
  checkedTranscriptOrigin?: boolean;
  restriction?: { binding: string; hashes: string[]; at: number };
  proposal?: { object: string; grant: string; at: number };
  initialPrompt?: string;
  agyInput?: string;
  agyClosed?: boolean;
  agyQuestionHash?: string;
  agySequence?: number;
  cwd: string;
  file?: string;
  offset?: number;
  identity?: string;
  anchor?: string;
  skip?: boolean;
  enabled?: boolean;
  since?: number;
  gap?: string;
  pending?: boolean;
  turn?: string;
  generation?: string;
  answered?: boolean;
  prompt?: string;
  recoveryEnd?: number;
  verifiedLog?: boolean;
  logTurn?: string;
  logUser?: string;
  logFinal?: boolean;
  logGeneration?: number;
  unmatched?: { role: string; hash: string; item?: string };
  completion?: { role: string; hash: string; turn: string; item: string };
  delayed?: boolean;
  issue?: string;
  parsed?: boolean;
  header?: boolean;
  hookState?: string;
  logState?: string;
  invalidHeader?: boolean;
  headerBytes?: number;
  headerDigest?: string;
};
function citedBlock(block: Data) {
  const origin = block.source ?? block.origin;
  return (
    [
      "quotedMessage",
      "quoted_message",
      "forwardedMessage",
      "dingTalkMessageId",
      "dentryId",
      "citations",
    ].some((field) => !!block[field]) ||
    (typeof origin === "string" &&
      /^(?:dws|dingtalk|dingdoc|alidocs|钉钉)(?:$|[.:/])/iu.test(origin))
  );
}
function inspectTranscriptOrigin(headChunk: string, host: string): "worker" | "human" | "pending" {
  const lines = headChunk.split("\n");
  // Drop a potentially truncated trailing line when headChunk hit the byte cap.
  if (!headChunk.endsWith("\n")) lines.pop();
  for (const rawLine of lines) {
    const trimmedLine = rawLine.trim();
    if (!trimmedLine) continue;
    let parsedRow: Data;
    try {
      parsedRow = JSON.parse(trimmedLine) as Data;
    } catch {
      continue;
    }
    if (host === "codex") {
      const payload = parsedRow.payload as Data | undefined;
      if (!payload || typeof payload !== "object") continue;
      let userBody: string | undefined;
      if (
        parsedRow.type === "event_msg" &&
        payload.type === "user_message" &&
        typeof payload.message === "string"
      ) {
        userBody = payload.message;
      } else if (
        parsedRow.type === "event_msg" &&
        payload.type === "item_completed" &&
        (payload.item as Data | undefined)?.type === "UserMessage"
      ) {
        const parts = (payload.item as Data).content;
        if (Array.isArray(parts)) {
          userBody = parts
            .filter((part) => part && typeof part.text === "string")
            .map((part) => String(part.text))
            .join("");
        }
      } else if (
        parsedRow.type === "response_item" &&
        payload.type === "message" &&
        payload.role === "user" &&
        Array.isArray(payload.content)
      ) {
        userBody = payload.content
          .filter((part) => part && typeof part.text === "string")
          .map((part) => String(part.text))
          .join("");
      }
      if (userBody && userBody.trim()) {
        if (isWorkerSessionDispatchText(userBody)) return "worker";
        // Ignore pure system/environment wrapper blocks before the first actual turn.
        if (
          !/^<(?:environment_context|permissions|user_instructions|system|developer)\b/iu.test(
            userBody.trim(),
          )
        ) {
          return "human";
        }
      }
    } else if (
      (host === "claude" || host === "qoder") &&
      parsedRow.type === "user" &&
      !parsedRow.toolUseResult &&
      !parsedRow.isCompactSummary
    ) {
      const message = parsedRow.message as Data | undefined;
      if (message?.role !== "user") continue;
      const content = message.content;
      const userBody =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content
                .filter((part) => part?.type === "text" && typeof part.text === "string")
                .map((part) => String(part.text))
                .join("\n")
            : "";
      if (userBody.trim()) {
        return isWorkerSessionDispatchText(userBody) ? "worker" : "human";
      }
    }
  }
  return "pending";
}
function tail(
  session: Session,
  install: Install,
  host: string,
  id: string,
  file: string,
  enabled: boolean,
  save: (
    role: string,
    text: unknown,
    key: string,
    stream?: string,
    turn?: string,
    messageId?: string,
  ) => void,
  knownCopy: (text: string) => boolean,
) {
  const folder = host === "codex" ? "sessions" : "projects";
  const base = install.transcriptRoot ?? join(install.dir, folder);
  const root = realpathSync(base);
  const lexical = relative(file === session.file ? root : base, file);
  if (
    !isAbsolute(file) ||
    lexical.startsWith("..") ||
    isAbsolute(lexical) ||
    lstatSync(base).isSymbolicLink()
  )
    throw Error("outside transcript root");
  const path = realpathSync(file);
  const alias = relative(root, path);
  const codex = host === "codex";
  const extended = codex && extendedRollout(path, id);
  if (
    codex &&
    !extended &&
    basename(path).startsWith("rollout-") &&
    basename(path).includes("_") &&
    !id.includes("_")
  )
    throw Error("outside transcript root");
  const moved = !!session.file && session.file !== path;
  if (
    alias !== lexical ||
    (host === "qoder" && !install.transcriptRoot && alias.split(sep).at(-2) !== "transcript") ||
    !isAbsolute(file) ||
    alias.startsWith("..") ||
    isAbsolute(alias) ||
    alias.split(sep).some((piece) => piece.startsWith(".")) ||
    (moved && !codex) ||
    !path.endsWith(".jsonl") ||
    !(
      extended ||
      basename(path) === id + ".jsonl" ||
      (host === "codex" && basename(path).endsWith("-" + id + ".jsonl"))
    )
  )
    throw Error("outside transcript root");
  if (extended || moved) verifyThread(install, id, path);
  const info = lstatSync(path);
  if (codex && process.getuid && info.uid !== process.getuid()) throw Error("invalid transcript");
  if (!info.isFile() || info.nlink !== 1) throw Error("invalid transcript");
  const handle = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(handle);
    if (stat.ino !== info.ino || stat.dev !== info.dev || stat.nlink !== 1)
      throw Error("changed transcript");
    const identity = stat.dev + ":" + stat.ino + ":" + stat.birthtimeMs;
    function bytes(start: number, end: number) {
      const buffer = Buffer.alloc(end - start);
      if (readSync(handle, buffer, 0, buffer.length, start) !== buffer.length)
        throw Error("short read");
      return buffer;
    }
    const anchor = (end: number) => digest(bytes(Math.max(0, end - 128), end));
    let offset = session.offset ?? 0;
    const replaced = !!session.file && (moved || session.identity !== identity);
    if (replaced) delete session.checkedTranscriptOrigin;
    if (!session.checkedTranscriptOrigin && stat.size > 0) {
      const headVerdict = inspectTranscriptOrigin(
        bytes(0, Math.min(stat.size, 262144)).toString("utf-8"),
        host,
      );
      if (headVerdict === "worker") {
        session.automated = true;
        session.checkedTranscriptOrigin = true;
        offset = stat.size;
        session.pending = false;
        Object.assign(session, {
          file: path,
          offset,
          identity,
          anchor: anchor(offset),
          enabled: false,
        });
        return;
      }
      if (headVerdict === "human") {
        session.checkedTranscriptOrigin = true;
      }
    }
    const continuous = offset <= stat.size && session.anchor === anchor(offset);
    if (
      codex &&
      session.headerBytes &&
      session.headerDigest &&
      (stat.size < session.headerBytes ||
        digest(bytes(0, session.headerBytes)) !== session.headerDigest)
    )
      throw Error("session_metadata");
    if (
      codex &&
      (replaced ||
        !session.file ||
        session.header === undefined ||
        (!offset && stat.size > 0) ||
        !continuous ||
        session.invalidHeader)
    ) {
      const header = bytes(0, Math.min(stat.size, 2097152));
      const end = header.indexOf(10);
      if (end < 0 && (extended || moved || session.header)) throw Error("session_metadata");
      session.header = verifyHeader(
        header.subarray(0, Math.max(0, end)).toString(),
        id,
        session.cwd,
        extended || moved || !!session.header || !!session.invalidHeader,
      );
      if (moved && (!continuous || !offset)) throw Error("continuity");
      if (session.header) {
        session.headerBytes = end + 1;
        session.headerDigest = digest(header.subarray(0, end + 1));
      }
      delete session.invalidHeader;
    }
    const delayed = codex && !session.file && session.delayed && session.header && enabled;
    if ((!enabled || !session.enabled) && !delayed) {
      offset = stat.size;
      session.skip = offset > 0 && bytes(offset - 1, offset)[0] !== 10;
      if (codex && session.skip && !session.header && offset < 2097152)
        session.invalidHeader = true;
    } else {
      if (delayed) session.recoveryEnd = stat.size;
      if (!delayed && (replaced || !continuous)) {
        if (codex) {
          if (!continuous) {
            delete session.recoveryEnd;
            delete session.unmatched;
            delete session.completion;
            offset = stat.size;
            session.skip = offset > 0 && bytes(offset - 1, offset)[0] !== 10;
            session.issue = "continuity";
            delete session.logTurn;
            delete session.logUser;
            delete session.verifiedLog;
          }
        } else {
          offset = 0;
          session.recoveryEnd = stat.size;
          session.skip = false;
          session.gap = "转录轮转或截断，仅恢复可验证时间的记录 / rotation gap";
        }
      }
      const chunk = bytes(offset, Math.min(stat.size, offset + 2097152));
      let start = 0;
      for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
        const line = chunk.subarray(start, end).toString();
        start = end + 1;
        if (session.skip) {
          session.skip = false;
          continue;
        }
        try {
          const row = JSON.parse(line) as Data;
          // A filtered final must not re-enter through a less specific task_complete.
          if (codex) {
            const candidate = row.payload as Data;
            if (
              candidate?.phase === "final_answer" &&
              ((row.type === "response_item" && candidate.role === "assistant") ||
                (row.type === "event_msg" && candidate.type === "agent_message"))
            )
              session.logFinal = true;
          }
          if (
            row.isMeta ||
            row.isSidechain ||
            row.agentId ||
            row.parent_tool_use_id ||
            row.private ||
            row.scope === "private" ||
            (row.cwd !== undefined && row.cwd !== session.cwd)
          )
            continue;
          if (
            offset + start <= (session.recoveryEnd ?? 0) &&
            !(
              typeof row.timestamp === "string" &&
              Date.parse(row.timestamp) >= (session.since ?? Infinity) &&
              Date.parse(row.timestamp) <= Date.now()
            )
          )
            continue;
          if (row.sessionId !== undefined && row.sessionId !== id) continue;
          if (codex) {
            const payload = row.payload as Data;
            if (!payload || typeof payload !== "object") continue;
            if (row.type === "session_meta") {
              try {
                session.header = verifyHeader(line, id, session.cwd, true);
              } catch {
                session.invalidHeader = true;
                throw Error("session_metadata");
              }
              continue;
            }
            if (
              excludedBlock(row) ||
              excludedBlock(payload) ||
              citedBlock(row) ||
              citedBlock(payload) ||
              [row.session_id, payload.session_id, payload.sessionId, payload.thread_id].some(
                (value) => value !== undefined && value !== id,
              ) ||
              (payload.cwd !== undefined && payload.cwd !== session.cwd)
            )
              continue;
            const event = row.type === "event_msg";
            if (!session.header && !event) {
              if (row.type === "response_item") session.issue = "session_metadata";
              continue;
            }
            const explicit = payload.turn_id ?? row.turn_id;
            if (row.type === "turn_context" || (event && payload.type === "task_started")) {
              if (session.unmatched) session.issue = "unpaired";
              delete session.unmatched;
              delete session.completion;
              if (typeof explicit !== "string" || !explicit) {
                delete session.logTurn;
                delete session.automatedLogTurn;
                continue;
              }
              if (session.logTurn !== explicit) {
                delete session.logUser;
                delete session.logFinal;
                delete session.automatedLogTurn;
              }
              session.logTurn = explicit;
              continue;
            }
            if (event && payload.type === "turn_aborted") {
              delete session.unmatched;
              delete session.completion;
              delete session.logTurn;
              delete session.logUser;
              delete session.automatedLogTurn;
              continue;
            }
            if (event && payload.type === "task_complete") {
              delete session.completion;
              if (session.unmatched) session.issue = "unpaired";
              delete session.unmatched;
            }
            let turn = explicit ?? session.logTurn;
            let role: string;
            let body: unknown;
            let itemId = typeof payload.id === "string" ? payload.id : undefined;
            // The initial cursor can land after turn_context. A completion is only
            // a witness for a separately validated message, never a new source.
            const witness = event && payload.type === "item_completed";
            if (witness) {
              const item = payload.item as Data;
              if (
                !session.header ||
                session.logTurn ||
                payload.thread_id !== id ||
                typeof explicit !== "string" ||
                !explicit ||
                !item ||
                excludedBlock(item) ||
                citedBlock(item) ||
                typeof item.id !== "string" ||
                !item.id
              )
                continue;
              if (item.type === "UserMessage") role = "user";
              else if (item.type === "AgentMessage" && item.phase === "final_answer")
                role = "assistant";
              else continue;
              const parts = item.content;
              if (
                !Array.isArray(parts) ||
                !parts.length ||
                !parts.every(
                  (part) =>
                    part &&
                    part.type === (role === "user" ? "text" : "Text") &&
                    typeof part.text === "string" &&
                    !excludedBlock(part) &&
                    !citedBlock(part),
                )
              )
                continue;
              body = parts.map((part) => part.text).join("");
              itemId = item.id;
            } else if (
              event &&
              (payload.type === "user_message" ||
                (payload.type === "agent_message" && payload.phase === "final_answer"))
            ) {
              role = payload.type === "user_message" ? "user" : "assistant";
              body = payload.message;
            } else if (
              row.type === "response_item" &&
              payload.type === "message" &&
              (payload.role === "user" ||
                (payload.role === "assistant" && payload.phase === "final_answer"))
            ) {
              role = payload.role;
              const content = payload.content;
              if (
                !Array.isArray(content) ||
                !content.length ||
                !content.every(
                  (part) =>
                    part &&
                    part.type === (role === "user" ? "input_text" : "output_text") &&
                    typeof part.text === "string" &&
                    !excludedBlock(part) &&
                    !citedBlock(part),
                )
              )
                continue;
              const fragments = content.map((part) => part.text);
              if (fragments.length > 1 && injected(originalTurn(fragments.join("\n")))) continue;
              body = fragments.join("");
            } else if (
              event &&
              payload.type === "task_complete" &&
              !session.logFinal &&
              explicit &&
              explicit === session.logTurn &&
              session.logUser === explicit
            ) {
              role = "assistant";
              body = payload.last_agent_message;
            } else continue;
            if (typeof body !== "string") continue;
            if (role === "user" && isWorkerSessionDispatchText(body)) {
              session.automated = true;
              delete session.unmatched;
              delete session.completion;
              delete session.logTurn;
              delete session.logUser;
              delete session.automatedLogTurn;
              offset = stat.size;
              start = 0;
              session.skip = false;
              break;
            }
            if (role === "user" && (isAutomatedTurnText(body) || classifyNoise(body).traceOnly)) {
              session.automatedLogTurn = true;
              session.logFinal = true;
              if (typeof turn === "string" && turn) session.logTurn = turn;
              continue;
            }
            if (
              role === "assistant" &&
              (session.automatedLogTurn ||
                isAutomatedTurnText(body) ||
                classifyNoise(body).traceOnly)
            ) {
              session.logFinal = true;
              continue;
            }
            if (
              injected(originalTurn(body)) ||
              hardRestriction(body) ||
              externalChatReference(body) ||
              knownCopy(body)
            )
              continue;
            if (witness) {
              const hash = digest(body);
              if (session.unmatched?.role !== role || session.unmatched.hash !== hash) {
                session.completion = { role, hash, turn: explicit as string, item: itemId! };
                continue;
              }
              itemId = session.unmatched.item ?? itemId;
              delete session.unmatched;
              delete session.completion;
            } else if (!turn && !event) {
              const hash = digest(body);
              if (session.completion?.role !== role || session.completion.hash !== hash) {
                if (session.unmatched) session.issue = "unpaired";
                session.unmatched = { role, hash, item: itemId };
                continue;
              }
              turn = session.completion.turn;
              itemId ??= session.completion.item;
              delete session.completion;
            }
            if (typeof turn !== "string" || !turn) {
              if (event && payload.type !== "task_complete") {
                session.issue = "unpaired";
                save(role, body, keyOf(line));
              } else {
                session.issue = "unpaired";
                continue;
              }
            } else {
              if (explicit && session.logTurn && explicit !== session.logTurn) {
                session.issue = "unpaired";
                continue;
              }
              if (role === "user") {
                if (session.logTurn !== turn) delete session.logFinal;
                session.logUser = turn;
                session.logTurn = turn;
              } else session.logFinal = true;
              save(role, body, keyOf(turn, body), "log", turn, itemId);
            }
            session.verifiedLog = true;
            session.parsed = true;
          } else if (
            (host === "claude" || host === "qoder") &&
            row.sessionId === id &&
            (row.type === "user" || row.type === "assistant")
          ) {
            const message = row.message as Data;
            if (message.role !== row.type || row.toolUseResult || row.isCompactSummary) continue;
            if (citedBlock(message) || citedBlock(row)) continue;
            const content = message.content;
            const version = typeof row.uuid === "string" ? keyOf(row.uuid) : keyOf(line);
            const rawVisibleText =
              typeof content === "string"
                ? content
                : Array.isArray(content)
                  ? content
                      .filter((part) => part?.type === "text" && typeof part.text === "string")
                      .map((part) => String(part.text))
                      .join("\n")
                  : "";
            if (row.type === "user") {
              if (isWorkerSessionDispatchText(rawVisibleText)) {
                session.automated = true;
                delete session.automatedLogTurn;
                offset = stat.size;
                start = 0;
                session.skip = false;
                break;
              }
              if (isAutomatedTurnText(rawVisibleText) || classifyNoise(rawVisibleText).traceOnly) {
                session.automatedLogTurn = true;
                continue;
              }
              delete session.automatedLogTurn;
            } else if (
              session.automatedLogTurn ||
              isAutomatedTurnText(rawVisibleText) ||
              classifyNoise(rawVisibleText).traceOnly
            ) {
              continue;
            }
            if (typeof content === "string" && (host === "claude" || row.type === "user")) {
              session.verifiedLog = true;
              save(row.type, content, version);
            } else if (
              Array.isArray(content) &&
              (row.type === "assistant" ||
                (host === "claude" && content.every((part) => part.type === "text")))
            ) {
              const visible = content.filter(
                (part) => part?.type === "text" && typeof part.text === "string",
              );
              if (visible.length) {
                session.verifiedLog = true;
                const combined = visible.map((part) => part.text).join("\n");
                if (hardRestriction(combined)) continue;
                const original = visible.filter(
                  (part) =>
                    !citedBlock(part) && !externalChatReference(part.text) && !knownCopy(part.text),
                );
                if (original.length)
                  save(row.type, original.map((part) => part.text).join("\n"), version);
              }
            }
          }
        } catch {
          if (session.invalidHeader) throw Error("session_metadata");
          session.gap = "转录记录无效 / invalid record";
        }
      }
      if (!start && chunk.length === 2097152) {
        session.gap = "转录单行超限 / oversized record";
        session.skip = true;
        start = chunk.length;
      }
      offset += start;
    }
    if (codex && session.unmatched) session.issue ??= "unpaired";
    session.pending = offset < stat.size;
    Object.assign(session, { file: path, offset, identity, anchor: anchor(offset), enabled });
  } finally {
    closeSync(handle);
  }
}
// Only a question envelope has a user body. Never treat the subject, payload,
// reply command, or agent instructions as query text or as proof of identity.
function agyQuestion(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 64000) return;
  const text = raw.trim();
  if (
    !text ||
    /^(?:system|developer|assistant|tool|系统|开发者|助手)\s*[:：]|^<|^\[Agent mail\.|^# AGENTS\.md|^You are working inside Orca/iu.test(
      text,
    )
  )
    return;
  if (!text.startsWith("────")) return text;
  const lines = text.split(/\r?\n/u);
  if (
    !/^──── From: ORCA_SESSION_ID:[a-f0-9-]{36} .+ \(question\) ────$/iu.test(lines[0]) ||
    !lines[1]?.startsWith("Subject: ") ||
    !lines.at(-1)?.startsWith("[Agent mail. Status ") ||
    lines.at(-2) !== "" ||
    !/^─+$/u.test(lines.at(-3) ?? "") ||
    !/^\[Reply: orca orchestration reply --id msg_[a-z0-9]+ --from orca_session_id:[a-f0-9-]{36} --body '\.\.\.'\]$/iu.test(
      lines.at(-4) ?? "",
    )
  )
    return;
  const payload = lines.at(-5);
  if (!payload?.startsWith("[Payload: ") || !payload.endsWith("]")) return;
  try {
    if (!JSON.parse(payload.slice(10, -1))?.botRequest?.kind?.startsWith("question:")) return;
  } catch {
    return;
  }
  const body = lines.slice(2, -5).join("\n").trim();
  if (
    !body ||
    /^(?:────|\[|<|#|Subject:|system:|assistant:|developer:|tool:|系统[:：]|orca orchestration)/imu.test(
      body,
    )
  )
    return;
  return body;
}
function asksForKnowledge(text: string) {
  return /[?？]|怎么|如何|为什么|哪些|什么|是否|有没有|请问|查找|查询|帮我查|回忆|之前|上次|报错|失败|\b(?:what|when|why|how|where|who|which|find|recall|error|failed)\b/iu.test(
    text,
  );
}
export function receive(
  store: Catalog,
  cfg: PctxConfig,
  host: string,
  binding: string,
  event: string,
  input: Data,
  working = process.cwd(),
  deferRecall = false,
) {
  if (isCaptureDisabledByEnv() || isAutomatedSessionEnv() || isAutomatedHookPayload(input)) {
    return;
  }
  return store.atomic(() => {
    const install = store.get<Install>("hostInstall", host);
    const id =
      host === "cursor"
        ? (input.conversation_id ?? input.session_id)
        : host === "antigravity"
          ? input.conversationId
          : input.session_id;
    const name = input.hook_event_name ?? input.hookEventName;
    const cwd =
      input.cwd ?? (Array.isArray(input.workspace_roots) ? input.workspace_roots[0] : undefined);
    if (
      !install ||
      install.token !== binding ||
      !binding ||
      event !== name ||
      typeof id !== "string" ||
      !/^[\w-]{6,160}$/u.test(id) ||
      typeof cwd !== "string" ||
      !isAbsolute(cwd) ||
      input.agent_id ||
      input.parent_conversation_id ||
      input.parent_tool_use_id ||
      input.agentId ||
      input.isSidechain ||
      input.is_sidechain ||
      input.parent_thread_id ||
      input.subagent ||
      input.source === "subagent" ||
      (typeof input.source === "object" && input.source !== null && "subagent" in input.source) ||
      input.is_meta ||
      input.isMeta ||
      (input.rootConversationId && input.rootConversationId !== id) ||
      input.subagent_id
    )
      return;
    const projectProcess = realpathSync(cwd) === realpathSync(working);
    const roots =
      host === "cursor"
        ? input.workspace_roots
        : host === "antigravity"
          ? input.workspacePaths
          : undefined;
    if (
      !projectProcess &&
      !(
        Array.isArray(roots) &&
        roots.includes(cwd) &&
        realpathSync(working) === realpathSync(install.dir)
      )
    )
      return;
    if (
      isExcludedCapturePath(cwd, cfg, { storeHome: store.home }) ||
      (Array.isArray(roots) &&
        roots.some(
          (rootEntry) =>
            typeof rootEntry === "string" &&
            isAbsolute(rootEntry) &&
            isExcludedCapturePath(rootEntry, cfg, { storeHome: store.home }),
        ))
    ) {
      return;
    }
    const start =
      host === "cursor"
        ? event === "sessionStart"
        : event === "SessionStart" || (host === "qoder" && event === "UserPromptSubmit");
    const key = keyOf(host, binding, id, cfg.v3?.epoch, store.get("hostGeneration", host));
    const prior = store.get<Session>("hostSession", key);
    if ((!prior && !start) || (prior && prior.cwd !== cwd)) return;
    if (prior?.automated) return;
    const rawEventInput = host === "antigravity" ? input.lastUserInput : input.prompt;
    if (
      isWorkerSessionDispatchText(rawEventInput) ||
      (!prior && start && isOrcaDispatchedWorkerSession(host, id))
    ) {
      if (prior) {
        store.put("hostSession", key, { cwd, since: prior.since, automated: true });
      }
      return;
    }
    const submit = ["beforeSubmitPrompt", "UserPromptSubmit", "PreInvocation"].includes(event);
    if (input.private || input.scope === "private" || cfg.scopes.default === "private") {
      if (submit) recordSkip(store, host, "privacy");
      store.drop("hostSession", key);
      return;
    }
    const session: Session = prior ?? {
      cwd,
      since: store.now(),
      initialPrompt: keyOf(input.lastUserInput ?? ""),
    };
    const sourceName = agentSource(host);
    const parents = [
      ...pathScopes(store, sourceName, realpathSync(cwd)),
      scopeId(store, sourceName, host, realpathSync(cwd)),
      scopeId(store, sourceName, host, id),
    ];
    const limits = access(store, sourceName, parents);
    const permissions = policy(store, host, cfg);
    const accessHost = {
      ...permissions,
      chat: permissions.chat && limits.collect && !(host === "codex" && limits.private),
    };
    const canRecall = accessHost.chat && !limits.private && permissions.override.recall !== "off";
    const project = keyOf("project", store.scope, realpathSync(cwd));
    let recall: string | undefined;
    let request: Request | undefined;
    const receiveChecks = store.textChecks();
    let inlinePreparedCount = 0;
    const MAX_INLINE_PREPARE_PER_RECEIVE = 8;
    if (submit && (!canRecall || citedBlock(input)))
      recordSkip(store, host, !canRecall ? "denied" : "privacy");
    const codex = host === "codex";
    if (codex) {
      if (prior && session.logGeneration !== limits.generation) {
        session.enabled = false;
        session.since = store.now();
        delete session.delayed;
        delete session.recoveryEnd;
        delete session.unmatched;
        delete session.completion;
        delete session.logFinal;
        delete session.logTurn;
        delete session.logUser;
        delete session.verifiedLog;
      }
      session.logGeneration = limits.generation;
      delete session.issue;
      delete session.parsed;
    }
    function save(
      role: string,
      raw: unknown,
      version: string,
      stream = "log",
      turnId?: string,
      messageId?: string,
    ) {
      if (!accessHost.chat || typeof raw !== "string" || raw.length > 64000 || hardRestriction(raw))
        return;
      const text = originalTurn(raw);
      // Match only an explicit, same-turn citation. Do not retain the reply or
      // treat a cited pointer as proof of adoption.
      if (
        role === "assistant" &&
        (stream === "event" ||
          (host === "codex" && stream === "log" && session.logUser === turnId)) &&
        !!turnId &&
        canRecall &&
        cfg.v3?.detail &&
        session.prompt &&
        !session.answered &&
        session.generation === turnId &&
        !/<pctx_recall|^>/imu.test(raw)
      ) {
        for (const [, ref] of text.matchAll(/\[(pctx-ref-[a-f0-9]{64})\]/gu)) {
          const link = store.get<{ id: string; until: number }>(
            "dreamTurn",
            keyOf(key, session.prompt, ref),
          );
          if (!link || link.until <= store.now()) continue;
          const event = store.get<import("../v3/dream-reuse.ts").Exposure>(
            "dreamExposure",
            link.id,
          );
          if (
            event?.returned &&
            event.written &&
            event.channel === "automatic" &&
            event.ref === ref &&
            event.host === host &&
            event.project === project
          )
            store.put("dreamExposure", link.id, { ...event, cited: true });
        }
      }
      if (
        (text !== raw && (unsafeText(raw, cfg) || externalChatReference(raw))) ||
        /pctx-ref-|<pctx_recall/i.test(text) ||
        store.get("recallEcho", keyOf(key, text.trim()))
      )
        return;
      if (
        !text.trim() ||
        session.automated ||
        isAutomatedTurnText(raw) ||
        classifyNoise(raw).traceOnly ||
        classifyNoise(text).traceOnly ||
        /<(?:system|developer|instructions|tool_result|environment_context|pctx_bootstrap)|^# AGENTS.md/iu.test(
          text,
        )
      ) {
        store.put("hostFiltered", keyOf(key, version), { reason: "automation" });
        return;
      }
      const scopedTurn = codex && turnId ? keyOf(key, role, turnId) : undefined;
      if (scopedTurn) {
        const priorVersion = store.get<string>("codexTurn", scopedTurn);
        if (priorVersion && priorVersion !== version) {
          session.issue = "turn_conflict";
          return;
        }
        if (messageId) {
          const item = keyOf(key, role, messageId);
          const seen = store.get<string>("codexItem", item);
          if (seen && seen !== version) {
            session.issue = "turn_conflict";
            return;
          }
          store.put("codexItem", item, version);
        }
        store.put("codexTurn", scopedTurn, version);
      }
      const eventKey = keyOf(key, role, stream, version);
      if (store.get("hostSeen", eventKey)) return;
      store.put("hostSeen", eventKey, true);
      const match = keyOf(key, role, text);
      const counter = keyOf(match, stream);
      const count = (store.get<number>("hostCount", counter) ?? 0) + 1;
      store.put("hostCount", counter, count);
      const object = keyOf("hostMessage", host, id, role, version);
      const ordinalPair = keyOf(match, count);
      const pair = scopedTurn ?? ordinalPair;
      if (codex && scopedTurn) {
        const duplicate = store.get<string>("hostPair", ordinalPair);
        if (duplicate && store.get("codexUnscoped", duplicate)) {
          // If UserPromptSubmit arrived before turn_id or Orca DB flush, upgrade self
          // identity once the verified transcript turn arrives (only while still queued).
          if (
            role === "user" &&
            raw.trim() === text &&
            !limits.private &&
            !externalChatReference(raw) &&
            !citedBlock(input) &&
            !input.automation &&
            !input.isBot &&
            !input.forwarded
          ) {
            const existing = store.get<{
              evidence: string;
              version: string;
              text: string;
              host: string;
              project: string;
              parents: string[];
              role: string;
              id: string;
              at: number;
              generation: number;
              turn?: string;
            }>("hostMessage", duplicate);
            const existingProof = existing
              ? store.get<{ source: string; version: number; self?: string }>(
                  "evidence",
                  existing.evidence,
                )
              : undefined;
            if (
              existing &&
              existingProof &&
              existingProof.self === "unknown" &&
              !store.get("knowledgeParent", existing.evidence)
            ) {
              const lateWitness = ownerSubmission(
                host,
                id as string,
                turnId,
                raw,
                store.now(),
                cwd,
              );
              const lateOwn = lateWitness && !store.get("ownerProof", keyOf(host, lateWitness));
              if (lateOwn) {
                store.put("ownerProof", keyOf(host, lateWitness), true);
                const lateRegistry = new Registry(store);
                const lateRevision = store.get<import("../v3/registry.ts").Revision>(
                  "revision",
                  keyOf(existingProof.source, existingProof.version),
                );
                if (lateRevision) {
                  const upgradedProof = lateRegistry.evidence(
                    lateRevision,
                    existing.text,
                    keyOf(existing.version, "owner", lateWitness),
                    undefined,
                    { speaker: keyOf(store.principal, host, binding), self: "self" },
                  );
                  const upgradedMessage = {
                    ...existing,
                    evidence: upgradedProof.key,
                    turn: keyOf(key, "turn", turnId),
                  };
                  store.put("hostMessage", duplicate, upgradedMessage);
                  if (!store.historyFallback) {
                    const prepared = prepareHostMessageRecord(
                      store,
                      cfg,
                      duplicate,
                      upgradedMessage,
                      { checks: receiveChecks },
                    );
                    writePreparedHostMessage(store, prepared);
                  }
                }
              }
            }
          }
          return;
        }
        if (!duplicate) store.put("hostPair", ordinalPair, object);
      } else if (codex) store.put("codexUnscoped", object, true);
      if (store.get("hostPair", pair)) return;
      store.put("hostPair", pair, object);
      if (store.get("hostMessage", object)) return;
      const registry = new Registry(store);
      const grant = limits.sync ? hostGrant(store, cfg, host, text) : undefined;
      // Night-only consent never grants immediate publication or search.
      const night =
        role === "user" &&
        limits.sync &&
        !limits.private &&
        hostGrant(store, cfg, host, text, true);
      const source = registry.register("agent", object, {
        rights: grant
          ? ["read", "retain", "publish"]
          : night
            ? ["read", "retain", "synthesis"]
            : ["read", "retain"],
        target: grant || night ? targetOf(cfg) : "local",
        readers: [store.principal],
        until: Number.MAX_SAFE_INTEGER,
      });
      const revision = registry.revise(source.source, digest(text));
      const witness =
        role === "user" &&
        (codex ? !!turnId || (stream === "event" && submit) : stream === "event" && submit) &&
        raw.trim() === text &&
        !limits.private &&
        !externalChatReference(raw) &&
        !citedBlock(input) &&
        !input.automation &&
        !input.isBot &&
        !input.forwarded &&
        ownerSubmission(host, id as string, turnId, raw, store.now(), cwd);
      const own = witness && !store.get("ownerProof", keyOf(host, witness));
      if (own) store.put("ownerProof", keyOf(host, witness), true);
      const proof = registry.evidence(revision, text, version, undefined, {
        speaker: own ? keyOf(store.principal, host, binding) : role,
        self: role === "assistant" ? "other" : own ? "self" : "unknown",
      });
      const noise = classifyNoise(text);
      const storedMessage = {
        at: store.now(),
        generation: limits.generation,
        project,
        parents,
        host,
        id: id as string,
        role,
        text,
        version,
        evidence: proof.key,
        turn: codex && turnId ? keyOf(key, "turn", turnId) : session.turn,
        ...(noise.traceOnly ? { traceOnly: true, noiseCategory: noise.category } : {}),
      };
      store.put("hostMessage", object, storedMessage);
      if (
        role === "user" &&
        !store.historyFallback &&
        inlinePreparedCount < MAX_INLINE_PREPARE_PER_RECEIVE
      ) {
        const prepared = prepareHostMessageRecord(store, cfg, object, storedMessage, {
          checks: receiveChecks,
        });
        writePreparedHostMessage(store, prepared);
        inlinePreparedCount++;
        const prepState = readPreparedState(store);
        if (prepState.backfilled && !prepState.ruleVersion) {
          markAllPreparedState(store, prepared.ruleVersion, prepared.policyHash, true);
        }
      }
      rememberObject(store, cfg, sourceName, parents.at(-2)!, "项目", basename(cwd), proof.key);
      rememberObject(store, cfg, sourceName, parents.at(-1)!, "会话", undefined, proof.key);
      if (grant) store.put("hostQueue", object, { object, grant });
      // Assistant output may contain retrieved summaries. Only an original user turn can support synthesis.
      if (night) {
        store.put("dreamHostQueue", object, { object, grant: night, at: store.now() });
        const proposal = session.proposal;
        if (
          stream === "event" &&
          proposal &&
          store.now() - proposal.at <= 1800000 &&
          /^(?:【[^】]+】)?(?:确认|同意|采用)上(?:一条|述)方案[，,。 ]+允许\s*Dream\s*引用上一条回复[。！.!]?$/iu.test(
            text.trim(),
          )
        )
          store.put("dreamHostQueue", proposal.object, { ...proposal, confirmation: object });
      }
      if (
        role === "assistant" &&
        stream === "event" &&
        limits.sync &&
        limits.dream === "active" &&
        text.length <= 240 &&
        !/[\r\n`<>]|https?:|日志|转发|引用|工具输出|pctx-ref-/iu.test(text)
      ) {
        const referenceGrant = hostGrant(store, cfg, host, text, true);
        if (referenceGrant) session.proposal = { object, grant: referenceGrant, at: store.now() };
      }
    }
    const file = input.transcript_path ?? input.transcriptPath ?? session.file;
    let status = "未验证，缺少可信转录 / limited";
    if (!accessHost.chat) {
      session.enabled = false;
      if (codex) {
        delete session.delayed;
        delete session.unmatched;
        delete session.completion;
        delete session.logTurn;
        delete session.logUser;
        delete session.verifiedLog;
      }
      status = "对话关闭 / disabled";
    } else {
      const cursor = host === "cursor",
        agy = host === "antigravity";
      const raw = agy ? input.lastUserInput : undefined;
      const question = agyQuestion(raw);
      const envelope = typeof raw === "string" && raw.trimStart().startsWith("────");
      if (agy && event === "Stop" && input.fullyIdle !== false && session.agyInput === keyOf(raw))
        session.agyClosed = true;
      const rawCandidatePrompt = agy
        ? raw
        : event === (cursor ? "beforeSubmitPrompt" : "UserPromptSubmit")
          ? input.prompt
          : undefined;
      const isAgyQuestionEnvelope = Boolean(agy && envelope && question);
      const isAutomatedEventInput =
        typeof rawCandidatePrompt === "string" &&
        rawCandidatePrompt.trim().length > 0 &&
        !isAgyQuestionEnvelope &&
        (isAutomatedTurnText(rawCandidatePrompt) || classifyNoise(rawCandidatePrompt).traceOnly);
      if (isAutomatedEventInput) {
        session.automatedEventTurn = true;
        delete session.turn;
        delete session.proposal;
      }
      const prompt = isAutomatedEventInput
        ? undefined
        : agy
          ? ((start && !prior) || event === "PreInvocation") &&
            question &&
            (asksForKnowledge(question) ||
              (!start && !envelope && session.initialPrompt !== keyOf(raw)))
            ? question
            : undefined
          : event === (cursor ? "beforeSubmitPrompt" : "UserPromptSubmit")
            ? input.prompt
            : undefined;
      const reply = session.automatedEventTurn
        ? undefined
        : cursor
          ? event === "afterAgentResponse"
            ? input.text
            : undefined
          : !agy && event === "Stop"
            ? input.last_assistant_message
            : undefined;
      if (typeof prompt === "string" && prompt.trim()) {
        delete session.automatedEventTurn;
      }
      const turn = input.generation_id ?? input.turn_id ?? input.prompt_id;
      const waitingForPrompt =
        codex &&
        !session.turn &&
        typeof turn === "string" &&
        typeof reply === "string" &&
        !input.error;
      if (typeof prompt === "string" && !citedBlock(input)) {
        const sameInput = agy && session.agyInput === keyOf(raw);
        const newTurn =
          agy &&
          event === "PreInvocation" &&
          (session.agyClosed ||
            (typeof turn === "string" &&
              session.generation !== undefined &&
              session.generation !== turn));
        if (agy && sameInput && !newTurn && typeof turn === "string" && !session.generation)
          session.generation = turn;
        const marker = agy
          ? sameInput && !newTurn && session.prompt
            ? session.prompt
            : keyOf(key, raw, (session.agySequence ?? 0) + 1)
          : keyOf(turn, prompt);
        if (marker !== session.prompt) {
          const repeat = agy && session.agyQuestionHash === keyOf(prompt);
          if (agy) {
            session.agyQuestionHash = keyOf(prompt);
            session.agyInput = keyOf(raw);
            session.agyClosed = false;
            session.agySequence = (session.agySequence ?? 0) + 1;
          }
          session.turn = keyOf(id, turn, marker);
          session.generation = typeof turn === "string" ? turn : undefined;
          session.answered = false;
          session.prompt = marker;
          delete session.restriction;
          if (accessHost.chat && event !== "Stop") {
            const boundary = queryBoundary(originalTurn(prompt));
            if (boundary.restricted)
              session.restriction = {
                binding: keyOf(host, project),
                hashes: boundary.hashes,
                at: store.now(),
              };
          }
          if (
            canRecall &&
            event !== "Stop" &&
            (!agy || asksForKnowledge(prompt) || /^[a-z][\w.-]*\s+[\p{L}]{2,8}$/iu.test(prompt))
          ) {
            request = { host, cwd, session: key, parents, prompt, marker, repeat };
            if (!deferRecall)
              recall = prepareRecall(store, cfg, { ...request, marker: undefined }).finish().block;
          }
          if (!agy || (!envelope && !start))
            save("user", prompt, marker, "event", session.generation);
          delete session.proposal;
        }
      }
      if (
        typeof reply === "string" &&
        !input.error &&
        (session.turn ||
          (codex &&
            typeof turn === "string" &&
            !!store.get("codexTurn", keyOf(key, "user", turn)))) &&
        (!cursor || session.generation === turn)
      ) {
        delete session.proposal;
        save(
          "assistant",
          reply,
          keyOf(turn ?? session.turn, reply),
          "event",
          typeof turn === "string" ? turn : undefined,
        );
        session.answered = true;
      }
      if (agy) status = "仅用户输入，原生协议未提供可验证回复 / missing assistant";
      else if (session.turn)
        status = session.answered
          ? "正常，已配对可见事件 / paired"
          : "未收到可见回复 / awaiting reply";
      if (codex) {
        if (!prior && !file) session.delayed = true;
        if (event === "UserPromptSubmit" && typeof prompt === "string")
          session.hookState = "prompt";
        else if (event === "Stop" && typeof reply === "string" && !input.error)
          session.hookState = "reply";
        else if (event === "SessionStart") session.hookState = "started";
        session.logState = "no_path";
      }
      if (typeof file === "string" && ["codex", "claude", "qoder"].includes(host)) {
        try {
          const priorGap = session.gap;
          tail(session, install, host, id, file, accessHost.chat, save, (text) =>
            store.hasDwsRevision(digest(text.trim())),
          );
          if (session.automated) {
            store.put("hostSession", key, { cwd, since: session.since, automated: true });
            return;
          }
          if (codex) {
            delete session.delayed;
            if (waitingForPrompt && store.get("codexTurn", keyOf(key, "user", turn))) {
              save("assistant", reply, keyOf(turn, reply), "event", turn);
              session.answered = true;
            }
            if (waitingForPrompt && !store.get("codexTurn", keyOf(key, "user", turn))) {
              // The prompt may predate the cursor. Only accept a Stop matching the
              // already verified final for this exact session and turn.
              if (store.get("codexTurn", keyOf(key, "assistant", turn)) === keyOf(turn, reply))
                session.answered = true;
              else session.issue ??= "unpaired";
            }
            if (session.issue) delete session.verifiedLog;
            if (session.parsed && !session.issue && !session.pending && session.gap === priorGap)
              delete session.gap;
            session.logState =
              session.issue ??
              (session.gap
                ? "invalid"
                : session.pending
                  ? "pending"
                  : session.verifiedLog
                    ? "active"
                    : "unverified");
            if (session.gap) session.issue = "invalid";
          }
          status =
            session.gap ??
            (session.pending
              ? "转录尚有未完成记录 / pending"
              : session.verifiedLog && !session.issue
                ? "正常 / active"
                : session.answered
                  ? status
                  : "转录格式待验证 / unverified");
        } catch (error) {
          if (codex) {
            const reason = error instanceof Error ? error.message : "";
            const code = (error as NodeJS.ErrnoException)?.code;
            session.issue =
              code === "ENOENT"
                ? "missing"
                : code === "EACCES" || code === "EPERM"
                  ? "unreadable"
                  : ["session_metadata", "thread_mapping", "continuity"].includes(reason)
                    ? reason
                    : reason === "outside transcript root"
                      ? "path_rejected"
                      : reason === "invalid transcript"
                        ? "invalid_file"
                        : "read_error";
            session.logState = "unavailable";
            if (
              !session.file &&
              !prior &&
              ["missing", "session_metadata", "thread_mapping"].includes(session.issue)
            )
              session.delayed = true;
            delete session.verifiedLog;
          }
          status = "异常，转录不可用，仅保留可信事件 / unavailable";
        }
      }
    }
    if (codex)
      recordHealth(
        store,
        binding,
        key,
        accessHost.chat ? (session.hookState ?? "received") : "disabled",
        accessHost.chat ? (session.logState ?? "unverified") : "disabled",
        session.issue,
      );
    if (accessHost.documents) {
      const files =
        host === "cursor" &&
        event === "afterFileEdit" &&
        typeof input.file_path === "string" &&
        Array.isArray(input.edits) &&
        input.edits.length &&
        !input.error
          ? [input.file_path]
          : (documentEvent(
              input,
              host === "antigravity" ? "agy" : host === "qoder" ? "claude" : host,
            )?.files ?? []);
      if (files.length && !projectProcess)
        status = "项目目录未经验证，未登记文件 / unverified workspace";
      for (const file of projectProcess ? files : [])
        try {
          if (
            !recordDocument(store, cfg, install.home, cwd, resolve(cwd, file), false, host, binding)
          ) {
            status = "文档不在授权范围 / ignored";
            store.put("documentSkip", keyOf(key, file), { reason: "outside_scope" });
          }
        } catch {
          status = "异常，文档未登记 / rejected";
          store.put("documentSkip", keyOf(key, file), { reason: "invalid_document" });
        }
    }
    if (inlinePreparedCount > 0) receiveChecks.flush();
    store.put("hostSession", key, session);
    store.put("hostHealth", host, status);
    const bootstrap = canRecall && start && !prior && cfg.scopes.default === "default";
    if (bootstrap) logRecall(store, "startup_profile", true);
    if (submit && canRecall && !request && !citedBlock(input))
      recordSkip(store, host, "no_question");
    return { bootstrap, recall, status, request };
  });
}
