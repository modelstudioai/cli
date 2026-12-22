import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";
import { createDingtalkDwsPlugin, type DwsCommandRunner } from "../src/plugins/index.ts";

const id = "dingtalk-dws";
const profile = "org:synthetic";
const since = "2026-12-20T09:30:00Z";
const through = "2026-12-20T09:59:00Z";
const response = (value: unknown) => ({ exitCode: 0, stdout: JSON.stringify(value), stderr: "" });
const room = (cid: string, singleChat?: boolean) => ({
  openConversationId: cid,
  singleChat,
  messages: [
    {
      openMessageId: cid + "-msg",
      senderId: "synthetic",
      isSelf: true,
      createTime: through,
      content:
        cid +
        "-sample https://alidocs.dingtalk.com/i/nodes/" +
        cid +
        "?key=redacted https://shanji.dingtalk.com/transcribes/" +
        cid,
    },
  ],
});
let home: string;
let bundle: ReturnType<typeof createRuntimeBundle>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T10:00:00Z"));
  home = mkdtempSync(join(tmpdir(), "pctx-shadow-dws-"));
});
afterEach(async () => {
  await bundle?.pluginHost.stopAll();
  bundle?.archive?.close();
  vi.useRealTimers();
  rmSync(home, { recursive: true, force: true });
});
function setup(
  extra: Record<string, unknown> = {},
  mode: "readonly" | "shadow" = "shadow",
  enabled = true,
  cloud = false,
  auto = false,
  externalShare: boolean | null = false,
) {
  const initial = createRuntimeBundle({ home }).engine.stateStore;
  const cfg = initial.loadConfig();
  cfg.v3 = { tenant: "local", principal: "local", epoch: 1, detail: true, mode };
  if (cloud) {
    cfg.v3.cloud = "manual";
    cfg.models = { generation: "qwen-plus", classification: "decision-model" };
    cfg.route = { enabled: true, mode: "systemone", questionType: "choice" };
    cfg.split = {
      enabled: true,
      temperature: 0,
      maxFacts: 8,
      maxTokens: 512,
      enableThinking: false,
    };
    cfg.bailian.memory.libraryId = "lib";
    cfg.bailian.memory.obsProjectId = "obs";
    cfg.bailian.knowledge.agentId = "agent";
    cfg.bailian.knowledge.categoryId = "cat";
  }
  cfg.plugins[id] = {
    enabled,
    source: "builtin:dingtalk-dws",
    scope: "default",
    config: {
      profile,
      mode: "poll",
      subscriptions: ["all-messages"],
      ...extra,
    },
  };
  cfg.bailian.enabled = true;
  cfg.bailian.workspaceId = "synthetic";
  cfg.bailian.knowledge.indexId = "synthetic";
  cfg.bailian.memory.userId = "synthetic";
  if (!auto) delete cfg.dingtalkArchive;
  if (auto) {
    cfg.v3.automation = "auto";
    cfg.bailian.apiKey = "fixture";
    const on = { mode: "auto" as const, since: Date.parse(since) };
    cfg.dingtalkArchive =
      externalShare === null ? { ...on, groups: on, direct: on, documents: on, minutes: on } : on;
  }
  initial.saveConfig(cfg);
  initial.updateState((state) => {
    state.plugins[id] = { history: { profile, since, through } };
  });
  const send = vi.fn(async (content: string) => {
    throw Error("synthetic transport stopped at the content boundary: " + content.length);
  });
  const calls: string[][] = [];
  const runner: DwsCommandRunner = {
    spawnEventStream: () => {
      throw Error("no stream");
    },
    async exec(args) {
      calls.push(args);
      if (args[0] === "profile") return response({ currentProfile: "changed" });
      if (args[0] === "chat")
        return response({
          success: true,
          result: {
            hasMore: false,
            conversationMessagesList: [
              room("group", false),
              room("dm", true),
              room("ignored", false),
              room("unknown"),
            ],
          },
        });
      if (args[0] === "drive") return response({ result: { fileId: "group", extension: "adoc" } });
      if (args[0] === "doc")
        return response({
          status: "success",
          complete: true,
          canShareExternally: externalShare ?? undefined,
          content: { result: { content: "规范更新。" } },
        });
      if (args[1] === "+search") return response({ complete: true, minutes: [] });
      if (args[1] === "+action-items") return response({ complete: true, state: "known_empty" });
      if (args[0] === "minutes")
        return response({
          canShareExternally: externalShare ?? undefined,
          result: { summary: "会议结论" },
        });
      throw Error("unexpected");
    },
  };
  bundle = createRuntimeBundle({
    home,
    transport: {
      async requestJson<Result>(
        request: import("../src/adapters/bailian/client.ts").BailianHttpRequest,
      ) {
        if (request.url.endsWith("/applyFileUploadLease"))
          return {
            data: {
              leaseId: "fixture",
              param: { url: "https://synthetic.oss-cn-beijing.aliyuncs.com/upload" },
            },
          } as Result;
        return send(JSON.stringify(request.body)) as Promise<Result>;
      },
      putRaw: async (_url, data) => send(Buffer.from(data).toString()),
    },
    builtinLoaders: { "builtin:dingtalk-dws": async () => createDingtalkDwsPlugin(runner) },
  });
  return {
    send,
    calls,
    store: bundle.archive!.store,
    host: bundle.pluginHost,
    initial,
    history: () => initial.loadState().plugins[id]!.history as { through: string; since: string },
  };
}

it.each([true, false])(
  "resumes existing poll, keeps artifacts without any cloud requests (manual %s)",
  async (cloud) => {
    const { send, calls, store, host, history, initial } = setup(
      {
        tiers: { tier3Ignore: ["ignored"] },
        minutesAutoKb: ["group"],
      },
      "shadow",
      true,
      cloud,
    );
    expect(!!bundle.manual).toBe(cloud);
    const before = initial.loadConfig();
    await host.startAll();
    await vi.advanceTimersByTimeAsync(1);
    expect(host.listPlugins()[0]?.status).toBe("running");
    expect(calls[0]).toContain("2026-12-20T09:58:30Z");
    expect(history().since).toBe(since);
    expect(history().through).not.toBe(through);
    expect(store.all("message")).toHaveLength(2);
    expect(store.all("evidence")).toMatchObject([{ self: "self" }, { self: "self" }]);
    expect(store.all("source")).toMatchObject(
      Array(2).fill({ rights: ["read", "retain", "summary"], target: "local" }),
    );
    expect(store.all("artifact")).toHaveLength(2);
    expect(calls.filter((a) => a[0] === "doc")).toHaveLength(1);
    expect(calls.flat().join(" ")).not.toMatch(/ignored|unknown|dm-only|redacted/);
    expect(
      readdirSync(join(home, "sources"), { recursive: true, encoding: "utf8" }).filter((f) =>
        /\.(json|md)$/.test(f),
      ),
    ).toHaveLength(3);
    const daily = () => readFileSync(join(home, "daily", "2026-12-20.md"), "utf8");
    expect(daily()).toContain("group-sample");
    expect(daily()).toContain("dm-sample");
    expect(daily()).not.toMatch(/ignored|unknown-sample|redacted/);
    const first = daily();
    await host.reload();
    await vi.advanceTimersByTimeAsync(61000);
    expect(daily()).toBe(first);
    expect(store.all("message")).toHaveLength(2);
    expect(store.all("job")).toHaveLength(0);
    expect(initial.loadConfig()).toEqual(before);
    expect(initial.loadInbox().items).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
    await host.disablePlugin(id);
    const count = calls.length;
    await vi.advanceTimersByTimeAsync(61000);
    expect(calls).toHaveLength(count);
  },
);
it("direct targeting never imports other chats, account scans or group links", async () => {
  const { host, store, calls } = setup({
    directChat: { conversationId: "dm", userId: "synthetic" },
  });
  await host.startAll();
  await vi.advanceTimersByTimeAsync(1);
  expect(store.all("message")).toHaveLength(1);
  expect(store.all("artifact")).toHaveLength(0);
  expect(calls.every((a) => a[0] === "chat" || (a[0] === "minutes" && a[1] !== "+search"))).toBe(
    true,
  );
});
it("ignore wins over direct targeting", async () => {
  const { host, store } = setup({
    directChat: { conversationId: "dm", userId: "synthetic" },
    tiers: { tier3Ignore: ["dm"] },
  });
  await host.startAll();
  await vi.advanceTimersByTimeAsync(1);
  expect(store.all("message")).toHaveLength(0);
});
it("stops on default account change without resetting the saved cursor", async () => {
  const { host, calls, history } = setup({ profile: "default" });
  await host.startAll();
  await vi.advanceTimersByTimeAsync(1);
  expect(host.listPlugins()[0]?.status).toBe("degraded");
  expect(history().through).toBe(through);
  expect(calls.map((a) => a[0])).toEqual(["profile"]);
});
it("private subscription required; no new polls after a configuration change until reload", async () => {
  const { host, calls, store, initial, history } = setup({
    subscriptions: ["minutes"],
    tiers: { tier3Ignore: ["ignored"] },
  });
  await host.startAll();
  await vi.advanceTimersByTimeAsync(1);
  expect(store.all("message")).toHaveLength(1);
  const previous = history().through;
  const count = calls.length;
  const cfg = initial.loadConfig();
  cfg.plugins[id]!.enabled = false;
  initial.saveConfig(cfg);
  await vi.advanceTimersByTimeAsync(61000);
  expect(calls).toHaveLength(count);
  expect(history().through).toBe(previous);
});
it.each([
  ["readonly", true],
  ["shadow", false],
] as const)("does not start %s enabled=%s", async (mode, enabled) => {
  const { host, calls } = setup({}, mode, enabled);
  await host.startAll();
  await vi.advanceTimersByTimeAsync(1);
  expect(calls).toHaveLength(0);
});

it("uses only authorized new group documents and minutes, never signed links, old records or DM notices", async () => {
  const { host, send, history } = setup(
    { tiers: { tier3Ignore: ["ignored"] } },
    "shadow",
    true,
    true,
    true,
    true,
  );
  await host.startAll();
  await vi.advanceTimersByTimeAsync(1);
  expect(history().through).not.toBe(through);
  const calls = JSON.stringify(send.mock.calls);
  expect(send).toHaveBeenCalledTimes(2);
  expect(calls).toContain("会议结论");
  expect(calls).toContain("规范更新");
  expect(calls).not.toMatch(/qwen-plus|decision-model/u);
  expect(calls).not.toMatch(/redacted|dm-sample|ignored|unknown-sample|taskUuid|group-sample/);
  await vi.advanceTimersByTimeAsync(61000);
  expect(send).toHaveBeenCalledTimes(2);
});

it("keeps readable but unapproved third-party documents and minutes local", async () => {
  const { host, send, history } = setup(
    { tiers: { tier3Ignore: ["ignored"] } },
    "shadow",
    true,
    true,
    true,
    false,
  );
  await host.startAll();
  await vi.advanceTimersByTimeAsync(1);
  expect(history().through).not.toBe(through);
  expect(send).not.toHaveBeenCalled();
});

it.each(["documents", "minutes", "both", "neither"])(
  "explicit DM consent works without upstream positive flags (%s)",
  async (which) => {
    const { host, initial, send } = setup(
      { directChat: { conversationId: "dm", userId: "synthetic" } },
      "shadow",
      true,
      true,
      true,
      null,
    );
    const cfg = initial.loadConfig();
    if (which === "documents" || which === "neither") cfg.dingtalkArchive!.minutes!.mode = "local";
    if (which === "minutes" || which === "neither") cfg.dingtalkArchive!.documents!.mode = "local";
    initial.saveConfig(cfg);
    await host.startAll();
    await vi.advanceTimersByTimeAsync(1);
    const payload = JSON.stringify(send.mock.calls);
    expect(payload.includes("会议结论")).toBe(which === "minutes" || which === "both");
    expect(payload.includes("规范更新")).toBe(which === "documents" || which === "both");
    expect(payload).not.toMatch(/redacted|taskUuid|dm-sample/);
  },
);

it.each(["groups", "direct"])(
  "explicit DWS denials take precedence over %s consent",
  async (key) => {
    const { host, initial, send } = setup(
      { tiers: { tier3Ignore: ["ignored"] } },
      "shadow",
      true,
      true,
      true,
      false,
    );
    const cfg = initial.loadConfig();
    const on = { mode: "auto" as const, since: Date.parse(since) };
    const off = { ...on, mode: "local" as const };
    cfg.dingtalkArchive = {
      ...on,
      groups: key === "groups" ? on : off,
      direct: key === "direct" ? on : off,
      minutes: on,
      documents: on,
    };
    initial.saveConfig(cfg);
    await host.startAll();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).not.toHaveBeenCalled();
  },
);
