import { afterEach, it, expect, vi } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  renameSync,
  rmSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Catalog } from "../src/v3/store.ts";
import { finalizePending } from "../src/v3/originals.ts";
import { manage, policy, hosts, sharedSkill } from "../src/cli/agents.ts";
import { receive } from "../src/cli/session.ts";
import { createDefaultConfig } from "../src/shared/index.ts";
const clean: Array<() => void> = [];
function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "假 宿主 ")));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("CODEX_HOME", join(home, "自定义 Codex"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "自定义 Claude"));
  const store = new Catalog(home, "local", "local");
  clean.push(() => {
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  return { home, store, cfg: createDefaultConfig() };
}
afterEach(() => {
  clean.splice(0).forEach((dispose) => dispose());
  vi.unstubAllEnvs();
});
it.each(hosts)("installs %s, dispatches bound events and revokes stale hooks", (host) => {
  const { store, home, cfg } = fixture();
  manage(store, home, "connect", [host]);
  const { dir, token } = store.require<{ dir: string; token: string }>("hostInstall", host);
  const path = join(dir, ["claude", "qoder"].includes(host) ? "settings.json" : "hooks.json");
  const config = readFileSync(path, "utf8");
  expect(config).toContain("pctx hook agent --host " + host + " --binding " + token);
  manage(store, home, "connect", [host]);
  expect(readFileSync(path, "utf8")).toBe(config);
  const id = "session-123";
  function payload(cwd: string, session: string, event: string) {
    if (host === "antigravity")
      return {
        cwd,
        conversationId: session,
        rootConversationId: session,
        hookEventName: event,
        workspacePaths: [cwd],
      };
    if (host === "cursor")
      return {
        workspace_roots: [cwd],
        conversation_id: session,
        generation_id: "generation-123",
        hook_event_name: event,
      };
    return { cwd, session_id: session, hook_event_name: event };
  }
  const send = (event: string, extra = {}, binding = token) =>
    receive(store, cfg, host, binding, event, { ...payload(home, id, event), ...extra }, home);
  const start = host === "cursor" ? "sessionStart" : "SessionStart";
  const stop = host === "cursor" ? "stop" : "Stop";
  expect(send(start, {}, "forged")).toBeUndefined();
  expect(send(start, { cwd: dir })).toBeUndefined();
  expect(send(stop)).toBeUndefined();
  expect(send(start)?.bootstrap).toBe(true);

  const project = realpathSync(mkdtempSync(join(tmpdir(), "project-")));
  clean.push(() => rmSync(project, { recursive: true, force: true }));
  cfg.documents = { agent: "auto", attachments: "local", since: 0 };
  cfg.bailian.workspaceId = "synthetic";
  Object.assign(cfg.bailian.knowledge, {
    categoryId: "category",
    indexId: "index",
    agentId: "agent",
  });
  const file = join(project, "report.md");
  writeFileSync(file, "synthetic report");
  const dispatch = (name: string, extra = {}) =>
    receive(
      store,
      cfg,
      host,
      token,
      name,
      { ...payload(project, "session-456", name), ...extra },
      project,
    );
  dispatch(start);
  const change =
    host === "cursor"
      ? { file_path: file, edits: [{}] }
      : host === "antigravity"
        ? {
            toolCall: { id: "call-1", name: "write_to_file", args: { TargetFile: file } },
            result: "Written",
            error: "",
          }
        : host === "codex"
          ? {
              tool_name: "apply_patch",
              tool_input: { command: "*** Add File: report.md" },
              tool_response: "Success. Updated the following files:\nA report.md\n",
            }
          : {
              tool_name: "Write",
              tool_input: { file_path: file },
              tool_response: "File written successfully",
            };
  for (const attempt of [1, 2]) {
    dispatch(host === "cursor" ? "afterFileEdit" : "PostToolUse", change);
    expect(store.all("agentPending"), String(attempt)).toHaveLength(1);
  }
  expect(finalizePending(store, cfg, home, project, "report.md", true).state).toBe("review");
  writeFileSync(file, "changed");
  expect(() => finalizePending(store, cfg, home, project, "report.md", true)).toThrow();
  const edit =
    host === "codex"
      ? {
          tool_name: "apply_patch",
          tool_input: { command: "*** Update File: report.md" },
          tool_response: "Success. Updated the following files:\nM report.md\n",
        }
      : host === "antigravity"
        ? {
            toolCall: { name: "replace_file_content", args: { TargetFile: file } },
            result: "Updated",
          }
        : host === "cursor"
          ? change
          : { ...change, tool_name: "Edit" };
  dispatch(host === "cursor" ? "afterFileEdit" : "PostToolUse", edit);
  expect(finalizePending(store, cfg, home, project, "report.md", true).state).toBe("review");
  expect(store.all("agentPending")).toHaveLength(1);
  const question =
    host === "cursor"
      ? "beforeSubmitPrompt"
      : host === "antigravity"
        ? "PreInvocation"
        : "UserPromptSubmit";
  send(
    question,
    host === "antigravity"
      ? { lastUserInput: "公开问题", invocationNum: 0, initialNumSteps: 0 }
      : { prompt: "公开问题" },
  );
  for (const attempt of [1, 2]) {
    if (host === "cursor") send("afterAgentResponse", { text: "公开回复" });
    const result = send(
      stop,
      host === "antigravity"
        ? {
            lastUserInput: "公开问题",
            fullyIdle: true,
            executionNum: 0,
            terminationReason: "NO_TOOL_CALL",
          }
        : host === "cursor"
          ? { status: "completed" }
          : { last_assistant_message: "公开回复" },
    );
    expect(result?.status, String(attempt)).toContain(
      host === "antigravity" ? "missing assistant" : "paired",
    );
  }
  send(stop, { last_assistant_message: "token=secret" });
  const expected = host === "antigravity" ? 1 : 2;
  expect(store.all("hostMessage")).toHaveLength(expected);
  expect(store.all("evidence")).toHaveLength(expected);
  expect(store.all<{ self: string }>("evidence").every((proof) => proof.self !== "self")).toBe(
    true,
  );
  policy(store, host, cfg, { chat: "off", mode: "local" });
  send(stop, { last_assistant_message: "关闭" });
  manage(store, home, "disconnect", [host]);
  expect(() => finalizePending(store, cfg, home, project, "report.md", true)).toThrow();
  expect(send(start)).toBeUndefined();
  expect(readFileSync(path, "utf8")).not.toContain(token);
  expect(store.all("hostMessage")).toHaveLength(expected);
});
it("tails only new complete Codex events, rebases after truncation and rejects unrelated files", () => {
  const { store, home, cfg } = fixture();
  manage(store, home, "connect", ["codex"]);
  const { dir, token } = store.require<{ dir: string; token: string }>("hostInstall", "codex");
  const folder = join(dir, "sessions");
  mkdirSync(folder);
  const file = join(folder, "session-123.jsonl");
  const line = (message: string) =>
    JSON.stringify({ type: "event_msg", payload: { type: "user_message", message } }) + "\n";
  writeFileSync(file, line("历史"));
  const send = (name: string, path = file) =>
    receive(
      store,
      cfg,
      "codex",
      token,
      name,
      { cwd: home, session_id: "session-123", hook_event_name: name, transcript_path: path },
      home,
    );
  send("SessionStart");
  appendFileSync(file, line("新增").trimEnd());
  send("Stop");
  expect(store.all("hostMessage")).toHaveLength(0);
  appendFileSync(file, "\n" + line("password=hidden"));
  send("Stop");
  send("Stop");
  writeFileSync(file, line("轮转"));
  send("Stop");
  appendFileSync(file, line("第二条"));
  send("Stop");
  expect(send("Stop", join(home, "session-123.jsonl"))?.status).toContain("异常");
  expect(
    store
      .all<{ text: string }>("hostMessage")
      .map((row) => row.text)
      .sort(),
  ).toEqual(["新增", "第二条"].sort());
});
it.each(["qoder", "claude"])(
  "binds %s JSONL, pairs events, resumes partial writes and reports gaps",
  (host) => {
    const { home, store, cfg } = fixture();
    const root = join(home, "授权 日志");
    mkdirSync(root);
    manage(store, home, "connect", [host], root);
    const { token } = store.require<{ token: string }>("hostInstall", host);
    const id = "session-678";
    const file = join(root, id + ".jsonl");
    const row = (uuid: string, type: string, content: unknown, extra = {}) =>
      JSON.stringify({
        type,
        uuid,
        sessionId: id,
        cwd: home,
        timestamp: new Date().toISOString(),
        message: { role: type, content },
        ...extra,
      }) + "\n";
    writeFileSync(file, row("before", "user", "接入前"));
    const dispatch = (event: string, extra = {}, catalog = store) =>
      receive(
        catalog,
        cfg,
        host,
        token,
        event,
        { cwd: home, hook_event_name: event, session_id: id, transcript_path: file, ...extra },
        home,
      );
    dispatch("SessionStart");
    dispatch("UserPromptSubmit", { prompt: "问题" });
    appendFileSync(
      file,
      row("first", "user", "问题") +
        row("noise", "user", [{ type: "tool_result", content: "secret" }]) +
        row("alien", "user", "他人", { sessionId: "different" }) +
        row("reply", "assistant", [
          { type: "thinking", thinking: "hidden" },
          { type: "text", text: "回复" },
        ]).trimEnd(),
    );
    expect(dispatch("Stop", { last_assistant_message: "回复" })?.status).toContain("pending");
    const restarted = new Catalog(home, "local", "local");
    clean.unshift(() => restarted.close());
    appendFileSync(file, "\n");
    dispatch("Stop", {}, restarted);
    expect(store.all("hostMessage")).toHaveLength(2);
    renameSync(file, file + ".1");
    writeFileSync(
      file,
      row("old", "user", "旧记录", { timestamp: "2000-01-01T00:00:00Z" }) +
        row("first", "user", "问题") +
        row("new", "user", "新增"),
    );
    expect(dispatch("Stop")?.status).toContain("rotation gap");
    writeFileSync(file, row("truncated", "user", "截断后"));
    dispatch("Stop", {}, restarted);
    expect(
      store
        .all<{ text: string }>("hostMessage")
        .map((entry) => entry.text)
        .sort(),
    ).toEqual(["问题", "回复", "新增", "截断后"].sort());
    const forged = join(home, id + ".jsonl");
    writeFileSync(forged, row("forged", "user", "越界"));
    expect(dispatch("Stop", { transcript_path: forged })?.status).toContain("unavailable");
    expect(store.all("hostMessage")).toHaveLength(4);
  },
);
it("keeps shared Skill fallback host-bound and caps private scope overrides", () => {
  const { store, home, cfg } = fixture();
  const dir = join(home, "共享 Skill");
  const [file] = sharedSkill(dir);
  expect(readFileSync(file, "utf8")).toContain("--host <current-host>");
  expect(sharedSkill(dir)).toEqual([]);
  policy(store, "cursor", cfg, { chat: "off", documents: "off" });
  expect(policy(store, "cursor", cfg)).toMatchObject({ chat: false, documents: false });
  expect(policy(store, "cursor", cfg, { inherit: true }).override).toEqual({});
  cfg.scopes.default = "private";
  expect(policy(store, "cursor", cfg, { chat: "on", documents: "on", mode: "auto" })).toMatchObject(
    { chat: false, documents: false },
  );
});

it.each(hosts)("recalls same project once for %s and respects recall off", (host) => {
  const { store, home, cfg } = fixture();
  manage(store, home, "connect", [host]);
  const { token } = store.require<{ token: string }>("hostInstall", host);
  const send = (event: string, text?: string) =>
    receive(
      store,
      cfg,
      host,
      token,
      event,
      {
        cwd: home,
        session_id: "session-123",
        conversation_id: "session-123",
        conversationId: "session-123",
        hook_event_name: event,
        hookEventName: event,
        prompt: text,
        lastUserInput: text,
        generation_id: "generation-" + text?.length,
      },
      home,
    );
  send(host === "cursor" ? "sessionStart" : "SessionStart");
  const promptEvent =
    host === "antigravity"
      ? "PreInvocation"
      : host === "cursor"
        ? "beforeSubmitPrompt"
        : "UserPromptSubmit";
  const prompt = (text: string) => send(promptEvent, text);
  prompt("Atlas 默认使用单列导出");
  expect(prompt("Atlas 上次的导出规则是什么")?.recall).toContain("单列导出");
  expect(prompt("Atlas 导出报错")?.recall).toBeUndefined();
  policy(store, host, cfg, { recall: "off" });
  expect(prompt("Atlas 历史规则")?.recall).toBeUndefined();
});
it("preflights all destinations and preserves third-party hooks", () => {
  const { home, store } = fixture();
  mkdirSync(join(home, ".cursor"));
  const file = join(home, ".cursor", "hooks.json");
  writeFileSync(file, "broken");
  expect(() => manage(store, home, "connect", hosts)).toThrow();
  expect(store.all("hostInstall")).toEqual([]);
  writeFileSync(file, JSON.stringify({ hooks: { stop: [{ command: "third-party" }] } }));
  manage(store, home, "connect", hosts);
  manage(store, home, "disconnect", hosts);
  expect(JSON.parse(readFileSync(file, "utf8")).hooks.stop).toEqual([{ command: "third-party" }]);
});

it.each(hosts)("previews without writing and clamps %s permissions", (host) => {
  const { store, cfg } = fixture();
  cfg.v3!.automation = "local";
  const flags = { chat: "off", mode: "auto", documents: "on" };
  const planned = policy(store, host, cfg, flags, true);
  expect(planned).toMatchObject({ chat: false, mode: "local", documents: false });
  expect(store.get("hostRevision", host)).toBeUndefined();
  expect(policy(store, host, cfg).override).toEqual({});
  expect(policy(store, host, cfg, flags)).toEqual(planned);
  const revision = store.get("hostRevision", host);
  expect(policy(store, host, cfg, { inherit: true }, true).override).toEqual({});
  expect(policy(store, host, cfg)).toEqual(planned);
  cfg.scopes.default = "private";
  expect(policy(store, host, cfg, { inherit: true })).toMatchObject({
    override: {},
    chat: false,
    documents: false,
  });
  expect(store.get("hostRevision", host)).not.toEqual(revision);
});

it.each(hosts)("rechecks the global ceiling for %s without overwriting its override", (host) => {
  const { store, cfg } = fixture();
  cfg.bailian.enabled = true;
  cfg.bailian.workspaceId = "synthetic";
  Object.assign(cfg.bailian.knowledge, { categoryId: "fake", agentId: "fake", indexId: "fake" });
  cfg.documents = { agent: "auto", attachments: "local", since: 0 };
  Object.assign(cfg.v3!, { cloud: "manual", automation: "auto", mode: "shadow" });
  const flags = { mode: "auto", chat: "on", documents: "on" };
  expect(policy(store, host, cfg, flags)).toMatchObject({ mode: "auto", documents: true });
  for (const mode of ["manual", "search", "local"] as const) {
    cfg.v3!.automation = mode;
    expect(policy(store, host, cfg)).toMatchObject({ mode, documents: false, override: flags });
  }
  cfg.v3!.automation = "auto";
  cfg.scopes.default = "private";
  expect(policy(store, host, cfg)).toMatchObject({ documents: false, chat: false });
});
