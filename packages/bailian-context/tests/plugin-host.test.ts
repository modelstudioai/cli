import { legacyHome } from "./legacy-home.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defineContextPlugin, type PluginHostContext } from "../src/plugins/index.ts";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";

describe("Phase 3 PluginHost hot-plug, isolation, debounce, race safety & URI pointer routing", () => {
  const dirs: string[] = [];
  const makeHome = () => {
    const dir = mkdtempSync(join(tmpdir(), "pctx-plugin-host-"));
    dirs.push(dir);
    return legacyHome(dir);
  };

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("supports hot enable/disable, dirty bucket threshold flush, inbox routing, and graceful pointer fallback", async () => {
    const home = makeHome();
    let capturedHost: PluginHostContext | undefined;
    let stopCalled = 0;
    let doctorOk = true;

    const fakePlugin = defineContextPlugin({
      id: "demo-chat",
      version: "1.0.0",
      schemes: ["demochat"],
      doctor: async () => ({
        ok: doctorOk,
        details: doctorOk ? ["ok"] : ["missing cli"],
      }),
      start: async (host) => {
        capturedHost = host;
      },
      stop: async () => {
        stopCalled += 1;
      },
      pullMessages: async (bucketId) => [
        {
          id: "m1",
          bucketId,
          sender: "Alice",
          timestamp: "2026-12-08T10:00:00Z",
          text: "这是最终定稿的 API 手册，大家以此为准。",
          attachments: [{ name: "api-final.pdf", uri: "demochat://file/f1" }],
        },
        {
          id: "m2",
          bucketId,
          sender: "Me",
          isSelf: true,
          timestamp: "2026-12-08T10:01:00Z",
          text: "收到，我来跟进接口验证。",
        },
      ],
      resolvePointer: async (uri) => ({
        title: "Demo Doc",
        text: `Live content resolved from ${uri}`,
      }),
    });

    const bundle = createRuntimeBundle({
      home,
      debounceMs: 60_000,
      maxEventsBeforeFlush: 2,
      builtinLoaders: {
        "builtin:demo-chat": async () => fakePlugin,
      },
    });

    bundle.pluginHost.addExternalPlugin("demo-chat", "builtin:demo-chat", "default");

    // Doctor failure blocks enable
    doctorOk = false;
    await expect(bundle.pluginHost.enablePlugin("demo-chat")).rejects.toThrow(
      /doctor check failed/,
    );

    // Enable succeeds when doctor passes
    doctorOk = true;
    const status = await bundle.pluginHost.enablePlugin("demo-chat");
    expect(status.enabled).toBe(true);
    expect(status.status).toBe("running");
    expect(status.schemes).toEqual(["demochat"]);
    expect(capturedHost).toBeDefined();

    // Pointer resolution works while plugged in
    const [resolved] = await bundle.engine.expand(["demochat://doc/123"], { host: "claude-code" });
    expect(resolved?.found).toBe(true);
    expect(resolved?.content).toContain("demochat://doc/123");

    // 2 dirty signals hit maxEventsBeforeFlush -> triggers pullMessages -> daily + inbox kb_candidate
    capturedHost!.markDirty("room_1", { bucketName: "Core Project" });
    capturedHost!.markDirty("room_1", { atMe: true });
    await bundle.engine.queue.drain();

    const queryRes = await bundle.engine.query({ query: "API 手册", host: "claude-code" });
    expect(queryRes.items.length).toBeGreaterThan(0);

    const inbox = bundle.governance.listInbox();
    expect(
      inbox.items.some(
        (i) =>
          i.kind === "kb_candidate" &&
          i.title === "api-final.pdf" &&
          i.trust === "external_untrusted",
      ),
    ).toBe(true);

    // Unplug (disable) -> calls stop(), preserves historical daily memory, degrades pointer gracefully
    const disabled = await bundle.pluginHost.disablePlugin("demo-chat");
    expect(disabled.enabled).toBe(false);
    expect(disabled.status).toBe("stopped");
    expect(stopCalled).toBe(1);

    const [afterDisable] = await bundle.engine.expand(["demochat://doc/123"], {
      host: "claude-code",
    });
    expect(afterDisable?.found).toBe(false);
    expect(afterDisable?.message).toContain("No enabled source plugin");

    // Historical memory remains queryable even after unplugging
    const historyRes = await bundle.engine.query({ query: "API 手册", host: "claude-code" });
    expect(historyRes.items.length).toBeGreaterThan(0);
  });

  it("preserves dirty=true when a new event arrives concurrently while flushBucket is pulling messages", async () => {
    const home = makeHome();
    let capturedHost: PluginHostContext | undefined;
    let injectedConcurrentEvent = false;

    const racePlugin = defineContextPlugin({
      id: "race-chat",
      version: "1.0.0",
      doctor: async () => ({ ok: true, details: [] }),
      start: async (host) => {
        capturedHost = host;
      },
      pullMessages: async (bucketId) => {
        // Simulate a new message arriving AFTER pullMessages snapshot started!
        if (!injectedConcurrentEvent && capturedHost) {
          injectedConcurrentEvent = true;
          capturedHost.markDirty(bucketId, { atMe: true });
        }
        return [
          {
            id: "m_initial",
            bucketId,
            sender: "Alice",
            timestamp: "2026-12-08T10:00:00Z",
            text: "First batch message.",
          },
        ];
      },
    });

    const bundle = createRuntimeBundle({
      home,
      debounceMs: 60_000,
      maxEventsBeforeFlush: 5,
      builtinLoaders: { "builtin:race-chat": async () => racePlugin },
    });

    bundle.pluginHost.addExternalPlugin("race-chat", "builtin:race-chat", "default");
    await bundle.pluginHost.enablePlugin("race-chat");

    capturedHost!.markDirty("room_race");
    await bundle.pluginHost.flushBucket("race-chat", "room_race");

    // Because 1 new event arrived mid-flush, room_race MUST remain dirty with eventCount=1!
    const summary = bundle.pluginHost.listPlugins().find((p) => p.id === "race-chat");
    expect(summary?.dirtyBuckets).toContain("room_race");
    await bundle.pluginHost.stopAll();
  });

  it("isolates plugin crashes so broken plugins become degraded without crashing core queries", async () => {
    const home = makeHome();
    const brokenPlugin = defineContextPlugin({
      id: "broken-src",
      version: "0.1.0",
      doctor: async () => ({ ok: true, details: [] }),
      start: async () => {
        throw new Error("boom on start");
      },
    });

    const bundle = createRuntimeBundle({
      home,
      builtinLoaders: { "builtin:broken-src": async () => brokenPlugin },
    });
    bundle.pluginHost.addExternalPlugin("broken-src", "builtin:broken-src", "default");
    const summary = await bundle.pluginHost.enablePlugin("broken-src");
    expect(summary.status).toBe("degraded");
    expect(summary.reason).toContain("boom on start");

    // Core local workflow stays 100% healthy
    await bundle.engine.curate({
      kind: "wiki",
      title: "Healthy",
      text: "Core still works.",
      scope: "default",
    });
    const q = await bundle.engine.query({ query: "Core still works", scope: "default" });
    expect(q.items).toHaveLength(1);
  });
});
