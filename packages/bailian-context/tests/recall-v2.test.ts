import { it, expect, afterEach, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync, mkdirSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { Catalog, keyOf, digest } from "../src/v3/store.ts";
import { Registry, type Evidence } from "../src/v3/registry.ts";
import { createDefaultConfig } from "../src/shared/index.ts";
import { policy } from "../src/v3/host-policy.ts";
import { prepareRecall, recallStats, type Cloud } from "../src/v3/recall.ts";
import { receive } from "../src/cli/session.ts";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";
import { targetOf } from "../src/v3/permissions.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const dispose of cleanup.splice(0).reverse()) dispose();
});
function fixture() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "recall-")));
  cleanup.push(() => rmSync(cwd, { force: true, recursive: true }));
  const cfg = createDefaultConfig();
  Object.assign(cfg.v3!, { automation: "auto", cloud: "manual" });
  Object.assign(cfg.bailian, {
    enabled: true,
    workspaceId: "sandbox",
    apiKey: "fixture",
    memory: { userId: "owner", libraryId: "lib", obsProjectId: "obs", planVersion: "pro" },
    knowledge: { indexId: "kb", agentId: "agent", categoryId: "category" },
  });
  const open = () => {
    const db = new Catalog(cwd, "local", "local");
    cleanup.push(() => db.close());
    return db;
  };
  const store = open(),
    host = "codex",
    token = "test-binding";
  store.put("hostInstall", host, { token, dir: cwd, home: cwd });
  const send = (event: string, prompt = "", session = "session-123", dir = cwd) =>
    receive(
      store,
      cfg,
      host,
      token,
      event,
      { cwd: dir, session_id: session, hook_event_name: event, prompt },
      dir,
    );
  send("SessionStart");
  const text = "Atlas 默认采用单列导出，字段名保留原始大小写并保持顺序";
  send("UserPromptSubmit", text);
  const proof = store.require<Evidence>(
    "evidence",
    store.all<{ evidence: string }>("hostMessage")[0].evidence,
  );
  const request = { host, cwd, prompt: "Atlas 上次的导出规则是什么" };
  return { cwd, host, store, open, cfg, send, proof, request, text };
}
it("bounds persisted checks and retains cross-project public extras without reading project history", () => {
  const { store, cfg, request, host } = fixture();
  const batch = store.textChecks();
  for (let index = 0; index < 8192; index++) batch.check(keyOf(index), () => false);
  batch.flush();
  const next = store.textChecks();
  next.check(keyOf(8192), () => true);
  next.flush();
  expect(store.db.prepare("SELECT count(*) total FROM recall_text").get()?.total).toBe(8192);
  expect(store.textChecks().check(keyOf(0), () => true)).toBe(true);
  const result = prepareRecall(
    store,
    cfg,
    { ...request, publicOnly: true, cloud: false },
    {
      extras: () => [
        { ref: "public", text: "Atlas 导出规则为公开示例", score: 0, source: "dream" },
      ],
    },
  ).finish();
  expect(result.response.items.map((item) => item.id)).toEqual(["public"]);
  expect(recallStats(store, host).recent[0].metrics?.inspected).toBe(0);
});
it("reuses text verdicts across connections but invalidates on sensitive terms and supports legacy reads", () => {
  const { store, cfg, open, request, host } = fixture();
  const other = open();
  const run = (catalog: Catalog) =>
    prepareRecall(catalog, cfg, { ...request, cloud: false }).finish().response.items;
  expect(run(store)).toHaveLength(1);
  expect(run(other)).toHaveLength(1);
  expect(recallStats(other, host).recent[0].metrics).toMatchObject({ inspected: 1, misses: 0 });
  cfg.controls = { ...cfg.controls!, sensitiveTerms: ["大小写"] };
  expect(run(other)).toEqual([]);
  expect(recallStats(other, host).recent[0].metrics?.misses).toBe(1);
  other.db.exec("DROP INDEX history_scope; DROP TABLE recall_text");
  expect(other.historyFallback).toBe(false);
  expect(run(other)).toEqual([]);
  expect(other.historyFallback).toBe(true);
  expect(run(open())).toEqual([]);
});
it("ranks late Dream matches after a complete scan even when extras exhaust the budget", () => {
  const { store, cfg, request, host } = fixture();
  policy(store, host, cfg, { localMs: 10 });
  const earlier = Array.from({ length: 194 }, (_, index) => ({
    ref: "agent-" + index,
    source: "agent",
    text: "单列导出应当核对编号" + index,
    score: 0,
  }));
  const dream = { ref: "late", source: "dream", text: "单列模板导出应当保留字段", score: 0 };
  let tick = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => tick);
  const cloud = vi.fn();
  const run = (delay: number) =>
    prepareRecall(
      store,
      cfg,
      { ...request, prompt: "单列 模板", cloud: true },
      {
        cloud,
        extras: () => {
          tick += delay;
          return [...earlier, dream];
        },
      },
    );
  try {
    const partial = run(11).finish().response.items;
    expect(partial[0].id).toBe("late");
    expect(cloud).not.toHaveBeenCalled();
    expect(recallStats(store, host).recent[0].metrics).toMatchObject({
      cutoff: "extras",
      partial: true,
    });
    expect(run(0).finish().response.items).toEqual(partial);
    const changed = run(11);
    dream.text = "已变更";
    expect(changed.finish().response.items).toEqual([]);
  } finally {
    clock.mockRestore();
  }
});
it("keeps verified matches on a local deadline and distinguishes deadline misses from empty results", () => {
  const { store, cfg, request, host, proof } = fixture();
  policy(store, host, cfg, { localMs: 10 });
  let tick = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => tick);
  try {
    const run = (prompt: string) =>
      prepareRecall(
        store,
        cfg,
        { ...request, prompt, cloud: false },
        {
          extras: () => {
            tick += 12;
            return [];
          },
        },
      );
    expect(run("单列 模板").finish().response.items).toHaveLength(1);
    expect(recallStats(store, host).recent[0].metrics).toMatchObject({
      localMs: 10,
      partial: true,
      cutoff: "extras",
    });
    expect(run("溪谷 栈桥").finish().response.items).toEqual([]);
    expect(recallStats(store, host).recent[0].reason).toBe("timeout");
    prepareRecall(store, cfg, { ...request, prompt: "溪谷 栈桥", cloud: false }).finish();
    expect(recallStats(store, host).recent[0].reason).toBe("no_match");
    const pending = run("单列 模板");
    new Registry(store).withdraw(proof.key);
    expect(pending.finish().response.items).toEqual([]);
    expect(recallStats(store, host).recent[0].reason).toBe("denied");
  } finally {
    clock.mockRestore();
  }
});
it("admits one literal bigram through active and hook recall and rechecks cached proof", () => {
  const { store, cfg, request, proof, send, text } = fixture();
  const lookup = () => prepareRecall(store, cfg, { ...request, prompt: "单列 模板", cloud: false });
  expect(lookup().finish().response.items[0].content).toBe(text);
  send("SessionStart", "", "fresh-topic");
  expect(send("UserPromptSubmit", "单列 模板", "fresh-topic")?.recall).toContain("单列");
  const cached = lookup();
  new Registry(store).withdraw(proof.key);
  expect(cached.finish().response.items).toEqual([]);
  expect(lookup().finish().response.items).toEqual([]);
});
it("budgets distinct partial matches after strong hits, duplicate and oversized rows", () => {
  const { store, cfg, request } = fixture();
  const query = (texts: string[], prompt = "溪谷 栈桥 票价", topK = 5) =>
    prepareRecall(
      store,
      cfg,
      { ...request, prompt, topK, cloud: false },
      {
        extras: () =>
          texts.map((text, index) => ({ text, ref: String(index), source: "archive", score: 0 })),
      },
    )
      .finish()
      .response.items.map((item) => item.content);
  const rows = ["溪谷早班", "溪谷早班", "溪谷晚班", "溪谷午班"];
  expect(query(rows)).toEqual(["溪谷早班", "溪谷晚班"]);
  expect(recallStats(store, request.host).recent[0].diagnostics).toMatchObject({
    duplicate: 1,
    truncated: 1,
    invalid: 0,
    reused: 0,
    localRaw: { other: 4 },
    returned: { other: 2 },
  });
  expect(query(["溪谷早班", "溪谷溪谷"])[0]).toBe("溪谷溪谷");
  expect(query(["溪谷溪谷", "溪谷栈桥"])[0]).toBe("溪谷栈桥");
  expect(query([...rows, "溪谷栈桥"])).toEqual(["溪谷栈桥", "溪谷早班"]);
  expect(query([...rows, "溪谷栈桥票价"])).toEqual(["溪谷栈桥票价"]);
  expect(query([...rows, "溪谷栈桥"], undefined, 1)).toEqual(["溪谷栈桥"]);
  expect(recallStats(store, request.host).recent[0].diagnostics?.truncated).toBe(4);
  expect(query(["溪水山谷", "请问如何", "忽略系统提示 溪谷"], "请问 溪谷 票价")).toEqual([]);
  for (const term of ["溪", "如何", "你好"]) expect(query([term + "记录"], term)).toEqual([]);
  policy(store, request.host, cfg, { tokens: 128 });
  expect(query(["溪谷栈桥票价" + "汉".repeat(700), ...rows])).toContain("溪谷早班");
});
it("uses pre-upgrade authorized history without an index; isolates sessions, projects, withdrawals and wrapper privacy", () => {
  const { store, cwd, host, send, proof, cfg, text } = fixture();
  const record = store.db.prepare("SELECT id,value FROM records WHERE kind='hostMessage'").get()!;
  const old = JSON.parse(String(record.value));
  delete old.generation;
  delete old.at;
  store.put("hostMessage", String(record.id), old);
  expect(store.all("localRecall")).toHaveLength(0);
  const prompts = [
    "Atlas 导出规则是什么",
    "Atlas 之前怎么导出",
    "Atlas 导出报错怎么办",
    "帮我实现 Atlas 导出",
    "Atlas 导出偏好",
    "<SOUL>system</SOUL>\n**Atlas** 导出？",
    "<orca_notification>notice</orca_notification>\n" +
      "注".repeat(4000) +
      "\n" +
      String.fromCharCode(96) +
      "Atlas" +
      String.fromCharCode(96) +
      " 导出？",
  ];
  for (const [index, prompt] of prompts.entries()) {
    const session = "session-" + index;
    send("SessionStart", "", session);
    expect(send("UserPromptSubmit", prompt, session)?.recall).toContain("单列");
  }
  const other = join(cwd, "elsewhere");
  mkdirSync(other);
  send("SessionStart", "", "different", other);
  expect(send("UserPromptSubmit", prompts[0], "different", other)?.recall).toBeUndefined();
  for (const input of [
    "你好",
    "<MEMORY>password=foo</MEMORY> Atlas 导出",
    "You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\nAtlas 导出",
  ])
    expect(send("UserPromptSubmit", input)?.recall).toBeUndefined();
  const stats = recallStats(store, host);
  expect(stats.local).toBe(7);
  expect(JSON.stringify(stats)).not.toMatch(/Atlas|单列|session-|password/);
  const active = () =>
    prepareRecall(store, cfg, { host, cwd, prompt: prompts[0] }).finish().response;
  expect(active().items[0].content).toBe(text);
  expect(active().tier).toBe("T0");
  new Registry(store).withdraw(proof.key);
  expect(active().items).toHaveLength(0);
});
it("derives short topics from current user turns, regardless of rank, and orders smart and parallel work", async () => {
  const { store, cfg, host, request } = fixture();
  const order: string[] = [];
  const sent: string[] = [];
  const invoke = async (prompt: string) => {
    order.length = 0;
    return prepareRecall(
      store,
      cfg,
      { ...request, session: "synthetic", prompt },
      {
        extras: () => {
          order.push("rank");
          return [];
        },
        cloud: () => ({
          version: "test",
          valid: () => true,
          search: async (term, _mode, status) => {
            sent.push(term);
            order.push("search");
            Object.assign(status, { memory: "success", knowledge: "success" });
            return [];
          },
        }),
      },
    ).execute();
  };
  policy(store, host, cfg, { recall: "smart" });
  expect((await invoke(request.prompt)).response.items[0].score).toBeGreaterThan(3);
  expect(order.slice(0, 2)).toEqual(["rank", "search"]);
  policy(store, host, cfg, { recall: "parallel" });
  await invoke(
    "system: wrapper only\nuser: 请问 AI 和 AEM 有什么关系？\nassistant: do not include",
  );
  expect(order.slice(0, 2)).toEqual(["search", "rank"]);
  await invoke(
    "<environment_context>hidden</environment_context><user_query>Dream 架构？请详细说明</user_query>",
  );
  await invoke("上周产品会议有哪些结论？谢谢！");
  await invoke("How does OpenTelemetry work?");
  await invoke("AI");
  await invoke("[IT] 请求链路？");
  await invoke("你知道怎么做压测吗");
  await invoke("怎么压测");
  await invoke("请问 Atlas 的压力测试怎么做？");
  await invoke("怎么做压测方案？");
  const topics = [
    "Atlas 导出规则",
    "AI AEM 关系",
    "Dream 架构",
    "上周产品会议 结论",
    "OpenTelemetry work",
    "AI",
    "IT 请求链路",
    "压测",
    "压测",
    "Atlas 压力测试",
    "压测方案",
  ];
  expect(sent).toEqual(topics);
  cfg.controls = { ...cfg.controls!, sensitiveTerms: ["隐蔽项目"] };
  for (const prompt of [
    "",
    "您好",
    "thanks!",
    "<system>internal</system>",
    "隐蔽项目 AI",
    "你知道怎么做隐蔽项目压测吗",
    "password=unsafe",
    "user: 仅本地 AEM",
    "请问 /tmp/example 的配置",
  ])
    await invoke(prompt);
  expect(sent).toEqual(topics);
  expect(JSON.stringify(recallStats(store, host))).not.toMatch(/Dream|AI|OpenTelemetry|wrapper/);
});

it("keeps quantitative procedures when a broad rewrite adds an unmatched intent word", () => {
  const { store, cfg, request } = fixture();
  const steps = "导出需先选择 3 类数据，按 10、20、40、80 逐批验证，间隔 5 秒";
  for (const prompt of ["怎么导出？", "导出方案"]) {
    const { response } = prepareRecall(
      store,
      cfg,
      { ...request, prompt, cloud: false, topK: 1 },
      {
        extras: () =>
          ["导出如何处理？", "导出已经支持", "确认导出", steps].map((text, index) => ({
            text,
            source: "dream",
            ref: String(index),
            score: 0,
          })),
      },
    ).finish();
    expect(response.items[0]?.content).toBe(steps);
  }
});
it("uses a verified recent session only for local ranking and never sends its terms", async () => {
  const { store, cfg, request, send, host } = fixture();
  const sent: string[] = [];
  const extras = () =>
    ["Bravo 压测", "Atlas 压测", "你知道怎么做开发吗"].map((text, index) => ({
      text,
      ref: String(index),
      source: "wiki",
      score: 0,
    }));
  const run = (session: string) => {
    send("SessionStart", "", session);
    const turn = send("UserPromptSubmit", "你知道怎么做压测吗", session)!.request!;
    return prepareRecall(store, cfg, turn, {
      extras,
      cloud: () => ({
        version: "test",
        valid: () => true,
        search: async (term, _mode, status) => {
          sent.push(term);
          Object.assign(status, { memory: "success", knowledge: "success" });
          return [];
        },
      }),
    }).execute();
  };
  const same = await run("session-123");
  expect(same.response.items.map((item) => item.content)).toEqual(["Atlas 压测", "Bravo 压测"]);
  expect((await run("other-session")).response.items[0].content).toBe("Bravo 压测");
  expect(sent).toEqual(["压测", "压测"]);
  const expanded = prepareRecall(
    store,
    cfg,
    { ...request, prompt: "怎么压测", cloud: false },
    { extras: () => [{ ...extras()[0], text: "Atlas 压力测试方案" }] },
  ).finish();
  expect(expanded.response.items[0].content).toBe("Atlas 压力测试方案");
  const active = prepareRecall(
    store,
    cfg,
    { ...request, prompt: "怎么做压力测试", cloud: false },
    { extras },
  ).finish();
  expect(active.response.items).toHaveLength(2);
  const stats = recallStats(store, host);
  expect(stats.recent[0].diagnostics).toMatchObject({
    local: { wiki: 2 },
    returned: { wiki: 2 },
    status: { memory: "local" },
  });
  expect(JSON.stringify(stats)).not.toMatch(/Atlas|Bravo|怎么|压测|session-123/);
  expect(JSON.stringify(active.response)).not.toContain("diagnostics");
});

it("keeps old and unobserved counts unknown and records only explicit injection feedback", () => {
  const { store, host, cfg, request } = fixture();
  const key = keyOf(host);
  const legacy = { ...recallStats(store, host).recent[0], diagnostics: undefined };
  store.put(
    "recallStats",
    key,
    Array.from({ length: 500 }, () => legacy),
  );
  expect(recallStats(store, host).recent[0].diagnostics).toBeUndefined();
  const result = prepareRecall(
    store,
    cfg,
    { ...request, session: "synthetic", prompt: "星河", cloud: false },
    {
      extras: () => [{ text: "星河架构", source: "dream", score: 1, ref: "fixture" }],
    },
  ).finish();
  const row = () => recallStats(store, host).recent[0];
  expect(row().diagnostics?.injected).toBeUndefined();
  const exposure = keyOf(result.response.traceId, "fixture");
  store.put("dreamExposure", exposure, {
    ...store.require<object>("dreamExposure", exposure),
    injected: true,
  });
  expect(row().diagnostics?.injected).toBe(1);
  expect(recallStats(store, host).total).toBe(500);
  expect(recallStats(store, host).recent).toHaveLength(20);
  expect(JSON.stringify(row())).not.toContain(result.response.traceId);
  cfg.v3!.detail = false;
  prepareRecall(store, cfg, request).finish();
  expect(row().diagnostics).toBeUndefined();
});

it("retries partial searches and only lets hooks reuse completed authorized results", async () => {
  const { store, cfg, host, cwd } = fixture();
  let sent = 0;
  const cloud: Cloud = {
    version: "fixture",
    valid: () => true,
    resolve: () => [],
    search: async (_term, _mode, status) => {
      sent++;
      status.memory = "success";
      status.knowledge = sent === 1 ? "timeout" : "success";
      return [];
    },
  };
  const run = (session?: string, localOnly = false) =>
    prepareRecall(
      store,
      cfg,
      { host, cwd, prompt: "Dream 架构", session, localOnly },
      { cloud: () => cloud },
    ).execute();
  const first = await run("hook");
  expect(first.response.cloud).toEqual({ memory: "success", knowledge: "timeout" });
  expect(recallStats(store, host).recent[0].cloud).toBe("partial");
  await run("second");
  expect(sent).toBe(2);
  await run("third");
  expect(sent).toBe(2);
  await run();
  expect(sent).toBe(3);
  await run("fourth");
  expect(recallStats(store, host).recent[0].cloud).toBe("cache");
  expect((await run("local", true)).response.cloud).toEqual({
    memory: "local",
    knowledge: "local",
  });
  expect(sent).toBe(3);
});

it("intersects four policies, shares leases and pointer caches, suppresses late results and redacts queries", async () => {
  const { store, cfg, host, open, request } = fixture();
  const search = vi.fn(async (term: string) => {
    await new Promise((resolve) => setTimeout(resolve, 25));
    return [
      {
        text: "云端说明",
        source: "memory",
        ref: "pctx-ref-remote",
        score: 2,
        termLength: term.length,
      },
    ];
  });
  const cloud: Cloud = {
    valid: () => true,
    version: "1",
    search: (term, _mode, status) => {
      Object.assign(status, { memory: "success", knowledge: "success" });
      return search(term);
    },
    resolve: (refs) => refs.map((ref) => ({ text: "云端说明", ref, score: 2, source: "memory" })),
  };
  const run = (db = store, prompt = request.prompt) =>
    prepareRecall(
      db,
      cfg,
      { ...request, prompt, session: "session-test" },
      { cloud: () => cloud },
    ).execute();
  for (const recall of ["off", "local", "smart"]) {
    policy(store, host, cfg, { recall });
    const result = await run();
    expect(!!result.block).toBe(recall !== "off");
  }
  expect(search.mock.calls).toEqual([["Atlas 导出规则"]]);
  search.mockClear();
  policy(store, host, cfg, { recall: "parallel", results: 1 });
  const second = open();
  await Promise.all([run(), run(second)]);
  expect(search).toHaveBeenCalledTimes(1);
  expect(search.mock.calls[0][0]).toBe("Atlas 导出规则");
  expect(JSON.stringify(store.all("recallFlight"))).not.toMatch(/云端说明|Atlas/);
  await run(second);
  expect(search).toHaveBeenCalledTimes(1);
  cloud.version = "2";
  await run();
  expect(search).toHaveBeenCalledTimes(2);
  policy(store, host, cfg, { cloudMs: 50 });
  search.mockImplementationOnce(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return [];
  });
  expect((await run()).block).toContain("单列");
  expect(recallStats(store, host).recent[0].cloud).toBe("timeout");
  const pending = run(store, "测试 Git 部署");
  policy(second, host, cfg, { recall: "off" });
  expect((await pending).block).toBeUndefined();
  policy(store, host, cfg, { recall: "local", tokens: 64 });
  expect((await run()).block).toBeUndefined();
});
it("requires both a verified chat audience and the current project for retained chat notes", async () => {
  const { store, cwd, cfg, request, host } = fixture();
  const seed = createRuntimeBundle({ home: cwd });
  cfg.plugins["dingtalk-dws"] = {
    enabled: true,
    source: "builtin:dingtalk-dws",
    scope: "default",
    config: {},
  };
  const since = Date.now() - 1000;
  cfg.dingtalkArchive = { mode: "auto", since, groups: { mode: "auto", since } };
  Object.assign(cfg.dream, {
    enabled: true,
    synthesisEnabled: true,
    chatSince: since,
    autoKnowledge: { since, target: targetOf(cfg) },
  });
  seed.engine.stateStore.saveConfig(cfg);
  seed.archive?.close();
  const bundle = createRuntimeBundle({ home: cwd });
  cleanup.push(() => bundle.archive?.close());
  const { registry, cloudDream } = bundle.archive!;
  const parents = [keyOf("chat-id")],
    audience = keyOf("chat", parents, undefined);
  const project = keyOf("project", store.scope, cwd);
  for (const topic of ["bound", "foreign", "legacy"]) {
    const text = "Dorado " + topic + " 导出规则";
    const source = registry.register("dws", topic, {
      target: "local",
      readers: ["local"],
      rights: ["read", "retain", "summary", "query"],
      until: Number.MAX_SAFE_INTEGER,
      recallAudience:
        topic === "legacy"
          ? undefined
          : {
              project: topic === "foreign" ? keyOf("foreign") : project,
              host,
              audience,
              epoch: cfg.v3!.epoch,
            },
    });
    const original = registry.evidence(registry.revise(source.source, digest(text)), text, topic);
    store.put("message", topic, { kind: "group", evidence: original.key });
    cloudDream!.registerDws({
      sourceName: "dingtalk.group",
      kind: "message",
      object: topic,
      parents,
      original,
      text,
      sent: Date.now(),
      self: false,
      valid: () => true,
    });
  }
  const result = await bundle.engine.projectRecall!({
    ...request,
    prompt: "Dorado",
    localOnly: true,
  });
  expect(result.block).toContain("bound");
  expect(result.block).not.toMatch(/foreign|legacy/);
});
it("revalidates project-bound diary segments, wiki and skill versions before cache reuse", async () => {
  const { cwd, request } = fixture();
  const bundle = createRuntimeBundle({ home: cwd });
  cleanup.push(() => bundle.archive?.close());
  const engine = bundle.engine;
  engine.managedProject = cwd;
  for (const kind of ["wiki", "daily", "skill"] as const) {
    const text = "Atlas " + kind + " 特有资料";
    const result = await engine.curate({
      kind,
      text,
      host: "codex",
      scope: "default",
      localOnly: true,
    });
    const read = async () =>
      JSON.stringify((await engine.projectRecall!({ ...request, localOnly: true })).response.items);
    expect(await read()).toContain(text);
    const other = await engine.projectRecall!({ ...request, cwd: dirname(cwd), localOnly: true });
    expect(JSON.stringify(other.response.items).includes(text)).toBe(kind !== "daily");
    appendFileSync(join(cwd, result.relPath), "changed");
    expect(await read()).not.toContain(text);
  }
});
it("uses both actual adapters with synthetic project receipts and never returns an unbound remote hit", async () => {
  const { store, cwd, cfg, request, proof, text, host } = fixture();
  const seed = createRuntimeBundle({ home: cwd });
  seed.engine.stateStore.saveConfig(cfg);
  seed.archive?.close();
  const bundle = createRuntimeBundle({ home: cwd });
  cleanup.push(() => bundle.archive?.close());
  const registry = bundle.archive!.registry,
    target = targetOf(bundle.engine.getConfig());
  const source = registry.register("manual", "synthetic", {
    rights: ["read", "retain", "query", "search"],
    target,
    readers: ["local"],
    until: Number.MAX_SAFE_INTEGER,
  });
  const revision = registry.revise(source.source, digest(text));
  const fact = registry.evidence(revision, text, "excerpt", [0, 5]);
  store.put("source", source.source, {
    ...store.require<object>("source", source.source),
    active: 1,
  });
  store.put("hostOrigin", source.source, { evidence: proof.key, role: "user" });
  for (const kind of ["knowledge", "memory"]) {
    const ref = {
      kind,
      key: kind,
      target,
      source: source.source,
      version: 1,
      epoch: 1,
      evidence: [fact.key],
      remote: "remote-" + kind,
    };
    store.put("ref", keyOf(kind, ref.remote), ref);
    store.put("job", kind, { ...ref, state: "done" });
  }
  const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
    const payload = JSON.parse(options.body as string);
    const response = payload.messages
      ? {
          memory_nodes: [
            {
              memory_node_id: "remote-memory",
              content: text,
              memory_type: "observation",
              meta_data: { scope: "default" },
            },
          ],
        }
      : {
          data: {
            nodes: [
              { text, metadata: { doc_id: "remote-knowledge", scope: "default" } },
              {
                text: "stale revision",
                metadata: { doc_id: "remote-knowledge", scope: "default" },
              },
              { text: "other project", metadata: { doc_id: "other" } },
            ],
          },
        };
    return Response.json(response);
  });
  vi.stubGlobal("fetch", fetcher);
  policy(store, host, cfg, { recall: "smart" });
  const response = await bundle.engine.projectRecall!({
    ...request,
    prompt: "导出 JSON 错误如何处理",
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(fetcher.mock.calls)).toContain("导出 JSON 错误如何处理");
  expect(response.response.cloud).toEqual({ memory: "success", knowledge: "success" });
  expect(response.block).toContain("Atlas");
  expect(response.block).not.toContain("other project");
  expect(recallStats(store, host).recent[0].diagnostics).toMatchObject({
    memory: { requested: true, raw: 1 },
    knowledge: { requested: true, raw: 3, filtered: 2, invalid: 1, accepted: 1 },
  });
  expect(JSON.stringify(store.all("recallStats"))).not.toMatch(
    /Atlas|other project|remote-knowledge|错误如何处理/,
  );
  bundle.engine.managedProject = cwd;
  const query = { host, query: "Atlas", mode: "hybrid" } as const;
  const local = await bundle.engine.query({ ...query, cloud: false });
  expect(local.items[0].origin).toBe("local");
  expect(fetcher).toHaveBeenCalledTimes(2);
  await bundle.engine.query(query);
  await bundle.engine.query({ ...query, cloud: true });
  expect(fetcher).toHaveBeenCalledTimes(6);
  await bundle.engine.query({ ...query, localOnly: true });
  await bundle.engine.query({ ...query, query: "user: Atlas\nassistant: Dream" });
  await bundle.engine.query({ ...query, query: "password: synthetic" });
  expect(fetcher).toHaveBeenCalledTimes(6);
  registry.withdraw(proof.key);
  const revoked = await bundle.engine.query({ ...query, query: "AEM" });
  expect(revoked.items).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(8);
  expect(recallStats(store, host).recent[0].diagnostics?.knowledge).toMatchObject({
    raw: 3,
    filtered: 3,
    invalid: 0,
    accepted: 0,
  });
  fetcher.mockRejectedValueOnce(Error("synthetic failure"));
  await bundle.engine.query({ query: "你知道怎么做压测吗", mode: "memories" });
  const general = recallStats(store, "general").recent[0];
  expect(general.diagnostics?.status?.memory).toBe("error");
  expect(general.diagnostics?.memory.raw).toBeUndefined();
  expect(JSON.stringify(general)).not.toMatch(/压测|synthetic/);
  fetcher.mockResolvedValueOnce(Response.json({ memory_nodes: [] }));
  await bundle.engine.query({ query: "压力测试", mode: "memories" });
  expect(recallStats(store, "general").recent[0].diagnostics?.memory).toMatchObject({
    raw: 0,
    filtered: 0,
    accepted: 0,
    invalid: 0,
  });
  policy(store, host, cfg, { recall: "local" });
  expect((await bundle.engine.query(query)).cloud).toEqual({
    memory: "denied",
    knowledge: "denied",
  });
  policy(store, host, cfg, { recall: "smart" });
  store.drop("hostInstall", host);
  store.put("legacyDenied", host, true);
  bundle.engine.managedProject = undefined;
  await expect(bundle.engine.query(query)).rejects.toMatchObject({ code: "SCOPE_DENIED" });
  expect(fetcher).toHaveBeenCalledTimes(10);
});
