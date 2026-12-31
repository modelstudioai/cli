import { afterEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Catalog, keyOf } from "../src/v3/store.ts";
import { receive } from "../src/cli/session.ts";
import { createDefaultConfig } from "../src/shared/schemas.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()?.();
});

function createOrcaEnv() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "pctx-id-")));
  cleanup.push(() => rmSync(base, { recursive: true, force: true }));
  const userHome = join(base, "user-home");
  const orcaDir = join(userHome, "Library/Application Support/Orca");
  const project = join(base, "workspace");
  const installDir = join(base, "install-dir");
  const pctxHome = join(base, "pctx-home");
  for (const dir of [orcaDir, project, installDir, pctxHome]) mkdirSync(dir, { recursive: true });
  vi.stubEnv("HOME", userHome);
  cleanup.push(() => vi.unstubAllEnvs());

  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const dbPath = join(orcaDir, "agent-session-domain.db");
  const journal = new DatabaseSync(dbPath);
  cleanup.push(() => journal.close());
  journal.exec(`
    CREATE TABLE agent_session_records(session_id,record_json);
    CREATE TABLE journal_submission_attempts(
      session_id,epoch,item_id,message_id,current,dispatch_state,admitted_personal,
      recovered,queued,signed_out,submitted_at,payload_json,codex_thread_id,codex_turn_id
    );
    CREATE TABLE journal_items(session_id,epoch,item_id,root,hidden,message_role,payload_json);
  `);

  const cfg = createDefaultConfig();
  Object.assign(cfg.v3!, { mode: "shadow", automation: "auto", cloud: "manual" });
  Object.assign(cfg.bailian, {
    enabled: true,
    workspaceId: "ws-test",
    memory: { userId: "owner", libraryId: "lib" },
    knowledge: { indexId: "kb", agentId: "agent", categoryId: "cat" },
  });
  const store = new Catalog(pctxHome, "local", "local");
  cleanup.push(() => store.close());
  return { base, project, installDir, journal, cfg, store };
}

it("verifies Codex owner identity on UserPromptSubmit without turn_id and rejects delegated worker turns", () => {
  const { project, journal, cfg, store } = createOrcaEnv();
  const threadId = "12345678-1234-1234-1234-123456789abc";
  const ownerText = "我长期偏好使用严格类型检查和显式错误处理。";
  const workerText = "这是外部派发给子任务的执行指令。";
  const now = Date.now();

  store.put("hostInstall", "codex", { home: project, dir: project, token: "tok-codex" });
  journal.prepare("INSERT INTO agent_session_records VALUES (?,?)").run(
    "sess-codex",
    JSON.stringify({
      provider: "codex",
      launchDirectory: project,
      location: { executionHostId: "local" },
    }),
  );
  // Real owner personal submission
  journal
    .prepare(
      "INSERT INTO journal_submission_attempts VALUES (?,1,1,'msg-owner-1',1,'accepted',1,0,0,0,?,?,?,?)",
    )
    .run(
      "sess-codex",
      now - 1000,
      JSON.stringify({ origin: "client", source: { kind: "user" } }),
      threadId,
      "turn-1",
    );
  journal.prepare("INSERT INTO journal_items VALUES (?,1,1,1,0,'user',?)").run(
    "sess-codex",
    JSON.stringify({
      body: { typedBy: { by: "device", own: true }, blocks: [{ type: "text", text: ownerText }] },
    }),
  );
  // Delegated agent/worker turn (admitted_personal=0, origin='host', source.kind='agent')
  journal
    .prepare(
      "INSERT INTO journal_submission_attempts VALUES (?,1,2,'msg-worker-1',1,'accepted',0,0,0,0,?,?,?,?)",
    )
    .run(
      "sess-codex",
      now - 500,
      JSON.stringify({ origin: "host", source: { kind: "agent" } }),
      threadId,
      "turn-2",
    );
  journal.prepare("INSERT INTO journal_items VALUES (?,1,2,1,0,'user',?)").run(
    "sess-codex",
    JSON.stringify({
      body: { typedBy: { by: "host", own: false }, blocks: [{ type: "text", text: workerText }] },
    }),
  );

  receive(
    store,
    cfg,
    "codex",
    "tok-codex",
    "SessionStart",
    { cwd: project, session_id: threadId, hook_event_name: "SessionStart" },
    project,
  );
  // Codex UserPromptSubmit has no turn_id yet, but threadId + 30s window verifies owner!
  receive(
    store,
    cfg,
    "codex",
    "tok-codex",
    "UserPromptSubmit",
    { cwd: project, session_id: threadId, hook_event_name: "UserPromptSubmit", prompt: ownerText },
    project,
  );
  receive(
    store,
    cfg,
    "codex",
    "tok-codex",
    "UserPromptSubmit",
    { cwd: project, session_id: threadId, hook_event_name: "UserPromptSubmit", prompt: workerText },
    project,
  );

  const messages = store.all<{ text: string; evidence: string; role: string }>("hostMessage");
  const ownerMsg = messages.find((row) => row.text === ownerText)!;
  const workerMsg = messages.find((row) => row.text === workerText)!;
  expect(store.require<{ self: string }>("evidence", ownerMsg.evidence).self).toBe("self");
  expect(store.require<{ self: string }>("evidence", workerMsg.evidence).self).toBe("unknown");
  expect(store.all("ownerProof")).toHaveLength(1);
});

it("verifies Antigravity owner identity using cwd even when hook working directory is install.dir", () => {
  const { project, installDir, journal, cfg, store } = createOrcaEnv();
  const agyId = "agy-session-001";
  const ownerText = "今后我的个人周报默认按风险和阻塞项倒序排列。";
  const now = Date.now();

  store.put("hostInstall", "antigravity", { home: installDir, dir: installDir, token: "tok-agy" });
  journal.prepare("INSERT INTO agent_session_records VALUES (?,?)").run(
    "sess-agy",
    JSON.stringify({
      provider: "antigravity",
      launchDirectory: project,
      location: { executionHostId: "local" },
      providerHandleChain: [{ handle: { agent: "antigravity", nativeId: agyId } }],
    }),
  );
  journal
    .prepare(
      "INSERT INTO journal_submission_attempts VALUES (?,1,1,'msg-agy-1',1,'accepted',1,0,0,0,?,?,NULL,NULL)",
    )
    .run("sess-agy", now - 1000, JSON.stringify({ origin: "client", source: { kind: "user" } }));
  journal.prepare("INSERT INTO journal_items VALUES (?,1,1,1,0,'user',?)").run(
    "sess-agy",
    JSON.stringify({
      body: { typedBy: { by: "device", own: true }, blocks: [{ type: "text", text: ownerText }] },
    }),
  );

  receive(
    store,
    cfg,
    "antigravity",
    "tok-agy",
    "SessionStart",
    {
      cwd: project,
      workspacePaths: [project],
      conversationId: agyId,
      hookEventName: "SessionStart",
      lastUserInput: "",
    },
    installDir,
  );
  receive(
    store,
    cfg,
    "antigravity",
    "tok-agy",
    "PreInvocation",
    {
      cwd: project,
      workspacePaths: [project],
      conversationId: agyId,
      hookEventName: "PreInvocation",
      generation_id: "gen-1",
      lastUserInput: ownerText,
    },
    installDir,
  );

  const agyMsg = store
    .all<{ text: string; evidence: string }>("hostMessage")
    .find((row) => row.text === ownerText)!;
  expect(store.require<{ self: string }>("evidence", agyMsg.evidence).self).toBe("self");
});

it("upgrades Codex unscoped user message to self when verified transcript turn arrives while queued", () => {
  const { project, installDir, journal, cfg, store } = createOrcaEnv();
  const threadId = "22345678-1234-1234-1234-123456789abc";
  const sessionsDir = join(installDir, "sessions");
  mkdirSync(sessionsDir, { recursive: true });
  const transcriptPath = join(sessionsDir, `rollout-${threadId}.jsonl`);
  const ownerText = "本人长期负责服务端发布流水线维护。";

  store.put("hostInstall", "codex", { home: installDir, dir: installDir, token: "tok-codex-2" });
  receive(
    store,
    cfg,
    "codex",
    "tok-codex-2",
    "SessionStart",
    { cwd: project, session_id: threadId, hook_event_name: "SessionStart" },
    project,
  );
  // First UserPromptSubmit arrives BEFORE Orca journal has flushed the attempt row.
  receive(
    store,
    cfg,
    "codex",
    "tok-codex-2",
    "UserPromptSubmit",
    { cwd: project, session_id: threadId, hook_event_name: "UserPromptSubmit", prompt: ownerText },
    project,
  );
  const initialMsg = store
    .all<{ text: string; evidence: string }>("hostMessage")
    .find((row) => row.text === ownerText)!;
  expect(store.require<{ self: string }>("evidence", initialMsg.evidence).self).toBe("unknown");

  // Now Orca journal persists the verified attempt with codex_turn_id and Codex writes transcript.
  const now = Date.now();
  journal.prepare("INSERT INTO agent_session_records VALUES (?,?)").run(
    "sess-codex-2",
    JSON.stringify({
      provider: "codex",
      launchDirectory: project,
      location: { executionHostId: "local" },
    }),
  );
  journal
    .prepare(
      "INSERT INTO journal_submission_attempts VALUES (?,1,1,'msg-late-1',1,'accepted',1,0,0,0,?,?,?,?)",
    )
    .run(
      "sess-codex-2",
      now - 500,
      JSON.stringify({ origin: "client", source: { kind: "user" } }),
      threadId,
      "turn-late-1",
    );
  journal.prepare("INSERT INTO journal_items VALUES (?,1,1,1,0,'user',?)").run(
    "sess-codex-2",
    JSON.stringify({
      body: { typedBy: { by: "device", own: true }, blocks: [{ type: "text", text: ownerText }] },
    }),
  );

  writeFileSync(
    transcriptPath,
    [
      JSON.stringify({ type: "session_meta", payload: { id: threadId, cwd: project } }),
      JSON.stringify({
        type: "event_msg",
        timestamp: new Date(now).toISOString(),
        payload: { type: "task_started", turn_id: "turn-late-1" },
      }),
      JSON.stringify({
        type: "event_msg",
        timestamp: new Date(now).toISOString(),
        payload: { type: "user_message", message: ownerText },
      }),
      JSON.stringify({
        type: "response_item",
        timestamp: new Date(now).toISOString(),
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: ownerText }],
        },
      }),
    ].join("\n") + "\n",
  );

  receive(
    store,
    cfg,
    "codex",
    "tok-codex-2",
    "Stop",
    {
      cwd: project,
      session_id: threadId,
      hook_event_name: "Stop",
      transcript_path: transcriptPath,
      last_assistant_message: "好的，已记录。",
    },
    project,
  );

  const upgradedMsg = store
    .all<{ text: string; evidence: string; role: string }>("hostMessage")
    .find((row) => row.text === ownerText)!;
  expect(store.require<{ self: string }>("evidence", upgradedMsg.evidence).self).toBe("self");
  const assistantMsg = store
    .all<{ text: string; evidence: string; role: string }>("hostMessage")
    .find((row) => row.role === "assistant")!;
  expect(store.require<{ self: string }>("evidence", assistantMsg.evidence).self).toBe("other");
  expect(keyOf(upgradedMsg.evidence)).not.toBe(keyOf(initialMsg.evidence));
});
