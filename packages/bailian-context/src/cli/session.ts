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
import { externalChatReference, hardRestriction } from "../v3/privacy.ts";
import { Registry } from "../v3/registry.ts";
import { recordDocument } from "../v3/originals.ts";
import type { PctxConfig } from "../shared/index.ts";
import { agentSource, access, scopeId, pathScopes, rememberObject } from "../v3/source-policy.ts";
import { policy, hostGrant } from "../v3/host-policy.ts";
import { targetOf } from "../v3/permissions.ts";
import { documentEvent } from "./document-hook.ts";
import type { Install } from "./agents.ts";

type Data = Record<string, unknown>;
type Session = {
  proposal?: { object: string; grant: string; at: number };
  initialPrompt?: string;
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
function tail(
  session: Session,
  install: Install,
  host: string,
  id: string,
  file: string,
  enabled: boolean,
  save: (role: string, text: unknown, key: string) => void,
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
  if (
    alias !== lexical ||
    (host === "qoder" && !install.transcriptRoot && alias.split(sep).at(-2) !== "transcript") ||
    !isAbsolute(file) ||
    alias.startsWith("..") ||
    isAbsolute(alias) ||
    alias.split(sep).some((piece) => piece.startsWith(".")) ||
    (session.file && session.file !== path) ||
    !path.endsWith(".jsonl") ||
    !(
      basename(path) === id + ".jsonl" ||
      (host === "codex" && basename(path).endsWith("-" + id + ".jsonl"))
    )
  )
    throw Error("outside transcript root");
  const info = lstatSync(path);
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
    if (!enabled || !session.enabled) {
      offset = stat.size;
      session.skip = offset > 0 && bytes(offset - 1, offset)[0] !== 10;
    } else {
      const rotated =
        session.identity !== identity || offset > stat.size || anchor(offset) !== session.anchor;
      if (rotated) {
        offset = 0;
        session.recoveryEnd = stat.size;
        session.skip = false;
        session.gap = "转录轮转或截断，仅恢复可验证时间的记录 / rotation gap";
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
          if (host === "codex" && row.type === "event_msg") {
            const payload = row.payload as Data;
            if (
              payload.type === "user_message" ||
              (payload.type === "agent_message" && payload.phase === "final_answer")
            ) {
              if (citedBlock(payload) || citedBlock(row)) continue;
              session.verifiedLog = typeof payload.message === "string";
              save(
                payload.type === "user_message" ? "user" : "assistant",
                payload.message,
                keyOf(line),
              );
            }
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
    session.pending = offset < stat.size;
    Object.assign(session, { file: path, offset, identity, anchor: anchor(offset), enabled });
  } finally {
    closeSync(handle);
  }
}
export function receive(
  store: Catalog,
  cfg: PctxConfig,
  host: string,
  binding: string,
  event: string,
  input: Data,
  working = process.cwd(),
) {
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
    const start =
      host === "cursor"
        ? event === "sessionStart"
        : event === "SessionStart" || (host === "qoder" && event === "UserPromptSubmit");
    const key = keyOf(host, binding, id, cfg.v3?.epoch, store.get("hostGeneration", host));
    const prior = store.get<Session>("hostSession", key);
    if ((!prior && !start) || (prior && prior.cwd !== cwd)) return;
    if (input.private || input.scope === "private" || cfg.scopes.default === "private") {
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
    const accessHost = { ...permissions, chat: permissions.chat && limits.collect };
    function save(role: string, text: unknown, version: string, stream = "log") {
      if (
        !accessHost.chat ||
        typeof text !== "string" ||
        text.length > 64000 ||
        hardRestriction(text) ||
        /<(?:system|developer|environment_context|instructions|tool_result|pctx_bootstrap)|^# AGENTS.md/iu.test(
          text,
        )
      )
        return;
      const eventKey = keyOf(key, role, stream, version);
      if (store.get("hostSeen", eventKey)) return;
      store.put("hostSeen", eventKey, true);
      const match = keyOf(key, role, text);
      const counter = keyOf(match, stream);
      const count = (store.get<number>("hostCount", counter) ?? 0) + 1;
      store.put("hostCount", counter, count);
      const object = keyOf("hostMessage", host, id, role, version);
      const pair = keyOf(match, count);
      if (store.get("hostPair", pair)) return;
      store.put("hostPair", pair, object);
      if (store.get("hostMessage", object)) return;
      const registry = new Registry(store);
      const grant = limits.sync ? hostGrant(store, cfg, host, text) : undefined;
      const source = registry.register("agent", object, {
        rights: grant ? ["read", "retain", "publish"] : ["read", "retain"],
        target: grant ? targetOf(cfg) : "local",
        readers: [store.principal],
        until: Number.MAX_SAFE_INTEGER,
      });
      const revision = registry.revise(source.source, digest(text));
      const proof = registry.evidence(revision, text, version, undefined, {
        speaker: role,
        self: role === "assistant" ? "other" : "unknown",
      });
      store.put("hostMessage", object, {
        project: keyOf("project", store.scope, realpathSync(cwd)),
        parents,
        host,
        id,
        role,
        text,
        version,
        evidence: proof.key,
        turn: session.turn,
      });
      rememberObject(store, cfg, sourceName, parents.at(-2)!, "项目", basename(cwd), proof.key);
      rememberObject(store, cfg, sourceName, parents.at(-1)!, "会话", undefined, proof.key);
      if (grant) store.put("hostQueue", object, { object, grant });
      // Assistant output may contain retrieved summaries. Only an original user turn can support synthesis.
      const night = role === "user" && limits.sync && hostGrant(store, cfg, host, text, true);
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
      status = "对话关闭 / disabled";
    } else {
      const cursor = host === "cursor",
        agy = host === "antigravity";
      const prompt = agy
        ? ["PreInvocation", "Stop"].includes(event) &&
          keyOf(input.lastUserInput) !== session.initialPrompt
          ? input.lastUserInput
          : undefined
        : event === (cursor ? "beforeSubmitPrompt" : "UserPromptSubmit")
          ? input.prompt
          : undefined;
      const reply = cursor
        ? event === "afterAgentResponse"
          ? input.text
          : undefined
        : !agy && event === "Stop"
          ? input.last_assistant_message
          : undefined;
      const turn = input.generation_id ?? input.turn_id ?? input.prompt_id;
      if (typeof prompt === "string" && !citedBlock(input)) {
        const marker = keyOf(turn, prompt);
        if (marker !== session.prompt) {
          session.turn = keyOf(id, turn, marker);
          session.generation = typeof turn === "string" ? turn : undefined;
          session.answered = false;
          session.prompt = marker;
          save("user", prompt, marker, "event");
          delete session.proposal;
        }
      }
      if (
        typeof reply === "string" &&
        !input.error &&
        session.turn &&
        (!cursor || session.generation === turn)
      ) {
        delete session.proposal;
        save("assistant", reply, keyOf(turn ?? session.turn, reply), "event");
        session.answered = true;
      }
      if (agy) status = "仅用户输入，原生协议未提供可验证回复 / missing assistant";
      else if (session.turn)
        status = session.answered
          ? "正常，已配对可见事件 / paired"
          : "未收到可见回复 / awaiting reply";
      if (typeof file === "string" && ["codex", "claude", "qoder"].includes(host)) {
        try {
          tail(session, install, host, id, file, accessHost.chat, save, (text) =>
            store.hasDwsRevision(digest(text.trim())),
          );
          status =
            session.gap ??
            (session.pending
              ? "转录尚有未完成记录 / pending"
              : session.verifiedLog
                ? "正常 / active"
                : session.answered
                  ? status
                  : "转录格式待验证 / unverified");
        } catch {
          status = "异常，转录不可用，仅保留可信事件 / unavailable";
        }
      }
    }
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
          )
            status = "文档不在授权范围 / ignored";
        } catch {
          status = "异常，文档未登记 / rejected";
        }
    }
    store.put("hostSession", key, session);
    store.put("hostHealth", host, status);
    return { bootstrap: start && !prior && cfg.scopes.default === "default", status };
  });
}
