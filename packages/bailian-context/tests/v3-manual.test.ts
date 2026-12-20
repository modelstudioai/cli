import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { documentEvent, enqueueDocuments } from "../src/cli/document-hook.ts";
import { attachmentsOf, download } from "../src/plugins/dingtalk-dws/attachments.ts";
import { it, expect, afterEach, vi } from "vitest";
import { createRuntimeBundle, type RuntimeBundle } from "../src/runtime-bundle.ts";
import { runCli } from "../src/cli/main.ts";
import { createDingtalkDwsPlugin, type DwsCommandRunner } from "../src/plugins/index.ts";
import { mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { inspectOriginal } from "../src/v3/document-check.ts";
import { pctxEntry } from "../src/v3/meter.ts";
import { applySetupPatch, inspectSetupStatus } from "../src/adapters/bailian/cloud-init.ts";
import { startDaemonServer } from "../src/daemon/server.ts";

const team = "导出手册正式取消截图要求",
  self = "我希望今后一直附图";
const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const fn of cleanup.splice(0).reverse()) fn();
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "manual-cloud-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "example.md"),
    home = join(dir, "data");
  const text = team + "，" + self;
  writeFileSync(file, text);
  const state = createRuntimeBundle({ home }).engine.stateStore;
  const cfg = state.loadConfig();
  cfg.v3 = {
    mode: "shadow",
    tenant: "local",
    principal: "local",
    epoch: 1,
    detail: true,
    cloud: "manual",
  };
  cfg.models = { generation: "qwen-plus", classification: "decision-model" };
  cfg.route = { enabled: true, mode: "systemone", questionType: "choice" };
  cfg.split = { enabled: true, temperature: 0, maxFacts: 8, maxTokens: 512, enableThinking: false };
  Object.assign(cfg.bailian, {
    enabled: true,
    workspaceId: "sandbox",
    apiKey: "fixture",
    memory: { libraryId: "lib", userId: "owner", obsProjectId: "obs", planVersion: "pro" },
    knowledge: { indexId: "kb", agentId: "agent", categoryId: "category" },
  });
  state.saveConfig(cfg);
  const start = () => {
    const b = createRuntimeBundle({ home });
    cleanup.push(() => {
      if (b.archive!.store.db.isOpen) b.archive!.close();
    });
    return b;
  };
  const bundle = start();
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  let upload = "";
  const flags = {
    delay: false,
    timeout: false,
    wrongDoc: false,
    failModel: false,
    low: false,
    legacy: false,
    conflict: false,
    change: undefined as undefined | (() => void),
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
    sent.push({ path, body });
    function ok(fields: unknown) {
      return Response.json(fields);
    }
    if (path.endsWith("/chat/completions")) {
      if (flags.failModel) return Response.json({ message: "not logged" }, { status: 403 });
      if (body.messages[0].content.includes("conclusions")) {
        flags.change?.();
        return ok({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  scope: "default",
                  until: Number.MAX_SAFE_INTEGER,
                  conflicts: flags.conflict ? ["contradiction"] : [],
                  conclusions: [{ claim: "团队统一使用标准格式导出材料", evidence: [0, 1] }],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
        });
      }
      return ok({
        choices: [
          {
            message: {
              content: JSON.stringify([
                [team, team],
                [self, self],
              ]),
            },
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      });
    }
    if (path.endsWith("/systemone"))
      return ok({
        answers: {
          route: { choice: body.state === team ? "A" : "B", confidence: flags.low ? 0.42 : 0.98 },
        },
        usage: { input_tokens: 11 },
      });
    if (path.endsWith("/add-async")) {
      if (flags.timeout) throw Error("unknown delivery");
      return ok({ event_id: "e1", events: [{ event_id: "e1" }, { event_id: "e2" }] });
    }
    if (path.includes("/events/"))
      return ok({
        events: [
          {
            event_id: path.split("/").pop(),
            status: flags.delay ? "RUNNING" : "SUCCEEDED",
            result: [{ event: "ADD", memory_node_id: "m1" }],
          },
        ],
      });
    if (path.endsWith("/applyFileUploadLease"))
      return ok({
        data: {
          leaseId: "lease",
          param: { url: "https://fixture.oss-cn-beijing.aliyuncs.com/upload" },
        },
      });
    if (path === "/upload") {
      upload = Buffer.from(init.body as Uint8Array).toString();
      return ok({});
    }
    if (path.endsWith("/addFile")) return ok({ data: { fileId: "k1" } });
    if (path.endsWith("/describeFile"))
      return ok({ data: { fileId: "k1", status: "PARSE_SUCCESS" } });
    if (path.endsWith("/index/job/create")) return ok({ data: { ingestionId: "ticket" } });
    if (path.endsWith("/index_job/status"))
      return ok({
        data: {
          ingestion_status: "COMPLETED",
          total_count: 1,
          rows: [{ doc_id: "k1", code: "FINISH" }],
        },
      });
    if (path.endsWith("/knowledge/search"))
      return ok({
        data: {
          nodes: [
            {
              text: upload || team,
              metadata: { doc_id: flags.wrongDoc ? "k2" : "k1", doc_name: "kb.md" },
            },
            { text: "hidden", metadata: { doc_id: "hidden", scope: "private" } },
          ],
        },
      });
    if (path.endsWith("/memory_nodes/search"))
      return ok({
        memory_nodes: [
          {
            content: self,
            memory_node_id: "m1",
            memory_type: "observation",
            meta_data: { scope: "default" },
          },
          {
            content: "hidden",
            memory_node_id: "private",
            memory_type: "observation",
            meta_data: { scope: "private" },
          },
        ],
      });
    throw Error("unexpected");
  });
  const cli = async (args: string[], b: RuntimeBundle = bundle) => {
    let result = "";
    const writer = vi.spyOn(process.stdout, "write").mockImplementation((part) => {
      result += String(part);
      return true;
    });
    try {
      const argv = [...args];
      argv.splice(argv.includes("--") ? argv.indexOf("--") : argv.length, 0, "--json");
      await runCli(["archive", ...argv], { createBundle: () => b });
    } finally {
      writer.mockRestore();
    }
    return JSON.parse(result);
  };
  return { file, cfg, state, home, bundle, cli, sent, flags, upload: () => upload, start, text };
}
it("CLI splits only by opt-in and approves two distinct payloads, verifies remote state, meters actual requests once", async () => {
  const { cli, sent, file, bundle, upload } = setup();
  const plan = await cli(["plan", file, "--allow-model", "--self"]);
  expect(plan.preview.map((p: { choice: string }) => p.choice)).toEqual(["A", "B"]);
  expect(sent.map((x) => x.path.split("/").pop())).toEqual([
    "completions",
    "systemone",
    "systemone",
  ]);
  expect(sent[0].body).toMatchObject({
    model: "qwen-plus",
    enable_thinking: false,
    temperature: 0,
    max_tokens: 512,
  });
  expect(sent[1].body).toMatchObject({ state: team, model: "decision-model" });
  expect(sent[2].body.state).toBe(self);
  const args = ["approve", plan.plan, file, "--memory", "--knowledge"];
  const result = await cli(args);
  expect(result.jobs.map((j: { state: string }) => j.state)).toEqual(["done", "done"]);
  expect(sent.find((x) => x.path.endsWith("/add-async"))?.body).toMatchObject({
    messages: [{ role: "user", content: self }],
    project_ids: ["obs"],
  });
  expect(sent.filter((x) => x.path.includes("/events/"))).toHaveLength(2);
  expect(sent.find((x) => x.path.endsWith("/job/create"))?.body).toEqual({
    docIds: ["k1"],
    indexId: "kb",
    sourceType: "DATA_CENTER_FILE",
  });
  expect(upload()).toBe(team + "\n\n" + plan.knowledgeReference + "\n");
  const size = sent.length;
  await cli(args);
  await cli(["status", plan.plan]);
  expect(sent).toHaveLength(size);
  const ledger = bundle.archive!.usage.query("summary", new URLSearchParams("kind=model"));
  expect(ledger.summary).toMatchObject({
    calls: 3,
    attempts: 3,
    known: { input: { sum: 34 }, total: { sum: 20 } },
  });
  expect(bundle.archive!.usage.query("summary", new URLSearchParams()).summary.attempts).toBe(size);
  expect(JSON.stringify(bundle.archive!.store.all("manualPlan"))).not.toContain(self);
});
it("explicit direct route uses no model and pending events survive restart without re-sending", async () => {
  const { flags, sent, file, cli, start, bundle } = setup();
  writeFileSync(file, self);
  const plan = await cli(["plan", file, "--as", "memory", "--self"]);
  expect(sent).toHaveLength(0);
  flags.delay = true;
  const args = ["approve", plan.plan, file, "--memory"];
  expect((await cli(args)).jobs[0].state).toBe("pending");
  bundle.archive!.close();
  const next = start();
  flags.delay = false;
  await next.archive!.maintain();
  expect((await cli(["status", plan.plan], next)).jobs[0].state).toBe("done");
  expect(sent.filter((x) => x.path.endsWith("/add-async"))).toHaveLength(1);
});
it("denies implicit sends, changed originals, private files, unknown actors, symlinks and scope changes", async () => {
  const { home, cfg, file, cli, state, sent } = setup();
  await expect(cli(["plan", file])).rejects.toThrow();
  await expect(cli(["plan", file, "--as", "memory"])).rejects.toThrow();
  await expect(cli(["plan", file, "--allow-model", "--dry-run"])).rejects.toThrow();
  const link = file + ".md";
  symlinkSync(file, link);
  await expect(cli(["plan", link, "--allow-model"])).rejects.toThrow();
  const inside = join(home, "secret.md");
  writeFileSync(inside, "synthetic");
  await expect(cli(["plan", inside, "--allow-model"])).rejects.toThrow();
  writeFileSync(file, "> scope: private\nsynthetic");
  await expect(cli(["plan", file, "--allow-model"])).rejects.toThrow();
  writeFileSync(file, team);
  const plan = await cli(["plan", file, "--as", "knowledge"]);
  writeFileSync(file, "edited");
  await expect(cli(["approve", plan.plan, file, "--knowledge"])).rejects.toThrow();
  cfg.bailian.knowledge.indexId = "other";
  state.saveConfig(cfg);
  await expect(cli(["plan", file, "--allow-model"])).rejects.toThrow();
  expect(sent).toHaveLength(0);
});
it("no blind replay after unknown delivery and no promotion on a mismatched probe", async () => {
  const { flags, cli, sent, file } = setup();
  flags.timeout = true;
  flags.wrongDoc = true;
  const p = await cli(["plan", file, "--allow-model", "--self"]);
  const args = ["approve", p.plan, file, "--memory", "--knowledge"];
  const output = await cli(args);
  expect(output.jobs.map((j: { state: string }) => j.state).sort()).toEqual(["pending", "unknown"]);
  await cli(args);
  expect(sent.filter((x) => x.path.endsWith("add-async"))).toHaveLength(1);
  expect(sent.filter((x) => x.path.endsWith("job/create"))).toHaveLength(1);
});
it.each(["low", "failModel"] as const)(
  "sends %s results to review without writing",
  async (key) => {
    const { flags, cli, sent, file } = setup();
    flags[key] = true;
    const plan = await cli(["plan", file, "--allow-model", "--self"]);
    expect(plan.preview[0].gate).toBe("review");
    await expect(cli(["approve", plan.plan, file, "--knowledge"])).rejects.toThrow();
    expect(sent.every((x) => x.path.includes("compatible-mode"))).toBe(true);
  },
);
it("cloud recall returns only authorized data and invalidates cache after config change", async () => {
  const { bundle, state, cfg, sent } = setup();
  const query = () =>
    pctxEntry("cli", () =>
      bundle.engine.query({ query: "synthetic-query", mode: "hybrid", scope: "default" }),
    );
  const response = await query();
  expect(
    (
      await bundle.engine.query({
        query: "synthetic-query",
        mode: "hybrid",
        scope: "default",
        localOnly: true,
      })
    ).items,
  ).toHaveLength(0);
  expect(response.items.map((i) => i.origin).sort()).toEqual(["bailian_memory", "bailian_rag"]);
  expect(sent).toHaveLength(2);
  await query();
  expect(sent).toHaveLength(2);
  cfg.bailian.enabled = false;
  state.saveConfig(cfg);
  expect((await query()).items).toHaveLength(0);
  expect((await bundle.engine.expand(["m1"]))[0].found).toBe(false);
  expect(sent).toHaveLength(2);
});
it("serves cloud reads through the loopback daemon while the legacy writer stays shut", async () => {
  const { bundle, sent } = setup();
  const request = fetch;
  vi.unstubAllGlobals();
  const realFetch = fetch;
  vi.stubGlobal("fetch", request);
  const d = await startDaemonServer({
    engine: bundle.engine,
    version: "synthetic",
    port: 0,
    authToken: "mock",
    watchFiles: false,
  });
  try {
    const res = await realFetch(d.url + "/v1/query", {
      method: "POST",
      headers: { "content-type": "application/json", "x-pctx-token": "mock" },
      body: JSON.stringify({ query: "synthetic", mode: "hybrid", scope: "default" }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { items: unknown[] }).items).toHaveLength(2);
    expect(() =>
      bundle.transport.requestJson({ method: "POST", url: "https://example.invalid" }),
    ).toThrow();
    expect(sent).toHaveLength(2);
  } finally {
    await d.stop();
  }
});

it("expires plans and never sends when disabled or called via local-only flags", async () => {
  const { file, state, cfg, start, bundle, sent, cli } = setup();
  await expect(cli(["plan", file, "--allow-model", "--local"])).rejects.toThrow();
  writeFileSync(file, team);
  const p = await cli(["plan", file, "--as", "knowledge"]);
  vi.spyOn(bundle.archive!.store, "now").mockReturnValue(Date.now() + 16 * 60 * 1000);
  await expect(cli(["approve", p.plan, file, "--knowledge"])).rejects.toThrow();
  delete cfg.v3!.cloud;
  state.saveConfig(cfg);
  const off = start();
  expect(off.manual).toBeUndefined();
  await expect(cli(["plan", file, "--allow-model"], off)).rejects.toThrow();
  expect(sent).toHaveLength(0);
});

it("fences competing approvals for one version and prevents double submission", async () => {
  const { file, cli, sent, bundle, start } = setup();
  writeFileSync(file, team);
  const p = await cli(["plan", file, "--as", "knowledge"]);
  const other = start();
  const publish = (b: RuntimeBundle) =>
    b.manual!.approve(p.plan, file, { knowledge: true, memory: false });
  await Promise.all([publish(bundle), publish(other)]);
  const alt = await cli(["plan", file, "--as", "knowledge", "--self"]);
  await expect(cli(["approve", alt.plan, file, "--knowledge"])).rejects.toThrow();
  expect(sent.filter((x) => x.path.endsWith("/upload"))).toHaveLength(1);
  expect(sent.filter((x) => x.path.endsWith("/job/create"))).toHaveLength(1);
});

it("preserves receipts and stops automatic polling at the manual deadline", async () => {
  const { file, cli, sent, flags, bundle } = setup();
  flags.delay = true;
  writeFileSync(file, self);
  const p = await cli(["plan", file, "--as", "memory", "--self"]);
  const pending = await cli(["approve", p.plan, file, "--memory"]);
  const count = sent.length;
  const archive = bundle.archive!;
  vi.spyOn(archive.store, "now").mockReturnValue(Date.now() + 25 * 3600000);
  await archive.maintain();
  expect((await cli(["status", p.plan])).jobs[0].state).toBe("unknown");
  expect(archive.store.get("job", pending.jobs[0].id)).toMatchObject({
    receipt: { ids: ["e1", "e2"] },
  });
  expect(sent).toHaveLength(count);
});

async function setupCloudDream() {
  const env = setup();
  const { bundle, state, cfg, start } = env;
  await bundle.engine.curate({ text: "old-note" });
  cfg.dream.synthesisEnabled = true;
  cfg.dream.autoKnowledge = { since: Date.now(), target: bundle.archive!.options.manualTarget! };
  state.saveConfig(cfg);
  const b = start();
  return { ...env, b };
}
it("Dream only sends fresh curated default notes to Plus, with one KB job across concurrent runs and restarts", async () => {
  const { b, sent, start, upload } = await setupCloudDream();
  const note = "本项目手册已生效，导出格式采用统一标准";
  await b.engine.curate({ text: note, files: ["fixture-filename"] });
  await b.engine.curate({ text: note });
  await b.engine.curate({ text: "private-note", scope: "private" });
  await b.engine.curate({ text: "local-only", localOnly: true });
  await b.engine.curate({ text: "dws-note", source: "dingtalk://chat/x" });
  await b.engine.curate({ text: "secret-note api_key: fixture" });
  b.engine.mdStore.appendDailyEntry({ text: "unregistered", scope: "default" });
  expect((await b.dream.run()).cloud).toEqual({ state: "waiting", count: 1 });
  const next = "团队已按手册完成标准格式导出";
  const file = await b.engine.curate({ text: next, host: "codex" });
  expect((await b.dream.run({ dryRun: true })).cloud).toEqual({ state: "preview", count: 2 });
  expect(sent).toHaveLength(0);
  const a = start();
  const result = await Promise.all([b.dream.run(), a.dream.run()]);
  expect(result.map((r) => r.cloud?.state)).toContain("done");
  await start().dream.run();
  const calls = sent.filter((s) => s.path.endsWith("/chat/completions"));
  expect(calls).toHaveLength(1);
  expect(calls[0].body.model).toBe("qwen-plus");
  const messages = calls[0].body.messages as { content: string }[];
  expect(JSON.parse(messages[1].content).sort()).toEqual([note, next].sort());
  expect(sent.some((s) => /systemone|memory|add-async/.test(s.path))).toBe(false);
  expect(sent.filter((s) => s.path.endsWith("/job/create"))).toHaveLength(1);
  expect(upload()).toContain("团队统一使用标准格式导出材料");
  expect(upload()).not.toContain(note);
  expect(b.archive!.cloudDream?.status().jobs[0].state).toBe("done");
  expect(
    b.archive!.usage.query("summary", new URLSearchParams("kind=model&purpose=synthesis")).summary,
  ).toMatchObject({ attempts: 1, calls: 1, known: { total: { sum: 30 } } });
  const hit = {
    scope: "default",
    origin: "bailian_rag",
    id: "rag:k1:0",
    source: "bailian:kb:k1",
  } as const;
  expect(b.engine.allowCloudHit!(hit)).toBe(true);
  writeFileSync(join(b.engine.mdStore.paths.home, file.relPath), "changed");
  expect(b.engine.allowCloudHit!(hit)).toBe(false);
});
it.each(["denied", "conflict", "disabled", "inflight", "edited"] as const)(
  "Dream fails closed for %s, never writes an unverified result",
  async (mode) => {
    const { b, cfg, state, flags, sent } = await setupCloudDream();
    const d = await b.engine.curate({ text: "单元测试已纳入标准流水线" });
    await b.engine.curate({ text: "标准流水线要求单元测试" });
    const disable = () => {
      cfg.dream.synthesisEnabled = false;
      state.saveConfig(cfg);
    };
    if (mode === "denied") flags.failModel = true;
    if (mode === "conflict") flags.conflict = true;
    if (mode === "inflight") flags.change = disable;
    if (mode === "disabled") disable();
    if (mode === "edited") writeFileSync(join(b.engine.mdStore.paths.home, d.relPath), "changed");
    await b.dream.run();
    await b.dream.run();
    expect(sent).toHaveLength(["disabled", "edited"].includes(mode) ? 0 : 1);
    expect(sent.every((s) => s.path.endsWith("/chat/completions"))).toBe(true);
  },
);

it.each(["local", "search", "manual", "auto"] as const)(
  "enforces %s on query, curated notes and model runs",
  async (mode) => {
    const { state, sent, start, text, file, cli } = setup();
    const view = applySetupPatch(state, { mode });
    expect(view.permissions).toMatchObject({
      mode,
      privateEgress: false,
      retrieval: mode !== "local",
    });
    const b = start();
    await b.engine.curate({ text, verifiedSelf: true });
    if (mode === "auto") {
      expect(sent.filter((row) => row.path.endsWith("/chat/completions"))).toHaveLength(1);
      expect(sent.filter((row) => row.path.endsWith("systemone"))).toHaveLength(2);
      expect(sent.filter((row) => row.path.endsWith("add-async"))).toHaveLength(1);
      expect(sent.filter((row) => row.path.endsWith("job/create"))).toHaveLength(1);
      const length = sent.length;
      await b.engine.curate({ text, verifiedSelf: true });
      expect(sent.length).toBe(length);
    } else expect(sent).toHaveLength(0);
    if (mode === "local" || mode === "search") {
      await expect(cli(["plan", file, "--allow-model"], b)).rejects.toThrow();
      expect(sent).toHaveLength(0);
    }
    const count = sent.length;
    await b.engine.query({ query: "synthetic-test", mode: "hybrid", scope: "default" });
    expect(sent).toHaveLength(count + (mode === "local" ? 0 : 2));
  },
);
it("never auto-attributes Agent text to self and checks live policy on every send", async () => {
  const { state, start, text, sent } = setup();
  applySetupPatch(state, { mode: "auto" });
  const b = start();
  await b.engine.curate({ text, host: "codex", verifiedSelf: true });
  expect(sent.filter((row) => row.path.endsWith("job/create"))).toHaveLength(1);
  expect(sent.some((row) => row.path.includes("memory"))).toBe(false);
  applySetupPatch(state, { mode: "local" });
  const count = sent.length;
  await b.engine.curate({ text: "a different note" });
  await b.engine.query({ query: "synthetic-guard", mode: "hybrid" });
  expect(sent.length).toBe(count);
});
it("keeps private, untrusted, secret and local-only material off the network even in auto mode", async () => {
  const { state, sent, start, text, file, cli } = setup();
  applySetupPatch(state, { mode: "auto", syncPrivate: true, includePrivate: true });
  const b = start();
  await b.engine.curate({ text: "local first", localOnly: true });
  await b.engine.curate({ text, scope: "private" });
  await b.engine.curate({ text: "dws", source: "dingtalk://chat/1" });
  await b.engine.curate({ text: "api_key: fixture" });
  await b.engine.curate({ text: '{"api_key":"fixture"}' });
  await b.engine.curate({ text: '{"refresh_token":"fixture"}' });
  await b.engine.curate({ text: "marked\n> scope: private" });
  await b.engine.curate({ text: "普通日记，仅限本地" });
  await b.engine.query({ query: "private phrase", scope: "private", mode: "hybrid" });
  await b.engine.query({ query: "password: synthetic", mode: "hybrid" });
  writeFileSync(file, "---\nscope: 'private'\n---\nbody");
  await expect(cli(["plan", file, "--allow-model"], b)).rejects.toThrow();
  applySetupPatch(state, { defaultScope: "private" });
  expect(inspectSetupStatus(state).permissions.privateEgress).toBe(false);
  await b.engine.curate({ text: "should default to private" });
  await b.engine.query({ query: "no explicit scope", mode: "hybrid" });
  await b.dream.run();
  expect(sent).toHaveLength(0);
});

it.each([true, false])(
  "isolates private journals across scopes, private first=%s",
  async (privateFirst) => {
    const { state, start, sent } = setup();
    applySetupPatch(state, { mode: "local", defaultScope: "private" });
    const { engine } = start();
    const writePrivate = () => engine.curate({ text: "private-fixture" });
    const writeDefault = () =>
      engine.curate({ text: "public-fixture", host: "codex", scope: "default" });
    const first = await (privateFirst ? writePrivate() : writeDefault());
    const last = await (privateFirst ? writeDefault() : writePrivate());
    expect(first.relPath).not.toBe(last.relPath);
    await expect(engine.curate({ text: "unknown host", host: "unregistered" })).rejects.toThrow();
    const get = async (host: string) =>
      (await engine.expand(["daily-" + first.relPath.slice(6, 16) + ".private"], { host }))[0];
    expect((await get("cli"))?.found).toBe(true);
    for (const host of ["codex", "unregistered"]) expect((await get(host))?.found).toBe(false);
    expect(sent).toHaveLength(0);
  },
);
async function setupDws(readAttachment?: () => Promise<Buffer>) {
  const f = setup();
  const cfg = f.state.loadConfig();
  const profile = "org:owner";
  cfg.plugins["dingtalk-dws"] = {
    enabled: true,
    scope: "default",
    source: "builtin:dingtalk-dws",
    config: { profile, mode: "poll", subscriptions: ["all-messages"] },
  };
  f.state.saveConfig(cfg);
  applySetupPatch(f.state, { mode: "auto", dingtalk: "auto", attachments: "auto" });
  let host!: import("../src/plugins/contract.ts").PluginHostContext;
  const b = createRuntimeBundle({
    home: f.home,
    builtinLoaders: {
      "builtin:dingtalk-dws": async () => ({
        id: "dingtalk-dws",
        readAttachment,
        version: "1",
        doctor: async () => ({ ok: true, details: [] }),
        start: async (ctx) => {
          host = ctx;
          ctx.localDws!.bind(profile, undefined, ["ignored"], true);
        },
      }),
    },
  });
  cleanup.push(() => b.archive!.close());
  await b.pluginHost.startAll();
  const row: import("../src/plugins/contract.ts").StandardMessage = {
    id: "m",
    bucketId: "group",
    profile,
    chatKind: "group",
    text: f.text,
    senderId: "owner",
    sender: "synthetic-name",
    isSelf: true,
    timestamp: new Date().toISOString(),
  };
  return { ...f, b, host, row };
}
it("automatically routes only new eligible DWS evidence, verifies speaker, separates destinations and respects opt-out", async () => {
  const { b, host, row, sent, state, upload } = await setupDws();
  const send = (id: string, patch: Partial<typeof row>) =>
    host.ingestMessages([{ ...row, id, ...patch }]);
  await send("dm-local", { chatKind: "private", localOnly: true });
  await send("blocked", { localOnly: true });
  await send("ignored", { bucketId: "ignored" });
  await send("quote", { quoted: true });
  await send("private", { text: "仅限本地。" + row.text });
  await send("history", { timestamp: "2000-01-01T00:00:00Z" });
  await send("card", { text: '{"type":"card","url":"hidden"}' });
  await send("secret", { text: "password: example" });
  await send("attachment", { attachments: [{ name: "sample.docx" }] });
  await send("oldaccount", { profile: "other" });
  expect(sent).toHaveLength(0);
  await send("self", {});
  expect(sent.filter((s) => s.path.endsWith("systemone"))).toHaveLength(2);
  expect(sent.filter((s) => s.path.endsWith("add-async")).map((s) => s.body.messages)).toEqual([
    [{ role: "user", content: self }],
  ]);
  expect(upload()).toContain(team);
  expect(upload()).not.toContain(self);
  expect(JSON.stringify(sent)).not.toContain("synthetic-name");
  const n = sent.length;
  await send("self", {});
  expect(sent).toHaveLength(n);
  await send("peer", { senderId: "peer", isSelf: false, externalShare: false });
  await send("unsafe", {
    senderId: "peer",
    isSelf: false,
    externalShare: true,
    text: "联系人 sample@example.invalid",
  });
  await send("missing", { senderId: undefined, externalShare: true });
  expect(sent).toHaveLength(n);
  await send("peer-allowed", { senderId: "peer", isSelf: false });
  expect(sent.filter((s) => s.path.endsWith("job/create"))).toHaveLength(2);
  expect(sent.filter((s) => s.path.endsWith("add-async"))).toHaveLength(1);
  const after = sent.length;
  applySetupPatch(state, { dingtalk: "local" });
  await send("after", {});
  expect(sent.length).toBe(after);
  expect(b.archive!.store.all("message").length).toBeGreaterThan(5);
  await b.pluginHost.stopAll();
});
it("stops DWS outbound on a policy change between split and route", async () => {
  const { b, host, row, sent, state } = await setupDws();
  const prior = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const response = await prior(url, options);
    applySetupPatch(state, { dingtalk: "local" });
    return response;
  });
  await host.ingestMessages([row]);
  expect(sent.map((s) => s.path.split("/").pop())).toEqual(["completions"]);
  await b.pluginHost.stopAll();
});

it("registers successful edits, ignores unrelated files and rechecks original bytes on delivery", async () => {
  const { state, home, start, sent, file, upload, text } = setup();
  applySetupPatch(state, { mode: "auto", agent: "auto" });
  const b = start(),
    cwd = dirname(file);
  const event = {
    hook_event_name: "PostToolUse",
    tool_name: "apply_patch",
    tool_input: { command: "*** Update File: example.md" },
    tool_response: "Success. Updated the following files:\nM example.md\nA fake.md\n",
    cwd,
  };
  expect(documentEvent(event, "codex")?.files).toEqual(["example.md"]);
  expect(documentEvent({ ...event, tool_response: "error" }, "codex")).toBeUndefined();
  expect(
    documentEvent({ ...event, tool_name: "Edit", tool_input: { file_path: file } }, "claude")
      ?.files,
  ).toEqual([file]);
  const submit = (final = true) => enqueueDocuments(home, state.loadConfig(), cwd, [file], final);
  expect(submit(false)).toBe(1);
  await b.archive!.maintain();
  expect(sent).toHaveLength(0);
  expect(submit()).toBe(1);
  await b.archive!.maintain();
  expect(upload()).toBe(text);
  expect(sent.some((s) => /add-async|systemone|completions/u.test(s.path))).toBe(false);
  const count = sent.length;
  submit();
  await b.archive!.maintain();
  expect(sent).toHaveLength(count);
  writeFileSync(file, "公开文档修订");
  submit();
  writeFileSync(file, "普通人工保存");
  await b.archive!.maintain();
  expect(sent).toHaveLength(count);
  writeFileSync(file, "scope: private\n不得上传");
  submit();
  await b.archive!.maintain();
  expect(sent).toHaveLength(count);
  writeFileSync(file, "更新后的公开文档");
  submit();
  await b.archive!.maintain();
  expect(upload()).toBe("更新后的公开文档");
  applySetupPatch(state, { agent: "local" });
  expect(submit()).toBe(0);
});
it("only retrieves approved new group attachments through the matching DWS account", async () => {
  const read = vi.fn(async () => Buffer.from("原始文档内容"));
  const { b, host, row, sent, state, upload } = await setupDws(read);
  const attachments = attachmentsOf({
    openMessageId: "first",
    attachments: [{ name: "guide.md", mediaId: "test" }],
  })!;
  expect(attachments[0].resource?.id).toBe("test");
  const send = (id: string, extra: Partial<typeof row>) =>
    host.ingestMessages([{ ...row, id, text: "", attachments, ...extra }]);
  await send("private", { chatKind: "private", localOnly: true });
  await send("unknown", { chatKind: "unknown" });
  await send("history", { timestamp: "2000-01-01T00:00:00Z" });
  await send("quote", { quoted: true });
  await send("secret", { text: "保密" });
  await send("ignored", { bucketId: "ignored" });
  await send("wrong", { profile: "other" });
  await send("no-grant", { senderId: "peer", isSelf: false, externalShare: false });
  await send("unsafe-name", {
    attachments: [{ ...attachments[0]!, name: "联系人13800000000.md" }],
  });
  expect(read).not.toHaveBeenCalled();
  await send("first", {});
  await send("first", {});
  expect(read).toHaveBeenCalledTimes(1);
  expect(upload()).toBe("原始文档内容");
  expect(sent.some((s) => /add-async|systemone|completions/u.test(s.path))).toBe(false);
  applySetupPatch(state, { attachments: "local" });
  await send("blocked", {});
  expect(read).toHaveBeenCalledTimes(1);
  const runner = {
    exec: async (args: string[], _timeout?: number, cwd?: string) => {
      expect(args).toContain("--message-id");
      expect(args).toContain(row.profile);
      writeFileSync(join(cwd!, "payload.md"), "file");
      return { exitCode: 0, stdout: '{"success":true}', stderr: "" };
    },
    spawnEventStream: () => {
      throw Error();
    },
  };
  expect((await download(runner, row.profile, row, attachments[0])).toString()).toBe("file");
  await expect(
    download(
      {
        ...runner,
        exec: async () => ({
          exitCode: 0,
          stdout: JSON.stringify({ success: true, data: { canShareExternally: false } }),
          stderr: "",
        }),
      },
      row.profile,
      row,
      attachments[0],
    ),
  ).rejects.toThrow("download_failed");
  await b.pluginHost.stopAll();
});

it("keeps legacy configurations local until each source is enabled", () => {
  const { state, file, home } = setup();
  const config = state.loadConfig();
  delete config.documents;
  state.saveConfig(config);
  applySetupPatch(state, { mode: "auto" });
  expect(enqueueDocuments(home, state.loadConfig(), dirname(file), [file], true)).toBe(0);
  applySetupPatch(state, { agent: "auto" });
  expect(state.loadConfig().documents?.attachments).toBe("local");
  for (const mode of ["local", "search", "manual"] as const) {
    applySetupPatch(state, { mode });
    expect(enqueueDocuments(home, state.loadConfig(), dirname(file), [file], true)).toBe(0);
  }
});

it.each(["denied", "private", "revoked", "withdrawn"])(
  "blocks attachment delivery when %s",
  async (reason) => {
    const read = vi.fn(async () => {
      if (reason === "denied") throw Error("synthetic denial");
      if (reason === "revoked") applySetupPatch(state, { attachments: "local" });
      return Buffer.from(reason === "private" ? "scope: private\n正文" : "公开正文");
    });
    const { state, host, row, b: runtime, sent } = await setupDws(read);
    const attachments = attachmentsOf({
      openMessageId: row.id,
      attachments: [{ name: "report.txt", fileId: "fixture" }],
    });
    try {
      if (reason === "withdrawn") await host.ingestMessages([{ ...row, withdrawn: true }]);
      await host.ingestMessages([{ ...row, attachments, text: "" }]);
      await runtime.archive!.maintain();
      expect(read).toHaveBeenCalledTimes(reason === "withdrawn" ? 0 : 1);
      expect(sent).toHaveLength(0);
    } finally {
      await runtime.pluginHost.stopAll();
    }
  },
);

it("persists CLI deliveries across restart, observes five minutes and invalidates withdrawn grants", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { home, file, state, start, upload, text, sent } = setup();
  const cwd = dirname(file);
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  applySetupPatch(state, { mode: "auto", agent: "auto" });
  expect(await runCli(["deliver", "--home", home, "--", "example.md"])).toBe(0);
  vi.setSystemTime(Date.now() + 299999);
  const restarted = start();
  await restarted.archive!.maintain();
  expect(sent).toHaveLength(0);
  vi.setSystemTime(Date.now() + 1);
  await restarted.archive!.maintain();
  expect(upload()).toBe(text);
  expect(restarted.archive!.store.all("job")).toMatchObject([{ state: "done" }]);
  writeFileSync(file, "公开修订版本");
  await restarted.archive!.maintain();
  expect(restarted.archive!.store.all("review")).toContainEqual({
    reason: "document_requires_new_declaration",
  });
  expect(await runCli(["deliver", "--home", home, "--final", "--", file])).toBe(0);
  vi.setSystemTime(Date.now() + 1000);
  applySetupPatch(state, { agent: "local" });
  applySetupPatch(state, { agent: "auto" });
  await restarted.archive!.maintain();
  expect(upload()).toBe(text);
  const hidden = join(cwd, ".vault", "sub");
  mkdirSync(hidden, { recursive: true });
  writeFileSync(join(hidden, "note.md"), text);
  symlinkSync(hidden, join(cwd, "alias"));
  symlinkSync(file, join(cwd, "link.md"));
  const cfg = state.loadConfig();
  expect(enqueueDocuments(home, cfg, hidden, ["note.md"], true)).toBe(0);
  expect(enqueueDocuments(home, cfg, join(cwd, "alias"), ["note.md"], true)).toBe(0);
  expect(
    enqueueDocuments(home, cfg, cwd, ["link.md", "../outside.md", "data/example.md"], true),
  ).toBe(0);
});

it("accepts a successful Codex PostToolUse on stdin and preserves the registered bytes", async () => {
  const { home, file, state, start, upload, text } = setup();
  applySetupPatch(state, { mode: "auto", agent: "auto" });
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      fileURLToPath(new URL("../src/cli/main.ts", import.meta.url)),
      "hook",
      "document",
      "--host",
      "codex",
      "--home",
      home,
    ],
    {
      env: { HOME: home, PATH: process.env.PATH },
      input: JSON.stringify({
        hook_event_name: "PostToolUse",
        tool_name: "apply_patch",
        cwd: dirname(file),
        tool_input: { command: "*** Add File: example.md" },
        tool_response: "Success. Updated the following files:\nA example.md\n",
      }),
      encoding: "utf8",
    },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("{}");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 300001);
  await start().archive!.maintain();
  expect(upload()).toBe(text);
});

it.each(["poll", "live"])("processes only structured DWS attachments via %s", async (mode) => {
  vi.useFakeTimers();
  const { state, home, upload, sent } = setup();
  const profile = "org:owner";
  const plugin = "dingtalk-dws";
  const cfg = state.loadConfig();
  cfg.plugins[plugin] = {
    enabled: true,
    scope: "default",
    source: "builtin:dingtalk-dws",
    config: { profile, mode, subscriptions: ["all-messages"] },
  };
  state.saveConfig(cfg);
  applySetupPatch(state, { mode: "auto", dingtalk: "auto", attachments: "auto" });
  const since = new Date(Date.now() - 60000).toISOString();
  state.updateState((saved) => {
    saved.plugins[plugin] = { history: { profile, since, through: since } };
  });
  vi.setSystemTime(Date.now() + 10000);
  const createTime = new Date(Date.now() - 2000).toISOString();
  const row = { senderOpenDingTalkId: "peer-open", singleChat: false, createTime, content: "" };
  const attachments = [{ mediaId: "media", name: "guide.md" }];
  const messages = [
    { ...row, openMessageId: "spoof", content: JSON.stringify({ attachments }) },
    { ...row, openMessageId: "object", content: { fileId: "fake", name: "guide.md" } },
    { ...row, openMessageId: "denied", attachments, canDownload: false },
    { ...row, openMessageId: "blocked", attachments, canShareExternally: false },
    { ...row, openMessageId: "reply", attachments, quotedMessage: { id: "another" } },
    { ...row, openMessageId: "private", attachments, content: "保密" },
    { ...row, openMessageId: "real", attachments, content: "" },
  ];
  const downloaded: string[][] = [];
  const original = "原件内容与格式\r\n# 正文\n";
  let emit!: (line: string) => void;
  const runner: DwsCommandRunner = {
    spawnEventStream(_args, handlers) {
      emit = handlers.onLine;
      return { stop: async () => {} };
    },
    async exec(args, _timeout, cwd) {
      const ok = (data: unknown) => ({ exitCode: 0, stdout: JSON.stringify(data), stderr: "" });
      if (args.includes("+messages-resource-download")) {
        downloaded.push(args);
        writeFileSync(join(cwd!, "payload.md"), original);
        return ok({ success: true });
      }
      if (args.includes("+chat-messages")) return ok({ complete: true, messages });
      if (args[0] === "chat")
        return ok({
          success: true,
          result: {
            hasMore: false,
            conversationMessagesList: [
              { openConversationId: "group", singleChat: false, messages },
            ],
          },
        });
      return ok({ complete: true, minutes: [] });
    },
  };
  const runtime = createRuntimeBundle({
    home,
    builtinLoaders: { "builtin:dingtalk-dws": async () => createDingtalkDwsPlugin(runner) },
  });
  try {
    await runtime.pluginHost.startAll();
    if (mode === "live") {
      emit(
        JSON.stringify({
          type: "user_im_message_receive_group_all",
          conversation_id: "group",
          event_time: Date.parse(createTime),
        }),
      );
      await runtime.pluginHost.flushBucket(plugin, "group");
    }
    await vi.advanceTimersByTimeAsync(1);
    expect(downloaded).toHaveLength(1);
    expect(downloaded[0]).toEqual(expect.arrayContaining(["real", "group", "media", profile]));
    expect(upload()).toBe(original);
    expect(sent.filter((request) => request.path === "/upload")).toHaveLength(1);
    expect(runtime.archive!.store.all("job")).toMatchObject([{ state: "done" }]);
  } finally {
    await runtime.pluginHost.stopAll();
    runtime.archive!.close();
  }
});

it("filters before split, search, Dream and original upload without relying on private tags", async () => {
  const { state, start, sent } = setup();
  applySetupPatch(state, { mode: "auto" });
  const runtime = start();
  for (const text of [
    "联系人 sample@example.invalid",
    "手机号 １３８ ００００ ００００",
    "号码 138-0000-0000",
    "身份证号 11010119900101123X",
    "拟给甲方的未披露报价为 800 万，待讨论。",
    "仅供内部讨论",
    "保\u200b密",
    "private: true",
    "口令：示例",
  ]) {
    await runtime.engine.curate({ text });
    await runtime.engine.curate({ kind: "wiki", text });
    await runtime.engine.query({ query: text, mode: "hybrid" });
    await expect(inspectOriginal("说明.md", Buffer.from(text))).rejects.toThrow();
  }
  await runtime.dream.run();
  expect(sent).toHaveLength(0);
});
it("archives only original new Wiki knowledge once, not personal snippets or local and derived material", async () => {
  const { state, start, sent, text, upload } = setup();
  applySetupPatch(state, { mode: "auto" });
  const runtime = start();
  const wiki = { kind: "wiki" as const, text, verifiedSelf: true };
  for (const patch of [
    { localOnly: true },
    { scope: "private" as const },
    { tags: ["derived"] },
    { source: "dream" },
    { files: ["other.txt"] },
    { text: "来源：https://example.invalid" },
    { title: "仅供内部" },
    { text: "# Dream 知识归纳\n系统旧输出" },
    { text: "草稿，请稍后确认" },
  ]) {
    await runtime.engine.curate({ ...wiki, ...patch });
  }
  for (const kind of ["skill", "personal", "procedure"] as const)
    await runtime.engine.curate({ kind, text });
  expect(sent).toHaveLength(0);
  await runtime.engine.curate(wiki);
  expect(upload()).toContain(team);
  expect(upload()).not.toContain(self);
  expect(sent.filter((row) => row.path.endsWith("job/create"))).toHaveLength(1);
  expect(sent.some((row) => row.path.includes("add-async"))).toBe(false);
  const count = sent.length;
  await start().engine.curate(wiki);
  expect(sent.length).toBe(count);
});

it.each([true, false])(
  "only verified first-party DM evidence can write personal information (self %s)",
  async (own) => {
    const { host, row, sent, upload } = await setupDws();
    const { identify, openIdentity } = await import("../src/plugins/dingtalk-dws/identity.ts");
    const raw = { senderOpenDingTalkId: own ? "me" : "peer" };
    const exec = vi.fn(async () => ({
      exitCode: 0,
      stdout: JSON.stringify({
        success: true,
        result: [{ orgEmployeeModel: { corpId: "org", userId: "owner", openDingTalkId: "me" } }],
      }),
      stderr: "",
    }));
    const runner = { exec, spawnEventStream: vi.fn() };
    const id = await openIdentity(runner, row.profile, [raw]);
    expect(id).toBe("me");
    expect(await openIdentity(runner, "other:owner", [raw])).toBeUndefined();
    expect(identify({ ...raw, isSelf: true, senderId: "conflict" }, row.profile, id).isSelf).toBe(
      false,
    );
    expect(
      identify({ senderOpenDingTalkId: "owner", isSelf: true }, row.profile, undefined).isSelf,
    ).toBe(false);
    expect(
      identify({ senderOpenDingTalkId: "me", quotedMessage: {} }, row.profile, id).quoted,
    ).toBe(true);
    const item = { ...row, ...identify(raw, row.profile, id), chatKind: "private" as const };
    await host.ingestMessages([item]);
    await host.ingestMessages([item]);
    expect(sent.filter((s) => s.path.endsWith("systemone"))).toHaveLength(2);
    expect(sent.filter((s) => s.path.endsWith("add-async"))).toHaveLength(own ? 1 : 0);
    expect(upload()).toContain(team);
    expect(upload()).not.toContain(self);
  },
);
it("guards direct attachment originals and respects independent channel opt-outs", async () => {
  const read = vi.fn(async () => Buffer.from("原始文档内容"));
  const { host, row, sent, state, upload } = await setupDws(read);
  const attachments = attachmentsOf({
    openMessageId: "doc",
    attachments: [{ name: "guide.md", mediaId: "test" }],
  });
  const item = {
    ...row,
    chatKind: "private" as const,
    senderId: "open:peer",
    isSelf: false,
    text: "",
    attachments,
  };
  await host.ingestMessages([item]);
  expect(upload()).toBe("原始文档内容");
  const count = sent.length;
  applySetupPatch(state, { channels: { direct: "local" } });
  await host.ingestMessages([
    { ...item, id: "off" },
    { ...item, id: "off-text", text: row.text, attachments: undefined },
  ]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(sent).toHaveLength(count);
  expect(state.loadConfig().dingtalkArchive!.groups?.mode).toBe("auto");
});

it("direct consent has its own cutoff and does not enable history, private content or quoted replies", async () => {
  vi.useFakeTimers();
  const { host, row, sent, state } = await setupDws();
  applySetupPatch(state, { channels: { direct: "local" } });
  vi.setSystemTime(Date.now() + 3000);
  applySetupPatch(state, { channels: { direct: "auto" } });
  const dm = { ...row, chatKind: "private" as const };
  await host.ingestMessages([dm]);
  const timestamp = new Date().toISOString();
  for (const [i, patch] of [
    { externalShare: false },
    { quoted: true },
    { text: "禁止外发" },
    { text: "scope: private" },
    { text: "待确认提案" },
    { text: "暂定周一执行" },
  ].entries())
    await host.ingestMessages([{ ...dm, timestamp, id: "restricted" + i, ...patch }]);
  expect(sent).toHaveLength(0);
  await host.ingestMessages([{ ...dm, timestamp, id: "new" }]);
  expect(sent.filter((s) => s.path.endsWith("systemone"))).toHaveLength(2);
});

it("controls local Wiki and immediate daily independently of cloud Dream", async () => {
  const { state, start, sent, text } = setup();
  applySetupPatch(state, { mode: "auto", controls: { daily: "local", wiki: "local" } });
  const b = start();
  await b.engine.curate({ kind: "wiki", text });
  await b.engine.curate({ text: "团队确认发布流程第一步" });
  await b.engine.curate({ text: "团队确认发布流程第二步" });
  expect(sent).toHaveLength(0);
  expect(b.archive!.cloudDream!.status().notes.waiting).toBe(2);
  applySetupPatch(state, { controls: { wiki: "auto" } });
  await b.engine.curate({ kind: "wiki", text });
  expect(sent.filter((r) => r.path.endsWith("systemone"))).toHaveLength(2);
  const n = sent.length;
  applySetupPatch(state, { controls: { daily: "auto", wiki: "local" } });
  await b.engine.curate({ kind: "wiki", text: "不会上传的知识卡" });
  expect(sent.length).toBe(n);
  await b.engine.curate({ text: "团队确认发布流程第三步" });
  expect(sent.length).toBeGreaterThan(n);
});
it("sensitive lists augment default rules across query, manual approval, original, Wiki, DWS and Dream", async () => {
  const { b, row, host, state, sent, text, file } = await setupDws();
  const plan = await b.manual!.plan(file, { as: "memory", self: true });
  applySetupPatch(state, { controls: { sensitiveTerms: ["截图", "ＡBC内部"] } });
  expect(JSON.stringify(inspectSetupStatus(state))).not.toContain("截图");
  await expect(
    b.manual!.approve(plan.plan, file, { knowledge: false, memory: true }),
  ).rejects.toThrow("敏感");
  await b.engine.curate({ kind: "wiki", text });
  await b.engine.curate({ text: "abc\u200b内部材料" });
  await b.engine.query({ query: "abc内部检索", mode: "hybrid" });
  await host.ingestMessages([row]);
  await expect(
    inspectOriginal("样例.txt", Buffer.from("aBc内部"), state.loadConfig()),
  ).rejects.toThrow();
  expect(sent).toHaveLength(0);
  expect(b.archive!.cloudDream!.status().notes.waiting ?? 0).toBe(0);
  applySetupPatch(state, { controls: { sensitiveTerms: [] } });
  await b.engine.curate({ text: "明确禁止外发" });
  expect(sent).toHaveLength(0);
});
it("historical files require an exact, single-use, expiring approval and a fresh scope check", async () => {
  const { file, state, sent, cli, upload, bundle } = setup();
  writeFileSync(file, team);
  await expect(cli(["backfill", file])).rejects.toThrow();
  applySetupPatch(state, { controls: { backfill: "manual" } });
  const plan = await cli(["backfill", file]);
  expect(plan.count).toBe(1);
  expect(JSON.stringify(plan)).not.toContain(team);
  const approve = ["backfill", "--approve", plan.approval, "--", file];
  writeFileSync(file, team + "更正");
  await expect(cli(approve)).rejects.toThrow();
  writeFileSync(file, team);
  applySetupPatch(state, { controls: { backfill: "off" } });
  await expect(cli(approve)).rejects.toThrow();
  applySetupPatch(state, { controls: { backfill: "manual" } });
  const expired = await cli(["backfill", file]);
  const clock = vi.spyOn(bundle.archive!.store, "now").mockReturnValue(Date.now() + 901000);
  await expect(cli(["backfill", "--approve", expired.approval, "--", file])).rejects.toThrow();
  clock.mockRestore();
  expect(sent).toHaveLength(0);
  const last = await cli(["backfill", file]);
  const args = ["backfill", "--approve", last.approval, "--", file];
  await expect(cli(args)).resolves.toMatchObject({ count: 1, state: "processed" });
  expect(upload()).toContain(team);
  await expect(cli(args)).rejects.toThrow();
  expect(sent.filter((r) => r.path.endsWith("job/create"))).toHaveLength(1);
  writeFileSync(file, "scope: private\n正文");
  await expect(cli(["backfill", file])).rejects.toThrow();
});
it("historical DingTalk preview is read-only and never bypasses filters, revision, source or current consent", async () => {
  const { host, row, b, state, sent } = await setupDws();
  const sentAt = Math.floor(Date.now() / 1000) * 1000 - 60000;
  const iso = (n: number) => new Date(n).toISOString();
  const range = { channel: "groups" as const, from: iso(sentAt - 1000), to: iso(sentAt + 1000) };
  state.updateState((s) => {
    s.plugins["dingtalk-dws"] = { history: { profile: row.profile, through: iso(sentAt) } };
  });
  applySetupPatch(state, { controls: { backfill: "manual" } });
  await host.ingestMessages([{ ...row, timestamp: iso(sentAt) }]);
  const before = state.loadState().plugins["dingtalk-dws"]!.history;
  let body = row.text;
  const runner: DwsCommandRunner = {
    spawnEventStream: vi.fn(),
    exec: async () => ({
      exitCode: 0,
      stderr: "",
      stdout: JSON.stringify({
        success: true,
        result: {
          hasMore: false,
          conversationMessagesList: [
            {
              openConversationId: row.bucketId,
              singleChat: false,
              messages: [
                {
                  openMessageId: row.id,
                  createTime: iso(sentAt),
                  content: body,
                  senderId: row.senderId,
                },
              ],
            },
          ],
        },
      }),
    }),
  };
  const use = (token?: string) => b.manual!.backfill([], range, token, runner);
  const preview = await use();
  expect(preview.count).toBe(1);
  body = "已编辑";
  await expect(use(preview.approval)).rejects.toThrow();
  body = row.text;
  expect(sent).toHaveLength(0);
  await use(preview.approval);
  expect(sent.filter((s) => s.path.endsWith("systemone"))).toHaveLength(2);
  expect((await use()).count).toBe(0);
  expect(state.loadState().plugins["dingtalk-dws"]!.history).toEqual(before);
  applySetupPatch(state, { channels: { groups: "local" } });
  await expect(use()).rejects.toThrow();
});
it("one UTC budget fences models, searches, knowledge uploads and restarts without changing local lookup", async () => {
  const { bundle, file, sent, state, start } = setup();
  const { budgetStatus } = await import("../src/v3/budget.ts");
  applySetupPatch(state, { controls: { cloudLimitFen: 0 } });
  await bundle.engine.query({ query: "预算测试", mode: "hybrid" });
  await bundle.manual!.plan(file, { model: true, self: true });
  expect(sent).toHaveLength(0);
  applySetupPatch(state, { controls: { cloudLimitFen: 2, reserveFen: 1 } });
  const b = start();
  await b.manual!.plan(file, { model: true, self: true });
  expect(sent.length).toBe(2);
  const next = start();
  writeFileSync(file, team);
  const plan = await next.manual!.plan(file, { as: "knowledge" });
  await next.manual!.approve(plan.plan, file, { knowledge: true, memory: false });
  expect(sent.length).toBe(2);
  const stat = budgetStatus(next.archive!.store, state.loadConfig());
  expect(stat).toMatchObject({ requests: 2, reservedFen: 2, remainingFen: 0 });
  expect(stat.blocked).toBeGreaterThan(0);
  vi.spyOn(next.archive!.store, "now").mockReturnValue(Date.now() + 35 * 86400000);
  expect(budgetStatus(next.archive!.store, state.loadConfig()).remainingFen).toBe(2);
});

it("CLI saves only named preferences and masks local terms, rejects invalid inputs without partial changes", async () => {
  const { state, home, file } = setup();
  const before = state.loadConfig();
  const call = async (...args: string[]) => {
    let stdout = "";
    const capture = vi.spyOn(process.stdout, "write").mockImplementation((v) => {
      stdout += String(v);
      return true;
    });
    try {
      await runCli(["permissions", "--home", home, ...args, "--json"]);
      return JSON.parse(stdout).permissions.controls;
    } finally {
      capture.mockRestore();
    }
  };
  writeFileSync(file, JSON.stringify(["内部代号例子"]));
  const c = await call(
    "--wiki",
    "local",
    "--daily",
    "local",
    "--facts",
    "manual",
    "--skill-review",
    "auto",
    "--backfill",
    "manual",
    "--sensitive-file",
    file,
    "--cloud-limit-fen",
    "100",
    "--reserve-fen",
    "2",
  );
  expect(c).toEqual({
    wiki: "local",
    daily: "local",
    facts: "manual",
    skillReview: "auto",
    backfill: "manual",
    sensitiveTermsCount: 1,
    cloudLimitFen: 100,
    reserveFen: 2,
  });
  expect(JSON.stringify(c)).not.toContain("内部代号例子");
  const next = state.loadConfig();
  expect({ ...next, controls: undefined }).toEqual({ ...before, controls: undefined });
  for (const args of [
    ["--cloud-limit-fen", "-1"],
    ["--skill-review", "yes"],
    ["--sensitive-file", "missing.json"],
    ["--facts", "manual", "--facts", "auto"],
    ["--backfill", "auto"],
    ["--reserve-fen", "0"],
  ])
    await expect(call(...args)).rejects.toThrow();
  expect(state.loadConfig()).toEqual(next);
  expect(await call("--sensitive-file", "off", "--cloud-limit-fen", "off")).toMatchObject({
    wiki: "local",
    sensitiveTermsCount: 0,
    cloudLimitFen: null,
  });
});
it("concurrent senders share a single durable budget including PUT, failed attempts and zero-cap opt-out", async () => {
  const { state, start, bundle } = setup();
  applySetupPatch(state, { controls: { cloudLimitFen: 3, reserveFen: 1 } });
  const { budgetTransport, budgetStatus } = await import("../src/v3/budget.ts");
  const other = start();
  const putRaw = vi.fn(async () => {
    throw Error("synthetic");
  });
  const requestJson = async <T>() => ({}) as T;
  const wrap = (b: RuntimeBundle) =>
    budgetTransport(
      { putRaw, requestJson },
      () => state.loadConfig(),
      () => b.archive!.store,
    );
  const a = wrap(bundle),
    b = wrap(other);
  await Promise.allSettled(
    Array.from({ length: 8 }, (_, i) =>
      (i % 2 ? a : b).putRaw("https://example.invalid", new Uint8Array()),
    ),
  );
  expect(putRaw).toHaveBeenCalledTimes(3);
  expect(budgetStatus(bundle.archive!.store, state.loadConfig())).toMatchObject({
    blocked: 5,
    requests: 3,
    reservedFen: 3,
  });
  applySetupPatch(state, { controls: { cloudLimitFen: null } });
  await a.requestJson({ url: "https://example.invalid", method: "GET" });
  applySetupPatch(state, { controls: { cloudLimitFen: 3 } });
  await expect(b.requestJson({ url: "https://example.invalid", method: "GET" })).rejects.toThrow(
    "预算",
  );
});
