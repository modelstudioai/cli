import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDingtalkDwsPlugin,
  isMessageAllowedByTiers,
  type DwsCommandRunner,
  type DwsExecResult,
} from "../src/plugins/index.ts";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";

class MockDwsRunner implements DwsCommandRunner {
  readonly execCalls: string[][] = [];
  emitLine?: (line: string) => void;
  triggerExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
  stopCalls = 0;

  async exec(args: string[]): Promise<DwsExecResult> {
    this.execCalls.push(args);
    if (args[0] === "--version") {
      return { exitCode: 0, stdout: "dws 0.3.0", stderr: "" };
    }
    if (args[0] === "chat" && args[1] === "+recent-conversations") {
      return {
        exitCode: 0,
        stdout: JSON.stringify([{ conversationId: "cid_proj_a" }, { conversationId: "cid_spam" }]),
        stderr: "",
      };
    }
    if (args[0] === "chat" && args[1] === "+chat-messages") {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          messages: [
            {
              id: "m1",
              sender: "PM",
              timestamp: "2026-12-08T11:00:00Z",
              text: "确认使用新缓存方案",
              mentionsMe: true,
            },
            {
              id: "m2",
              sender: "Me",
              isSelf: true,
              timestamp: "2026-12-08T11:01:00Z",
              text: "同意，今天合入。",
            },
          ],
        }),
        stderr: "",
      };
    }
    if (args[0] === "minutes" && args[1] === "get") {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          title: "Q4 架构评审会",
          summary: "敲定 bailian-context 采用单包插件化架构。",
          decisions: ["核心引擎与 dingtalk-dws 解耦"],
          actionItems: ["周五前完成 Phase 3 单测"],
          fullText: "完整会议纪要正文...",
        }),
        stderr: "",
      };
    }
    if (args[0] === "doc" && args[1] === "read") {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ title: "接口规范文档", content: "# API Spec\nGET /v1/profile" }),
        stderr: "",
      };
    }
    return { exitCode: 1, stdout: "", stderr: "unknown command" };
  }

  spawnEventStream(
    _args: string[],
    handlers: {
      onLine: (line: string) => void;
      onExit: (code: number | null, signal: NodeJS.Signals | null) => void;
    },
  ) {
    this.emitLine = handlers.onLine;
    this.triggerExit = handlers.onExit;
    return {
      stop: async () => {
        this.stopCalls += 1;
      },
    };
  }
}

describe("Phase 3 builtin:dingtalk-dws plugin", () => {
  const dirs: string[] = [];
  const makeHome = () => {
    const dir = mkdtempSync(join(tmpdir(), "pctx-dws-"));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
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

  it("handles calendar direct write, dirty IM pull, AI minutes landing, doc pointer resolve, and graceful stop", async () => {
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

    await bundle.pluginHost.enablePlugin("dingtalk-dws");
    expect(runner.emitLine).toBeDefined();

    // Ready frame
    runner.emitLine!(JSON.stringify({ type: "ready" }));

    // 1. Calendar event -> 0-LLM direct rule write into active.md
    runner.emitLine!(
      JSON.stringify({
        eventType: "user_calendar_event_changed",
        id: "evt_cal_1",
        title: "架构评审",
        dueAt: "15:00",
      }),
    );

    // 2. Spam group ignored; Tier 1 group marks dirty -> triggers pullMessages (two-way!)
    runner.emitLine!(JSON.stringify({ eventType: "im.message", cid: "cid_spam", text: "noise" }));
    runner.emitLine!(
      JSON.stringify({
        eventType: "im.message",
        cid: "cid_proj_a",
        conversationName: "项目A",
        text: "确认使用新缓存方案",
        mentionsMe: true,
      }),
    );

    // 3. AI minutes summary ready -> pulls minutes -> active.md + daily/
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
});
