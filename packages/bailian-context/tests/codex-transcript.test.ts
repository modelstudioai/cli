import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Catalog } from "../src/v3/store.ts";
import { manage, policy, type Install } from "../src/cli/agents.ts";
import { receive } from "../src/cli/session.ts";
import { createDefaultConfig } from "../src/shared/index.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  vi.unstubAllEnvs();
});
const row = (type: string, payload: object, timestamp = new Date().toISOString()) =>
  JSON.stringify({ type, payload, timestamp }) + "\n";
const start = (turn_id: string) => row("turn_context", { turn_id });
const completion = (
  thread_id: string,
  turn_id: string,
  role: string,
  text: string,
  extra: object = {},
) =>
  row("event_msg", {
    type: "item_completed",
    thread_id,
    turn_id,
    item: {
      id: randomUUID(),
      type: role === "user" ? "UserMessage" : "AgentMessage",
      phase: role === "assistant" ? "final_answer" : undefined,
      content: [{ type: role === "user" ? "text" : "Text", text }],
      ...extra,
    },
  });
it("pairs native completions on either side of a message across an upgrade without reopening history", () => {
  const { file, meta, send, store, texts, id, doctor } = fixture();
  writeFileSync(file, meta);
  send("SessionStart");
  appendFileSync(file, start("old") + message("user", "history") + start("one"));
  store.db.exec(
    "UPDATE records SET value=json_remove(value,'$.logGeneration') WHERE kind='hostSession'",
  );
  send("UserPromptSubmit", { turn_id: "one", prompt: "bluegreen" });
  appendFileSync(
    file,
    message("user", "", {
      content: [
        { type: "input_text", text: "blue" },
        { type: "input_text", text: "green" },
      ],
    }),
  );
  send("PostToolUse");
  expect(doctor().sessions[0].failure).toBe("unpaired");
  appendFileSync(
    file,
    completion(id, "one", "user", "bluegreen") +
      completion(id, "one", "assistant", "gold") +
      message("assistant", "gold"),
  );
  send("Stop", { turn_id: "one", last_assistant_message: "gold" });
  expect(doctor().sessions[0].transcript).toBe("active");
  expect(doctor().sessions[0].recoveredAt).toBeTruthy();
  expect(texts()).toEqual(["bluegreen", "gold"]);
});
it("uses an exact thread and final witness when the cursor skipped the prompt and Stop is absent", () => {
  const { file, meta, send, texts, id, doctor } = fixture();
  writeFileSync(file, meta + start("one") + message("user", "before"));
  send("SessionStart");
  appendFileSync(file, completion(id, "one", "assistant", "gold"));
  send("PostToolUse");
  expect(texts()).toEqual([]);
  appendFileSync(file, message("assistant", "gold"));
  send("PostToolUse");
  expect(texts()).toEqual(["gold"]);
  send("Stop", { turn_id: "one", last_assistant_message: "gold" });
  expect(doctor().sessions[0].transcript).toBe("active");
  expect(doctor().unresolved).toBe(0);
  appendFileSync(
    file,
    completion(randomUUID(), "two", "assistant", "foreign") +
      message("assistant", "foreign") +
      completion(id, "two", "assistant", "foreign", { private: true }) +
      completion(id, "two", "assistant", "foreign", { phase: "commentary" }) +
      completion(id, "two", "assistant", "other"),
  );
  send("PostToolUse");
  expect(doctor().sessions[0].failure).toBe("unpaired");
  expect(texts()).toEqual(["gold"]);
});
const message = (role: string, text: string, extra: object = {}) =>
  row("response_item", {
    type: "message",
    id: randomUUID(),
    role,
    phase: "final_answer",
    content: [{ type: role === "user" ? "input_text" : "output_text", text }],
    ...extra,
  });
function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "trace-")));
  const dir = join(home, "codex"),
    folder = join(dir, "sessions"),
    id = randomUUID();
  mkdirSync(folder, { recursive: true });
  vi.stubEnv("CODEX_HOME", dir);
  const cfg = createDefaultConfig(),
    store = new Catalog(home, "local", "local");
  const threads = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(
    join(dir, "state_5.sqlite"),
  );
  threads.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY,rollout_path TEXT,archived INTEGER,thread_source TEXT)",
  );
  cleanup.push(() => {
    threads.close();
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  manage(store, home, "connect", ["codex"]);
  const { token } = store.require<Install>("hostInstall", "codex");
  const file = join(folder, id + ".jsonl");
  const alt = join(folder, "rollout-2026-12-22T01-02-03-" + id + "_" + randomUUID() + ".jsonl");
  const map = (path: string) =>
    threads.prepare("INSERT OR REPLACE INTO threads VALUES(?,?,0,'user')").run(id, path);
  const meta = row("session_meta", { id, cwd: home });
  const send = (event: string, extra: object = {}, path = file) =>
    receive(
      store,
      cfg,
      "codex",
      token,
      event,
      { session_id: id, cwd: home, hook_event_name: event, transcript_path: path, ...extra },
      home,
    );
  const doctor = () => manage(store, home, "doctor", ["codex"])[0].diagnostics!;
  const texts = () =>
    store
      .all<{ text: string }>("hostMessage")
      .map((item) => item.text)
      .sort();
  return { file, alt, send, map, meta, texts, store, doctor, home, id, cfg, token };
}

it("requires a live thread mapping and session header, retains an error across sessions, recovers only on parsed data", () => {
  const { alt, send, map, meta, texts, doctor, home } = fixture();
  writeFileSync(alt, meta + message("user", "old"));
  send("SessionStart", {}, alt);
  expect(doctor().sessions[0].failure).toBe("thread_mapping");
  map(alt);
  writeFileSync(alt, row("session_meta", { id: randomUUID() }));
  send("PostToolUse", {}, alt);
  expect(doctor().sessions[0].failure).toBe("session_metadata");
  writeFileSync(alt, meta);
  send("PostToolUse", {}, alt);
  expect(doctor().unresolved).toBe(1);
  appendFileSync(alt, start("one") + message("user", "blue"));
  send("PostToolUse", {}, alt);
  expect(texts()).toEqual(["blue"]);
  expect(doctor().sessions[0].recoveredAt).toBeTruthy();
  map("elsewhere");
  send("UserPromptSubmit", { turn_id: "two", prompt: "green" }, alt);
  expect(texts()).toEqual(["blue", "green"]);
  send("SessionStart", { session_id: randomUUID(), transcript_path: null });
  expect(doctor().unresolved).toBe(1);
  expect(JSON.stringify(doctor())).not.toContain(home);
  expect(JSON.stringify(doctor())).not.toContain("green");
});

it("pairs both arrival orders by turn across response, event and completion, keeping repeated text in different turns", () => {
  const { file, meta, send, texts, store, cfg } = fixture();
  cfg.bailian.workspaceId = "example";
  Object.assign(cfg.bailian.knowledge, { indexId: "fake", agentId: "fake", categoryId: "fake" });
  writeFileSync(file, meta + start("old") + message("user", "before"));
  send("SessionStart");
  for (const turn_id of ["first", "second"]) {
    const user = message("user", "blue"),
      reply = message("assistant", "green");
    const lines =
      start(turn_id) +
      user +
      reply +
      row("event_msg", { type: "agent_message", phase: "final_answer", message: "green" }) +
      row("event_msg", { type: "task_complete", turn_id, last_agent_message: "green" });
    if (turn_id === "first") send("UserPromptSubmit", { turn_id, prompt: "blue" });
    appendFileSync(file, lines + lines);
    send("PostToolUse");
    send("UserPromptSubmit", { turn_id, prompt: "blue" });
    send("Stop", { turn_id, last_assistant_message: "green" });
  }
  expect(texts()).toEqual(["blue", "blue", "green", "green"]);
  expect(store.all("hostQueue")).toHaveLength(4);
  expect(store.all("evidence")).toHaveLength(4);
});

it("handles delayed creation, partial records and a missed prompt or final event without backfill", () => {
  const { file, meta, send, texts, doctor } = fixture();
  send("SessionStart");
  expect(doctor().sessions[0].failure).toBe("missing");
  writeFileSync(
    file,
    meta +
      row("event_msg", { type: "user_message", message: "old" }, "2000-01-01T00:00:00Z") +
      start("one") +
      message("user", "blue"),
  );
  send("Stop", { turn_id: "one", last_assistant_message: "green" });
  expect(texts()).toEqual(["blue", "green"]);
  send("UserPromptSubmit", { turn_id: "two", prompt: "pink" });
  appendFileSync(
    file,
    start("two") + message("user", "pink") + message("assistant", "gold").trimEnd(),
  );
  send("PostToolUse");
  expect(doctor().sessions[0].transcript).toBe("pending");
  appendFileSync(
    file,
    "\n" +
      start("three") +
      message("user", "yellow") +
      row("event_msg", { type: "task_complete", turn_id: "three", last_agent_message: "red" }),
  );
  send("PostToolUse");
  expect(texts()).toEqual(["blue", "gold", "green", "pink", "red", "yellow"]);
});

it("rejects foreign files, symlinks, hard links and discontinuous changes", () => {
  const { file, alt, meta, send, texts, map, doctor } = fixture();
  writeFileSync(file, meta + start("one") + message("user", "old"));
  send("SessionStart");
  map(alt);
  symlinkSync(file, alt);
  send("PostToolUse", {}, alt);
  expect(doctor().unresolved).toBe(1);
  rmSync(alt);
  linkSync(file, alt);
  send("PostToolUse", {}, alt);
  expect(doctor().sessions[0].failure).toBe("invalid_file");
  rmSync(alt);
  writeFileSync(alt, meta + start("two") + message("user", "wrong"));
  send("PostToolUse", {}, alt);
  expect(doctor().sessions[0].failure).toBe("continuity");
  copyFileSync(file, alt);
  appendFileSync(alt, start("three") + message("user", "valid"));
  send("PostToolUse", {}, alt);
  expect(texts()).toEqual(["valid"]);
  writeFileSync(alt, meta);
  send("PostToolUse", {}, alt);
  expect(doctor().sessions[0].failure).toBe("continuity");
  expect(texts()).toEqual(["valid"]);
});

it("filters private, injected, unpaired, tool, quoted, subagent, and nonfinal records and respects revoked collection", () => {
  const { file, meta, send, texts, store, cfg, doctor } = fixture();
  writeFileSync(file, meta);
  send("SessionStart");
  appendFileSync(
    file,
    message("assistant", "orphan") +
      start("one") +
      message("developer", "system") +
      message("assistant", "draft", { phase: "commentary" }) +
      message("user", "<environment_context>") +
      message("user", "password=hidden") +
      message("user", "private", { private: true }) +
      message("user", "side", { agent_id: "worker" }) +
      message("user", "quoted", { quoted_message: true }) +
      message("user", "tool", { content: [{ type: "tool_result", text: "hidden" }] }),
  );
  send("PostToolUse");
  expect(texts()).toEqual([]);
  expect(doctor().sessions[0].failure).toBe("unpaired");
  appendFileSync(
    file,
    start("protected") +
      message("user", "valid") +
      message("assistant", "hidden", { private: true }) +
      row("event_msg", {
        type: "task_complete",
        turn_id: "protected",
        last_agent_message: "hidden",
      }),
  );
  send("PostToolUse");
  expect(texts()).toEqual(["valid"]);
  policy(store, "codex", cfg, { chat: "off" });
  appendFileSync(file, start("two") + message("user", "off"));
  send("PostToolUse");
  policy(store, "codex", cfg, { chat: "on" });
  send("SessionStart");
  expect(texts()).toEqual(["valid"]);
});

it("baselines a pre-upgrade cursor and diagnoses conflicting IDs without replay", () => {
  const { file, meta, send, texts, store, doctor } = fixture();
  writeFileSync(file, meta);
  send("SessionStart");
  store.db.exec(
    "UPDATE records SET value=json_remove(value,'$.logGeneration') WHERE kind='hostSession'",
  );
  appendFileSync(file, start("old") + message("user", "old"));
  send("PostToolUse");
  expect(texts()).toEqual([]);
  appendFileSync(
    file,
    start("new") +
      message("user", "current", { id: "item" }) +
      start("other") +
      message("user", "conflict", { id: "item" }),
  );
  send("PostToolUse");
  expect(texts()).toEqual(["current"]);
  expect(doctor().sessions[0].failure).toBe("turn_conflict");
});
