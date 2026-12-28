import { mkdtemp, mkdir, realpath, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { ExitCode, BailianError, type LocalizedText } from "bailian-cli-core";
import memorySync, { memorySyncForPlatform } from "../src/commands/memory/sync.ts";
import { collectAgent, type Environment } from "../src/commands/memory/sync/agents.ts";
import { collectFiles } from "../src/commands/memory/sync/files.ts";
import { parseDocuments, splitDocument } from "../src/commands/memory/sync/text.ts";
import { readIdeMemory } from "../src/commands/memory/sync/qoder-ide.ts";

let root: string, home: string, project: string, system: Environment;
async function file(path: string, content: string | Buffer) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  return path;
}
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "bl-sync-")));
  home = join(root, "home");
  project = join(root, "测试 repo");
  await mkdir(join(project, ".git"), { recursive: true });
  await mkdir(join(project, "nested"));
  await mkdir(home);
  system = { home, cwd: join(project, "nested"), env: {}, platform: process.platform };
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

function runFixture(flags: Record<string, unknown>, dryRun = false) {
  const result = vi.fn(),
    requestJson = vi.fn();
  const run = () =>
    memorySync.run({
      flags: { userId: "entity", workspaceId: "fixture", ...flags },
      settings: { dryRun, output: "json" },
      client: { requestJson },
      output: { result },
      localize: (label: LocalizedText) => (typeof label === "string" ? label : label["en-US"]),
    } as unknown as Parameters<typeof memorySync.run>[0]);
  return { run, requestJson, result: () => result.mock.calls[0][0] };
}
describe("file and request planning", () => {
  test("S1 dry run and writes consume the same exact requests", async () => {
    const path = await file(
      join(project, "rule.MDC"),
      "\uFEFF---\r\nglobs: 'tests/**'\r\n---\r\nKeep tests independent.\r\n",
    );
    for (const option of [undefined, true, false]) {
      const extract = option === true;
      const flags = {
        file: path,
        libraryId: "library",
        projectId: "rule",
        ...(option === undefined ? {} : { extract: option }),
      };
      const preview = runFixture(flags, true);
      await preview.run();
      expect(preview.requestJson).not.toHaveBeenCalled();
      expect(preview.result().extract).toBe(extract);
      const [item] = preview.result().items;
      expect(item.line_start).toBe(4);
      const text = "globs: tests/**\nKeep tests independent.\n";
      expect(item.request).toEqual({
        user_id: "entity",
        memory_library_id: "library",
        ...(extract
          ? { project_ids: ["rule"], messages: [{ role: "user", content: text }] }
          : { project_id: "rule", custom_content: text }),
      });
      const execute = runFixture(flags);
      execute.requestJson
        .mockResolvedValueOnce({ request_id: "req", event_id: "ev" })
        .mockResolvedValueOnce({ events: [{ status: "SUCCEEDED" }] });
      await execute.run();
      expect(execute.requestJson.mock.calls[0][0].body).toEqual(item.request);
      expect(execute.result().items[0]).toMatchObject({ event_id: "ev", status: "completed" });
      expect(execute.result().items[0]).not.toHaveProperty("request");
    }
  });
  test("S2 recursive supported inputs, atomic JSONL, exclusions, junction", async () => {
    const input = join(root, "input");
    for (const [name, value] of Object.entries({
      "a.txt": "\uFEFFa\r\nb",
      ".nested/z.markdown": "topic",
      "a.MD": "md",
      "r.mdc": "plain",
      "n.json": '[{"memory":"one"},{"type":"memory","content":"two"}]',
      "n.jsonl": '{"memory":"x"}\n{"memory":"y"}',
      "bad.jsonl": '{"memory":"first"}\nbroken',
      "config.json": '{"content":"ignore"}',
      ".git/evil.txt": "wrong",
      "node_modules/no.md": "wrong",
      ".bailian/no.md": "wrong",
      "empty.md": "",
      "other.pdf": "skip",
    }))
      await file(join(input, name), value);
    await file(join(input, "legacy.txt"), Buffer.from("\uFEFF旧笔记", "utf16le"));
    await symlink(project, join(input, "loop"), process.platform === "win32" ? "junction" : "dir");
    const selected = await collectFiles({ path: input, directory: true });
    expect(selected.documents.map((doc) => doc.text)).toEqual([
      "topic",
      "md",
      "a\nb",
      "",
      "one",
      "two",
      "x",
      "y",
      "plain",
    ]);
    expect(selected.skipped.map((item) => item.source)).toEqual(
      expect.arrayContaining([
        ".git",
        ".bailian",
        "node_modules",
        "bad.jsonl",
        "config.json",
        "other.pdf",
        "loop",
      ]),
    );
    expect(selected.skipped).toContainEqual({
      source: "legacy.txt",
      reason: expect.stringContaining("UTF-8"),
    });
    await expect(collectFiles({ path: join(input, "legacy.txt") })).rejects.toThrow("UTF-8");
    await expect(collectFiles({ path: join(input, "bad.jsonl") })).rejects.toThrow("JSON");
    await expect(collectFiles({ path: join(input, "other.pdf") })).rejects.toThrow("Unsupported");
  });
  test("mixed-case excluded directories produce no Add requests", async () => {
    const input = join(root, "archive");
    const directories = [".GIT", "nested/Node_Modules", "nested/deeper/.BAILIAN"];
    for (const directory of directories) await file(join(input, directory, "note.md"), "ignored");

    const fixture = runFixture({ dir: input });
    await fixture.run();

    expect(fixture.requestJson).not.toHaveBeenCalled();
    expect(fixture.result().summary).toEqual({ planned_adds: 0, attempted_adds: 0 });
    expect(fixture.result().skipped).toEqual(
      directories.map((source) => ({ source, reason: "excluded" })),
    );
  });
  test("repeat explicit invocations resubmit the full plan and retain earlier successful receipts", async () => {
    const path = await file(
      join(root, "notes.jsonl"),
      '{"memory":"first"}\n{"memory":"second"}\n{"memory":"third"}',
    );
    for (let round = 0; round < 2; round++) {
      const fixture = runFixture({ file: path, extract: false });
      fixture.requestJson
        .mockResolvedValueOnce({ event_id: "one" })
        .mockResolvedValueOnce({
          events: [
            { status: "SUCCEEDED", result: [{ content: "first", memory_node_id: "node-1" }] },
          ],
        })
        .mockRejectedValueOnce(
          new BailianError("rejected", ExitCode.GENERAL, undefined, { api: { httpStatus: 403 } }),
        );
      await expect(fixture.run()).rejects.toThrow("rejected");
      const result = fixture.result();
      expect(result.summary).toEqual({ planned_adds: 3, attempted_adds: 2 });
      expect(result.items.map((item: ReceiptStatus) => item.status)).toEqual([
        "completed",
        "failed",
        "not_submitted",
      ]);
      expect(result.items[0].events[0].result).toEqual([{ memory_node_id: "node-1" }]);
    }
  });
  test("S5 preserve sentences, UTF-16 boundaries, and source order", () => {
    const parse = (text: string) =>
      splitDocument({ source: "test", line: 1, text, markdown: false }, false).map(
        (piece) => piece.content,
      );
    const long = "中".repeat(239) + "。" + "文".repeat(249) + "！" + "末".repeat(79) + "。";
    expect(parse(long).map((piece) => piece.length)).toEqual([490, 80]);
    for (const input of [
      "a".repeat(511),
      "a".repeat(512),
      "a".repeat(513),
      "字".repeat(511) + "🙂".repeat(511),
    ]) {
      const result = parse(input);
      expect(result.join("")).toEqual(input);
      expect(
        result.every(
          (piece) => piece.length <= 512 && !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(piece),
        ),
      ).toBe(true);
    }
  });
  test("S5 Setext heading, fenced pseudo-heading and oversized scope", () => {
    const text =
      "Title\n=====\n\n" +
      String.fromCharCode(96).repeat(3) +
      "\n# Fake\n" +
      "x".repeat(1050) +
      "\n" +
      String.fromCharCode(96).repeat(3);
    const doc = parseDocuments("note.md", text, ".md")[0];
    const result = splitDocument(doc, false);
    expect(result.slice(1).some((piece) => piece.content.startsWith("Title\n"))).toBe(true);
    expect(
      result.every((piece) => piece.content.length <= 512 && !piece.content.startsWith("Fake\n")),
    ).toBe(true);
    const extra = splitDocument({ ...doc, scope: "x".repeat(600), text: "entry" }, false);
    expect(extra.map((piece) => piece.content).join("")).toBe("x".repeat(600) + "entry");
  });
});
describe("source isolation and candidate discovery adapters", () => {
  test("S3 Codex selects a single version, and only consolidated memories", async () => {
    system.env.CODEX_HOME = join(home, "codex");
    const base = system.env.CODEX_HOME;
    await file(join(base, "memories/MEMORY.md"), "old");
    await file(join(base, "memories_v2/memory_summary.md"), "new");
    await file(join(base, "memories_v2/rollout_summaries/chat.md"), "omit");
    expect((await collectAgent("codex", system)).documents.map((doc) => doc.text)).toEqual(["old"]);
    await file(join(base, "config.toml"), '[memories]\nversion = "v2"');
    expect((await collectAgent("codex", system)).documents.map((doc) => doc.text)).toEqual(["new"]);
  });
  test("S3 workspace-scoped Qwen, Gemini and Antigravity", async () => {
    const key = system.platform === "win32" ? project.toLowerCase() : project;
    const hash = createHash("sha256").update(key).digest("hex").slice(0, 16);
    const dir = join(
      home,
      ".qwen/projects",
      key.replace(/[^a-z0-9]/gi, "-").slice(0, 120) + "-" + hash,
      "memory",
    );
    await file(join(dir, "pinned/fact.md"), "pinned");
    await file(join(dir, "MEMORY.md"), "index");
    expect((await collectAgent("qwen", system)).documents.map((doc) => doc.text)).toEqual([
      "pinned",
    ]);
    const gemini = join(home, ".gemini");
    await file(join(gemini, "projects.json"), JSON.stringify({ projects: { [key]: "local" } }));
    await file(join(gemini, "tmp/local/.project_root"), project);
    await file(join(gemini, "tmp/local/memory/n.md"), "accepted");
    await file(join(gemini, "tmp/local/memory/.inbox/draft.md"), "ignore");
    expect((await collectAgent("gemini", system)).documents.map((doc) => doc.text)).toEqual([
      "accepted",
    ]);
    await file(join(gemini, "tmp/local/.project_root"), root);
    await expect(collectAgent("gemini", system)).rejects.toThrow("unavailable");
    const rules = join(project, ".agents/rules");
    const valid = "---\ntrigger: glob\nglobs: '*.ts'\n---\n" + "a".repeat(750);
    await file(join(rules, "test.md"), valid);
    await file(join(rules, "nested/no.md"), valid);
    await file(join(rules, "bad.md"), "#invalid");
    const ag = await collectAgent("antigravity-rules", system);
    expect(ag.documents).toHaveLength(1);
    expect(ag.skipped[0].source).toBe("bad.md");
    expect(
      splitDocument(ag.documents[0], false).every((part) => part.content.includes("globs: *.ts")),
    ).toBe(true);
  });
  test("S3 explicit shared folders and ambiguous cross-project roots", async () => {
    const shared = join(root, "shared");
    await file(
      join(home, ".claude/settings.json"),
      JSON.stringify({ autoMemoryDirectory: shared }),
    );
    await file(join(shared, "MEMORY.md"), "- [topic](topic.md)");
    await file(join(shared, "topic.md"), "body");
    expect((await collectAgent("claude", system)).documents.map((doc) => doc.text)).toEqual([
      "body",
    ]);
    await file(
      join(home, ".openclaw/openclaw.json"),
      JSON.stringify({
        agents: {
          defaults: { workspace: root + "/other" },
          list: [{ id: "local", workspace: project }],
        },
      }),
    );
    await file(join(project, "MEMORY.md"), "only project");
    expect((await collectAgent("openclaw", system)).documents[0].text).toBe("only project");
    await expect(collectAgent("openclaw", { ...system, cwd: home })).rejects.toThrow("unavailable");
    for (const name of [".qwenworkcn", ".qwenwork"])
      await file(join(home, name, "awareness/main/MEMORY.md"), "test");
    await expect(collectAgent("qwenwork", system)).rejects.toThrow("unavailable");
  });
  test.each(["darwin", "win32", "linux"] as const)("public sources on %s", (platform) => {
    const command = memorySyncForPlatform(platform);
    expect(command.flags).not.toHaveProperty("agent");
    expect(command.flags).toHaveProperty("file");
    expect(command.flags).toHaveProperty("dir");
  });
  test("macOS Qoder topic reader", async () => {
    const base = join(home, ".qoder/projects", project.replace(/[^a-z0-9]/gi, "-"), "memory");
    await file(join(base, "MEMORY.md"), "[Topic](topic.md)");
    await file(join(base, "topic.md"), "keep");
    expect(
      (await collectAgent("qoder-app", { ...system, platform: "darwin" })).documents.map(
        (doc) => doc.text,
      ),
    ).toEqual(["keep"]);
    await expect(collectAgent("qoder-app", { ...system, platform: "win32" })).rejects.toThrow(
      "Unsupported",
    );
  });
  test("ambiguous legacy Qwen keys and redirected project rule directories require explicit selection", async () => {
    await file(
      join(home, ".qwen/projects", project.replace(/[^a-z0-9]/gi, "-"), "memory/legacy.md"),
      "unowned",
    );
    await expect(collectAgent("qwen", system)).rejects.toThrow("--file");
    const elsewhere = join(root, "elsewhere");
    await file(join(elsewhere, "rules/test.md"), "---\ntrigger: always_on\n---\nexternal");
    await symlink(
      elsewhere,
      join(project, ".agents"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(collectAgent("antigravity-rules", system)).rejects.toThrow("--file");
  });
  test("S3 IDE snapshots require a known source account and matching project", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const path = join(
      home,
      "Library/Application Support/Qoder/SharedClientCache/cache/db/local.db",
    );
    await mkdir(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    try {
      db.exec(
        "create table agent_memory (id integer primary key, user_id text,scope text,scope_id text,title text,content text,status text,type text)",
      );
      expect((await readIdeMemory(home, project)).documents).toEqual([]);
      const add = db.prepare(
        "insert into agent_memory values(NULL, ?, ?, ?, 'title','body', ?, ?)",
      );
      add.run("owner", "project", project, "active", "long_term_memory");
      add.run("second", "project", project, "active", "long_term_memory");
      add.run("owner", "global", project, "active", "long_term_memory");
      add.run("owner", "project", root, "active", "long_term_memory");
      add.run("owner", "project", project, "inactive", "long_term_memory");
      add.run("owner", "project", project, "active", "short_term_memory");
      await expect(readIdeMemory(home, project)).rejects.toThrow("account");
      expect((await readIdeMemory(home, project, "owner")).documents).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});
test.each(["missing-id", "partial", "network", "timeout", "interrupt", "unchanged"])(
  "S7 receipt and stop semantics: %s",
  async (mode) => {
    const path = await file(
      join(project, "a.json"),
      JSON.stringify([{ memory: "first" }, { memory: "second" }]),
    );
    const fixture = runFixture({ file: path, extract: false });
    if (mode === "missing-id") fixture.requestJson.mockResolvedValueOnce({ request_id: "known" });
    if (mode === "partial")
      fixture.requestJson.mockResolvedValueOnce({ event_id: "ev" }).mockResolvedValueOnce({
        events: [{ status: "SUCCEEDED" }, { status: "FAILED", message: "original" }],
      });
    if (mode === "network")
      fixture.requestJson.mockRejectedValueOnce(new BailianError("network", ExitCode.NETWORK));
    if (mode === "interrupt")
      fixture.requestJson.mockImplementationOnce(() => {
        process.emit("SIGINT");
        throw new Error("aborted");
      });
    if (mode === "timeout") {
      vi.useFakeTimers();
      fixture.requestJson
        .mockResolvedValueOnce({ event_id: "ev" })
        .mockResolvedValue({ events: [] });
      const promise = expect(fixture.run()).rejects.toMatchObject({ exitCode: ExitCode.TIMEOUT });
      await vi.waitFor(() => expect(fixture.requestJson).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(120001);
      await promise;
    } else if (mode === "unchanged") {
      fixture.requestJson.mockImplementation(({ method }) =>
        method === "POST" ? { event_id: "ev" } : { events: [{ status: "UNRECORDED" }] },
      );
      await fixture.run();
      expect(fixture.result().items.map((item: ReceiptStatus) => item.status)).toEqual([
        "unchanged",
        "unchanged",
      ]);
      return;
    } else await expect(fixture.run()).rejects.toThrow();
    expect(fixture.result().summary).toEqual({ planned_adds: 2, attempted_adds: 1 });
    expect(fixture.result().items[1].status).toBe("not_submitted");
    expect(fixture.result().items[0].status).toBe(mode === "partial" ? "failed" : "unconfirmed");
  },
);
type ReceiptStatus = { status: string };
