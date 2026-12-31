import { legacyHome } from "./legacy-home.ts";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDingtalkDwsPlugin,
  isMessageAllowedByTiers,
  type DwsCommandRunner,
  type DwsExecResult,
} from "../src/plugins/index.ts";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";
import { BailianLlmProvider } from "../src/adapters/llm/index.ts";

class MockDwsRunner implements DwsCommandRunner {
  readonly execCalls: string[][] = [];
  readonly spawnCalls: string[][] = [];
  emitLine?: (line: string) => void;
  emitStderr?: (chunk: string) => void;
  triggerExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
  stopCalls = 0;

  async exec(args: string[]): Promise<DwsExecResult> {
    this.execCalls.push(args);
    if (args[0] === "--version") {
      return { exitCode: 0, stdout: "dws 0.4.0", stderr: "" };
    }
    if (args[0] === "chat" && args[1] === "+recent-conversations") {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          data: {
            conversations: [
              { openConversationId: "cid_proj_a" },
              { openConversationId: "cid_unlisted_noise" },
              { openConversationId: "cid_spam" },
            ],
          },
        }),
        stderr: "",
      };
    }
    if (args[0] === "chat" && args[1] === "+at-me") {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ data: { messages: [] } }),
        stderr: "",
      };
    }
    if (args[0] === "chat" && args[1] === "+chat-messages") {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          data: {
            messages: [
              {
                id: "m1",
                senderNick: "PM",
                createAt: "2026-12-08T11:00:00Z",
                text: "确认使用新缓存方案",
                mentionsMe: true,
              },
              {
                id: "m2",
                senderNick: "Me",
                isSelf: true,
                createAt: "2026-12-08T11:01:00Z",
                text: "同意，今天合入。",
              },
            ],
          },
        }),
        stderr: "",
      };
    }
    if (args[0] === "minutes" && args[1] === "+search")
      return { exitCode: 0, stderr: "", stdout: JSON.stringify({ complete: true, minutes: [] }) };
    if (args[0] === "minutes" && args[1] === "get") {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          data: {
            title: "Q4 架构评审会",
            summary: "敲定 bailian-context 采用单包插件化架构。",
            decisions: ["核心引擎与 dingtalk-dws 解耦"],
            actionItems: ["周五前完成 Phase 3 单测"],
            fullText: "完整会议纪要正文...",
          },
        }),
        stderr: "",
      };
    }
    if (args[0] === "doc" && args[1] === "read") {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          data: { title: "接口规范文档", content: "# API Spec\nGET /v1/profile" },
        }),
        stderr: "",
      };
    }
    return { exitCode: 1, stdout: "", stderr: "unknown command" };
  }

  spawnEventStream(
    args: string[],
    handlers: {
      onLine: (line: string) => void;
      onStderr?: (chunk: string) => void;
      onExit: (code: number | null, signal: NodeJS.Signals | null) => void;
    },
  ) {
    this.spawnCalls.push(args);
    this.emitLine = handlers.onLine;
    this.emitStderr = handlers.onStderr;
    this.triggerExit = handlers.onExit;
    return {
      stop: async () => {
        this.stopCalls += 1;
      },
    };
  }
}

describe("Phase 3 builtin:dingtalk-dws plugin & official dws CLI contract", () => {
  const dirs: string[] = [];
  const makeHome = () => {
    const dir = mkdtempSync(join(tmpdir(), "pctx-dws-"));
    dirs.push(dir);
    return legacyHome(dir);
  };

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("routes credentialed legacy poll, retry, approval and Dream without implicit Chat Completions", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T03:00:00Z"));
    const home = makeHome();
    const runner = new MockDwsRunner();
    const base = runner.exec.bind(runner);
    const ok = (value: unknown) => ({ exitCode: 0, stderr: "", stdout: JSON.stringify(value) });
    const text = "original ".repeat(120);
    const document = "# Full document\n" + "details ".repeat(130);
    let changed = false;
    const createTime = "2026-12-10T02:59:30Z";
    runner.exec = async (args) => {
      if (args[1] === "message")
        return ok({
          success: true,
          result: {
            hasMore: false,
            conversationMessagesList: [
              {
                openConversationId: "room",
                singleChat: false,
                messages: [
                  {
                    openMessageId: "one",
                    createTime,
                    sender: "Me",
                    senderId: "employee",
                    content: text,
                  },
                  {
                    openMessageId: "two",
                    createTime,
                    sender: "Alice",
                    senderId: "other",
                    content: "https://alidocs.dingtalk.com/i/nodes/main",
                    metadata: { minutesId: "meeting" },
                  },
                ],
              },
              {
                openConversationId: "ignored",
                messages: [{ openMessageId: "hidden", createTime, content: "excluded" }],
              },
            ],
          },
        });
      if (args[0] === "drive") return ok({ result: { fileId: "main", extension: "adoc" } });
      if (args[0] === "doc")
        return ok({
          complete: true,
          status: "success",
          content: { result: { content: changed ? "modified" : document } },
        });
      if (args[0] === "minutes" && args[1] === "get")
        return ok({ result: { fullSummary: "Full minutes" } });
      if (args[1] === "+action-items") return ok({ complete: true, state: "known_empty" });
      return base(args);
    };
    const urls: string[] = [];
    const uploads: string[] = [];
    const writes: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      urls.push(url);
      if (url.endsWith("/add-async")) {
        writes.push(JSON.parse(init.body as string));
        return writes.length === 1
          ? new Response("retry", { status: 503 })
          : Response.json({ event_id: "accepted" });
      }
      if (url.endsWith("/chat/completions"))
        return Response.json({ choices: [{ message: { content: '{"summary":"explicit"}' } }] });
      if (url.includes("applyFileUploadLease"))
        return Response.json({
          data: {
            leaseId: "lease",
            param: { url: "https://oss.example.invalid/upload", headers: {} },
          },
        });
      if (init.method === "PUT") uploads.push(Buffer.from(init.body as Uint8Array).toString());
      return Response.json({ data: { fileId: "file", id: "job" } });
    });
    const bundle = createRuntimeBundle({
      home,
      blConfigPath: join(home, "missing"),
      builtinLoaders: { "builtin:dingtalk-dws": async () => createDingtalkDwsPlugin(runner) },
    });
    const cfg = bundle.engine.getConfig();
    Object.assign(cfg.bailian, {
      enabled: true,
      apiKey: "synthetic",
      workspaceId: "ws",
      knowledge: { indexId: "index" },
      memory: { userId: "owner", libraryId: "library", obsProjectId: "obs" },
    });
    cfg.plugins["dingtalk-dws"]!.config = {
      profile: "org:employee",
      subscriptions: ["all-direct"],
      tiers: { tier3Ignore: ["ignored"] },
      minutesAutoKb: ["room"],
    };
    bundle.engine.stateStore.saveConfig(cfg);
    const host = bundle.pluginHost;
    try {
      await host.setMode("dingtalk-dws", "poll");
      await host.enablePlugin("dingtalk-dws", { since: "2026-12-10T02:59:00Z" });
      await vi.advanceTimersByTimeAsync(1);
      expect(host.listPlugins()[0]?.lastPollAt).toBeUndefined();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(host.listPlugins()[0]?.lastPollAt).toBeTruthy();
      expect(writes).toHaveLength(2);
      expect(writes[1]).toEqual(writes[0]);
      expect(writes[1]).toMatchObject({
        user_id: "owner",
        memory_library_id: "library",
        project_ids: ["obs"],
        messages: [
          { role: "user", content: text },
          { role: "assistant", content: expect.stringContaining("Alice") },
        ],
        meta_data: {
          source: "dingtalk://chat/room",
          scope: "default",
          provenance: expect.stringContaining("other"),
        },
      });
      expect(writes[1]).not.toHaveProperty("custom_content");
      expect(writes[1]).not.toHaveProperty("project_id");
      expect(uploads).toEqual([expect.stringContaining("Full minutes")]);
      const items = bundle.governance.listInbox().items;
      expect(items).toHaveLength(1);
      changed = true;
      await expect(bundle.governance.approveInboxItem(items[0]!.id)).rejects.toThrow(/changed/);
      expect(uploads).toHaveLength(1);
      changed = false;
      await bundle.governance.approveInboxItem(items[0]!.id);
      expect(uploads[1]).toBe(document);
      bundle.engine.mdStore.appendDailyEntry({ text: "Local note", scope: "default" });
      const result = await bundle.dream.run({ dryRun: true });
      expect(result.applied.map((entry) => entry.id)).toEqual(["Entry"]);
      await bundle.llm.synthesizeMultiHop("question", []);
      await bundle.bailianMemory.extractChat(
        [{ id: "secret", text, sender: "me", timestamp: createTime, bucketId: "room" }],
        "private",
        "private",
        "account",
      );
      expect(writes).toHaveLength(2);
      const chats = () => urls.filter((url) => url.endsWith("/chat/completions"));
      expect(chats()).toHaveLength(0);
      const explicit = new BailianLlmProvider({
        transport: bundle.transport,
        getConfig: () => cfg,
        getBaseUrl: () => "https://example.invalid",
      });
      await explicit.summarizeBatch([]);
      expect(chats()).toHaveLength(1);
    } finally {
      await host.stopAll();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("commits live chat in batches of 50 and retries only the failed tail", async () => {
    const home = makeHome();
    const runner = new MockDwsRunner();
    const base = runner.exec.bind(runner);
    runner.exec = async (args) => {
      if (args[1] !== "+chat-messages") return base(args);
      return {
        exitCode: 0,
        stderr: "",
        stdout: JSON.stringify({
          messages: Array.from({ length: 51 }, (_, index) => ({
            messageId: "msg-" + index,
            sender: "Alice",
            senderId: "other",
            isSelf: false,
            createTime: "2026-12-10T03:00:00Z",
            text: "message " + index,
          })),
        }),
      };
    };
    const counts: number[] = [];
    const urls: string[] = [];
    const bundle = createRuntimeBundle({
      home,
      blConfigPath: join(home, "missing"),
      builtinLoaders: { "builtin:dingtalk-dws": async () => createDingtalkDwsPlugin(runner) },
      transport: {
        async requestJson<Result>(request: { url: string; body?: unknown }) {
          urls.push(request.url);
          counts.push((request.body as { messages: unknown[] }).messages.length);
          return (counts.length === 2 ? { success: false } : { event_id: "accepted" }) as Result;
        },
        async putRaw() {
          throw new Error("unexpected upload");
        },
      },
    });
    const cfg = bundle.engine.getConfig();
    Object.assign(cfg.bailian, {
      enabled: true,
      apiKey: "synthetic",
      workspaceId: "ws",
      memory: { userId: "owner", obsProjectId: "obs" },
    });
    cfg.plugins["dingtalk-dws"]!.config = { profile: "org:employee", tiers: { tier1: ["room"] } };
    bundle.engine.stateStore.saveConfig(cfg);
    const host = bundle.pluginHost;
    try {
      await host.enablePlugin("dingtalk-dws");
      runner.emitLine!(JSON.stringify({ eventType: "user_im_message_receive_at", cid: "room" }));
      await host.flushBucket("dingtalk-dws", "room");
      expect(host.listPlugins()[0]?.dirtyBuckets).toContain("room");
      await host.flushBucket("dingtalk-dws", "room");
      expect(host.listPlugins()[0]?.dirtyBuckets).toEqual([]);
      expect(counts).toEqual([50, 1, 1]);
      expect(urls.every((url) => url.endsWith("/memory/add-async"))).toBe(true);
    } finally {
      await host.stopAll();
    }
  });

  it("applies 3-tier conversation whitelist accurately", () => {
    const cfg = {
      tiers: {
        tier1: ["cid_core"],
        tier2Keywords: ["百炼", "memory"],
        tier3Ignore: ["cid_spam"],
      },
    };
    expect(isMessageAllowedByTiers("cid_spam", "@me 百炼", true, cfg)).toBe(false);
    expect(isMessageAllowedByTiers("cid_core", "lunch?", false, cfg)).toBe(true);
    expect(isMessageAllowedByTiers("cid_other", "讨论百炼架构", false, cfg)).toBe(true);
    expect(isMessageAllowedByTiers("cid_other", "随机闲聊", false, cfg)).toBe(false);
    expect(isMessageAllowedByTiers("cid_other", "随机闲聊", true, cfg)).toBe(true);
  });

  it("uses official dws flags, stderr ready, whole-second timestamps and targeted catch-up", async () => {
    const home = makeHome();
    const runner = new MockDwsRunner();
    const plugin = createDingtalkDwsPlugin(runner);

    const bundle = createRuntimeBundle({
      home,
      debounceMs: 60_000,
      maxEventsBeforeFlush: 1,
      builtinLoaders: {
        "builtin:dingtalk-dws": async () => plugin,
      },
    });

    const cfg = bundle.engine.getConfig();
    cfg.plugins["dingtalk-dws"]!.config = {
      profile: "default",
      tiers: {
        tier1: ["cid_proj_a"],
        tier2Keywords: ["百炼"],
        tier3Ignore: ["cid_spam"],
      },
      minutesAutoKb: [],
    };
    bundle.engine.stateStore.saveConfig(cfg);
    bundle.engine.stateStore.updateState((s) => {
      s.plugins["dingtalk-dws"] = { lastAliveAt: "2026-12-08T10:00:00.789Z" };
    });

    await bundle.pluginHost.enablePlugin("dingtalk-dws");
    expect(runner.spawnCalls[0]).toEqual([
      "event",
      "+listen-im",
      "-f",
      "ndjson",
      "--profile",
      "default",
    ]);

    // Ready signal on stderr triggers targeted catch-up ONLY for tier1 (NOT cid_unlisted_noise!)
    runner.emitStderr!("[event] ready\n");
    await new Promise((r) => setTimeout(r, 20));
    await bundle.engine.queue.drain();

    const chatCalls = runner.execCalls.filter((c) => c[0] === "chat" && c[1] === "+chat-messages");
    expect(chatCalls.length).toBe(1);
    const firstChatArgs = chatCalls[0]!;
    expect(firstChatArgs).toContain("--group");
    expect(firstChatArgs).toContain("cid_proj_a");
    expect(firstChatArgs).not.toContain("--conversation-id");
    // Verify whole-second ISO timestamps (no fractional .xxxZ)
    const startIdx = firstChatArgs.indexOf("--start");
    const endIdx = firstChatArgs.indexOf("--end");
    expect(firstChatArgs[startIdx + 1]).not.toMatch(/\.\d+Z$/);
    expect(firstChatArgs[endIdx + 1]).not.toMatch(/\.\d+Z$/);

    // 1. Calendar event -> 0-LLM direct rule write into active.md
    runner.emitLine!(
      JSON.stringify({
        eventType: "user_calendar_event_changed",
        id: "evt_cal_1",
        title: "架构评审",
        dueAt: "15:00",
      }),
    );

    // 2. AI minutes summary ready -> pulls minutes -> active.md + daily/
    runner.emitLine!(
      JSON.stringify({
        eventType: "minutes.summary_ready",
        minutesId: "min_99",
        cid: "cid_proj_a",
        title: "Q4 架构评审会",
      }),
    );

    await bundle.engine.queue.drain();

    const active = bundle.engine.mdStore.readActive();
    expect(active).toContain("架构评审");
    expect(active).toContain("周五前完成 Phase 3 单测");

    const qChat = await bundle.engine.query({ query: "新缓存方案", host: "claude-code" });
    expect(qChat.items.length).toBeGreaterThan(0);

    const qMin = await bundle.engine.query({ query: "Q4 架构评审会", host: "claude-code" });
    expect(qMin.items.length).toBeGreaterThan(0);

    // 3. Direct message bucket `user:<openId>` uses --open-dingtalk-id
    await plugin.pullMessages!(
      "user:ou_12345",
      "2026-12-08T10:00:00.500Z",
      "2026-12-08T10:00:00.500Z",
      {},
    );
    const dmCall = runner.execCalls.find((c) => c.includes("--open-dingtalk-id"));
    expect(dmCall).toBeDefined();
    expect(dmCall?.[dmCall.indexOf("--open-dingtalk-id") + 1]).toBe("ou_12345");
    // Equal start/end timestamps get bumped by +1s so end > start
    expect(dmCall?.[dmCall.indexOf("--start") + 1]).toBe("2026-12-08T10:00:00Z");
    expect(dmCall?.[dmCall.indexOf("--end") + 1]).toBe("2026-12-08T10:00:01Z");

    // 4. Lazy pointer resolution for dingtalk://doc/...
    const [docExpanded] = await bundle.engine.expand(["dingtalk://doc/node_doc_1"], {
      host: "claude-code",
    });
    expect(docExpanded?.found).toBe(true);
    expect(docExpanded?.content).toContain("GET /v1/profile");

    // 5. Graceful disable calls stop() -> SIGTERM
    await bundle.pluginHost.disablePlugin("dingtalk-dws");
    expect(runner.stopCalls).toBe(1);
  });

  it("backfills the selected DM once and accepts only that conversation on the sender stream", async () => {
    const runner = new MockDwsRunner();
    const plugin = createDingtalkDwsPlugin(runner);
    const bundle = createRuntimeBundle({
      home: makeHome(),
      builtinLoaders: { "builtin:dingtalk-dws": async () => plugin },
    });
    const cfg = bundle.engine.getConfig();
    cfg.plugins["dingtalk-dws"]!.config = {
      directChat: { userId: "peer", conversationId: "dm", since: "2026-12-08T10:00:00Z" },
    };
    bundle.engine.stateStore.saveConfig(cfg);
    await bundle.pluginHost.enablePlugin("dingtalk-dws");
    try {
      expect(runner.spawnCalls[0]).toEqual([
        "event",
        "+listen-im",
        "-f",
        "ndjson",
        "--kind",
        "sender",
        "--user",
        "peer",
      ]);
      runner.emitStderr!("[event] ready\n");
      await bundle.pluginHost.flushBucket("dingtalk-dws", "dm");
      const pulls = () => runner.execCalls.filter((c) => c.includes("+chat-messages"));
      expect(pulls()[0]).toEqual(
        expect.arrayContaining(["--user", "peer", "--start", "2026-12-08T10:00:00Z"]),
      );
      const message = { type: "user_im_message_receive_user", conversation_id: "dm" };
      runner.emitLine!(JSON.stringify({ ...message, conversation_id: "other" }));
      expect(bundle.pluginHost.listPlugins()[0]?.dirtyBuckets).toEqual([]);
      runner.emitLine!(JSON.stringify(message));
      expect(bundle.pluginHost.listPlugins()[0]?.dirtyBuckets).toEqual(["dm"]);
      await bundle.pluginHost.flushBucket("dingtalk-dws", "dm");
      expect(pulls()[1]).not.toContain("2026-12-08T10:00:00Z");
    } finally {
      await bundle.pluginHost.stopAll();
    }
  });

  it("subscribes to all incoming DMs and groups and processes unmentioned messages in both", async () => {
    const runner = new MockDwsRunner();
    const plugin = createDingtalkDwsPlugin(runner);
    const bundle = createRuntimeBundle({
      home: makeHome(),
      builtinLoaders: { "builtin:dingtalk-dws": async () => plugin },
    });
    const cfg = bundle.engine.getConfig();
    cfg.plugins["dingtalk-dws"]!.config = { subscriptions: ["all-messages"], profile: "employee" };
    bundle.engine.stateStore.saveConfig(cfg);
    await bundle.pluginHost.enablePlugin("dingtalk-dws");
    try {
      const direct = "user_im_message_receive_o2o_all";
      const group = "user_im_message_receive_group_all";
      expect(runner.spawnCalls).toEqual([
        ["event", "consume", direct, group, "--flatten", "-f", "ndjson", "--profile", "employee"],
      ]);
      runner.emitStderr!("[event] ready event_count=2\n");
      const timestamp = "2026-01-02T03:04:05Z";
      for (const [type, cid] of [
        [direct, "dm"],
        [group, "group"],
      ] as const) {
        runner.emitLine!(
          JSON.stringify({ type, conversation_id: cid, event_time: Date.parse(timestamp) }),
        );
      }
      expect(bundle.pluginHost.listPlugins()[0]?.dirtyBuckets.sort()).toEqual(["dm", "group"]);
      for (const cid of ["dm", "group"]) {
        await bundle.pluginHost.flushBucket("dingtalk-dws", cid);
        expect(
          runner.execCalls.some((args) => args.includes(cid) && args.includes(timestamp)),
        ).toBe(true);
      }
    } finally {
      await bundle.pluginHost.stopAll();
    }
  });

  it("polls all pages, retries incomplete windows after restart, and deduplicates across handover", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T11:00:00+08:00"));
    const home = makeHome();
    const runner = new MockDwsRunner();
    const original = runner.exec.bind(runner);
    let failPage = true;
    const pages: string[][] = [];
    const msgTime = "2026-12-10 11:00:05";
    runner.exec = async (args) => {
      if (args[1] === "+chat-messages")
        return {
          exitCode: 0,
          stderr: "",
          stdout: JSON.stringify({
            messages: [{ messageId: "msg1", createTime: msgTime, text: "unique first message" }],
          }),
        };
      if (args[1] !== "message") return original(args);
      pages.push(args);
      const second = args.includes("--cursor");
      if (second && failPage) return { exitCode: 1, stdout: "", stderr: "" };
      const id = second ? "second" : "first";
      const result = {
        hasMore: !second,
        nextCursor: second ? "" : "next",
        conversationMessagesList: [
          {
            openConversationId: id,
            title: id,
            messages: [
              {
                openMessageId: second ? "msg2" : "msg1",
                createTime: msgTime,
                content: `unique ${id} message`,
              },
            ],
          },
        ],
      };
      return { exitCode: 0, stderr: "", stdout: JSON.stringify({ success: true, result }) };
    };
    const bundle = createRuntimeBundle({
      home,
      builtinLoaders: { "builtin:dingtalk-dws": async () => createDingtalkDwsPlugin(runner) },
    });
    const cfg = bundle.engine.getConfig();
    cfg.plugins["dingtalk-dws"]!.config = { profile: "employee", subscriptions: ["all-messages"] };
    bundle.engine.stateStore.saveConfig(cfg);
    const host = bundle.pluginHost;
    try {
      expect((await host.setMode("dingtalk-dws", "poll")).enabled).toBe(false);
      await host.enablePlugin("dingtalk-dws");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(host.listPlugins()[0]?.status).toBe("degraded");
      expect(host.listPlugins()[0]?.lastPollAt).toBeUndefined();
      expect(pages[1]).toContain("next");
      await host.stopAll();
      failPage = false;
      await host.startAll();
      await vi.advanceTimersByTimeAsync(1);
      expect(host.listPlugins()[0]?.lastPollAt).toBeTruthy();
      expect(runner.spawnCalls).toHaveLength(0);
      const before = pages.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(pages.length).toBeGreaterThan(before);
      const switching = host.setMode("dingtalk-dws", "live");
      await vi.advanceTimersByTimeAsync(1);
      runner.emitStderr!("[event] ready event_count=2\n");
      expect((await switching).mode).toBe("live");
      runner.emitLine!(
        JSON.stringify({ type: "user_im_message_receive_group_all", conversation_id: "first" }),
      );
      await host.flushBucket("dingtalk-dws", "first");
      expect((await host.setMode("dingtalk-dws", "poll")).mode).toBe("poll");
      const failed = host.setMode("dingtalk-dws", "live");
      const rejected = expect(failed).rejects.toThrow("before handover");
      await vi.advanceTimersByTimeAsync(1);
      runner.triggerExit!(1, null);
      await rejected;
      expect(host.listPlugins()[0]?.mode).toBe("poll");
      const daily = readFileSync(join(home, "daily", "2026-12-10.md"), "utf8");
      expect(daily.match(/unique first message/g)).toHaveLength(1);
      expect(daily.match(/unique second message/g)).toHaveLength(1);
      await host.disablePlugin("dingtalk-dws");
      const afterDisable = pages.length;
      await vi.advanceTimersByTimeAsync(300_000);
      expect(pages.length).toBe(afterDisable);
      const resumedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
      await host.enablePlugin("dingtalk-dws");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(pages[afterDisable]).toContain(resumedAt);
    } finally {
      await host.stopAll();
      vi.useRealTimers();
    }
  });

  it("archives polled notices and shared minutes once per account, and resumes unfinished artifacts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T03:00:00Z"));
    const home = makeHome();
    const runner = new MockDwsRunner();
    const base = runner.exec.bind(runner);
    const calls: string[][] = [];
    let ready = false;
    const ok = (result: unknown) => ({ exitCode: 0, stderr: "", stdout: JSON.stringify(result) });
    runner.exec = async (args) => {
      if (args[0] === "profile") return ok({ currentProfile: "org:employee" });
      if (args[1] === "message")
        return ok({
          success: true,
          result: {
            hasMore: false,
            conversationMessagesList: [
              {
                openConversationId: "room",
                messages: [
                  {
                    openMessageId: "notification",
                    createTime: "2026-12-10T03:00:00Z",
                    content: {
                      card: { url: "https://shanji.dingtalk.com/app/transcribes/shared?from=chat" },
                    },
                    metadata: { minutesId: "notice-only" },
                  },
                ],
              },
            ],
          },
        });
      if (args[0] !== "minutes") return base(args);
      calls.push(args);
      const id = args[args.indexOf("--id") + 1];
      if (args[1] === "+search")
        return ok({
          complete: true,
          minutes: [
            { taskUuid: "shared", title: "周会" },
            { taskUuid: "list-only", title: "评审" },
          ],
        });
      if (args[1] === "get" && args[2] === "summary")
        return ok({
          success: true,
          result: {
            fullSummary: id === "notice-only" && !ready ? "" : "会议摘要 " + id,
            decisions: ["保留本地归档"],
          },
        });
      if (args[1] === "+action-items")
        return id === "shared" && !ready
          ? { exitCode: 1, stderr: "unavailable", stdout: "" }
          : ok({ complete: true, state: "ready", items: [{ content: "复核结果" }] });
      throw new Error("Unexpected DWS minutes request");
    };
    const bundle = createRuntimeBundle({
      home,
      builtinLoaders: { "builtin:dingtalk-dws": async () => createDingtalkDwsPlugin(runner) },
    });
    const host = bundle.pluginHost;
    const archived = () =>
      readdirSync(join(home, "sources"), { recursive: true, encoding: "utf8" })
        .filter((f) => f.endsWith(".md"))
        .map((f) => {
          const path = join(home, "sources", f);
          expect(statSync(path).mode & 0o777).toBe(0o600);
          return readFileSync(path, "utf8");
        });
    try {
      await host.setMode("dingtalk-dws", "poll");
      await host.enablePlugin("dingtalk-dws", { since: "2026-12-10T02:59:00Z" });
      await vi.advanceTimersByTimeAsync(1);
      expect(archived()).toHaveLength(2);
      expect(archived().join(" ")).toContain("行动项尚未读取");
      await host.stopAll();
      ready = true;
      await host.startAll();
      await vi.advanceTimersByTimeAsync(360_001);
      expect(archived()).toHaveLength(3);
      expect(archived().every((v) => v.includes("复核结果") && v.includes("保留本地归档"))).toBe(
        true,
      );
      expect(archived().join(" ")).toContain("会议摘要 notice-only");
      expect(calls.filter((a) => a[2] === "summary" && a.includes("list-only"))).toHaveLength(1);
      expect(calls.every((a) => a[a.indexOf("--profile") + 1] === "org:employee")).toBe(true);
      expect(runner.spawnCalls).toHaveLength(0);
    } finally {
      await host.stopAll();
      vi.useRealTimers();
    }
  });

  it("reads only group documents with the polling account, persists retries, and refreshes one local summary on reshare", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T03:00:00Z"));
    const home = makeHome();
    const runner = new MockDwsRunner();
    const base = runner.exec.bind(runner);
    const calls: string[][] = [];
    const ok = (value: unknown) => ({ exitCode: 0, stderr: "", stdout: JSON.stringify(value) });
    const url = (id: string) => "https://alidocs.dingtalk.com/i/nodes/" + id;
    const room = (cid: string, singleChat: boolean | undefined, refs: unknown[]) => ({
      openConversationId: cid,
      singleChat,
      messages: refs.map((content, i) => ({
        openMessageId: cid + i,
        createTime: "2026-12-10T03:00:00Z",
        content,
      })),
    });
    let forwarded = false;
    let attempts = 0;
    runner.exec = async (args) => {
      if (args[0] === "profile") return ok({ currentProfile: "org:employee" });
      if (args[1] === "message")
        return ok({
          success: true,
          result: {
            hasMore: false,
            conversationMessagesList: [
              room("dm", true, [url("dm-only")]),
              room("unknown", undefined, [url("unknown-only")]),
              room("group", false, [
                JSON.stringify({ card: { url: url("main") + "?token=not-stored" } }),
                url("denied"),
                url("spreadsheet"),
                url("alias"),
                "https://alidocs.dingtalk.com/i/p/unresolved",
                "https://example.com/post",
              ]),
              ...(forwarded
                ? [
                    room("other-group", false, [
                      "https://alidocs.dingtalk.com/document/preview?dentryKey=main",
                    ]),
                  ]
                : []),
            ],
          },
        });
      if (args[0] !== "drive" && args[0] !== "doc") return base(args);
      calls.push(args);
      const node = args[args.indexOf("--node") + 1]!;
      if (args[0] === "drive") {
        const id = node.split("/").pop()!;
        return ok({
          success: true,
          result: {
            fileId: id,
            extension: id === "spreadsheet" ? "axls" : id === "alias" ? "dlink" : "adoc",
            name: "Test document",
          },
        });
      }
      if (args[1] === "info")
        return ok({ result: { linkSourceInfo: { nodeId: "main", extension: "adoc" } } });
      if (node === "denied")
        return {
          exitCode: 1,
          stdout: "",
          stderr: JSON.stringify({ error: { category: "permission" } }),
        };
      if (node === "main" && ++attempts === 1)
        return { exitCode: 1, stdout: "", stderr: "timeout" };
      return ok({
        status: "success",
        complete: true,
        target: { canonicalId: node },
        content: {
          success: true,
          result: {
            title: "发布流程",
            revision: forwarded ? 2 : 1,
            content:
              "# 发布流程\n:::tip\n目标是分批发布。\n:::\n" +
              "冗余背景".repeat(200) +
              "。\n下一步验证" +
              (forwarded ? "新版本" : "旧版本") +
              "。",
          },
        },
      });
    };
    const bundle = createRuntimeBundle({
      home,
      builtinLoaders: { "builtin:dingtalk-dws": async () => createDingtalkDwsPlugin(runner) },
    });
    const host = bundle.pluginHost;
    const readSummary = () => {
      const files = readdirSync(join(home, "sources"), {
        recursive: true,
        encoding: "utf8",
      }).filter((f) => f.endsWith(".json"));
      expect(files).toHaveLength(1);
      const path = join(home, "sources", files[0]!);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      const raw = readFileSync(path, "utf8");
      expect(raw).not.toContain("not-stored");
      expect(raw).not.toContain("冗余背景".repeat(40));
      return JSON.parse(raw) as { revision: number; summary: string; sources: unknown[] };
    };
    try {
      await host.setMode("dingtalk-dws", "poll");
      await host.enablePlugin("dingtalk-dws", { since: "2026-12-10T02:59:00Z" });
      await vi.advanceTimersByTimeAsync(1);
      await host.stopAll();
      await host.startAll();
      await vi.advanceTimersByTimeAsync(60_001);
      expect(readSummary().sources).toHaveLength(2);
      forwarded = true;
      await vi.advanceTimersByTimeAsync(120_000);
      const archived = readSummary();
      expect(archived.sources).toHaveLength(3);
      expect(archived.revision).toBe(2);
      expect(archived.summary).toContain("验证新版本");
      expect(archived.summary).toContain("目标是分批发布");
      expect(archived.summary).not.toContain(":::");
      expect(calls.every((a) => a[a.indexOf("--profile") + 1] === "org:employee")).toBe(true);
      const reads = calls.filter((a) => a[1] === "+fetch");
      expect(reads.filter((a) => a.includes("denied"))).toHaveLength(1);
      expect(
        reads.filter((a) =>
          a.includes("https://alidocs.dingtalk.com/document/preview?dentryKey=main"),
        ),
      ).toHaveLength(1);
      expect(calls.flat().join(" ")).not.toMatch(/dm-only|unknown-only|unresolved|example.com/);
      expect(reads.flat()).not.toContain("spreadsheet");
    } finally {
      await host.stopAll();
      vi.useRealTimers();
    }
  });

  it("enforces strict dws 0/2/1 retry budget (retryable=false halts immediately with 0 retries)", async () => {
    const home = makeHome();
    const runner = new MockDwsRunner();
    const plugin = createDingtalkDwsPlugin(runner);

    const bundle = createRuntimeBundle({
      home,
      builtinLoaders: { "builtin:dingtalk-dws": async () => plugin },
    });
    const cfg = bundle.engine.getConfig();
    cfg.plugins["dingtalk-dws"]!.config = { reconnectBaseMs: 10 };
    bundle.engine.stateStore.saveConfig(cfg);

    await bundle.pluginHost.enablePlugin("dingtalk-dws");
    expect(runner.spawnCalls).toHaveLength(1);

    // Emit terminal error frame with retryable: false, then exit
    runner.emitLine!(JSON.stringify({ type: "error", retryable: false }));
    runner.triggerExit!(1, null);
    await new Promise((r) => setTimeout(r, 40));

    // Zero retries spawned! Plugin reports degraded instead of triggering 1h terminal_hold
    expect(runner.spawnCalls).toHaveLength(1);
    const status = bundle.pluginHost.listPlugins().find((p) => p.id === "dingtalk-dws");
    expect(status?.status).toBe("degraded");
    expect(status?.reason).toContain("0/2/1 budget");

    await bundle.pluginHost.stopAll();
  });
});
