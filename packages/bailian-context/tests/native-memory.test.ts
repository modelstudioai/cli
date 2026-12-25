import { startDaemonServer } from "../src/daemon/server.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it, expect, vi } from "vitest";
import { createRuntimeBundle, type RuntimeBundle } from "../src/runtime-bundle.ts";
import {
  applySetupPatch,
  type BailianTransport,
  type BailianHttpRequest,
} from "../src/adapters/bailian/index.ts";
import { targetOf } from "../src/v3/permissions.ts";
import { fields, instruction } from "../src/v3/memory-rules.ts";
import { runCli } from "../src/cli/main.ts";
import { pctxEntry } from "../src/v3/meter.ts";
type Obj = Record<string, unknown>;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  vi.restoreAllMocks();
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "native-")),
    home = join(root, "pctx"),
    file = join(root, "note.md");
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const log: BailianHttpRequest[] = [],
    projects: Obj[] = [],
    templates: Obj[] = [],
    libs: Obj[] = [];
  const state = {
    timeout: false,
    lose: false,
    empty: false,
    fail: false,
    pending: false,
    version: 1,
    other: false,
  };
  const transport: BailianTransport = {
    putRaw: async () => {
      throw Error("unexpected_upload");
    },
    async requestJson<T>(r: BailianHttpRequest): Promise<T> {
      log.push(r);
      const path = new URL(r.url).pathname;
      const body = r.body as Obj;
      const write = r.method === "POST";
      if (path.endsWith("/chat/completions")) {
        const original = (body.messages as { content: string }[])[1]!.content;
        return { choices: [{ message: { content: JSON.stringify([[original, original]]) } }] } as T;
      }
      if (path.endsWith("/systemone"))
        return {
          answers: { subject: { choice: "S" }, route: { choice: "B", confidence: 0.99 } },
        } as T;
      if (path.endsWith("/libraries")) {
        if (write) {
          libs.push({ ...body, memory_library_id: "lib" });
          return libs[0] as T;
        }
        return { memory_libraries: libs } as T;
      }
      if (path.endsWith("/memory_projects")) {
        if (write) {
          const row = { ...body, project_id: "p" + projects.length };
          projects.push(row);
          return row as T;
        }
        return {
          memory_projects: projects.map(({ project_id, name }) => ({ project_id, name })),
        } as T;
      }
      if (path.includes("/memory_projects/")) {
        expect(r.method).toBe("GET");
        expect(new URL(r.url).searchParams.get("memory_library_id")).toBe("lib");
        return projects.find(
          (p) => p.project_id === decodeURIComponent(path.split("/").pop()!),
        ) as T;
      }
      if (path.endsWith("/profile_schemas")) {
        if (write) {
          if (state.lose) throw Error("timeout");
          const row = { ...body, profile_schema_id: "s" + templates.length };
          templates.push(row);
          return row as T;
        }
        return {
          profile_schemas: templates.map((t) => ({
            name: t.name,
            profile_schema_id: t.profile_schema_id,
          })),
        } as T;
      }
      if (path.endsWith("/user_profile"))
        return {
          user_id: state.other ? "wrong" : "owner",
          profile: { attributes: [{ name: "称呼", value: "示例属性甲" }] },
        } as T;
      if (path.includes("/profile_schemas/")) {
        expect(new URL(r.url).searchParams.get("memory_library_id")).toBe("lib");
        return templates.find((t) => t.profile_schema_id === path.split("/").pop()) as T;
      }
      if (path.endsWith("/add-async")) {
        if (state.timeout) throw Error("timeout");
        return { events: [{ event_id: "a" }, { event_id: "b" }] } as T;
      }
      if (path.includes("/events/")) {
        const id = path.split("/").pop();
        const add = log.findLast((r) => r.url.endsWith("/add-async"))?.body as Obj;
        if (add.profile_schema && (id === "b" || add.extract_mode === "profile_only"))
          return {
            events: [
              {
                event_id: id,
                status: "SUCCEEDED",
                resource_type: "user_profile",
                resource_id: "s0",
                result: [
                  {
                    memory_type: "user_profile",
                    event: "UPDATE",
                    content: "示例属性甲",
                    name: "称呼",
                  },
                ],
              },
            ],
          } as T;
        return {
          events: [
            {
              event_id: id,
              status: state.fail ? "FAILED" : state.pending ? "PENDING" : "SUCCEEDED",
              result: state.empty || id === "b" ? [] : [{ event: "ADD", memory_node_id: "node" }],
            },
          ],
        } as T;
      }
      const node = {
        memory_node_id: "node",
        memory_type: "skill",
        project_id: "p1",
        user_id: "owner",
        updated_at: state.version,
        content: "验证步骤" + state.version,
        status: "valid",
      };
      if (path.endsWith("/memory_nodes/search")) return { memory_nodes: [node] } as T;
      if (path.endsWith("/node")) return { memory_node: node } as T;
      throw Error("unexpected");
    },
  };
  const start = (
    builtinLoaders?: NonNullable<Parameters<typeof createRuntimeBundle>[0]>["builtinLoaders"],
  ) => {
    const b = createRuntimeBundle({ home, transport, builtinLoaders });
    cleanups.push(() => b.archive?.close());
    return b;
  };
  const first = start(),
    store = first.engine.stateStore;
  applySetupPatch(store, { apiKey: "fake", workspaceId: "ws", mode: "auto" });
  const c = store.loadConfig();
  c.bailian.memory.userId = "owner";
  c.dream.enabled = false;
  store.saveConfig(c);
  const init = (extra: Parameters<typeof first.initializeCloud>[0] = {}) =>
    pctxEntry("cli", () => first.initializeCloud({ type: "memory", profiles: "on", ...extra }));
  const adds = () => log.filter((r) => r.url.endsWith("/add-async")).map((r) => r.body as Obj);
  const call = async (b: RuntimeBundle, ...argv: string[]) => {
    let out = "";
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((t) => {
      out += String(t);
      return true;
    });
    try {
      await runCli([...argv, "--json"], { createBundle: () => b });
      return JSON.parse(out);
    } finally {
      spy.mockRestore();
    }
  };
  return { init, first, start, store, file, projects, templates, log, adds, state, call };
}
function task() {
  return {
    task: "task1",
    revision: 1,
    scope: "default",
    completed: true,
    verified: true,
    reusable: true,
    messages: [
      { role: "user", content: "请记住如何验证导出格式" },
      {
        role: "assistant",
        content: "检查导出结果",
        tool_calls: [
          {
            type: "function",
            id: "tool1",
            function: { name: "inspect", arguments: '{"path":"/Users/example/file"}' },
          },
        ],
      },
      { role: "tool", content: "已检查三个文件，格式正确", tool_call_id: "tool1" },
      { role: "assistant", content: "全部文件通过验证" },
    ],
  };
}
it("29 30 35 checks local-only init, dry run, one verified template, exact projects, repeat and opt-out", async () => {
  const f = fixture();
  expect(f.log).toHaveLength(0);
  await f.init({ dryRun: true });
  expect(f.log).toHaveLength(0);
  expect(f.store.loadConfig().bailian.memory.rules).toBeUndefined();
  const r = await f.init();
  expect(r.resources.filter((a) => a.action === "review")).toEqual([]);
  expect(f.projects[0]).toMatchObject({
    custom_instruction: instruction,
    expired_in_days: 180,
    auto_refresh: false,
    instruction_type: "custom",
    memory_library_id: "lib",
    plan_version: "lite",
    memory_type: "observation",
    extract_scene: "efficient",
  });
  expect(f.projects[1]).toMatchObject({
    memory_type: "skill",
    plan_version: "pro",
    instruction_type: "default",
    expired_in_days: 180,
    auto_refresh: false,
    extract_scene: "intelligent",
  });
  expect(f.projects[0]).not.toHaveProperty("instruction");
  expect(f.projects[0]).not.toHaveProperty("expiration_days");
  expect(f.projects[1]).not.toHaveProperty("custom_instruction");
  expect(f.templates).toHaveLength(1);
  expect(f.templates[0]).toMatchObject({
    name: "pctx-profile-v1",
    memory_library_id: "lib",
    attributes: fields.map(([, name, description]) => ({ name, description })),
  });
  expect(fields).toHaveLength(15);
  const before = f.log.length;
  await f.init();
  expect(f.log.slice(before).every((r) => r.method === "GET")).toBe(true);
  const pos = f.log.length;
  await f.init({ profiles: "off" });
  expect(f.log.slice(pos).some((r) => r.url.includes("profile_schemas"))).toBe(false);
  expect(f.store.loadConfig().bailian.memory.rules?.bindings.profile.id).toBe("s0");
  expect(f.adds()).toHaveLength(0);
});
it("31 35 uncertain creates, duplicate names and old rule differences never overwrite or retry", async () => {
  const f = fixture();
  f.state.lose = true;
  await f.init();
  await f.init();
  expect(
    f.log.filter((r) => r.url.endsWith("/profile_schemas") && r.method === "POST"),
  ).toHaveLength(1);
  f.templates.push(
    ...["a", "b"].map((profile_schema_id) => ({ name: "pctx-profile-v1", profile_schema_id })),
  );
  f.projects[0].plan_version = "pro";
  const report = await f.init();
  expect(report.resources.filter((r) => r.action === "review")).toHaveLength(2);
  expect(f.store.loadConfig().bailian.memory.rules?.bindings.fact.hash).toBe("");
  expect(f.projects).toHaveLength(2);
  await f.init({ confirmUpgrade: true });
  expect(f.projects).toHaveLength(3);
  expect(f.projects[0].plan_version).toBe("pro");
  expect(f.store.loadConfig().bailian.memory.rules?.previous.fact).toEqual(["p0"]);
});
it("32 33 34 CLI exact self evidence, joint extraction, scoped on-demand read, withdrawal", async () => {
  const f = fixture();
  await f.init();
  const b = f.start();
  const send = async (text: string, ...flags: string[]) => {
    writeFileSync(f.file, text);
    const p = await f.call(b, "archive", "plan", f.file, "--as", "memory", "--self");
    return f.call(b, "archive", "approve", p.plan, f.file, ...flags);
  };
  await expect(send("同事说我喜欢摘录", "--profile")).rejects.toThrow();
  await send("我希望今后每次先汇报风险", "--profile");
  expect(f.adds()[0]).toMatchObject({
    profile_schema: "s0",
    extract_mode: "profile_only",
    messages: [{ role: "user", content: "我希望今后每次先汇报风险" }],
  });
  expect(f.adds()[0]).not.toHaveProperty("project_ids");
  const state = await f.call(b, "memory", "status");
  expect(state.results[0].state).toBe("done");
  expect(state.results[0].outcomes[0]).toMatchObject({
    kind: "profile",
    state: "SUCCEEDED",
    changes: 1,
  });
  const pos = f.log.length;
  const rows = await f.call(b, "memory", "profile");
  expect(rows).toHaveLength(15);
  expect(rows[0].value).toBe("示例属性甲");
  expect(rows[1].value).toBe("暂无");
  expect(f.log.length - pos).toBe(1);
  expect(
    JSON.stringify(b.archive!.store.db.prepare("SELECT value FROM records").all()),
  ).not.toContain("示例属性甲");
  f.state.other = true;
  await expect(b.archive!.native!.profile()).rejects.toThrow();
  f.state.other = false;
  await send("我长期负责导出模块的验收", "--memory", "--profile");
  expect(f.adds()).toHaveLength(2);
  expect(f.adds()[1]).toMatchObject({ profile_schema: "s0", project_ids: ["p0"] });
  const status = await f.call(b, "memory", "status");
  await f.call(b, "memory", "revoke", status.results[1].job);
  await expect(b.archive!.native!.profile()).rejects.toThrow();
});
it("36 38 explicit fact correction uses observations only, monthly budget blocks unapproved excess", async () => {
  const f = fixture();
  await f.init({ monthlyLimitFen: 2 });
  const b = f.start();
  const save = async (t: string) => {
    writeFileSync(f.file, t);
    const p = await b.manual!.plan(f.file, { self: true, as: "memory" });
    return b.manual!.approve(p.plan, f.file, { memory: true, knowledge: false });
  };
  await save("更正，正式环境仍需要审批。");
  expect(f.adds()[0].project_ids).toEqual(["p0"]);
  expect(f.adds()[0]).not.toHaveProperty("profile_schema");
  await expect(save("更正，测试版已停用。")).rejects.toThrow("budget_exceeded");
  expect(f.adds()).toHaveLength(1);
});
it("37 38 40 only approved task evidence, no argument leakage or double send, version-pinned skill approval", async () => {
  const f = fixture();
  await f.init();
  const b = f.start(),
    s = b.archive!.native!;
  const broken = task();
  broken.messages[2].tool_call_id = "bad";
  const sensitive = task();
  sensitive.messages[2].content = "/Users/example/secret";
  for (const raw of [
    broken,
    sensitive,
    { ...task(), verified: false },
    { ...task(), completed: false },
  ])
    expect(await s.task(raw, true)).toMatchObject({ state: "skipped" });
  await s.task(task(), false);
  await s.task(task(), true, false);
  expect(f.adds()).toHaveLength(0);
  await Promise.all([s.task(task(), true), s.task(task(), true)]);
  expect(f.adds()).toHaveLength(1);
  const add = f.adds()[0];
  expect(add.project_ids).toEqual(["p1"]);
  expect(JSON.stringify(add)).not.toContain("/Users/");
  expect(add).not.toHaveProperty("custom_content");
  const status = await f.call(b, "memory", "status");
  const key = status.results[0].job;
  expect(status.generated).toBe(1);
  await expect(s.skill(key, "node", "export")).rejects.toThrow("approval_required");
  expect((await b.engine.expand(["node"]))[0].found).toBe(false);
  const review = await f.call(b, "memory", "review", key, "node");
  await f.call(b, "memory", "approve", key, "node", review.version);
  expect((await f.call(b, "memory", "export", key, "node")).content).toBe("验证步骤1");
  expect(f.adds()).toHaveLength(1);
  expect((await b.engine.expand(["node"]))[0].found).toBe(true);
  const recall = () => b.engine.query({ query: "导出检查", mode: "memories" });
  expect((await recall()).items.map((x) => x.id)).toContain("node");
  f.state.version++;
  expect((await recall()).items.map((x) => x.id)).not.toContain("node");
  expect((await b.engine.expand(["node"]))[0].found).toBe(false);
  await expect(s.skill(key, "node", "use")).rejects.toThrow();
  s.revoke(key);
  await expect(s.skill(key, "node", "review")).rejects.toThrow();
});
it.each(["timeout", "empty", "fail", "pending"] as const)(
  "39 %s does not trigger fallback Add, pending survives restart",
  async (mode) => {
    const f = fixture();
    await f.init();
    f.state[mode] = true;
    const b = f.start();
    await b.archive!.native!.task(task(), true);
    const service = f.start().archive!.native!;
    f.state[mode] = false;
    await service.archive.maintain();
    await service.task(task(), true);
    expect(f.adds()).toHaveLength(1);
    expect(f.log.some((r) => r.url.includes("completions"))).toBe(false);
    const status = await f.call(b, "memory", "status");
    expect(status.results[0].state).toBe(
      { timeout: "unknown", empty: "empty", fail: "failed", pending: "done" }[mode],
    );
  },
);

it("32 34 requires two independent days before suggesting an interest, no automatic Add, no cross-user read", async () => {
  const f = fixture();
  await f.init();
  const b = f.start();
  const now = vi.spyOn(b.archive!.store, "now").mockReturnValue(Date.UTC(2026, 2, 1));
  const note = async (pos: number, text: string) => {
    const file = f.file.replace("note", "topic" + pos);
    writeFileSync(file, text);
    return b.manual!.plan(file, { as: "memory", self: true });
  };
  await note(1, "我最近关注日志检索");
  await note(2, "我最近关注日志检索");
  const status = () => f.call(b, "memory", "status");
  expect((await status()).interestReviews).toHaveLength(0);
  now.mockReturnValue(Date.UTC(2026, 2, 2));
  await note(3, "我正在研究日志检索");
  expect((await status()).interestReviews).toHaveLength(1);
  expect(f.adds()).toHaveLength(0);
  now.mockReturnValue(Date.UTC(2026, 3, 2));
  expect((await status()).interestReviews).toHaveLength(0);
  const cfg = f.store.loadConfig();
  cfg.bailian.memory.userId = "different";
  f.store.saveConfig(cfg);
  const reads = f.log.length;
  await expect(b.archive!.native!.profile()).rejects.toThrow();
  await expect(f.start().archive!.native!.profile()).rejects.toThrow();
  expect(f.log.length).toBe(reads);
});
it("31 33 35 custom mappings require confirmation and reuse requires identical definitions", async () => {
  const f = fixture();
  f.templates.push({
    name: "custom",
    profile_schema_id: "schema",
    plan_version: "lite",
    extract_scene: "efficient",
    attributes: [{ name: "称呼", description: "仅本人确认" }],
  });
  const config = { schemaId: "schema", fieldMap: { 称呼: "称呼" } };
  const result = await f.init(config);
  expect(result.resources.at(-1)?.action).toBe("review");
  await f.init({ ...config, confirmUpgrade: true });
  const b = f.start();
  const rows = await b.archive!.native!.profile();
  expect(rows[0].value).toBe("示例属性甲");
  expect(rows[1].value).toBe("不可用");
  f.templates[0].description = "updated";
  const changed = await f.init();
  expect(changed.resources.at(-1)?.action).toBe("review");
  await expect(b.archive!.native!.profile()).rejects.toThrow();
  expect(f.templates.length).toBe(1);
});
it("38 records Add and event reads separately without collecting raw text, no second task replay of a submitted fact", async () => {
  const f = fixture();
  await f.init();
  const b = f.start();
  writeFileSync(f.file, task().messages[0].content);
  const p = await b.manual!.plan(f.file, { as: "memory", self: true });
  await b.manual!.approve(p.plan, f.file, { memory: true, knowledge: false });
  await expect(b.archive!.native!.task(task(), true)).rejects.toThrow("already_submitted");
  const rows = b
    .archive!.store.db.prepare("select body from pctx_usage")
    .all()
    .map((r) => JSON.parse(String(r.body)));
  expect(rows.filter((r) => r.operation === "add")).toHaveLength(1);
  expect(rows.filter((r) => r.operation === "event.get")).toHaveLength(2);
  expect(rows.filter((r) => r.operation === "profile.create")).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toContain(task().messages[0].content);
  expect(f.adds()).toHaveLength(1);
});

it("35 missing project attributes, wrong library and wrong expiration cannot enable a writer", async () => {
  const f = fixture();
  await f.init();
  delete f.projects[0].custom_instruction;
  f.projects[1].memory_library_id = "not_this_library";
  const before = f.log.length;
  const report = await f.init({ confirmUpgrade: true });
  expect(report.resources.filter((r) => r.action === "review")).toHaveLength(2);
  expect(f.log.slice(before).every((r) => r.method === "GET")).toBe(true);
  const cfg = f.store.loadConfig();
  expect(cfg.bailian.memory.rules?.bindings.fact.hash).toBe("");
  expect(cfg.bailian.memory.rules?.bindings.skill.hash).toBe("");
  f.projects[1].memory_library_id = "lib";
  f.projects[1].expired_in_days = -1;
  const dry = await f.init({ dryRun: true });
  expect(dry.resources.find((r) => r.resource === "skillProjectId")?.difference).toContain(
    "expired_in_days",
  );
  expect(f.projects).toHaveLength(2);
});
it("31 two clients cannot both create the same schema; failure leaves its own rule pending", async () => {
  const f = fixture();
  await f.init({ profiles: "off" });
  await Promise.allSettled([f.init(), f.init()]);
  expect(
    f.log.filter((r) => r.method === "POST" && r.url.endsWith("/profile_schemas")),
  ).toHaveLength(1);
  expect(f.templates).toHaveLength(1);
  await f.init();
  expect(f.store.loadConfig().bailian.memory.rules?.bindings.profile.id).toBe("s0");
});

it("36 DWS replays a confirmed correction exactly once under the fact project, no skill project", async () => {
  const f = fixture();
  await f.init();
  const cfg = f.store.loadConfig(),
    profile = "org:owner";
  cfg.plugins["dingtalk-dws"] = {
    enabled: true,
    source: "builtin:dingtalk-dws",
    scope: "default",
    config: { profile, mode: "poll", subscriptions: ["all-messages"] },
  };
  cfg.dingtalkArchive = { mode: "auto", since: Date.now() - 10000 };
  f.store.saveConfig(cfg);
  let host!: import("../src/plugins/contract.ts").PluginHostContext;
  const b = f.start({
    "builtin:dingtalk-dws": async () => ({
      id: "dingtalk-dws",
      version: "1",
      doctor: async () => ({ ok: true, details: [] }),
      start: async (ctx) => {
        host = ctx;
        ctx.localDws!.bind(profile, undefined, [], true);
      },
    }),
  });
  await b.pluginHost.startAll();
  try {
    const msg = {
      profile,
      senderId: "owner",
      sender: "example",
      text: "我确认更正，生产环境需要双人批准",
      timestamp: new Date().toISOString(),
      chatKind: "group" as const,
      bucketId: "g",
      id: "a",
      isSelf: true,
    };
    await host.ingestMessages([{ ...msg, id: "not-me", senderId: "other", isSelf: false }]);
    expect(f.adds()).toHaveLength(0);
    await host.ingestMessages([msg]);
    await host.ingestMessages([msg]);
    expect(f.adds()).toHaveLength(1);
    expect(f.adds()[0]).toMatchObject({
      project_ids: ["p0"],
      messages: [{ role: "user", content: msg.text }],
    });
    expect(f.adds()[0]).not.toHaveProperty("profile_schema");
  } finally {
    await b.pluginHost.stopAll();
  }
});
it("38 pending task reserves its original message before any later manual submission", async () => {
  const f = fixture();
  await f.init();
  const b = f.start();
  const t = task();
  await b.archive!.native!.task(t, false);
  writeFileSync(f.file, t.messages[0].content);
  const p = await b.manual!.plan(f.file, { as: "memory", self: true });
  await expect(
    b.manual!.approve(p.plan, f.file, { memory: true, knowledge: false }),
  ).rejects.toThrow("task_pending");
  expect(f.adds()).toHaveLength(0);
  await b.archive!.native!.task(t, true);
  expect(f.adds()).toHaveLength(1);
});

it("auto sends a verified new personal preference once via the bound schema even with Dream off", async () => {
  const scenario = fixture();
  await scenario.init();
  const entry = { text: "我今后一直喜欢先看摘要", verifiedSelf: true };
  const runtime = scenario.start();
  await runtime.engine.curate({ ...entry, localOnly: true });
  await runtime.engine.curate({ ...entry, host: "codex" });
  expect(scenario.adds()).toHaveLength(0);
  await runtime.engine.curate(entry);
  await scenario.start().engine.curate(entry);
  expect(scenario.adds()).toHaveLength(1);
  expect(scenario.adds()[0]).toMatchObject({
    messages: [{ role: "user", content: entry.text }],
    profile_schema: "s0",
    extract_mode: "profile_only",
  });
});
it("verified rule upgrades preserve receipt identity, external project changes invalidate it", async () => {
  const scenario = fixture();
  await scenario.init();
  const target = targetOf(scenario.store.loadConfig());
  scenario.projects[0].plan_version = "pro";
  scenario.projects[1].auto_refresh = true;
  await scenario.init({ confirmUpgrade: true });
  const cfg = scenario.store.loadConfig();
  expect(cfg.bailian.memory.rules?.previous).toMatchObject({ fact: ["p0"], skill: ["p1"] });
  expect(targetOf(cfg)).toBe(target);
  cfg.bailian.memory.skillProjectId = "other";
  expect(targetOf(cfg)).not.toBe(target);
});

it("fact opt-out leaves automatic profiles and explicit approvals available", async () => {
  const f = fixture();
  await f.init();
  applySetupPatch(f.store, { controls: { facts: "manual" } });
  const b = f.start();
  const text = "我确认更正，正式发布需要双人批准";
  await b.engine.curate({ text, verifiedSelf: true });
  expect(f.adds()).toHaveLength(0);
  await b.engine.curate({ text: "我今后一直喜欢先看摘要", verifiedSelf: true });
  expect(f.adds()).toHaveLength(1);
  expect(f.adds()[0].extract_mode).toBe("profile_only");
  writeFileSync(f.file, text);
  const p = await b.manual!.plan(f.file, { as: "memory", self: true });
  await b.manual!.approve(p.plan, f.file, { memory: true, knowledge: false });
  expect(f.adds().at(-1)?.project_ids).toEqual(["p0"]);
});
it("automatic task submission retains skill review and never overrides isolation", async () => {
  const f = fixture();
  await f.init();
  applySetupPatch(f.store, { controls: { skillReview: "auto" } });
  const b = f.start(),
    service = b.archive!.native!;
  await service.task({ ...task(), completed: false }, false);
  await service.task({ ...task(), task: "t2" }, false, false);
  expect(f.adds()).toHaveLength(0);
  const raw = task();
  raw.messages[0].content = "请记住如何验证导出版本";
  const item = await service.task(raw, false);
  await service.task(raw, false);
  expect(f.adds()).toHaveLength(1);
  expect(f.adds()[0].project_ids).toEqual(["p1"]);
  expect(item).toHaveProperty("job");
  if ("job" in item) await expect(service.skill(String(item.job), "node", "use")).rejects.toThrow();
});
it("a zero global cap blocks provisioning and reads independently of native limits", async () => {
  const f = fixture();
  await f.init();
  const before = f.log.length;
  applySetupPatch(f.store, { controls: { cloudLimitFen: 0 } });
  const b = f.start();
  await f.init().catch(() => undefined);
  await b.archive!.native!.profile().catch(() => undefined);
  await b.archive!.native!.task(task(), true).catch(() => undefined);
  expect(f.log).toHaveLength(before);
  const info = await f.call(b, "budget");
  expect(info.requests).toBe(0);
  expect(info.blocked).toBeGreaterThanOrEqual(2);
});

it("new skill consent never releases an older review or sends a custom restricted task", async () => {
  const f = fixture();
  await f.init();
  const b = f.start(),
    service = b.archive!.native!;
  await service.task(task(), false);
  applySetupPatch(f.store, { controls: { skillReview: "auto" } });
  await service.task(task(), false);
  expect(f.adds()).toHaveLength(0);
  applySetupPatch(f.store, { controls: { sensitiveTerms: ["导出格式"] } });
  await service.task({ ...task(), task: "new" }, false);
  expect(f.adds()).toHaveLength(0);
});
it("reviews native skills through the authenticated Web route and rejects a stale approval", async () => {
  const scenario = fixture();
  await scenario.init();
  const bundle = scenario.start(),
    native = bundle.archive!.native!;
  await native.task(task(), true);
  const daemon = await startDaemonServer({
    version: "test",
    port: 0,
    watchFiles: false,
    authToken: "local",
    engine: bundle.engine,
    extensions: { archive: bundle.archive, cloudProfile: () => native.profile() },
  });
  try {
    const post = (body: object) =>
      fetch(daemon.url + "/v1/skill-review", {
        method: "POST",
        headers: { "x-pctx-token": "local", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const listed = await post({ action: "list" });
    expect(listed.status).toBe(200);
    const { choices } = (await listed.json()) as { choices: { job: string; node: string }[] };
    expect(choices).toHaveLength(1);
    const item = choices[0];
    expect(await native.approvedSkill(item.node)).toBeUndefined();
    const review = async () =>
      (await (await post({ ...item, action: "review" })).json()) as { version: string };
    const first = await review();
    scenario.state.version++;
    expect((await post({ ...item, action: "approve", version: first.version })).status).toBe(403);
    const updated = await review();
    expect((await post({ ...item, action: "approve", version: updated.version })).status).toBe(200);
    expect(await native.approvedSkill(item.node)).toMatchObject({ content: "验证步骤2" });
    native.revoke(item.job);
    expect((await post({ ...item, action: "review" })).status).toBe(403);
  } finally {
    await daemon.stop();
  }
});
