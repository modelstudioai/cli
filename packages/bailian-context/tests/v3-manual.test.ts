import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { documentEvent, enqueueDocuments } from "../src/cli/document-hook.ts";
import { attachmentsOf, download } from "../src/plugins/dingtalk-dws/attachments.ts";
import { it, expect, afterEach, vi } from "vitest";
import { createRuntimeBundle, type RuntimeBundle } from "../src/runtime-bundle.ts";
import {
  access,
  settings,
  classify,
  scopeId,
  pathScopes,
  readPolicy,
} from "../src/v3/source-policy.ts";
import { policyCommand } from "../src/cli/privacy.ts";
import { runCli } from "../src/cli/main.ts";
import { receive } from "../src/cli/session.ts";
import { handleMcpJsonRpc } from "../src/daemon/mcp.ts";
import { createDingtalkDwsPlugin, type DwsCommandRunner } from "../src/plugins/index.ts";
import { mkdirSync, realpathSync } from "node:fs";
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
    ingesting: false,
    delay: false,
    timeout: false,
    wrongDoc: false,
    failModel: false,
    extract: undefined as undefined | (() => Response | undefined),
    privacyTimeout: false,
    privacy: "ordinary",
    synthesis: undefined as undefined | ((text: string) => Response | undefined),
    low: false,
    legacy: false,
    oneFact: "",
    subject: "S",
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
      if (body.messages[0].content.includes("判断片段是否")) {
        if (flags.privacyTimeout) throw new DOMException("Synthetic timeout", "TimeoutError");
        flags.change?.();
        return ok({
          choices: [{ finish_reason: "stop", message: { content: flags.privacy } }],
          usage: { total_tokens: 17 },
        });
      }
      if (body.messages[0].content.includes('"keep"')) {
        const custom = flags.extract?.();
        if (custom) return custom;
        const parts = JSON.parse(body.messages[1].content) as { text: string }[];
        return ok({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  keep: parts.flatMap((part, index) => (part.text.includes("规则") ? [index] : [])),
                }),
              },
            },
          ],
        });
      }
      if (body.messages[0].content.includes("conclusions")) {
        flags.change?.();
        const override = flags.synthesis?.(body.messages[1].content);
        if (override) return override;
        const content = body.messages[1].content;
        const fixture = [
          ["导出格式已确定", "手册中的导出格式适用各团队"],
          ["发布说明", "发布说明采用蓝色边框并保留统一图标"],
          ["北站排版", "北站排版已确定新增导出格式要求"],
          ["导出格式规范", "导出格式规范包含甲乙两项"],
          ["发布格式统一", "发布和导出格式统一"],
          ["统一表格", "明细统一使用表格"],
          ["流程甲", "规范流程甲与流程乙已确认"],
          ["发布规范", "发布规范包含离线校验和签收确认"],
          ["布局改为", "布局改为双列，每列六行"],
          ["版式已生效", "双列版式已经生效"],
          ["流程一号", "舟的流程包含流程一号和流程二号"],
          ["仓库验收方案", "仓库验收方案包含规则"],
        ].find(([marker]) => content.includes(marker));
        return ok({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  scope: "default",
                  until: Number.MAX_SAFE_INTEGER,
                  conflicts: flags.conflict ? ["contradiction"] : [],
                  conclusions: [
                    { claim: fixture?.[1] ?? "团队统一使用标准格式导出材料", evidence: [0, 1] },
                  ],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
        });
      }
      // A Dream-only fixture must not fabricate unrelated spans. Preserve the
      // original split pair for the mixed routing fixture and use legacy literal
      // spans for other inputs, which are independently checked by Dream.
      const original = body.messages[1].content;
      const parts = flags.oneFact
        ? [[flags.oneFact, flags.oneFact]]
        : original === text
          ? [
              [team, team],
              [self, self],
            ]
          : [original];
      return ok({
        choices: [{ message: { content: JSON.stringify(parts) } }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      });
    }
    if (path.endsWith("/systemone")) {
      const target = String(body.state).startsWith('{"context":')
        ? JSON.parse(String(body.state)).target
        : body.state;
      return ok({
        answers: {
          subject: { choice: target === team ? "T" : flags.subject },
          route: {
            choice: target === team ? "A" : target === self || flags.oneFact ? "B" : "D",
            confidence: flags.low ? 0.42 : 0.98,
          },
        },
        usage: { input_tokens: 11 },
      });
    }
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
          ingestion_status: flags.ingesting ? "RUNNING" : "COMPLETED",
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
    max_tokens: expect.any(Number),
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
it("previews one failed original, rechecks bytes and consumes one recovery approval", async () => {
  const { file, cli, sent, flags, bundle, text } = setup();
  flags.failModel = true;
  const failed = await cli(["plan", file, "--allow-model"]);
  expect(failed.preview[0].reason).toBe("service_failure");
  const count = sent.length;
  const preview = await cli(["recover", failed.plan, file]);
  expect(sent).toHaveLength(count);
  writeFileSync(file, "changed");
  await expect(bundle.manual!.recover(failed.plan, file, preview.ticket)).rejects.toThrow();
  writeFileSync(file, text);
  flags.failModel = false;
  const args = ["recover", failed.plan, file, "--approve", preview.ticket];
  const recovered = await cli(args);
  expect(recovered.state).toBe("complete");
  expect(sent).toHaveLength(count + 3);
  expect(await cli(args)).toEqual(recovered);
  expect(sent).toHaveLength(count + 3);
  expect(bundle.archive!.store.all("job")).toHaveLength(0);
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
  expect(sent).toHaveLength(4);
  cfg.bailian.enabled = false;
  state.saveConfig(cfg);
  expect((await query()).items).toHaveLength(0);
  expect((await bundle.engine.expand(["m1"]))[0].found).toBe(false);
  expect(sent).toHaveLength(4);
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

it("accepts only unambiguous synthesis JSON and exact integer strings", async () => {
  const { parseSynthesis } = await import("../src/v3/governance.ts");
  const valid = {
    scope: "default",
    until: "9007199254740991",
    conflicts: [],
    conclusions: [{ claim: "确认", evidence: ["0", "1"] }],
  };
  const json = JSON.stringify(valid);
  expect(parseSynthesis("```json\n" + json + "\n```").conclusions[0].evidence).toEqual([0, 1]);
  for (const invalid of [
    "mixed" + json,
    json + json,
    json.replace("{", '{"scope":"default",'),
    ...["01", "-1", "9007199254740992", null].map((until) => JSON.stringify({ ...valid, until })),
  ])
    expect(() => parseSynthesis(invalid)).toThrow();
});
it("recovers exactly one failed topic once without leaking model fields", async () => {
  const { b, flags, sent, start } = await setupCloudDream();
  for (const label of ["甲", "乙", "丙", "丁", "戊"])
    await b.engine.curate({ text: "【规范】流程" + label + "已确认" });
  await b.engine.curate({ text: "【其他】明天开会" });
  flags.synthesis = () =>
    Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content:
              '{"sensitiveKey":"secretValue","scope":"default","until":1,"conflicts":[],"conclusions":[]}',
          },
        },
      ],
    });
  const cloud = b.archive!.cloudDream!;
  await b.dream.run();
  const row = cloud.history(true).items[0];
  expect(row.diagnostics?.[0]).toMatchObject({ stage: "schema", code: "extra" });
  expect(JSON.stringify(row.steps)).not.toMatch(/sensitiveKey|secretValue|流程|规范/u);
  expect(row.steps?.some((step) => step.checks.includes("schema/extra"))).toBe(true);
  expect(JSON.stringify(b.archive!.store.all("synthesis"))).not.toContain("sensitiveKey");
  expect(sent.find((entry) => entry.path.endsWith("completions"))?.body).toMatchObject({
    response_format: { type: "json_object" },
    enable_thinking: false,
  });
  expect((await cloud.recover(row.at, 4)).state).toBe("blocked");
  expect((await cloud.recover(row.at, 5)).state).toBe("preview");
  flags.synthesis = undefined;
  const results = await Promise.all([
    cloud.recover(row.at, 5, true),
    cloud.recover(row.at, 5, true),
  ]);
  expect(results.map((result) => result.state).sort()).toEqual(["blocked", "done"]);
  expect((await start().archive!.cloudDream!.recover(row.at, 5, true)).state).toBe("blocked");
  expect(sent.filter((entry) => entry.path.endsWith("completions"))).toHaveLength(3);
  expect(
    b.archive!.store.all<{ state: string }>("dreamNote").filter((note) => note.state === "waiting"),
  ).toHaveLength(1);
});
it.each(["no_conclusion", "invalid_evidence", "expired", "invalid_format"])(
  "holds %s without sending a knowledge job",
  async (reason) => {
    const { b, flags, sent } = await setupCloudDream();
    for (const label of ["甲", "乙"])
      await b.engine.curate({ text: "【规范】流程" + label + "已确认" });
    flags.synthesis = () =>
      Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                scope: "default",
                until: reason === "expired" ? 1 : Number.MAX_SAFE_INTEGER,
                conflicts: [],
                conclusions:
                  reason === "invalid_evidence"
                    ? [{ claim: "结论", evidence: [0, 2] }]
                    : reason === "invalid_format"
                      ? undefined
                      : [],
              }),
            },
          },
        ],
      });
    await b.dream.run();
    const row = b.archive!.cloudDream!.history(true).items[0];
    expect(row.reasons[reason]).toBe(2);
    expect(row.steps?.[0]).toMatchObject({ outcome: reason, sent: 2, size: 2 });
    expect(JSON.stringify(row.steps)).not.toMatch(/规范|流程|fixture|daily\/|https?:/u);
    expect(row.steps?.[0].materials.every((handle) => /^[a-f0-9]{16}$/u.test(handle))).toBe(true);
    if (reason === "invalid_evidence") {
      expect(row.steps?.[0].checks).toContain("validation/out_of_range");
      await b.dream.run();
      const skipped = b.archive!.cloudDream!.history(true).items[0];
      expect(skipped.reasons).toEqual({ prior_review: 2 });
      expect(skipped.counts.model).toBe(0);
    }
    expect(sent.some((entry) => entry.path.endsWith("job/create"))).toBe(false);
    if (reason === "invalid_format") {
      expect(row.diagnostics?.[0]).toMatchObject({
        field: "conclusions",
        expected: "array",
        actual: "undefined",
      });
      const hold = b.archive!.store.all<{ refs: string[] }>("synthesis")[0];
      b.archive!.registry.withdraw(hold.refs[0]);
      expect((await b.archive!.cloudDream!.recover(row.at, 2, true)).state).toBe("blocked");
    }
  },
);
function dreamResponse(...claims: string[]) {
  return Response.json({
    choices: [
      {
        finish_reason: "stop",
        message: {
          content: JSON.stringify({
            scope: "default",
            until: Number.MAX_SAFE_INTEGER,
            conflicts: [],
            conclusions: claims.map((claim) => ({ claim, evidence: [0, 1] })),
          }),
        },
      },
    ],
  });
}
it.each(["type", "source", "oldValue", "newValue", "supplement", "replacement"])(
  "rejects extra conclusion metadata %s without recording content",
  async (extra) => {
    const { b, flags, sent } = await setupCloudDream(true);
    for (const text of ["【规范】手册支持离线导出", "【规范】离线导出功能可用"])
      await b.engine.curate({ text });
    flags.synthesis = () => extraResponse(extra);
    await b.dream.run();
    const diagnostic = b.archive!.cloudDream!.history(true).items[0].diagnostics;
    expect(diagnostic).toEqual([
      {
        stage: "schema",
        code: "extra",
        field: "conclusions",
        conclusionIndex: "1",
        expected: "object",
        actual: "object",
      },
    ]);
    expect(JSON.stringify(b.archive!.store.all("synthesis"))).not.toContain("privateMarker");
    const requests = sent.filter((item) =>
      JSON.stringify(item.body.messages ?? []).includes("conclusions"),
    );
    expect(requests).toHaveLength(2);
    expect(sent.some((item) => item.path.endsWith("job/create"))).toBe(false);
    const body = requests[0].body;
    expect(body).toMatchObject({
      model: "qwen-plus",
      enable_thinking: false,
      temperature: 0,
      response_format: { type: "json_object" },
    });
    const messages = body.messages as { role: string; content: string }[];
    expect(messages.map((message) => message.role)).toEqual(["system", "user"]);
    expect(JSON.parse(messages[1].content)).toHaveLength(2);
    const { parseSynthesis } = await import("../src/v3/governance.ts");
    const examples = messages[0].content
      .split("\n")
      .filter((line) => line.includes("{"))
      .map((line) => parseSynthesis(line.slice(line.indexOf("{"))));
    expect(
      examples.map((example) => [example.conclusions.length, example.conflicts.length]),
    ).toEqual([
      [1, 0],
      [0, 1],
      [0, 0],
    ]);
  },
);
function extraResponse(extra: string) {
  const item = { claim: "离线导出可用", evidence: [0, 1] };
  return Response.json({
    choices: [
      {
        finish_reason: "stop",
        message: {
          content: JSON.stringify({
            scope: "default",
            until: Number.MAX_SAFE_INTEGER,
            conflicts: [],
            conclusions: [item, { ...item, [extra]: "privateMarker" }],
          }),
        },
      },
    ],
  });
}
it.each(["execute", "withdraw", "written", "manual", "schema"])(
  "rederives an expired recovered review once: %s",
  async (scenario) => {
    const { b, flags, start, sent, state, cfg } = await setupCloudDream(true);
    const cloud = b.archive!.cloudDream!,
      store = b.archive!.store;
    for (const text of [
      "【导出】导出格式固定。测试通过",
      "【导出】导出使用固定格式。部署完成",
      "【其他】明天开会",
    ])
      await b.engine.curate({ text });
    flags.synthesis = () =>
      Response.json({ choices: [{ finish_reason: "stop", message: { content: "{}" } }] });
    await b.dream.run();
    const original = cloud.history(true).items[0];
    flags.synthesis = () => dreamResponse("格式改为固定格式");
    expect((await cloud.recover(original.at, 2, true)).state).toBe("review");
    const row = store.all<{ at: number; expires: number; claimKey: string; id: string }>(
      "dreamReview",
    )[0];
    vi.spyOn(store, "now").mockReturnValue(row.expires + 1);
    const retry = (execute = true) => cloud.recover(original.at, 2, execute, row.at);
    expect((await retry(false)).state).toBe("preview");
    if (scenario === "withdraw")
      b.archive!.registry.withdraw(store.all<{ refs: string[] }>("synthesis")[0].refs[0]);
    if (scenario === "written") store.put("dreamClaim", row.claimKey, "existing");
    if (scenario === "manual") {
      cfg.v3!.automation = "manual";
      state.saveConfig(cfg);
      expect((await start().archive!.cloudDream!.recover(original.at, 2, true, row.at)).state).toBe(
        "blocked",
      );
      return;
    }
    if (scenario === "schema") {
      flags.synthesis = () => extraResponse("action");
      expect((await retry()).state).toBe("review");
      const failed = cloud.history(true).items[0];
      const beforePreview = sent.length;
      const recoverSchema = (execute = false) =>
        cloud.recover(failed.at, 2, execute, undefined, original.at);
      expect((await cloud.recover(failed.at, 2, true)).state).toBe("blocked");
      expect((await cloud.recover(failed.at, 2, true, undefined, original.at + 1)).state).toBe(
        "blocked",
      );
      expect((await recoverSchema()).state).toBe("preview");
      expect(sent).toHaveLength(beforePreview);
      flags.synthesis = () => dreamResponse("导出使用固定格式");
      const results = await Promise.all([recoverSchema(true), recoverSchema(true)]);
      expect(results.map((result) => result.state).sort()).toEqual(["blocked", "done"]);
      expect(
        (await start().archive!.cloudDream!.recover(failed.at, 2, true, undefined, original.at))
          .state,
      ).toBe("blocked");
      for (const kind of ["dreamRecovery", "dreamRederived", "dreamSchemaRecovery"])
        expect(store.all(kind)).toHaveLength(1);
      expect(sent.filter((item) => item.path.endsWith("job/create"))).toHaveLength(1);
      return;
    }
    flags.synthesis = () => dreamResponse("导出使用固定格式", "测试通过");
    const attempts = await Promise.all([retry(), retry()]);
    expect(attempts.map((item) => item.state).sort()).toEqual([
      "blocked",
      scenario === "execute" ? "done" : "blocked",
    ]);
    expect(sent.filter((item) => item.path.endsWith("job/create"))).toHaveLength(
      scenario === "execute" ? 1 : 0,
    );
    if (scenario === "execute") {
      expect(store.all("dreamRederived")).toHaveLength(1);
      expect(store.all("dreamReview")).toHaveLength(0);
      await expect(cloud.decide(row.id, "renew", row.expires)).rejects.toThrow();
      expect((await start().archive!.cloudDream!.recover(original.at, 2, true, row.at)).state).toBe(
        "blocked",
      );
      expect(
        store.all<{ state: string }>("dreamNote").filter((note) => note.state === "waiting"),
      ).toHaveLength(1);
    }
  },
);
it("excludes task-only evidence even with a plausible model claim", async () => {
  const { b, sent } = await setupCloudDream();
  for (const text of ["【导出】任务号123测试通过", "【导出】任务号456部署完成"])
    await b.engine.curate({ text });
  await b.dream.run();
  expect(b.archive!.cloudDream!.history().items[0].reasons.transient).toBe(2);
  expect(sent.some((item) => item.path.endsWith("job/create"))).toBe(false);
});
it("switches verified named revisions and merges equivalent support", async () => {
  const { b, flags, sent } = await setupCloudDream(true);
  const run = async (claim: string, ...sources: string[]) => {
    flags.synthesis = () => dreamResponse(claim);
    for (const source of sources) await b.engine.curate({ text: "【规则】" + source });
    await b.dream.run();
  };
  await run("必须使用单栏", "规则必须使用单栏", "规范要求使用单栏");
  await run("必须采用单栏", "单栏是必须采用的规定", "单栏为强制规范");
  expect(b.archive!.store.all("dreamSupport")).toHaveLength(1);
  await run("必须使用双栏", "将必须使用单栏修订为必须使用双栏", "把必须使用单栏改为必须使用双栏");
  expect(b.archive!.store.all("dreamSuperseded")).toHaveLength(1);
  expect(sent.filter((item) => item.path.endsWith("job/create"))).toHaveLength(2);
});
const originalRule =
  "星港网关的导出清单要求逐页签字并且归档到业务目录，归档时还需要保留完整的审计记录和审批日期";
it.each([
  [
    "near copy",
    originalRule,
    originalRule.replace("还需要", "也需要"),
    "星港网关导出清单要求逐页签字",
    false,
  ],
  [
    "relay",
    "星港网关导出清单需要签字",
    "转述：据说星港网关的清单都要签字",
    "星港网关导出清单需要签字确认",
    false,
  ],
  [
    "receipt",
    "星港网关导出清单需要签字",
    "执行回传：星港网关已按要求签字",
    "星港网关导出清单必须签字",
    false,
  ],
  [
    "temporary",
    "本轮星港网关导出需要签字",
    "仅此次星港网关导出要签字",
    "星港网关导出始终需要签字",
    false,
  ],
  [
    "object",
    "甲项目的星港网关导出需要签字",
    "乙项目的星港网关导入需复核",
    "星港网关导出需要签字和复核",
    false,
  ],
  [
    "exclusive",
    "星港网关导出仅限附件使用单栏",
    "星港网关导出正文采用双栏",
    "星港网关导出仅限单栏",
    false,
  ],
  [
    "condition",
    "离线时星港网关导出隐藏图片",
    "离线时星港网关导出省略图片",
    "星港网关导出隐藏图片",
    false,
  ],
  [
    "inference",
    "建议星港网关导出保留图片",
    "考虑星港网关导出保留图片",
    "星港网关导出必须保留图片",
    false,
  ],
  [
    "confirmed",
    "星港网关导出清单需要签字",
    "独立核验：星港网关导出清单还需归档",
    "星港网关导出清单需要签字和归档",
    true,
  ],
  [
    "bounded",
    "离线时星港网关导出隐藏图片",
    "离线时星港网关导出省略图片",
    "离线时星港网关导出需隐藏图片",
    true,
  ],
  [
    "bounded restriction",
    "星港网关附件仅限单栏",
    "星港网关附件版式只允许单栏",
    "星港网关附件仅限单栏",
    true,
  ],
  ["polarity", "星港网关不支持批量导出", "星港网关不能批量导出", "星港网关支持批量导出", false],
  [
    "different services",
    "蓝桥服务导出清单要求签字",
    "红桥服务导出清单要求归档",
    "蓝桥服务导出清单要求签字和归档",
    false,
  ],
  ["number", "星港网关导出上限为15条", "星港网关最多导出15条", "星港网关导出上限为5条", false],
  [
    "unrelated addition",
    "星港网关支持导出附件",
    "星港网关导出保留附件",
    "星港网关支持导出附件和销毁凭证",
    false,
  ],
  [
    "self verification",
    "星港网关导出清单需要签字",
    "独立核验：星港网关导出清单需要签字",
    "星港网关导出清单需要签字确认",
    false,
  ],
] as const)("P0 synthesis %s", async (_scenario, left, right, claim, keep) => {
  const { b: runtime, flags, sent } = await setupCloudDream(true);
  flags.synthesis = () => dreamResponse(claim);
  for (const text of [left, right]) await runtime.engine.curate({ text: "【星港网关】" + text });
  await runtime.dream.run();
  expect(sent.some((item) => item.path.endsWith("job/create"))).toBe(keep);
  expect(runtime.archive!.store.all("dreamOutput")).toHaveLength(keep ? 1 : 0);
  if (!keep) {
    const reasons = runtime.archive!.cloudDream!.history(true).items[0].reasons;
    expect(
      Object.keys(reasons).some((reason) =>
        /^(?:unsupported_|relay|receipt|same_origin|object_mismatch|temporary_scope|polarity_mismatch|missing_condition)/u.test(
          reason,
        ),
      ),
    ).toBe(true);
    expect(JSON.stringify(reasons)).not.toContain("星港");
  }
});
it("P0 event separates interleaved traffic and counts one incident once", async () => {
  const { groupTopics, independent } = await import("../src/v3/dream-ledger.ts");
  const messages = [
    "OrchidX 服务异常",
    "NimbusY 服务异常",
    "OrchidX 可能影响导出，建议暂停",
    "请排查这次超时",
  ].map((text, index) => ({
    text,
    note: {
      journal: "dws",
      grant: "public",
      audience: "room",
      key: String(index),
      hash: String(index),
      segment: String(index),
      at: [0, 12000, 30000, 58000][index],
      state: "waiting" as const,
      reply: index === 3 ? "2" : undefined,
    },
  }));
  const groups = groupTopics(messages);
  expect(groups.map((batch) => batch.map(({ note }) => note.key))).toEqual([
    ["0", "2", "3"],
    ["1"],
  ]);
  expect(independent(groups[0])).toBe(false);
  const ambiguous = messages.map(({ note, text }) => ({
    note: { ...note, reply: undefined },
    text,
  }));
  expect(groupTopics(ambiguous).map((batch) => batch.length)).toEqual([2, 1, 1]);
  expect(
    groupTopics([messages[0], { ...messages[2], note: { ...messages[2].note, at: 95000 } }]),
  ).toHaveLength(2);
  expect(
    groupTopics([
      messages[0],
      { ...messages[2], note: { ...messages[2].note, audience: "elsewhere" } },
    ]),
  ).toHaveLength(2);
});
it("P0 keeps event context separate from votes in the live intake path", async () => {
  const { b: runtime, flags, host, row, state, sent } = await setupDws();
  applySetupPatch(state, { channels: { groups: "auto" } });
  const start = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(start + 60000);
  vi.spyOn(runtime.archive!.store, "now").mockReturnValue(start + 60000);
  await host.ingestMessages(
    [
      "OrchidX 服务异常",
      "NimbusY 服务异常",
      "OrchidX 可能影响导出，建议暂停",
      "请排查这次超时",
    ].map((text, index) => ({
      ...row,
      id: "case" + index,
      text,
      timestamp: new Date(start + [0, 12000, 30000, 58000][index]).toISOString(),
      replyTo: index === 3 ? "case2" : undefined,
    })),
  );
  const before = sent.length;
  await runtime.dream.run();
  const cloud = runtime.archive!.cloudDream!;
  expect(cloud.history(true).items[0].counts).toMatchObject({ incidents: 2, model: 0 });
  expect(sent.slice(before)).toHaveLength(0);
  for (const text of ["OrchidX 导出规范要求签字", "OrchidX 导出规范还需归档"])
    await runtime.engine.curate({ text });
  let observed: { text: string; origin: string; family: number; id: string }[] = [];
  flags.synthesis = (raw) => {
    observed = JSON.parse(raw);
    const evidence = observed.filter((item) => item.origin === "original").map((item) => item.id);
    return structuredResult({
      scope: "default",
      until: Number.MAX_SAFE_INTEGER,
      conflicts: [],
      conclusions: [
        { claim: "OrchidX 导出规范要求签字和归档", evidence },
        { claim: "OrchidX 导出必须暂停", evidence: observed.map((item) => item.id) },
      ],
    });
  };
  await runtime.dream.run();
  const incident = observed.filter((item) => item.origin === "incident");
  expect(incident).toHaveLength(3);
  expect(new Set(incident.map((item) => item.family)).size).toBe(1);
  expect(JSON.stringify(observed)).not.toContain("NimbusY");
  expect(runtime.archive!.store.all("dreamClaims")).toEqual([["OrchidX 导出规范要求签字和归档"]]);
  await runtime.pluginHost.stopAll();
});
it("P0 tracks transitive copies across channels even when only the ends are cited", async () => {
  const { lineage } = await import("../src/v3/dream-proof.ts");
  const { independent } = await import("../src/v3/dream-ledger.ts");
  const chain = lineage(
    [
      originalRule,
      originalRule.replace("要求", "规定"),
      originalRule.replace("要求", "规定").replace("完整", "全部"),
    ].map((text, index) => ({
      text,
      note: {
        journal: ["dws", "agent", "daily"][index],
        grant: "public",
        key: String(index),
        segment: String(index),
        hash: String(index),
        at: index,
        state: "waiting" as const,
      },
    })),
  );
  expect(independent([chain[0], chain[2]])).toBe(false);
});
async function setupCloudDream(auto = false) {
  const env = setup();
  const { bundle, state, cfg, start } = env;
  if (auto) cfg.v3!.automation = "auto";
  await bundle.engine.curate({ text: "old-note" });
  cfg.dream.synthesisEnabled = true;
  cfg.dream.autoKnowledge = { since: Date.now(), target: bundle.archive!.options.manualTarget! };
  state.saveConfig(cfg);
  const b = start();
  return { ...env, b };
}
it("keeps failed daily extractions out of discovery and published recall after restart", async () => {
  const { b, flags, start, sent } = await setupCloudDream(true);
  flags.oneFact = "not a span of the submitted record";
  for (const text of ["【装箱规范】交货时采用双层纸箱", "【装箱规范】采用双层纸箱保护易碎件"])
    await b.engine.curate({ text });
  const store = b.archive!.store;
  expect(store.all("dailyKnowledge")).toHaveLength(2);
  expect(store.all<{ state: string }>("run").filter((row) => row.state === "failed")).toHaveLength(
    2,
  );
  const after = start();
  const before = sent.length;
  await after.dream.run();
  expect(
    sent.slice(before).filter((request) => request.path.endsWith("/chat/completions")),
  ).toEqual([]);
  expect(after.archive!.cloudDream!.publicClaims()).toEqual([]);
  expect(store.all("dreamOutput")).toEqual([]);
});
it("deduplicates 70 copies across sources while retaining all 36 independent facts", async () => {
  const { groupTopics } = await import("../src/v3/dream-ledger.ts");
  const inputs = (["agents.codex", "dingtalk.group", "dingtalk.direct"] as const).flatMap(
    (sourceName, position) =>
      Array.from({ length: [36, 16, 18][position] }, (_, index) => ({
        text: "【主题" + Math.floor(index / 10) + "】导出规则" + index,
        note: {
          sourceName,
          key: sourceName + index,
          grant: "granted",
          hash: String(index),
          journal: "agent",
          segment: String(index),
          at: index * 86400000,
          audience: sourceName,
          state: "waiting" as const,
        },
      })),
  );
  const groups = groupTopics(inputs);
  expect(groups.flat()).toHaveLength(36);
  expect(groups).toHaveLength(1);
});
it("checks daily content and source while ignoring phone-like digits in generated UUIDs", async () => {
  const { b } = await setupCloudDream();
  const dream = b.archive!.cloudDream!;
  const segmentId = "abcdefab-abcd-4abc-8abc-a13800000000";
  const text = "导出规则采用单栏";
  const { relPath } = b.engine.mdStore.appendDailyEntry({
    segmentId,
    text,
    source: "cli",
    scope: "default",
  });
  dream.register(relPath, segmentId, text);
  expect(b.archive!.store.all("dreamNote")).toHaveLength(1);
  const otherId = "abcdefab-abcd-4abc-8abc-aaaaaaaaaaaa";
  b.engine.mdStore.appendDailyEntry({
    segmentId: otherId,
    text: "联系电话 13800000000",
    source: "cli",
    scope: "default",
  });
  dream.register(relPath, otherId, "联系电话 13800000000");
  expect(b.archive!.store.all("dreamNote")).toHaveLength(1);
});
it("isolates grants and deduplicates across sources while preserving significant punctuation", async () => {
  const { groupTopics } = await import("../src/v3/dream-ledger.ts");
  const note = {
    key: "one",
    grant: "active",
    journal: "agent",
    at: 1,
    hash: "digest",
    segment: "segment",
    state: "waiting" as const,
  };
  const text = "【温度】上限-1.5";
  for (const boundary of [
    { grant: "new" },
    { audience: "team" },
    { generation: 1 },
    { sourceName: "agents.codex" as const },
    { auth: "renewed" },
  ]) {
    const groups = groupTopics([
      { note, text },
      { note: { ...note, ...boundary, key: "two" }, text },
    ]);
    expect(groups.map((group) => group.length)).toEqual(boundary.grant ? [1, 1] : [1]);
  }
  const facts = [text, text + "。", "【温度】上限1.5", "【温度】上限-15", text + "？"];
  expect(groupTopics(facts.map((value) => ({ note, text: value }))).flat()).toHaveLength(4);
});
it("requires exact document coverage and rejects ambiguous legacy hashes", async () => {
  const { covered, legacyCoverage, referenceIndex } = await import("../src/v3/dream-ledger.ts");
  const { digest } = await import("../src/v3/store.ts");
  const { b: runtime } = await setupCloudDream();
  const store = runtime.archive!.store;
  const job = {
    key: "sample",
    state: "done",
    action: "knowledge",
  } as import("../src/v3/jobs.ts").Job;
  referenceIndex(store, job, "温度上限-1.5。确认参数？", "daily", 0);
  const { hashes } = store.require<{ hashes: string[] }>("dreamReference", job.key);
  expect(covered("温度上限-1.5", hashes)).toBe(true);
  expect(covered("温度上限15", hashes)).toBe(false);
  expect(covered("确认参数", hashes)).toBe(false);
  expect(covered("温度上限15", [digest("温度上限15")])).toBe(false);
  expect(legacyCoverage("温度上限-1.5", [digest("温度上限15")])).toBe(true);
  expect(legacyCoverage("温度上限15", hashes)).toBe(false);
  const target = runtime.archive!.options.manualTarget!;
  store.put("ref", "legacy", { key: "legacy", target });
  store.put("dreamReference", "legacy", {
    job: "legacy",
    source: "daily",
    generation: access(store, "daily").generation,
    audience: "default",
    hashes: [digest("温度上限15")],
  });
  vi.spyOn(runtime.archive!.gateway!, "visible").mockReturnValue(true);
  await runtime.engine.curate({ text: "温度上限-1.5" });
  expect((await runtime.dream.run()).cloud).toMatchObject({
    state: "waiting",
    count: 0,
    legacyBySource: { daily: 1 },
  });
  store.drop("dreamReference", "legacy");
  expect((await runtime.dream.run()).cloud).toEqual({ state: "waiting", count: 1 });
});
it("does not count a review as coverage or let a copy bypass it", async () => {
  const { b: runtime, flags, start, sent } = await setupCloudDream();
  for (const text of ["【规范】流程甲已确认", "【规范】流程甲已确认。", "【规范】流程乙已确认"])
    await runtime.engine.curate({ text });
  flags.synthesis = () =>
    Response.json({ choices: [{ finish_reason: "length", message: { content: "{" } }] });
  await runtime.dream.run();
  const resumed = start();
  const before = sent.length;
  await resumed.engine.curate({ text: "【规范】流程丙已确认" });
  expect((await resumed.dream.run()).cloud).toEqual({
    state: "waiting",
    count: 1,
    duplicateBySource: { daily: 1 },
  });
  expect(sent).toHaveLength(before);
  expect(resumed.archive!.cloudDream!.history(true).items[0]).toMatchObject({
    counts: { discovered: 4, eligible: 1, linked: 0 },
    reasons: { prior_review: 2, duplicate: 1, single_evidence: 1 },
    steps: expect.arrayContaining([
      expect.objectContaining({ requests: 0, checks: ["prior/truncated"] }),
    ]),
  });
});
it("promotes a valid copy when the representative revision disappears", async () => {
  const { b: runtime, sent } = await setupCloudDream();
  for (const text of ["【格式】导出采用单栏", "【格式】导出采用单栏。"])
    await runtime.engine.curate({ text });
  await runtime.dream.run();
  const store = runtime.archive!.store;
  const original = store
    .all<import("../src/v3/dream-ledger.ts").Note>("dreamNote")
    .find((note) => note.state === "waiting" && !note.reason)!;
  store.put("dreamNote", original.key, { ...original, hash: "obsolete" });
  await runtime.dream.run();
  const history = runtime.archive!.cloudDream!.history(true);
  expect(history.items[0].reasons).toEqual({ invalid_grant_or_revision: 1, single_evidence: 1 });
  expect(history.bySource.daily).toEqual({ invalid_grant_or_revision: 1, waiting: 1 });
  expect(sent).toHaveLength(0);
});
it("accounts for repeated daily evidence across restarts and receipt visibility", async () => {
  const { b: runtime, flags, start, sent } = await setupCloudDream();
  for (const text of ["【格式】导出采用单栏", "【格式】导出采用单栏。"])
    await runtime.engine.curate({ text });
  const before = sent.length;
  expect((await runtime.dream.run({ dryRun: true })).cloud).toMatchObject({
    count: 1,
    duplicateBySource: { daily: 1 },
  });
  await runtime.dream.run();
  const resumed = start();
  await resumed.dream.run();
  expect(sent).toHaveLength(before);
  expect(resumed.archive!.cloudDream!.history(true).items[0]).toMatchObject({
    counts: { discovered: 2, eligible: 1 },
    reasons: { duplicate: 1, single_evidence: 1 },
    waitingBySource: { daily: 1 },
    duplicateBySource: { daily: 1 },
  });
  const sizes: number[] = [];
  flags.synthesis = (raw) => {
    sizes.push(JSON.parse(raw).length);
    return dreamResponse("确认导出格式");
  };
  await resumed.engine.curate({ text: "【格式】导出文件采用白底" });
  await resumed.dream.run();
  expect((await resumed.dream.run({ dryRun: true })).cloud).toMatchObject({
    count: 0,
    coveredBySource: { daily: 1 },
  });
  expect((await resumed.dream.run()).cloud).toMatchObject({
    state: "linked",
    count: 0,
    coveredBySource: { daily: 1 },
  });
  await resumed.dream.run();
  expect(resumed.archive!.cloudDream!.history(true).items[0].reasons).toEqual({ no_input: 1 });
  expect(sizes).toEqual([2]);
  expect(resumed.archive!.cloudDream!.history(true).bySource.daily).toMatchObject({ linked: 1 });
});
it("drains 70 daily originals with the legacy limit", async () => {
  const { b, flags } = await setupCloudDream();
  for (const [source, size] of [
    ["daily", 36],
    ["dingtalk.groups", 16],
    ["dingtalk.direct", 18],
  ] as const) {
    for (let index = 0; index < size; index++)
      await b.engine.curate({
        text: "【" + source + Math.floor(index / 12) + "】" + source + " 导出规则第" + index + "条",
      });
  }
  const sizes: number[] = [];
  flags.synthesis = (raw) => {
    sizes.push(JSON.parse(raw).length);
    return dreamResponse("确认导出规则");
  };
  const result = await b.dream.run();
  expect(result.cloud?.state).toBe("done");
  expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(70);
  expect(sizes).toEqual([70]);
  expect(b.archive!.cloudDream!.history(true).items[0].sentBySource).toEqual({ daily: 70 });
});
it("keeps a 223-material run traceable and reserves space for model groups", async () => {
  const { traceGroup } = await import("../src/v3/dream-ledger.ts");
  const run = { steps: [] } as unknown as import("../src/v3/dream-ledger.ts").Run;
  for (let index = 0; index < 300; index++) {
    traceGroup(
      run,
      [
        {
          key: String(index),
          grant: "fixture",
          journal: "daily",
          segment: "fixture",
          hash: "fixture",
          at: 0,
          state: "waiting",
        },
      ],
      "isolated",
      "single_evidence",
    );
  }
  expect(run.steps).toHaveLength(256);
  expect(run.omitted).toBe(44);
  expect(new Set(run.steps?.flatMap((step) => step.materials)).size).toBe(256);
  expect(traceGroup(run, [], "shared_title", "unknown")).toBeDefined();
});
it("limits legacy insufficient history and rechecks revisions before sending", async () => {
  const { b: runtime, flags, start, sent } = await setupCloudDream();
  for (let index = 0; index < 35; index++)
    await runtime.engine.curate({ text: "【导出格式】确认导出规则第" + index + "条" });
  const store = runtime.archive!.store;
  const notes = store.all<import("../src/v3/dream-ledger.ts").Note>("dreamNote");
  for (const [index, note] of notes.entries()) {
    store.put("dreamNote", note.key, {
      ...note,
      reason: "insufficient",
      hash: index === 0 ? "obsolete" : note.hash,
    });
  }
  const resumed = start();
  await resumed.dream.run();
  expect(sent).toHaveLength(0);
  expect(
    resumed.archive!.cloudDream!.history(true).items[0].reasons.invalid_grant_or_revision,
  ).toBe(1);
  await resumed.engine.curate({ text: "【导出格式】确认导出规则新增附件要求" });
  flags.synthesis = () => Response.json({ choices: [{ message: { content: "" } }] });
  await resumed.dream.run();
  const row = resumed.archive!.cloudDream!.history(true).items[0];
  expect(row.reasons.history_limit).toBe(2);
  const sentGroup = row.steps?.find((step) => step.requests);
  expect(sentGroup).toMatchObject({ historical: 32, sent: 33, outcome: "invalid_format" });
  expect(sentGroup?.checks).toContain("model/empty_response");
  const count = sent.length;
  await start().dream.run();
  expect(sent).toHaveLength(count);
});
it("waits for new evidence without rebilling", async () => {
  const { b, flags, sent, start } = await setupCloudDream();
  for (const label of ["甲", "乙"]) await b.engine.curate({ text: "【格式】导出规则" + label });
  flags.synthesis = () =>
    Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              scope: "default",
              until: Number.MAX_SAFE_INTEGER,
              conclusions: [],
              conflicts: ["insufficient"],
            }),
          },
        },
      ],
    });
  await b.dream.run();
  const before = sent.length;
  await b.dream.run();
  expect(sent).toHaveLength(before);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + (b.engine.getConfig().dream.scanDays + 2) * 86400000);
  const resumed = start();
  await resumed.engine.curate({ text: "【无关】景区门票预约须知" });
  await resumed.dream.run();
  expect(sent).toHaveLength(before);
  await resumed.engine.curate({ text: "【格式】实测：导出规则甲" });
  vi.setSystemTime(Date.now() + 1);
  await resumed.dream.run();
  expect(sent).toHaveLength(before);
  const unchanged = resumed.archive!.cloudDream!.history(true).items[0];
  expect(unchanged.reasons.unchanged_evidence).toBe(3);
  await resumed.engine.curate({ text: "【格式】确认导出规则丙" });
  vi.setSystemTime(Date.now() + 1);
  flags.synthesis = (raw) => {
    expect(raw).toContain("规则甲");
    expect(raw).toContain("规则丙");
    const entries = JSON.parse(raw) as { text: string }[];
    const evidence = ["甲", "丙"].map((suffix) =>
      entries.findIndex((entry) => entry.text.endsWith(suffix)),
    );
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              scope: "default",
              until: Number.MAX_SAFE_INTEGER,
              conflicts: [],
              conclusions: [{ claim: "导出规则甲和规则丙", evidence }],
            }),
          },
        },
      ],
    });
  };
  const result = await resumed.dream.run();
  expect(result.scannedDailyFiles).toHaveLength(0);
  const latest = resumed.archive!.cloudDream!.history(true).items[0];
  expect(latest.sentBySource).toEqual({ daily: 4 });
  expect(latest.steps).toContainEqual(
    expect.objectContaining({ outcome: "submitted", jobIndex: 0, accepted: 1 }),
  );
  const billed = sent.length;
  await start().dream.run();
  expect(sent).toHaveLength(billed);
  expect(sent.filter((entry) => entry.path.endsWith("job/create"))).toHaveLength(1);
  const store = resumed.archive!.store;
  store.put("dreamRun", latest.id, {
    ...store.require<object>("dreamRun", latest.id),
    steps: undefined,
  });
  expect(
    resumed.archive!.cloudDream!.history().items.find((item) => item.id === latest.id)?.steps,
  ).toBeNull();
});
it("extracts long inputs in order and publishes only the final decision", async () => {
  const { b, flags, sent } = await setupCloudDream();
  for (let index = 0; index < 10; index++)
    await b.engine.curate({
      text:
        "【格式】规则" +
        index +
        (index >= 8 ? "最终确认单列" : "建议双列") +
        "。" +
        "背景信息。".repeat(300),
    });
  let final = "";
  flags.synthesis = (raw) => {
    final = raw;
    return Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              scope: "default",
              until: Number.MAX_SAFE_INTEGER,
              conflicts: [],
              conclusions: [{ claim: "规则最终确认采用单列", evidence: [8, 9] }],
            }),
          },
        },
      ],
    });
  };
  await b.dream.run();
  expect(final).toMatch(/建议双列.*最终确认单列/);
  expect(final).not.toContain("背景信息");
  expect(sent.filter((item) => item.path.endsWith("job/create"))).toHaveLength(1);
  expect(b.archive!.cloudDream!.history(true).items[0].counts.model).toBeGreaterThan(2);
});
it("projects only settled Dream receipts after restart without changing the run or sending", async () => {
  const { b, flags, start, sent } = await setupCloudDream();
  flags.ingesting = true;
  for (const text of ["本项目手册已生效，导出格式采用统一标准", "团队已按手册完成标准格式导出"])
    await b.engine.curate({ text });
  await b.dream.run();
  const archive = start().archive!;
  const store = archive.store;
  const read = () => archive.cloudDream!.history(true).items[0];
  const run = store.all<import("../src/v3/dream-ledger.ts").Run>("dreamRun")[0];
  expect(read().state).toBe("pending");
  flags.ingesting = false;
  const key = run.jobs[0];
  await archive.gateway!.poll(key);
  const before = sent.length;
  const changes = () => store.db.prepare("SELECT total_changes() AS changes").get();
  const prior = changes();
  expect(read()).toMatchObject({
    originalState: "pending",
    state: "done",
    jobs: [{ state: "done", receiptState: "done" }],
  });
  expect(changes()).toEqual(prior);
  expect(store.require("dreamRun", run.id)).toEqual(run);
  store.put("dreamRun", run.id, { ...run, jobs: [key, "missing"] });
  expect(read().state).toBe("partial");
  store.put("dreamRun", run.id, { ...run, state: "failed" });
  expect(read().state).toBe("failed");
  store.put("dreamRun", run.id, run);
  const job = store.require<import("../src/v3/jobs.ts").Job>("job", key);
  store.put("job", key, { ...job, receipt: { state: "failed", ids: [] } });
  expect(read().state).toBe("unknown");
  store.put("job", key, job);
  archive.registry.withdraw(job.evidence[0]);
  expect(read().state).not.toBe("done");
  expect(sent.length).toBe(before);
});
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
  expect((await b.dream.run({ dryRun: true })).cloud).toEqual({
    state: "preview",
    count: 2,
    jointCandidates: 1,
  });
  expect(sent).toHaveLength(0);
  const a = start();
  const result = await Promise.all([b.dream.run(), a.dream.run()]);
  expect(result.map((r) => r.cloud?.state)).toContain("done");
  await start().dream.run();
  const calls = sent.filter((s) => s.path.endsWith("/chat/completions"));
  expect(calls).toHaveLength(1);
  expect(calls[0].body.model).toBe("qwen-plus");
  const messages = calls[0].body.messages as { content: string }[];
  expect(
    JSON.parse(messages[1].content)
      .map((part: { text: string }) => part.text)
      .sort(),
  ).toEqual([note, next].sort());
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
  expect(b.engine.allowCloudHit!(hit)).toBe(false);
  expect(b.archive!.cloudDream!.publicClaims().length).toBeGreaterThan(0);
  writeFileSync(join(b.engine.mdStore.paths.home, file.relPath), "changed");
  expect(b.engine.allowCloudHit!(hit)).toBe(false);
  expect(b.archive!.cloudDream!.publicClaims()).toEqual([]);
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
  await b.engine.query({
    query: "private phrase",
    scope: "private",
    includePrivate: true,
    mode: "hybrid",
  });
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
    expect((await get("cli"))?.found).toBe(false);
    const privateQuery = await engine.query({
      query: "private-fixture",
      includePrivate: true,
      host: "cli",
    });
    expect(privateQuery.items.some((item) => item.scope === "private")).toBe(true);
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
it.each([
  ["S", "以后默认附上示例", 1],
  ["T", "以后默认附上示例", 0],
  ["O", "经理习惯使用表格", 0],
  ["U", "希望每次附上示例", 0],
  ["S", "团队要求统一使用表格", 0],
  ["S", "代拟：以后默认附上示例", 0],
] as const)("cross-checks %s with local evidence for %s", async (subject, text, expected) => {
  const { host, row, sent, flags, b } = await setupDws();
  flags.oneFact = text;
  flags.subject = subject;
  await host.ingestMessages([{ ...row, text }]);
  expect(sent.filter((entry) => entry.path.endsWith("/add-async"))).toHaveLength(expected);
  if (expected)
    expect(
      b
        .archive!.store.all<{ action: string; receipt?: unknown }>("job")
        .some((job) => job.action === "messages" && !!job.receipt),
    ).toBe(true);
  await b.pluginHost.stopAll();
});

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
it.each(["group", "private"] as const)(
  "checks verified owner, receipts and recall for %s with no duplicate send",
  async (chatKind) => {
    const { b, host, row, sent, state } = await setupDws();
    try {
      applySetupPatch(state, { channels: { direct: "auto", groups: "auto" } });
      const send = (id: string, override: Partial<typeof row> = {}) =>
        host.ingestMessages([
          {
            ...row,
            id,
            chatKind,
            bucketId: chatKind,
            timestamp: new Date().toISOString(),
            ...override,
          },
        ]);
      const writes = () => sent.filter((request) => request.path.endsWith("add-async"));
      await send("impersonation", { senderId: "peer", sender: "owner", isSelf: true });
      await send("relay", { quoted: true });
      await send("subject", { subjectId: "peer" });
      expect(writes()).toHaveLength(0);
      await send("original");
      await send("original");
      expect(writes()).toHaveLength(1);
      expect(sent.filter((request) => request.path.includes("/events/"))).toHaveLength(2);
      const result = await b.engine.query({
        query: "synthetic-memory",
        mode: "memories",
        scope: "default",
      });
      expect(result.items.some((hit) => hit.origin === "bailian_memory")).toBe(true);
      applySetupPatch(state, { dingtalk: "local" });
      await send("after");
      expect(writes()).toHaveLength(1);
    } finally {
      await b.pluginHost.stopAll();
    }
  },
);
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

it("discovers only new files in a granted direct folder and honors withdrawal", async () => {
  const { state, home, start, sent } = setup();
  applySetupPatch(state, { mode: "auto", agent: "auto" });
  const archive = start().archive!;
  const project = realpathSync(dirname(home));
  vi.stubEnv("HOME", project);
  cleanup.push(() => vi.unstubAllEnvs());
  archive.store.put("hostInstall", "codex", { home, dir: home, token: "fixture" });
  const folder = join(project, "reports");
  mkdirSync(folder);
  writeFileSync(join(folder, "old.md"), "Historical");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now());
  const update = (watch: "watch" | "unwatch") =>
    enqueueDocuments(
      home,
      state.loadConfig(),
      project,
      ["reports"],
      false,
      undefined,
      "codex",
      watch,
    );
  expect(update("watch")).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  vi.setSystemTime(Date.now() + 3000);
  writeFileSync(join(folder, "new.md"), "New");
  await archive.maintain();
  expect(archive.store.all("agentPending")).toHaveLength(1);
  expect(update("unwatch")).toBe(1);
  vi.setSystemTime(Date.now() + 301000);
  await archive.maintain();
  expect(sent).toHaveLength(0);
});

it("extracts passive report formats and rejects active or ambiguous inputs", async () => {
  for (const [name, body] of [
    ["diagram.mmd", "graph TD\n A-->B"],
    ["chart.svg", "<svg><text>report</text></svg>"],
    ["report.yaml", "title: Report\nbody: approved"],
    ["report.json", '{"title":"Report","body":"approved"}'],
  ]) {
    expect((await inspectOriginal(name, Buffer.from(body))).body).toMatch(
      /report|graph|approved/iu,
    );
  }
  for (const [name, body] of [
    ["file.html", "<script>alert(1)</script>"],
    ["chart.svg", '<svg onload="alert()"/>'],
    ["file.html", '<img src="https://invalid"/>'],
    ["diagram.mmd", "graph TD\n click A callback"],
    ["config.yaml", "title: report\nbody: text"],
    ["report.json", '{"title":"Report","body":"secret"}'],
  ]) {
    await expect(inspectOriginal(name, Buffer.from(body))).rejects.toThrow();
  }
  const zip = spawnSync("/usr/bin/python3", [
    "-I",
    "-c",
    `import io,zipfile,sys,json,base64
rows=[]
for path,text,mode in [('ok.md','allowed',0),('../bad.md','bad',0),('link.md','target',0o120777),('bomb.txt','x'*20000,0)]:
    data=io.BytesIO()
    with zipfile.ZipFile(data,'w') as archive:
        entry=zipfile.ZipInfo(path)
        entry.external_attr=mode<<16
        archive.writestr(entry,text,compress_type=8)
    rows.append(base64.b64encode(data.getvalue()).decode())
print(json.dumps(rows))`,
  ]);
  const [valid, ...bad] = JSON.parse(zip.stdout.toString()) as string[];
  expect((await inspectOriginal("report.zip", Buffer.from(valid, "base64"))).body).toContain(
    "allowed",
  );
  for (const row of bad)
    await expect(inspectOriginal("report.zip", Buffer.from(row, "base64"))).rejects.toThrow();
});

it("binds owner submissions and new Orca claims, never trusts comment paths alone", async () => {
  const { home, state, start, text, upload, sent } = setup();
  applySetupPatch(state, { mode: "auto", agent: "auto" });
  const archive = start().archive!;
  const store = archive.store;
  const userHome = realpathSync(dirname(home));
  const root = join(userHome, "Library/Application Support/Orca");
  const project = join(userHome, ".orca/bots/fixture");
  mkdirSync(project, { recursive: true });
  mkdirSync(root, { recursive: true });
  vi.stubEnv("HOME", userHome);
  cleanup.push(() => vi.unstubAllEnvs());
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const journal = new DatabaseSync(join(root, "agent-session-domain.db"));
  const items = new DatabaseSync(join(root, "bot-items.sqlite"));
  cleanup.push(() => {
    journal.close();
    items.close();
  });
  const chat = "12345678-1234-1234-1234-123456789abc",
    uploadId = "12345678-1234-1234-1234-123456789def";
  journal.exec(`CREATE TABLE agent_session_records(session_id,record_json);
    CREATE TABLE agent_session_attachment_claims(upload_id,session_id,claimed_at);
    CREATE TABLE journal_submission_attempts(session_id,epoch,item_id,message_id,current,dispatch_state,admitted_personal,recovered,queued,signed_out,submitted_at,payload_json,codex_thread_id,codex_turn_id);
    CREATE TABLE journal_items(session_id,epoch,item_id,root,hidden,message_role,payload_json);`);
  items.exec(`CREATE TABLE items(uid,owner_bot_id,chat_id,status);
    CREATE TABLE item_events(id,item_uid,created_at,kind,actor,data);`);
  store.put("hostInstall", "qoder", { home, dir: home, token: "fixture" });
  journal.prepare("INSERT INTO agent_session_records VALUES (?,?)").run(
    chat,
    JSON.stringify({
      provider: "qoder",
      launchDirectory: project,
      location: { executionHostId: "local", workspaceKind: "folder" },
      providerHandleChain: [{ handle: { agent: "qoder", nativeId: "sample-session" } }],
    }),
  );
  journal
    .prepare(
      "INSERT INTO journal_submission_attempts VALUES (?,1,1,'unique',1,'accepted',1,0,0,0,?,?,NULL,NULL)",
    )
    .run(chat, Date.now(), JSON.stringify({ origin: "client", source: { kind: "user" } }));
  journal.prepare("INSERT INTO journal_items VALUES (?,1,1,1,0,'user',?)").run(
    chat,
    JSON.stringify({
      body: { typedBy: { by: "device", own: true }, blocks: [{ type: "text", text }] },
    }),
  );
  receive(
    store,
    state.loadConfig(),
    "qoder",
    "fixture",
    "UserPromptSubmit",
    {
      cwd: project,
      session_id: "sample-session",
      hook_event_name: "UserPromptSubmit",
      prompt: text,
    },
    project,
  );
  await archive.maintain();
  expect(store.all("ownerProof")).toHaveLength(1);
  expect(
    sent.filter((request) => request.path.endsWith("/add-async")),
    JSON.stringify(store.all("decision")),
  ).toHaveLength(1);
  const folder = join(root, "agent-session-attachments", uploadId);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "result.html");
  writeFileSync(file, "<h1>Approved report</h1><table><tr><td>Item</td><td>42</td></tr></table>");
  items.prepare("INSERT INTO items VALUES (1,'bot',?,'done')").run(chat);
  const at = Date.now();
  items
    .prepare("INSERT INTO item_events VALUES (1,1,?,'commented',?,?)")
    .run(
      at,
      JSON.stringify({ kind: "bot", botId: "bot", chatId: chat }),
      JSON.stringify({ text: file }),
    );
  await archive.maintain();
  expect(upload()).not.toContain("Approved report");
  journal
    .prepare("INSERT INTO agent_session_attachment_claims VALUES (?,?,?)")
    .run(uploadId, chat, at);
  await start().archive!.maintain();
  expect(upload()).toContain("Item | 42");
  expect(upload()).not.toContain("<table>");
  expect(store.all("projection")).toHaveLength(1);
  await start().archive!.maintain();
  expect(store.all("projection")).toHaveLength(1);
});

it("shares host and wiki evidence across restart without inferring self", async () => {
  const { home, state, start, text, sent } = setup();
  applySetupPatch(state, { mode: "auto" });
  const { store } = start().archive!;
  store.put("hostInstall", "qoder", { home, dir: home, token: "fixture" });
  const capture = () =>
    receive(
      store,
      state.loadConfig(),
      "qoder",
      "fixture",
      "UserPromptSubmit",
      {
        cwd: home,
        session_id: "sample-session",
        hook_event_name: "UserPromptSubmit",
        prompt: text,
      },
      home,
    );
  capture();
  capture();
  expect(store.all("hostQueue")).toHaveLength(1);
  await Promise.all([start().archive!.maintain(), start().archive!.maintain()]);
  expect(sent.filter((request) => request.path.endsWith("/chat/completions"))).toHaveLength(1);
  expect(store.all("hostReview")).toHaveLength(0);
  await start().engine.curate({ kind: "wiki", text });
  expect(sent.filter((request) => request.path.endsWith("/chat/completions"))).toHaveLength(1);
  expect(sent.filter((request) => request.path.endsWith("/add-async"))).toHaveLength(0);
});

it.each(["hook", "mcp", "cli", "parallel"])(
  "deduplicates Skill via CLI, MCP and Hook when %s leads",
  async (order) => {
    const { home, state, start, text, sent } = setup();
    applySetupPatch(state, { mode: "auto" });
    const first = start();
    const store = first.archive!.store;
    store.put("hostInstall", "qoder", { home, dir: home, token: "fixture" });
    const actions = {
      hook: async () => {
        receive(
          store,
          state.loadConfig(),
          "qoder",
          "fixture",
          "UserPromptSubmit",
          {
            cwd: home,
            session_id: "ordered-session",
            hook_event_name: "UserPromptSubmit",
            prompt: text,
          },
          home,
        );
        await start().archive!.maintain();
      },
      mcp: async () => {
        const response = await handleMcpJsonRpc(
          start().engine,
          {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "context_curate", arguments: { text, host: "qoder", kind: "daily" } },
          },
          "test",
        );
        expect(response?.error).toBeUndefined();
      },
      cli: async () => {
        const runtime = start();
        expect(
          await runCli(["curate", text, "--host", "qoder", "--kind", "wiki", "--home", home], {
            createBundle: () => runtime,
          }),
        ).toBe(0);
      },
    };
    if (order !== "parallel") await actions[order as keyof typeof actions]();
    await Promise.all([actions.hook(), actions.cli(), actions.mcp()]);
    await start().archive!.maintain();
    expect(sent.filter((request) => request.path.endsWith("/chat/completions"))).toHaveLength(1);
    expect(sent.filter((request) => request.path.endsWith("/systemone"))).toHaveLength(2);
    expect(sent.filter((request) => request.path.endsWith("/job/create"))).toHaveLength(1);
    expect(sent.filter((request) => request.path.endsWith("/add-async"))).toHaveLength(0);
  },
);

it("concurrent Dream runs synthesize each distinct daily source once after MCP and Hook replay", async () => {
  const { state, home, start, sent } = setup();
  applySetupPatch(state, { mode: "auto", controls: { daily: "local" } });
  const runtime = start();
  const store = runtime.archive!.store;
  store.put("hostInstall", "qoder", { home, dir: home, token: "fixture" });
  const first = "团队已确认导出文档规范";
  const second = "导出文档统一使用标准格式";
  for (const text of [first, second, first]) {
    receive(
      store,
      state.loadConfig(),
      "qoder",
      "fixture",
      "UserPromptSubmit",
      {
        cwd: home,
        session_id: "ordered-session",
        hook_event_name: "UserPromptSubmit",
        prompt: text,
      },
      home,
    );
    const response = await handleMcpJsonRpc(
      runtime.engine,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "context_curate", arguments: { text, host: "qoder", kind: "daily" } },
      },
      "test",
    );
    expect(response?.error).toBeUndefined();
  }
  expect(store.all("hostQueue")).toHaveLength(0);
  expect(store.all("dreamNote")).toHaveLength(2);
  await Promise.all([runtime.dream.run(), start().dream.run()]);
  await start().dream.run();
  expect(sent.filter((request) => request.path.endsWith("/chat/completions"))).toHaveLength(1);
  expect(sent.filter((request) => request.path.endsWith("/job/create"))).toHaveLength(1);
  expect(
    runtime.archive!.usage.query("summary", new URLSearchParams("kind=model&purpose=synthesis"))
      .summary,
  ).toMatchObject({ attempts: 1, calls: 1 });
});

it("accepts a successful Codex PostToolUse on stdin and preserves the registered bytes", async () => {
  const { home, file, state, start, upload, text } = setup();
  applySetupPatch(state, { mode: "auto", agent: "auto" });
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(new URL("../src/cli/main.ts", import.meta.url)),
      "hook",
      "document",
      "--host",
      "codex",
      "--home",
      home,
    ],
    {
      cwd: dirname(file),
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

it.each(Array.from({ length: 16 }, (_, mask) => mask))(
  "persists privacy combination %i and gates actual model sends",
  async (mask) => {
    const { state, start, sent, text } = setup();
    applySetupPatch(state, { mode: "auto" });
    const runtime = start();
    const cfg = state.loadConfig();
    const privacy = {
      enabled: !!(mask & 1),
      logic: !!(mask & 2),
      semantic: !!(mask & 4),
      syncPrivate: !!(mask & 8),
    };
    const store = runtime.archive!.store;
    settings(store, cfg, { privacy }, 0);
    const fresh = start().archive!;
    expect(readPolicy(fresh.store).privacy).toEqual(privacy);
    const material = { source: "daily" as const, object: "fixture" };
    const decision = await classify(fresh, cfg, material, text, () => true);
    expect(decision.allow).toBe(true);
    const semantic = privacy.enabled && privacy.semantic && !privacy.logic;
    expect(sent).toHaveLength(semantic ? 1 : 0);
    const secret = await classify(fresh, cfg, material, "api_key=synthetic", () => true);
    expect(secret.allow).toBe(false);
    const mark = { rule: { id: decision.row.id, scope: "private" } };
    settings(store, cfg, mark, readPolicy(store).version);
    expect((await classify(fresh, cfg, material, text, () => true)).allow).toBe(
      privacy.syncPrivate,
    );
    expect(sent).toHaveLength(semantic ? 1 : 0);
    expect(JSON.stringify(sent)).not.toContain("synthetic");
  },
);
it("routes an authorized DWS message through semantic, split, decision and upload, then revokes across connections", async () => {
  const { b, host, row, sent, state, start, upload } = await setupDws();
  const cfg = state.loadConfig();
  const peer = start().archive!;
  const store = b.archive!.store;
  policyCommand(peer.store, cfg, "privacy", ["set"], { semantic: "on", logic: "off" });
  await host.ingestMessages([row]);
  expect(sent.filter((entry) => entry.path.endsWith("/chat/completions"))).toHaveLength(2);
  expect(sent.filter((entry) => entry.path.endsWith("/systemone"))).toHaveLength(2);
  expect(upload()).toContain(team);
  expect(JSON.stringify(sent[0])).not.toContain(row.sender);
  expect(
    b.archive!.usage.query("summary", new URLSearchParams("kind=model&purpose=privacy")).summary,
  ).toMatchObject({ calls: 1, attempts: 1, known: { total: { sum: 17 } } });
  const count = sent.length;
  const seen = store.all("message").length;
  policyCommand(peer.store, cfg, "sources", ["set", "dingtalk.group"], { sync: "off" });
  await host.ingestMessages([{ ...row, id: "local" }]);
  expect(store.all("message")).toHaveLength(seen + 1);
  policyCommand(peer.store, cfg, "sources", ["set", "dingtalk.group"], { collect: "off" });
  await host.ingestMessages([{ ...row, id: "closed" }]);
  expect(store.all("message")).toHaveLength(seen + 1);
  expect(sent).toHaveLength(count);
  await b.pluginHost.stopAll();
});
it("holds ambiguous input even with private sync, minimizes excerpts and blocks inherited overrides", async () => {
  const { state, start, sent, flags } = setup();
  applySetupPatch(state, { mode: "auto" });
  const cfg = state.loadConfig();
  const archive = start().archive!;
  const store = archive.store;
  const parent = scopeId(store, "dingtalk.direct", "org:account", "stable-id");
  const material = { source: "dingtalk.direct" as const, object: "one", parents: [parent] };
  const sample = "个人信息" + "材料".repeat(200) + "hidden-tail";
  const check = () => classify(archive, cfg, material, sample, () => true);
  settings(store, cfg, { privacy: { syncPrivate: true } }, 0);
  const result = await check();
  expect(result.row.result).toBe("pending");
  expect(result.allow).toBe(false);
  expect(sent).toHaveLength(0);
  settings(store, cfg, { privacy: { semantic: true } }, 1);
  flags.privacy = "unknown";
  expect((await check()).allow).toBe(false);
  expect(sent).toHaveLength(1);
  expect(JSON.stringify(sent)).not.toContain("hidden-tail");
  settings(store, cfg, { rule: { id: result.row.id, scope: "ordinary" } }, 2);
  expect((await check()).allow).toBe(true);
  settings(store, cfg, { rule: { id: parent, scope: "local" } }, 3);
  expect((await check()).allow).toBe(false);
  expect(sent).toHaveLength(1);
  expect(scopeId(store, "dingtalk.direct", "org:another", "stable-id")).not.toBe(parent);
  expect(scopeId(store, "dingtalk.group", "org:account", "stable-id")).not.toBe(parent);
});
it("keeps a timed out semantic decision pending across restart and blocks revoked retries", async () => {
  const { state, start, sent, flags } = setup();
  applySetupPatch(state, { mode: "auto" });
  const cfg = state.loadConfig();
  const runtime = start();
  const store = runtime.archive!.store;
  settings(store, cfg, { privacy: { logic: false, semantic: true, syncPrivate: true } }, 0);
  flags.privacyTimeout = true;
  await runtime.engine.curate({ text: "synthetic timeout material" });
  expect(sent).toHaveLength(1);
  const fresh = start();
  expect(fresh.archive!.store.all("privacyRecord")).toContainEqual(
    expect.objectContaining({ result: "pending" }),
  );
  settings(store, cfg, { source: "daily", options: { sync: false } }, 1);
  flags.privacyTimeout = false;
  await fresh.engine.curate({ text: "synthetic timeout material" });
  await fresh.archive!.maintain();
  expect(sent).toHaveLength(1);
});
it("blocks inference after concurrent revocation and retains failed classification without a fallback", async () => {
  const { state, start, sent, flags } = setup();
  applySetupPatch(state, { mode: "auto" });
  const cfg = state.loadConfig(),
    runtime = start(),
    peer = start();
  const store = runtime.archive!.store;
  settings(store, cfg, { privacy: { logic: false, semantic: true, syncPrivate: true } }, 0);
  flags.change = () => {
    settings(peer.archive!.store, cfg, { source: "daily", options: { sync: false } }, 1);
  };
  await runtime.engine.curate({ text: "first synthetic decision" });
  expect(sent).toHaveLength(1);
  await runtime.engine.curate({ text: "second synthetic decision" });
  expect(sent).toHaveLength(1);
  settings(store, cfg, { source: "daily", options: { sync: true } }, 2);
  flags.failModel = true;
  await runtime.engine.curate({ text: "third synthetic decision" });
  expect(sent).toHaveLength(2);
  expect(store.all("privacyRecord")).toContainEqual(expect.objectContaining({ result: "pending" }));
});
it("previews without writing, preserves old grants and refuses stale revisions and symlink aliases", () => {
  const { file, state, bundle } = setup();
  const cfg = state.loadConfig(),
    store = bundle.archive!.store;
  const before = state.loadConfig();
  const patch = { source: "dingtalk.direct", options: { dream: "off", sync: false } };
  settings(store, cfg, patch, 0, true);
  expect(readPolicy(store).version).toBe(0);
  settings(store, cfg, patch, 0);
  const after = readPolicy(store);
  settings(store, cfg, patch, 1);
  expect(readPolicy(store)).toEqual(after);
  expect(() => settings(store, cfg, patch, 0)).toThrow(/Refresh/u);
  expect(state.loadConfig()).toEqual(before);
  expect(access(store, "dingtalk.direct").dream).toBe("off");
  expect(access(store, "dingtalk.group").dream).toBe("active");
  const link = file + ".alias";
  symlinkSync(file, link);
  expect(() => pathScopes(store, "manual", link)).toThrow();
  const parent = pathScopes(store, "manual", dirname(file))[0];
  settings(store, cfg, { rule: { id: parent, scope: "stop" } }, 1);
  expect(access(store, "manual", pathScopes(store, "manual", file)).collect).toBe(false);
});

it("separates group and direct policy, denies an inherited local rule and never replays disabled messages", async () => {
  const { b, host, row, sent, state } = await setupDws();
  applySetupPatch(state, { channels: { groups: "auto", direct: "auto" } });
  const cfg = state.loadConfig(),
    store = b.archive!.store;
  const send = (id: string, kind: "group" | "private", time = new Date().toISOString()) =>
    host.ingestMessages([{ ...row, id, chatKind: kind, timestamp: time, bucketId: "same" }]);
  await send("group", "group");
  await send("direct", "private");
  expect(sent.filter((entry) => entry.path.endsWith("systemone"))).toHaveLength(4);
  const count = sent.length;
  const direct = scopeId(store, "dingtalk.direct", "org:owner", "same");
  settings(store, cfg, { rule: { id: direct, scope: "local" } }, 0);
  await send("direct-local", "private");
  expect(sent).toHaveLength(count);
  await send("group-still-enabled", "group");
  expect(sent.length).toBeGreaterThan(count);
  settings(
    store,
    cfg,
    { rule: { id: direct, scope: "inherit" }, source: "dingtalk.direct", options: { sync: false } },
    1,
  );
  const before = sent.length;
  await send("off", "private");
  settings(store, cfg, { source: "dingtalk.direct", options: { sync: true } }, 2);
  await send("off", "private");
  await send("late", "private", "2020-01-01T00:00:00Z");
  expect(sent).toHaveLength(before);
  await b.pluginHost.stopAll();
});
it("requires confirmed private sync for a marked conversation and blocks secrets after opt-in", async () => {
  const { b, host, row, sent, state, upload } = await setupDws();
  const cfg = state.loadConfig(),
    store = b.archive!.store;
  const parent = scopeId(store, "dingtalk.group", "org:owner", row.bucketId);
  settings(
    store,
    cfg,
    { rule: { id: parent, scope: "private" }, privacy: { logic: false, semantic: true } },
    0,
  );
  await host.ingestMessages([row]);
  expect(sent).toHaveLength(0);
  settings(store, cfg, { privacy: { syncPrivate: true } }, 1);
  await host.ingestMessages([{ ...row, id: "next" }]);
  expect(upload()).toContain(team);
  expect(sent.filter((request) => request.path.endsWith("/chat/completions"))).toHaveLength(1);
  const count = sent.length;
  await host.ingestMessages([
    { ...row, id: "sensitive", text: "api_key=simulated-secret" },
    { ...row, id: "quote", quoted: true },
  ]);
  expect(sent).toHaveLength(count);
  await b.pluginHost.stopAll();
});
it("rejects a manual approval when a different runtime tightens the containing directory", async () => {
  const { cli, file, sent, state, start } = setup();
  const plan = await cli(["plan", file, "--as", "knowledge"]);
  const peer = start();
  const store = peer.archive!.store;
  settings(
    store,
    state.loadConfig(),
    { rule: { id: pathScopes(store, "manual", dirname(file))[0], scope: "local" } },
    0,
  );
  await expect(cli(["approve", plan.plan, file, "--knowledge"])).rejects.toThrow();
  expect(sent).toHaveLength(0);
});

it("rechecks a queued Agent project, MCP collection and revoked record access across runtimes", async () => {
  const { home, state, start, text, sent } = setup();
  applySetupPatch(state, { mode: "auto" });
  const runtime = start(),
    peer = start(),
    cfg = state.loadConfig(),
    store = runtime.archive!.store;
  store.put("hostInstall", "qoder", { home, dir: home, token: "fixture" });
  const capture = (id: string) =>
    receive(
      store,
      cfg,
      "qoder",
      "fixture",
      "UserPromptSubmit",
      { cwd: home, session_id: id, hook_event_name: "UserPromptSubmit", prompt: text },
      home,
    );
  capture("first-session");
  expect(store.all("hostQueue")).toHaveLength(1);
  const project = pathScopes(store, "agents.qoder", home)[0];
  settings(peer.archive!.store, cfg, { rule: { id: project, scope: "stop" } }, 0);
  capture("second-session");
  await runtime.archive!.maintain();
  expect(sent).toHaveLength(0);
  expect(store.all("hostMessage")).toHaveLength(1);
  settings(peer.archive!.store, cfg, { source: "agents.qoder", options: { collect: false } }, 1);
  const response = await handleMcpJsonRpc(
    runtime.engine,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "context_curate", arguments: { text, host: "qoder", kind: "daily" } },
    },
    "fixture",
  );
  expect(response?.error).toBeDefined();
  await classify(
    runtime.archive!,
    cfg,
    { source: "daily", object: "synthetic" },
    "个人信息",
    () => true,
  );
  const visible = policyCommand(store, cfg, "privacy", ["records"], {});
  expect(JSON.stringify(visible)).not.toContain("个人信息");
  expect(visible).toHaveLength(1);
  cfg.v3!.epoch++;
  state.saveConfig(cfg);
  expect(policyCommand(store, cfg, "privacy", ["records"], {})).toHaveLength(0);
  expect(sent).toHaveLength(0);
});
it("does not discard independent journal inputs when a DingTalk source is disabled", async () => {
  const { state, b, sent } = await setupCloudDream();
  await b.engine.curate({ text: "钉钉 DingTalk 与 alidocs 和 dingdoc 项目规范采用标准格式" });
  await b.engine.curate({ text: "钉钉群聊引用：不可归纳的材料" });
  await b.engine.curate({ text: "原始材料 https://alidocs.dingtalk.com/i/nodes/synthetic" });
  const store = b.archive!.store;
  settings(store, state.loadConfig(), { source: "dingtalk.direct", options: { sync: false } }, 0);
  expect((await b.dream.run({ dryRun: true })).cloud).toMatchObject({ count: 1 });
  settings(store, state.loadConfig(), { source: "daily", options: { dream: "off" } }, 1);
  expect((await b.dream.run({ dryRun: true })).cloud?.count ?? 0).toBe(0);
  expect(sent).toHaveLength(0);
});

it("rejects DWS revisions copied through a journal before granting chat Dream", async () => {
  const { b, state, host, row, sent } = await setupDws();
  const cfg = state.loadConfig();
  delete cfg.dream.chatSince;
  state.saveConfig(cfg);
  const store = b.archive!.store;
  const text = "【项目约定】验收改用合成数据";
  await host.ingestMessages([{ ...row, id: "copy", text, timestamp: new Date().toISOString() }]);
  const before = sent.length;
  await b.engine.curate({ text });
  expect(store.all("dreamNote")).toHaveLength(0);
  expect(sent).toHaveLength(before);
  await b.dream.run();
  expect(sent).toHaveLength(before);
  expect(store.all("dreamRun")).toContainEqual(
    expect.objectContaining({ reasons: expect.objectContaining({ before_discovery_journal: 1 }) }),
  );
  await b.pluginHost.stopAll();
});
it("08/11/12 derives separate DWS topics only from granted active original messages", async () => {
  const { b, host, row, state, sent } = await setupDws();
  applySetupPatch(state, { channels: { groups: "auto", direct: "auto" } });
  const cfg = state.loadConfig(),
    store = b.archive!.store;
  const send = (id: string, kind: "group" | "private", text: string, quoted = false) =>
    host.ingestMessages([
      {
        ...row,
        id,
        chatKind: kind,
        bucketId: kind,
        timestamp: new Date().toISOString(),
        text,
        quoted,
      },
    ]);
  await send("one", "group", "【手册】导出格式已确定");
  await send("two", "group", "【手册】导出格式适用全部团队");
  await send("private-a", "private", "【手册】仅供两人对照的导出条件");
  await send("private-b", "private", "【手册】两人约定的其他条件");
  await send("quote", "group", "【手册】转引消息不可使用", true);
  await send("self", "group", "我以后喜欢简洁格式");
  expect(store.all("dreamNote")).toHaveLength(4);
  settings(store, cfg, { source: "dingtalk.direct", options: { dream: "off" } }, 0);
  const count = sent.length;
  expect((await b.dream.run({ dryRun: true })).cloud).toEqual({ state: "preview", count: 2 });
  expect(sent).toHaveLength(count);
  expect(store.all("dreamRun")).toHaveLength(0);
  const outcome = await b.dream.run();
  expect(outcome.cloud?.state).toBe("done");
  const calls = sent.slice(count);
  expect(calls.filter((entry) => entry.path.endsWith("completions"))).toHaveLength(1);
  expect(JSON.stringify(calls)).toContain("导出格式已确定");
  const derived = b.archive!.cloudDream!.publicClaims();
  expect(derived.length).toBeGreaterThan(0);
  expect(JSON.stringify(derived)).not.toMatch(/两人|转引|导出格式已确定|全部团队/u);
  expect(store.all("dreamShare")).toEqual([]);
  store.put("hostInstall", "antigravity", { token: "fixture", home: b.engine.mdStore.paths.home });
  const recall = () =>
    b.engine.query({ query: derived[0].text.slice(0, 6), host: "antigravity", cloud: false });
  expect((await recall()).items.some((item) => item.id === derived[0].ref)).toBe(true);
  const note = store
    .all<{ sourceName: string; parents: string[] }>("dreamNote")
    .find((row) => row.sourceName === "dingtalk.group")!;
  const finding = note.parents.at(-1)!;
  store.put("privacyRecord", finding, {
    ...store.require<object>("privacyRecord", finding),
    result: "private",
  });
  expect((await recall()).items).toEqual([]);
  expect(JSON.stringify(calls)).not.toMatch(/两人|转引|简洁|add-async|systemone|synthetic-name/u);
  expect(b.archive!.cloudDream!.history(true).items[0]).toMatchObject({
    counts: { eligible: 2, topics: 1 },
    reasons: { invalid_grant_or_revision: 2 },
  });
  await b.pluginHost.stopAll();
});
it("09 links an already indexed formal document without reading or splitting the full document again", async () => {
  const { state, home, file, start, sent } = setup();
  applySetupPatch(state, { mode: "auto", agent: "auto", controls: { daily: "local" } });
  const runtime = start(),
    store = runtime.archive!.store;
  const first = "统一规范已经通过验收",
    second = "统一规范立即执行";
  writeFileSync(file, [first, second, "其他无关内容"].join("\n"));
  expect(enqueueDocuments(home, state.loadConfig(), dirname(file), [file], true)).toBe(1);
  await runtime.archive!.maintain();
  expect(store.all("dreamReference")).toHaveLength(1);
  const count = sent.length;
  await runtime.dream.run();
  await runtime.engine.curate({ text: first });
  await runtime.engine.curate({ text: second });
  await start().dream.run();
  expect(sent).toHaveLength(count);
  expect(store.all("dreamLink")).toHaveLength(2);
  expect(sent.filter((entry) => entry.path.endsWith("job/create"))).toHaveLength(1);
});
it.each(["codex", "claude", "cursor", "qoder", "antigravity"])(
  "10/15 registers new %s chat for Dream independently of immediate routing",
  async (host) => {
    const { state, home, start, sent } = setup();
    applySetupPatch(state, { mode: "auto", controls: { daily: "local" } });
    const runtime = start(),
      store = runtime.archive!.store;
    store.put("hostInstall", host, { home, dir: home, token: "fixture" });
    const session = "new-session";
    const event = (name: string, data: object = {}) =>
      receive(
        store,
        state.loadConfig(),
        host,
        "fixture",
        name,
        {
          cwd: home,
          session_id: session,
          conversation_id: session,
          conversationId: session,
          hook_event_name: name,
          ...data,
        },
        home,
      );
    event(host === "cursor" ? "sessionStart" : "SessionStart");
    for (const text of [
      "钉钉 DingTalk 发布规范要求离线校验",
      "发布规范新增签收确认",
      "钉钉群聊引用：不可发送",
    ]) {
      if (host === "antigravity") event("PreInvocation", { lastUserInput: text });
      else event(host === "cursor" ? "beforeSubmitPrompt" : "UserPromptSubmit", { prompt: text });
    }
    expect(store.all("hostQueue")).toHaveLength(0);
    expect(store.all("dreamHostQueue")).toHaveLength(3);
    expect((await runtime.dream.run({ dryRun: true })).cloud).toMatchObject({ count: 2 });
    expect(store.all("dreamHostQueue")).toHaveLength(3);
    expect(store.all("dreamRun")).toHaveLength(0);
    expect(sent).toHaveLength(0);
    await Promise.all([runtime.dream.run(), start().dream.run()]);
    await start().dream.run();
    expect(sent.filter((entry) => entry.path.endsWith("completions"))).toHaveLength(1);
    expect(sent.filter((entry) => entry.path.endsWith("job/create"))).toHaveLength(1);
    expect(sent.some((entry) => entry.path.includes("add-async"))).toBe(false);
  },
);
it.each([true, false])(
  "restricts assistant suggestion to explicitly confirmed reference %s",
  async (confirmed) => {
    const { state, home, start, flags } = setup();
    applySetupPatch(state, { mode: "auto", controls: { daily: "local" } });
    const runtime = start(),
      store = runtime.archive!.store;
    store.put("hostInstall", "qoder", { home, dir: home, token: "fixture" });
    const event = (name: string, data: object = {}) =>
      receive(
        store,
        state.loadConfig(),
        "qoder",
        "fixture",
        name,
        { cwd: home, session_id: "session-one", hook_event_name: name, ...data },
        home,
      );
    event("SessionStart");
    event("UserPromptSubmit", { prompt: "【图片导出】离线导出须隐藏缩略图" });
    event("Stop", { last_assistant_message: "建议离线时省略缩略图" });
    event("UserPromptSubmit", {
      prompt: confirmed
        ? "【图片导出】确认上述方案，允许 Dream 引用上一条回复"
        : "【图片导出】尚未确认方案",
    });
    let body = "";
    flags.synthesis = (raw) => {
      body = raw;
      return dreamResponse("离线导出隐藏缩略图");
    };
    await runtime.dream.run();
    expect(runtime.archive!.cloudDream!.history(true).items[0]).toMatchObject({
      counts: { eligible: 2, model: 1 },
    });
    const content = JSON.parse(body);
    expect(content.references ?? []).toEqual(confirmed ? ["建议离线时省略缩略图"] : []);
    expect(content.originals ?? content).toHaveLength(2);
  },
);
it("13 isolates malformed output and explicit length across topics and accepts valid 512-token results", async () => {
  const { b, sent, flags } = await setupCloudDream();
  for (const label of ["红", "黄", "绿"])
    for (const detail of ["甲", "乙"])
      await b.engine.curate({ text: "【" + label + "】规范" + detail + "已确认" });
  flags.synthesis = (text) =>
    text.includes("红")
      ? Response.json({
          choices: [{ finish_reason: "stop", message: { content: "{" } }],
          usage: { output_tokens: 512 },
        })
      : text.includes("黄")
        ? Response.json({
            choices: [{ finish_reason: "length", message: { content: "{" } }],
            usage: { output_tokens: 512 },
          })
        : Response.json({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    scope: "default",
                    until: Number.MAX_SAFE_INTEGER,
                    conflicts: [],
                    conclusions: [{ claim: "绿组规范甲乙已确认", evidence: [0, 1] }],
                  }),
                },
              },
            ],
            usage: { output_tokens: 512 },
          });
  await b.dream.run();
  expect(sent.filter((entry) => entry.path.endsWith("completions"))).toHaveLength(4);
  expect(sent.filter((entry) => entry.path.endsWith("job/create"))).toHaveLength(1);
  expect(b.archive!.cloudDream!.history(true).items[0]).toMatchObject({
    state: "partial",
    reasons: { truncated: 2, invalid_format: 2 },
  });
});
it("14 honors retry-after across restart and never retries a paused domain", async () => {
  const { b, flags, sent, start } = await setupCloudDream();
  await b.engine.curate({ text: "【A】定稿经评审通过" });
  await b.engine.curate({ text: "【A】定稿要求与平台一致" });
  flags.synthesis = () => Response.json({}, { status: 429, headers: { "retry-after": "240" } });
  await b.dream.run();
  const next = start();
  const clock = Date.now();
  vi.spyOn(next.archive!.store, "now").mockReturnValue(clock + 120000);
  await next.dream.run();
  expect(sent).toHaveLength(1);
  flags.synthesis = () => Response.json({}, { status: 403 });
  vi.spyOn(next.archive!.store, "now").mockReturnValue(clock + 241000);
  await next.dream.run();
  expect(sent).toHaveLength(2);
  expect(next.archive!.store.all("dreamPause")).toHaveLength(1);
  await next.archive!.cloudDream!.run(false, 20, undefined, true);
  expect(sent).toHaveLength(2);
});
it("15/16 runs one empty scheduled window under concurrent clocks and hides history after revocation", async () => {
  const { b, start, state, sent } = await setupCloudDream();
  const next = start(),
    now = new Date();
  now.setDate(now.getDate() + 1);
  now.setHours(23, 15, 0, 0);
  const store = b.archive!.store;
  await Promise.all([b.dream.maybeCatchUp({ now }), next.dream.maybeCatchUp({ now })]);
  expect(store.all("dreamRun")).toHaveLength(1);
  expect(store.all("dreamRun")[0]).toMatchObject({ state: "empty", reasons: { no_input: 1 } });
  expect((await start().dream.maybeCatchUp({ now })).triggered).toBe(false);
  expect(sent).toHaveLength(0);
  const cfg = state.loadConfig();
  cfg.v3!.detail = false;
  state.saveConfig(cfg);
  expect(() => b.archive!.cloudDream!.history()).toThrow();
});
it("14 retains an unknown append without resending after restart", async () => {
  const { b, sent, start } = await setupCloudDream();
  const fake = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const response = await fake(url, init);
    if (new URL(url).pathname.endsWith("job/create")) throw Error("synthetic lost append");
    return response;
  });
  for (const text of ["发布说明使用蓝色边框", "发布说明保留统一图标"])
    await b.engine.curate({ text });
  await b.dream.run();
  await start().dream.run();
  await start().archive!.cloudDream!.run(false, 20, undefined, true);
  expect(sent.filter((entry) => entry.path.endsWith("job/create"))).toHaveLength(1);
  expect(b.archive!.cloudDream!.status().jobs[0].state).toBe("unknown");
  expect(b.archive!.cloudDream!.history().completed).toBe(0);
});
it("12 keeps corrections and conflict-only proposals out of both stores", async () => {
  const { b, flags, sent } = await setupCloudDream();
  for (const text of [
    "【北】布局改为双列",
    "【北】布局修订为每列六行",
    "【南】执行单列排版",
    "【南】执行双列排版",
  ])
    await b.engine.curate({ text });
  flags.synthesis = (text) =>
    text.includes("南")
      ? Response.json({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  scope: "default",
                  until: Number.MAX_SAFE_INTEGER,
                  conflicts: ["布局不一致"],
                  conclusions: [],
                }),
              },
            },
          ],
        })
      : undefined;
  await b.dream.run();
  expect(b.archive!.cloudDream!.history().items[0].reasons).toEqual({ update: 2, conflict: 2 });
  expect(sent.map((item) => item.path.endsWith("completions"))).toEqual([true, true]);
});
it("13/16 rechecks expired evidence through CLI retry without claiming unrelated inputs", async () => {
  const { b, flags, sent, home } = await setupCloudDream();
  for (const text of ["【北】版式已生效", "【北】版式采用双列"]) await b.engine.curate({ text });
  flags.synthesis = () =>
    Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              scope: "default",
              until: 1,
              conflicts: [],
              conclusions: [{ claim: "过期", evidence: [0, 1] }],
            }),
          },
        },
      ],
    });
  await b.dream.run();
  expect(b.archive!.cloudDream!.history().items[0].reasons).toEqual({ expired: 2 });
  flags.synthesis = undefined;
  for (const text of ["【南】新版开始", "【南】新版安排"]) await b.engine.curate({ text });
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    for (const args of [["retry", "--failed"], ["history"], ["show", "--latest"]]) {
      expect(
        await runCli(["dream", ...args, "--json", "--home", home], { createBundle: () => b }),
      ).toBe(0);
    }
    expect(JSON.stringify(output.mock.calls)).not.toMatch(/新版|版式/);
  } finally {
    output.mockRestore();
  }
  expect(sent.filter((entry) => entry.path.endsWith("completions"))).toHaveLength(2);
  expect(JSON.stringify(sent)).not.toContain("新版");
  expect(b.archive!.cloudDream!.status().notes.waiting).toBe(2);
});
it("11/12 supplies only a related reference fragment and revokes the dependent result", async () => {
  const { b, cfg, sent } = await setupCloudDream();
  const store = b.archive!.store;
  settings(store, cfg, { source: "agents.codex", options: { dream: "reference" } }, 0);
  await b.engine.curate({ text: "【北站排版】执行基准不变。东区机房资料", host: "codex" });
  await b.dream.run();
  expect(sent).toHaveLength(0);
  for (const text of ["【北站排版】新增导出要求", "【北站排版】已确定格式"])
    await b.engine.curate({ text });
  await b.dream.run();
  const model = sent.filter((item) => item.path.endsWith("completions"));
  expect(model).toHaveLength(1);
  expect(JSON.stringify(model)).toContain("执行基准不变");
  expect(JSON.stringify(model)).not.toContain("东区");
  const hit = {
    scope: "default",
    origin: "bailian_rag",
    id: "rag:k1:0",
    source: "bailian:kb:k1",
  } as const;
  expect(b.engine.allowCloudHit!(hit)).toBe(false);
  expect(b.archive!.cloudDream!.publicClaims().length).toBeGreaterThan(0);
  settings(store, cfg, { source: "agents.codex", options: { dream: "off" } }, 1);
  expect(b.engine.allowCloudHit!(hit)).toBe(false);
  expect(b.archive!.cloudDream!.publicClaims()).toEqual([]);
});
it("12 keeps independent authorized evidence after a duplicate origin is disabled", async () => {
  const { b, cfg, sent } = await setupCloudDream();
  const first = "【运输】运单已生效";
  await b.engine.curate({ text: first, host: "codex" });
  await b.engine.curate({ text: first });
  await b.engine.curate({ text: "【运输】运单包含重量" });
  settings(b.archive!.store, cfg, { source: "agents.codex", options: { dream: "off" } }, 0);
  await b.dream.run();
  expect(sent.filter((item) => item.path.endsWith("completions"))).toHaveLength(1);
  expect(JSON.stringify(sent).split(first)).toHaveLength(2);
});
it("13 retries a truncated topic as one decision", async () => {
  const { b, flags, sent } = await setupCloudDream();
  for (const detail of ["甲", "乙", "丙", "丁"])
    await b.engine.curate({ text: "【北】导出格式规范" + detail });
  flags.synthesis = () =>
    Response.json({ choices: [{ finish_reason: "length", message: { content: "{" } }] });
  await b.dream.run();
  flags.synthesis = undefined;
  await b.archive!.cloudDream!.run(false, 20, undefined, true);
  const sizes = sent
    .filter((item) => item.path.endsWith("completions"))
    .map((item) => JSON.parse((item.body.messages as { content: string }[])[1].content).length);
  expect(sizes).toEqual([4, 4]);
  expect(sent.filter((item) => item.path.endsWith("job/create"))).toHaveLength(1);
});
it("11/12 checks both verified stores by topic without forwarding historical text or revoked origins", async () => {
  const { state, start, text, sent } = setup();
  applySetupPatch(state, { mode: "auto" });
  const runtime = start();
  await runtime.engine.curate({ text, verifiedSelf: true });
  const store = runtime.archive!.store;
  expect(store.all("dreamReceipt")).toHaveLength(2);
  const count = sent.length;
  const cloud = runtime.archive!.cloudDream!;
  const cfg = state.loadConfig();
  cfg.controls = { ...cfg.controls, daily: "local" };
  state.saveConfig(cfg);
  for (const item of ["【发布】历史版式延续使用", "【发布】版式确认单列"])
    await runtime.engine.curate({ text: item });
  await runtime.dream.run();
  expect(sent.slice(count, count + 2).map((item) => item.path.split("/").at(-2))).toEqual([
    "knowledge",
    "memory_nodes",
  ]);
  expect(JSON.stringify(sent.slice(count, count + 2))).not.toMatch(/版式|附图/);
  const model = sent.slice(count).find((item) => item.path.endsWith("completions"));
  expect(JSON.stringify(model)).toContain("版式");
  expect(JSON.stringify(model)).not.toMatch(/附图|截图/);
  const before = sent.length;
  settings(store, state.loadConfig(), { source: "daily", options: { dream: "off" } }, 0);
  for (const kind of ["knowledge", "memory"] as const)
    expect(await cloud.lookup!("发布", kind)).toEqual([]);
  expect(sent).toHaveLength(before);
});
it("08/11 combines independently granted direct and group originals by topic", async () => {
  const { b, host, row, state, sent } = await setupDws();
  applySetupPatch(state, { channels: { groups: "auto", direct: "auto" } });
  for (const kind of ["group", "private"] as const) {
    for (const label of ["甲", "乙"]) {
      await host.ingestMessages([
        {
          ...row,
          id: kind + label,
          chatKind: kind,
          bucketId: kind,
          timestamp: new Date().toISOString(),
          text: "【软件发行规范】" + (kind === "private" ? "双人会话" : "团队会话") + label,
        },
      ]);
    }
  }
  const count = sent.length;
  await b.dream.run();
  const prompts = sent
    .slice(count)
    .filter((item) => item.path.endsWith("completions"))
    .map((item) => JSON.stringify(item.body));
  expect(prompts).toHaveLength(1);
  expect(prompts.filter((text) => text.includes("双人会话"))).toHaveLength(1);
  expect(prompts.filter((text) => text.includes("团队会话"))).toHaveLength(1);
  expect(prompts.some((text) => text.includes("双人会话") && text.includes("团队会话"))).toBe(true);
  await b.pluginHost.stopAll();
});
it("08 rechecks a revoked reference between inference and upload", async () => {
  const { b, cfg, flags, sent } = await setupCloudDream();
  const store = b.archive!.store;
  settings(store, cfg, { source: "agents.codex", options: { dream: "reference" } }, 0);
  await b.engine.curate({ text: "【仓库验收方案】依照验收标准", host: "codex" });
  for (const text of ["【仓库验收方案】标准已经明确", "【仓库验收方案】验收执行两次"])
    await b.engine.curate({ text });
  flags.change = () => {
    settings(store, cfg, { source: "agents.codex", options: { dream: "off" } }, 1);
  };
  await b.dream.run();
  expect(sent).toHaveLength(1);
  expect(b.archive!.cloudDream!.history(true).items[0].reasons.invalid_evidence).toBe(2);
});
it("09 retrieves just a verified document sentence for a matching new topic", async () => {
  const { state, home, file, start, sent } = setup();
  applySetupPatch(state, { mode: "auto", agent: "auto", controls: { daily: "local" } });
  const runtime = start();
  writeFileSync(file, "【发布规范】统一校验模板。北站值班安排与本次无关");
  expect(enqueueDocuments(home, state.loadConfig(), dirname(file), [file], true)).toBe(1);
  await runtime.archive!.maintain();
  const before = sent.length;
  await runtime.dream.run();
  expect(sent).toHaveLength(before);
  for (const text of ["【发布规范】确认新增离线核对", "【发布规范】确认最终签收"])
    await runtime.engine.curate({ text });
  await runtime.dream.run();
  const requests = sent.slice(before);
  expect(requests[0].path).toMatch(/knowledge\/search$/u);
  const prompt = JSON.stringify(requests.find((item) => item.path.endsWith("completions"))?.body);
  expect(prompt).toContain("统一校验模板");
  expect(prompt).not.toContain("北站值班");
  expect(requests.filter((item) => item.path.endsWith("job/create"))).toHaveLength(1);
  expect(requests.some((item) => item.path.includes("memory_nodes"))).toBe(false);
});
it("14 refreshes expired conflict evidence without promoting it automatically", async () => {
  const { b, sent, flags, start } = await setupCloudDream();
  for (const text of ["【舟】流程一号", "【舟】流程二号"]) await b.engine.curate({ text });
  flags.conflict = true;
  await b.dream.run();
  flags.conflict = false;
  await b.archive!.cloudDream!.run(false, 20, undefined, true);
  expect(sent).toHaveLength(1);
  const next = start();
  vi.spyOn(next.archive!.store, "now").mockReturnValue(Date.now() + 901000);
  await next.archive!.cloudDream!.run(false, 20, undefined, true);
  expect(sent.map((request) => request.path.endsWith("completions"))).toEqual([true, true]);
  expect(next.archive!.cloudDream!.history(true).items[0].reasons.update).toBe(2);
});
it("11 approves a conflict against its evidence and retires only a verified prior version", async () => {
  const { b, flags, sent, start } = await setupCloudDream();
  const store = b.archive!.store;
  for (const text of ["【文档】发布格式统一", "【文档】导出格式一致"])
    await b.engine.curate({ text });
  await b.dream.run();
  const old = store.all<import("../src/v3/gateway.ts").Reference>("ref")[0];
  expect(b.archive!.gateway!.visible(old)).toBe(true);
  flags.synthesis = () =>
    Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              scope: "default",
              until: Number.MAX_SAFE_INTEGER,
              conflicts: ["旧版为单栏"],
              conclusions: [{ claim: "手册改为双栏排版", evidence: [0, 1] }],
            }),
          },
        },
      ],
    });
  await b.engine.curate({ text: "【文档】手册改为双栏", host: "codex" });
  await b.engine.curate({ text: "【文档】双栏排版通过验收" });
  await b.dream.run();
  const next = start(),
    cloud = next.archive!.cloudDream!;
  const row = cloud.reviews()[0];
  expect(row).toMatchObject({
    kind: "conflict",
    after: "手册改为双栏排版",
    before: "发布和导出格式统一",
  });
  expect(sent.filter((item) => item.path.endsWith("job/create"))).toHaveLength(1);
  await expect(cloud.decide(row.id, "approve", row.expires - 1)).rejects.toThrow();
  expect(b.archive!.gateway!.visible(old)).toBe(true);
  expect(await cloud.decide(row.id, "approve", row.expires)).toBe("done");
  expect(b.archive!.gateway!.visible(old)).toBe(false);
  expect(cloud.reuseInventory().some((entry) => entry.jointClaims === 1)).toBe(true);
  await expect(cloud.decide(row.id, "approve", row.expires)).rejects.toThrow();
  expect(sent.filter((item) => item.path.endsWith("job/create"))).toHaveLength(2);
});
it("16 local self projections require approval, recheck evidence, and hide scopes from unauthenticated readers", async () => {
  const fake = fetch;
  vi.unstubAllGlobals();
  const localFetch = fetch;
  vi.stubGlobal("fetch", fake);
  const { b, start, sent, cfg } = await setupCloudDream();
  for (const text of [
    "兴趣：摄影",
    "关注事项：周三复核",
    "画像：语言：中文",
    "技能：审阅：先读目录",
  ])
    await b.engine.curate({ text, verifiedSelf: true });
  await b.engine.curate({ text: "画像：禁止越权归因", host: "codex" });
  const service = await startDaemonServer({
    engine: b.engine,
    port: 0,
    version: "synthetic",
    authToken: "mock",
    watchFiles: false,
    extensions: { archive: b.archive },
  });
  try {
    const call = (path: string, data?: unknown) =>
      localFetch(service.url + "/v1/" + path, {
        headers: { "x-pctx-token": "mock", "content-type": "application/json" },
        method: data ? "POST" : "GET",
        body: data ? JSON.stringify(data) : undefined,
      });
    for (const path of ["privacy/scopes", "dream/history", "dream/reviews"])
      expect((await localFetch(service.url + "/v1/" + path)).status).toBe(401);
    const list = (await (await call("dream/reviews")).json()) as {
      items: { id: string; kind: string; state: string; expires: number }[];
    };
    expect(list.items).toHaveLength(4);
    expect(JSON.stringify(list)).not.toContain("禁止越权归因");
    const initial = await b.engine.profile();
    expect(initial.active).toContain("周三复核");
    expect(initial.interests).toContain("摄影");
    expect(initial.profile).not.toContain("语言：中文");
    for (const item of list.items.filter((item) => item.state === "pending")) {
      const data = { action: "approve", id: item.id, expires: item.expires };
      expect((await call("dream/reviews", data)).status).toBe(200);
      expect((await call("dream/reviews", data)).status).toBe(403);
    }
    const next = start(),
      updated = await next.engine.profile();
    expect(updated.profile).toContain("语言：中文");
    const skill = updated.catalog.skills.find((item) => item.name === "审阅")!;
    expect((await next.engine.skillUse(skill.id)).content).toContain("先读目录");
    const scopes = (await (await call("privacy/scopes")).json()) as { id: string }[];
    expect(scopes.length).toBeGreaterThan(0);
    const profile = next.engine.localContext!.rows().find((row) => row.kind === "profile")!;
    settings(next.archive!.store, cfg, { rule: { id: profile.record, scope: "private" } }, 0);
    const changed = await b.engine.profile();
    expect(changed.profile).not.toContain("语言：中文");
    expect(changed.interests).toContain("摄影");
    settings(next.archive!.store, cfg, { rule: { id: profile.record, scope: "inherit" } }, 1);
    expect((await b.engine.profile()).profile).not.toContain("语言：中文");
    expect(sent).toHaveLength(0);
  } finally {
    await service.stop();
  }
});
it("06 inspects Office metadata and rejects unknown embedded bytes before upload", async () => {
  const generate = (kind: string) =>
    spawnSync("/usr/bin/python3", [
      "-I",
      "-c",
      `import zipfile,sys,io
data=io.BytesIO()
with zipfile.ZipFile(data,'w') as pack:
 pack.writestr('[Content_Types].xml','<types/>')
 pack.writestr('word/document.xml','<doc><t>approved fixture</t></doc>')
 if sys.argv[1]=='metadata':pack.writestr('docProps/custom.xml','<key>password: synthetic-only</key>')
 if sys.argv[1]=='embedded':pack.writestr('word/media/image.png',b'not inspected')
sys.stdout.buffer.write(data.getvalue())`,
      kind,
    ]).stdout;
  if (process.platform !== "darwin") {
    await expect(inspectOriginal("test.pdf", Buffer.from("%PDF-"))).rejects.toThrow();
    return;
  }
  expect((await inspectOriginal("test.docx", generate("plain"))).body).toBe("approved fixture");
  for (const kind of ["metadata", "embedded"])
    await expect(inspectOriginal("test.docx", generate(kind))).rejects.toThrow();
  await expect(
    inspectOriginal("test.pdf", Buffer.from("%PDF-1.7 /EmbeddedFile %%EOF")),
  ).rejects.toThrow();
});
it("17 upgrades without broadening a journal grant and does not replay after a scope reset or configuration rollback", async () => {
  const { b, state, host, row, sent, start } = await setupDws();
  const original = state.loadConfig();
  delete original.dream.chatSince;
  state.saveConfig(original);
  const store = b.archive!.store;
  const oldGrant = structuredClone(original.dream.autoKnowledge);
  expect(readPolicy(store).privacy).toMatchObject({ semantic: false, syncPrivate: false });
  for (const id of ["before-one", "before-two"])
    await host.ingestMessages([
      { ...row, id, text: "【旧材料】归档规范" + id, timestamp: new Date().toISOString() },
    ]);
  expect(store.all("dreamNote")).toHaveLength(0);
  applySetupPatch(state, { channels: { groups: "auto", direct: "local" } });
  const cfg = state.loadConfig();
  applySetupPatch(state, { channels: { groups: "auto", direct: "local" } });
  expect(state.loadConfig().dingtalkArchive).toEqual(cfg.dingtalkArchive);
  expect(state.loadConfig().dream.autoKnowledge).toEqual(oldGrant);
  const authorization = { source: "dingtalk.group", options: { dream: "active" } };
  const group = (view: ReturnType<typeof settings>) =>
    view.effective.find((item) => item.source === "dingtalk.group")!;
  expect(group(settings(store, cfg))).toMatchObject({
    dream: "off",
    needsGrant: true,
    reason: expect.stringContaining("尚未授权"),
  });
  const preview = settings(store, cfg, authorization, 0, true);
  expect(group(preview)).toMatchObject({ dream: "active", needsGrant: false });
  expect(preview.nightSince["dingtalk.group"]).toBeTruthy();
  expect(readPolicy(store).nightSince).toEqual({});
  const saved = settings(store, cfg, authorization, 0);
  expect(saved.nightSince["dingtalk.direct"]).toBeUndefined();
  expect(settings(store, cfg, authorization, 1).nightSince).toEqual(saved.nightSince);
  for (const id of ["first", "second"])
    await host.ingestMessages([
      { ...row, id, text: "【新材料】归档规范" + id, timestamp: new Date().toISOString() },
    ]);
  expect(store.all("dreamNote")).toHaveLength(2);
  const count = sent.length;
  const scopes = policyCommand(store, cfg, "privacy", ["scopes"], {}) as {
    kind: string;
    id: string;
  }[];
  const parent = scopes.find((scope) => scope.kind === "会话")!;
  const patch = { rule: { id: parent.id, scope: "local" } };
  settings(store, cfg, patch, 1);
  settings(store, cfg, patch, 2);
  expect(readPolicy(store).version).toBe(2);
  settings(store, cfg, { rule: { id: parent.id, scope: "inherit" } }, 2);
  state.saveConfig(original);
  await start().dream.run();
  state.saveConfig(cfg);
  await start().dream.run();
  expect(sent).toHaveLength(count);
  expect(store.all<{ state: string }>("dreamNote").every((item) => item.state === "excluded")).toBe(
    true,
  );
  expect(readPolicy(store).privacy).toMatchObject({ semantic: false, syncPrivate: false });
  await b.pluginHost.stopAll();
});
it("16 rechecks local approvals after expiration, rejects stale tickets and retains independent support", async () => {
  const { state, start, sent } = setup();
  applySetupPatch(state, { mode: "auto" });
  const b = start(),
    context = b.engine.localContext!;
  for (const text of ["画像：语言：中文", "兴趣：开源", "兴趣：开源", "技能：检查：先核对摘要"])
    await b.engine.curate({ text, verifiedSelf: true });
  expect(b.archive!.store.all("dreamNote")).toHaveLength(0);
  const item = context.list().find((row) => row.kind === "profile")!;
  vi.spyOn(b.archive!.store, "now").mockReturnValue(item.expires + 50);
  expect(() => context.decide(item.id, "approve", item.expires)).toThrow();
  context.decide(item.id, "renew", item.expires);
  expect(() => context.decide(item.id, "approve", item.expires)).toThrow();
  const fresh = context.list().find((row) => row.kind === "profile")!;
  expect(context.decide(fresh.id, "approve", fresh.expires)).toBe("active");
  const interests = context.list().filter((row) => row.kind === "interest");
  expect(interests).toHaveLength(2);
  context.decide(interests[0].id, "reject", interests[0].expires);
  expect((await b.engine.profile()).interests).toContain("开源");
  context.configure("interest", false);
  expect((await b.engine.profile()).interests).not.toContain("开源");
  expect(sent).toHaveLength(0);
});
it("02/07 resolves authorized names by stable account and chat, preserving rules across renames", async () => {
  const { b, state, host, row } = await setupDws();
  const cfg = state.loadConfig(),
    store = b.archive!.store;
  const send = (id: string, bucketId: string, bucketName: string, chatKind: "private" | "group") =>
    host.ingestMessages([
      {
        ...row,
        id,
        bucketId,
        bucketName,
        chatKind,
        text: "同等素材已确认",
        timestamp: new Date().toISOString(),
      },
    ]);
  await send("first", "stable", "同名对象", "private");
  await send("second", "other", "同名对象", "private");
  await send("third", "group-id", "同名对象", "group");
  const scopes = () =>
    policyCommand(store, cfg, "privacy", ["scopes"], {}) as {
      id: string;
      label: string;
      rule: string;
    }[];
  const labels = scopes().filter((row) => row.label === "同名对象");
  expect(new Set(labels.map((item) => item.id)).size).toBe(3);
  const records = policyCommand(store, cfg, "privacy", ["records"], {}) as {
    source: string;
    result: string;
  }[];
  expect(
    records
      .filter((row) => row.result === "ordinary")
      .map((row) => row.source)
      .sort(),
  ).toEqual(["dingtalk.direct", "dingtalk.direct", "dingtalk.group"]);
  const id = scopeId(store, "dingtalk.direct", "org:owner", "stable");
  settings(store, cfg, { rule: { id, scope: "private" } }, 0);
  await send("next", "stable", "已改名", "private");
  expect(scopes().find((item) => item.id === id)).toMatchObject({
    label: "已改名",
    rule: "private",
  });
  expect(
    scopes()
      .filter((item) => item.label === "同名对象")
      .every((item) => item.rule === "inherit"),
  ).toBe(true);
  await b.pluginHost.stopAll();
});
it("11 keeps the verified rule visible if replacement probe mismatches, and fences repeat approval", async () => {
  const { b, flags, sent } = await setupCloudDream();
  const store = b.archive!.store,
    cloud = b.archive!.cloudDream!;
  for (const text of ["【明细】使用表格规则", "【明细】统一表格"]) await b.engine.curate({ text });
  await b.dream.run();
  const prior = store.all<import("../src/v3/gateway.ts").Reference>("ref")[0];
  flags.synthesis = () =>
    Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              scope: "default",
              until: Number.MAX_SAFE_INTEGER,
              conflicts: [],
              conclusions: [{ claim: "明细改为三列展示", evidence: [0, 1] }],
            }),
          },
        },
      ],
    });
  for (const text of ["【明细】样式改为三列", "【明细】三列已经核定"])
    await b.engine.curate({ text });
  await b.dream.run();
  const row = cloud.reviews()[0];
  flags.wrongDoc = true;
  const calls = await Promise.allSettled([
    cloud.decide(row.id, "approve", row.expires),
    cloud.decide(row.id, "approve", row.expires),
  ]);
  expect(calls.filter((call) => call.status === "fulfilled")).toHaveLength(1);
  expect(b.archive!.gateway!.visible(prior)).toBe(true);
  expect(sent.filter((item) => item.path.endsWith("job/create"))).toHaveLength(2);
  expect(store.get("dreamSuperseded", prior.key)).toBeUndefined();
});

function structuredResult(value: unknown) {
  return Response.json({
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify(value) } }],
  });
}
function evidenceResult(...groups: (number | string)[][]) {
  return structuredResult({
    scope: "default",
    until: Number.MAX_SAFE_INTEGER,
    conflicts: [],
    conclusions: groups.map((evidence, i) => ({
      claim: ["团队导出规范包含签字", "附录内必须包含双栏", "离线结果采用单列", "缺少引用的内容"][
        i
      ],
      evidence,
    })),
  });
}
it("rejects duplicate and unknown ids per claim, retaining the valid pair", async () => {
  const { b, flags, sent, upload } = await setupCloudDream();
  for (const label of ["甲", "乙"])
    await b.engine.curate({ text: "【归档】团队导出规范签字" + label });
  flags.synthesis = (raw) => {
    expect(JSON.parse(raw).map((x: { id: string }) => x.id)).toEqual(["E0", "E1"]);
    return evidenceResult(["E0", "E1"], ["E0", 0], ["E1", "E99"], ["E1"]);
  };
  await b.dream.run();
  const row = b.archive!.cloudDream!.history(true).items[0];
  expect(row.validation).toMatchObject([
    { code: "duplicate_id", index: "0" },
    { code: "out_of_range", index: "99" },
    { code: "insufficient_ids" },
  ]);
  expect(upload()).toContain("团队导出规范包含签字");
  expect(upload()).not.toMatch(/双栏|单列|缺少引用/u);
  expect(sent.filter((r) => r.path.endsWith("completions"))).toHaveLength(1);
});
it("corrects evidence once and never repeats a knowledge job", async () => {
  const { b, flags, sent } = await setupCloudDream();
  for (const label of ["甲", "乙"])
    await b.engine.curate({ text: "【归档】团队导出规范签字" + label });
  let n = 0;
  flags.synthesis = () => (++n === 1 ? evidenceResult(["E0", "E0"]) : evidenceResult(["E0", "E1"]));
  await b.dream.run();
  expect(b.archive!.cloudDream!.history(true).items[0]).toMatchObject({
    counts: { model: 2 },
    sentBySource: { daily: 2 },
    validation: [{ code: "duplicate_id" }],
  });
  await b.dream.run();
  expect(n).toBe(2);
  expect(sent.filter((r) => r.path.endsWith("job/create"))).toHaveLength(1);
});
it.each([true, false])(
  "isolates a failed slice or accepts the corrected keep object %s",
  async (repaired) => {
    const { b, flags, sent } = await setupCloudDream();
    for (let i = 0; i < 9; i++)
      await b.engine.curate({ text: "【仓库验收方案】规则" + i + "。" + "背景信息。".repeat(245) });
    const cloudJobs = () =>
      b.archive!.store.all<{ action: string }>("job").filter((job) => job.action !== "segment");
    const prior = cloudJobs();
    let n = 0;
    flags.extract = () =>
      ++n === 1 ? structuredResult([]) : repaired ? undefined : structuredResult({});
    await b.dream.run();
    const archive = b.archive!,
      row = archive.cloudDream!.history(true).items[0];
    const calls = sent.filter((r) => r.path.endsWith("completions"));
    expect(calls.every((r) => Buffer.byteLength(JSON.stringify(r.body)) <= 30000)).toBe(true);
    expect(JSON.stringify(calls[1].body)).toContain("上次输出校验失败");
    expect(row.validation?.[0]).toMatchObject({ phase: "extract", slice: "0", actual: "array" });
    if (repaired) {
      expect(row.counts.review).toBe(0);
      expect(row.sentBySource).toEqual({ daily: 9 });
      expect(sent.filter((r) => r.path.endsWith("job/create"))).toHaveLength(1);
    } else {
      expect(row.validation?.[1]).toMatchObject({ phase: "extract", field: "keep" });
      expect(row.counts.review).toBe(1);
      expect(row.reasons).toMatchObject({ slice_deferred: 8, invalid_format: 1 });
      expect(row.sentBySource).toEqual({ daily: 1 });
      expect(
        archive.store
          .all<{ state: string }>("dreamNote")
          .filter((note) => note.state === "waiting"),
      ).toHaveLength(8);
      expect(calls).toHaveLength(2);
      expect(cloudJobs()).toEqual(prior);
      expect(sent.some((r) => r.path.endsWith("job/create"))).toBe(false);
      expect(row.jobs).toHaveLength(0);
    }
  },
);
it("previews and claims only one verified batch in a mixed run, once across restarts", async () => {
  const { b, flags, sent, start } = await setupCloudDream();
  for (const label of ["红", "蓝", "绿"])
    for (const detail of ["甲", "乙"])
      await b.engine.curate({ text: "【" + label + "】规范" + detail + "已确认" });
  flags.synthesis = (raw) =>
    raw.includes("红")
      ? structuredResult({})
      : raw.includes("蓝")
        ? evidenceResult(["E0", "E9"])
        : dreamResponse("绿色规范甲乙已确认");
  await b.dream.run();
  const cloud = b.archive!.cloudDream!,
    row = cloud.history(true).items[0];
  const batches = cloud.failedBatches(row.at);
  expect(batches).toHaveLength(2);
  const batch = batches.find((row) => row.reason === "invalid_evidence")!;
  const before = sent.length;
  const recover = (execute = false, at = row.at, id = batch.id, count = 2) =>
    cloud.recover(at, count, execute, undefined, undefined, id);
  expect((await recover(false, row.at + 1)).state).toBe("blocked");
  expect((await recover(false, row.at, batch.id, 3)).state).toBe("blocked");
  expect((await recover(false, row.at, "a".repeat(64))).state).toBe("blocked");
  expect(await recover()).toMatchObject({ state: "preview", count: 2 });
  expect(sent).toHaveLength(before);
  flags.synthesis = (raw) => {
    expect(raw).toContain("蓝");
    expect(raw).not.toMatch(/红|绿/u);
    return dreamResponse("蓝色规范甲乙已确认");
  };
  const results = await Promise.all([recover(true), recover(true)]);
  expect(results.map((r) => r.state).sort()).toEqual(["blocked", "done"]);
  expect(
    (await start().archive!.cloudDream!.recover(row.at, 2, true, undefined, undefined, batch.id))
      .state,
  ).toBe("blocked");
  expect(cloud.failedBatches(row.at).map((r) => r.reason)).toEqual(["invalid_format"]);
  expect(sent.filter((r) => r.path.endsWith("job/create"))).toHaveLength(2);
});

it("revalidates evidence on correction and refuses batch recovery after withdrawal", async () => {
  const { b, flags, sent } = await setupCloudDream();
  for (const label of ["甲", "乙"]) await b.engine.curate({ text: "【签署】确认文件签字" + label });
  const store = b.archive!.store,
    cloud = b.archive!.cloudDream!;
  flags.synthesis = () => {
    const proof = store.all<{ refs: string[] }>("synthesis")[0];
    b.archive!.registry.withdraw(proof.refs[0]);
    return structuredResult({});
  };
  await b.dream.run();
  const row = cloud.history(true).items[0];
  expect(sent.filter((r) => r.path.endsWith("completions"))).toHaveLength(1);
  expect(row.jobs).toHaveLength(0);
  const batch = cloud.failedBatches(row.at)[0];
  expect((await cloud.recover(row.at, 2, true, undefined, undefined, batch.id)).state).toBe(
    "blocked",
  );
  expect(sent.filter((r) => r.path.endsWith("completions"))).toHaveLength(1);
});

async function reusableDream() {
  const env = setup();
  const { state, home, start, flags } = env;
  applySetupPatch(state, { mode: "auto", controls: { daily: "auto" } });
  const runtime = start(),
    archive = runtime.archive!,
    store = archive.store,
    cloud = archive.cloudDream!;
  for (const host of ["codex", "qoder"])
    store.put("hostInstall", host, { home, dir: home, token: "fixture" });
  const event = (name: string, data: object = {}) =>
    receive(
      store,
      state.loadConfig(),
      "qoder",
      "fixture",
      name,
      { cwd: home, session_id: "reuse-session", hook_event_name: name, ...data },
      home,
      true,
    );
  event("SessionStart");
  for (const prompt of [
    "【排版规范】青桃项目采用双栏",
    "【排版规范】青桃项目固定使用双栏",
    "【排版规范】紫荆项目需要核对",
    "【排版规范】紫荆项目要求独立核对",
  ])
    event("UserPromptSubmit", { prompt });
  flags.synthesis = (raw) => {
    const records = JSON.parse(raw) as { id: string; text: string }[];
    return structuredResult({
      scope: "default",
      until: Number.MAX_SAFE_INTEGER,
      conflicts: [],
      conclusions: ["青桃项目采用固定双栏", "紫荆项目需要独立核对"].map((claim) => ({
        claim,
        evidence: records
          .filter((record) => record.text.includes(claim.slice(0, 2)))
          .map((record) => record.id),
      })),
    });
  };
  await runtime.dream.run();
  const entries = cloud.reuseInventory();
  expect(entries).toMatchObject([{ state: "verified", count: 2, sourcesReusable: true }]);
  const job = entries[0].job;
  const query = (host: string, cwd = home) =>
    runtime.engine.projectRecall!({ host, cwd, prompt: "青桃", cloud: false });
  return { ...env, store, cloud, job, query, event, runtime };
}
it("restores only exact historic citation maps and never resubmits", async () => {
  const { store, cloud, job, upload, sent } = await reusableDream();
  const output = store.require<import("../src/v3/dream-reuse.ts").DreamOutput>("dreamOutput", job);
  store.put("dreamOutput", job, { evidence: output.evidence });
  expect(cloud.reuseInventory()[0].state).toBe("missing_layout");
  const n = sent.length;
  const read = cloud.readMarker;
  cloud.readMarker = async () => [upload().replace(/（依据 [^）]+）/u, "")];
  expect(await cloud.repairLayout(job)).toBe("missing_layout");
  cloud.readMarker = read;
  expect(await cloud.repairLayout(job)).toBe("repaired");
  expect(await cloud.repairLayout(job)).toBe("verified");
  expect(sent.slice(n).map((s) => s.path)).toEqual([expect.stringMatching(/knowledge\/search$/u)]);
  store.put("dreamClaims", job, ["未经核实的新结论"]);
  expect(cloud.reuseInventory()[0].state).toBe("blocked");
});
it("shares verified conclusions across destinations and rechecks withdrawal", async () => {
  const { cloud, store, job, query, home, runtime } = await reusableDream();
  const receipt = store.all<{ key: string; remote: string }>("ref").find((ref) => ref.key === job)!;
  expect(
    runtime.engine.allowCloudHit!({
      origin: "bailian_rag",
      scope: "default",
      id: "rag:fixture:0",
      source: "bailian:kb:" + receipt.remote,
    }),
  ).toBe(false);
  expect((await query("qoder")).response.items[0]?.title).toBe("dream");
  expect((await runtime.engine.query({ query: "青桃", cloud: false })).items[0]?.content).toBe(
    "青桃项目采用固定双栏",
  );
  const args = [job, "codex", home];
  expect((await query("codex")).response.items).toHaveLength(1);
  for (const recipient of ["self", "group", "delegated", "other", "unknown"]) {
    const forged = {
      host: "codex",
      cwd: home,
      prompt: "青桃",
      cloud: false,
      recipient,
      verified: true,
    };
    expect((await runtime.engine.projectRecall!(forged)).response.items).toHaveLength(1);
  }
  cloud.manageReuse("share", args);
  expect((await query("codex")).response.items.map((x) => x.content)).toEqual([
    "青桃项目采用固定双栏",
  ]);
  expect((await query("codex", dirname(home))).response.items).toHaveLength(1);
  cloud.manageReuse("unshare", args);
  expect((await query("codex")).response.items).toHaveLength(1);
  cloud.manageReuse("share", args);
  store.put("hostGeneration", "codex", "new");
  expect((await query("codex")).response.items).toHaveLength(1);
  cloud.manageReuse("share", args);
  const { digest } = await import("../src/v3/store.ts");
  const original = store
    .all<{ hash: string; evidence: string }>("dreamNote")
    .find((note) => note.hash === digest("【排版规范】青桃项目采用双栏"))!;
  store.put("withdrawn", original.evidence, true);
  expect(cloud.reuseInventory()[0].sourcesReusable).toBe(false);
  expect((await query("codex")).response.items).toHaveLength(0);
  const remaining = (await query("qoder")).response.items;
  expect(remaining.map((item) => item.content)).toEqual(["【排版规范】青桃项目固定使用双栏"]);
  expect(remaining.some((item) => item.title === "dream")).toBe(false);
});
it("counts returned references once and keeps observed citations separate from use", async () => {
  const { cloud, store, event, runtime, home } = await reusableDream();
  const { dreamStats } = await import("../src/v3/dream-reuse.ts");
  const ask = event("UserPromptSubmit", { prompt: "青桃项目采用什么布局？", turn_id: "t3" });
  const { response, block } = await runtime.engine.projectRecall!({
    ...ask!.request!,
    cloud: false,
  });
  const ref = response.items[0].id;
  expect(block).toContain(ref);
  expect(dreamStats(store)).toMatchObject({ hook: 1, returned: 1, injected: 0, cited: 0, used: 0 });
  const { hookWritten } = await import("../src/v3/recall.ts");
  hookWritten(store, "qoder", response.traceId, response.items.length);
  event("Stop", { last_assistant_message: "采用双栏 [" + ref + "]", turn_id: "t3" });
  expect(dreamStats(store)).toMatchObject({ cited: 1, used: 0 });
  vi.spyOn(process, "cwd").mockReturnValue(home);
  expect(() => cloud.manageReuse("feedback", ["incorrect", ref, "used"])).toThrow();
  for (const action of ["used", "used", "injected"])
    cloud.manageReuse("feedback", [response.traceId, ref, action]);
  expect(dreamStats(store)).toMatchObject({ used: 1, injected: 1 });
  expect(JSON.stringify(store.all("dreamExposure"))).not.toContain("青桃");
});
it("matches individual verified claims in fragments and refuses partial or unknown references", async () => {
  const { cloudMatches, dreamItem } = await import("../src/v3/dream-reuse.ts");
  const a = dreamItem("proof", "知识归档保留历史版本"),
    b = dreamItem("proof", "资料归档需要授权");
  expect(cloudMatches([a, b], "资料归档需要")).toEqual([]);
  expect(cloudMatches([a, b], "无关内容 - " + b.text + " （依据 编号）")).toEqual([
    { ...b, source: "knowledge", score: 2 },
  ]);
  expect(cloudMatches([a, b], a.text + "\n" + b.text)).toHaveLength(2);
});

it("checks the remote file, matches one conclusion and invalidates a cached audience", async () => {
  const { cloud, job, runtime, home, store, flags } = await reusableDream();
  const { keyOf } = await import("../src/v3/store.ts");
  const { cloudState } = await import("../src/engine/query-cloud.ts");
  const args = [job, "codex", home];
  cloud.manageReuse("share", args);
  const project = keyOf("project", store.scope, realpathSync(home));
  const remote = runtime.engine.projectCloud!(new Map(), "codex", project, new Set())!;
  const search = () => remote.search("青桃", "chunks", cloudState("chunks", "unavailable"));
  flags.wrongDoc = true;
  expect(await search()).toEqual([]);
  flags.wrongDoc = false;
  const found = await search();
  expect(found.map((i) => i.source)).toEqual(["knowledge", "knowledge"]);
  expect(remote.resolve!([found[1].ref])).toEqual([found[1]]);
  cloud.manageReuse("unshare", args);
  expect(remote.valid()).toBe(true);
  store.put("withdrawn", store.all<{ evidence: string }>("dreamNote")[0].evidence, true);
  expect(remote.valid()).toBe(false);
});

it.each([false, true])(
  "combines group and Codex originals for a shared topic, withdrawal in flight %s",
  async (revoke) => {
    const { b, host, row, state, home, sent, flags } = await setupDws();
    applySetupPatch(state, { channels: { groups: "auto", direct: "auto" } });
    const store = b.archive!.store,
      cloud = b.archive!.cloudDream!;
    store.put("hostInstall", "codex", { home, dir: home, token: "fixture" });
    const event = (name: string, data: object = {}) =>
      receive(
        store,
        state.loadConfig(),
        "codex",
        "fixture",
        name,
        { cwd: home, session_id: "island", hook_event_name: name, ...data },
        home,
        true,
      );
    event("SessionStart");
    const title = "【海岛手册】";
    await host.ingestMessages([
      {
        ...row,
        id: "group-public",
        text: title + "岛上经常没有信号，乘客断网也得能看行程和路线图。",
      },
      {
        ...row,
        id: "direct-private",
        bucketId: "private",
        chatKind: "private",
        text: title + "单独沟通的路线安排",
      },
    ]);
    event("UserPromptSubmit", {
      prompt: title + "离线包保留正文和地图。视频太大，留封面和原文链接就好。",
      turn_id: "a",
    });
    const withdraw = () => {
      const group = store
        .all<import("../src/v3/dream-ledger.ts").Note>("dreamNote")
        .find((n) => n.sourceName === "dingtalk.group")!;
      store.put("privacyRecord", group.parents!.at(-1)!, { result: "private" });
    };
    flags.synthesis = (raw) => {
      if (revoke) withdraw();
      const evidence = (JSON.parse(raw) as { id: string; text: string }[])
        .filter((item) => /断网|离线包/u.test(item.text))
        .map((item) => item.id);
      return structuredResult({
        scope: "default",
        until: Number.MAX_SAFE_INTEGER,
        conflicts: [],
        conclusions: [{ claim: "海岛手册离线时可查行程和地图，视频保留封面和原文链接", evidence }],
      });
    };
    const before = sent.length;
    await b.dream.run();
    const calls = sent.slice(before).filter((r) => r.path.endsWith("completions"));
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls)).toContain("断网");
    expect(JSON.stringify(calls)).toContain("离线包");
    expect(JSON.stringify(calls)).toContain("单独沟通");
    if (revoke) {
      expect(cloud.publicClaims()).toHaveLength(0);
      expect(store.all("dreamOutput")).toHaveLength(0);
      expect(sent.slice(before).some((r) => r.path.endsWith("job/create"))).toBe(false);
      await b.pluginHost.stopAll();
      return;
    }
    expect(cloud.publicClaims()).toHaveLength(1);
    expect(cloud.history(true).items[0].counts.jointRequests).toBe(1);
    expect(cloud.reuseInventory()[0].jointClaims).toBe(1);
    const notes = store.all<import("../src/v3/dream-ledger.ts").Note>("dreamNote");
    expect(
      notes
        .filter((n) => n.state === "submitted")
        .map((n) => n.sourceName)
        .sort((a, b) => String(a).localeCompare(String(b))),
    ).toEqual(["agents.codex", "dingtalk.direct", "dingtalk.group"]);
    withdraw();
    expect(cloud.publicClaims()).toHaveLength(0);
    await b.pluginHost.stopAll();
  },
);
it("requires positive proof and one shared topic, never time, copies or chained matches", async () => {
  const { groupTopics } = await import("../src/v3/dream-ledger.ts");
  const group = (a: string, b: string, allowed = true, grant = "g") =>
    groupTopics(
      [a, b].map((text, i) => ({
        text,
        note: {
          journal: i ? "agent" : "dws",
          at: i,
          grant: i ? grant : "g",
          key: String(i),
          segment: String(i),
          hash: String(i),
          audience: String(i),
          state: "waiting" as const,
        },
      })),
      [],
      new Set(),
      () => allowed,
    ).length;
  expect(group("海岛手册新增地图", "海岛手册支持离线")).toBe(1);
  expect(group("【不同】海岛手册新增地图", "【另一个】海岛手册支持离线")).toBe(1);
  expect(group("发布要求检查", "发布要求复核")).toBe(2);
  expect(group("please review project status", "please review project changes")).toBe(2);
  expect(group("please check your mail", "please export inventory")).toBe(2);
  expect(group("【C++】内存安全", "【C#】内存安全")).toBe(2);
  expect(group("【海岛】断网", "【海岛】断网。")).toBe(1);
  expect(group("【海岛】断网", "【海岛】地图", false)).toBe(0);
  expect(group("【海岛】断网", "【海岛】地图", true, "other")).toBe(2);
});

it("links a written Hook to bound MCP receipts without converting agent reports into verified use", async () => {
  const { store, home, query } = await reusableDream();
  const { dreamStats } = await import("../src/v3/dream-reuse.ts");
  const { recallStats } = await import("../src/v3/recall.ts");
  const child = (args: string[], data: unknown, cwd = home) => {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        import.meta.resolve("tsx"),
        fileURLToPath(new URL("../src/cli/main.ts", import.meta.url)),
        ...args,
        "--home",
        home,
        "--local",
      ],
      { cwd, input: JSON.stringify(data) + "\n", encoding: "utf8", timeout: 8000 },
    );
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  };
  const call = (args: object, host = "qoder", cwd = home) =>
    child(
      ["mcp-stdio", "--host", host, "--binding", "fixture"],
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "context_feedback", arguments: args },
      },
      cwd,
    );
  const result = child(
    ["hook", "agent", "--host", "qoder", "--binding", "fixture", "--event", "UserPromptSubmit"],
    {
      cwd: home,
      session_id: "reuse-session",
      hook_event_name: "UserPromptSubmit",
      prompt: "青桃项目采用什么布局？",
      turn_id: "receipt",
    },
  );
  const block = result.hookSpecificOutput.additionalContext;
  const traceId = block.match(/Dream traceId=([a-f0-9-]{36})/u)?.[1],
    ref = block.match(/pctx-ref-[a-f0-9]{64}/u)?.[0];
  expect(traceId).toBeTruthy();
  expect(ref).toBeTruthy();
  expect(dreamStats(store)).toMatchObject({
    hook: 1,
    written: 1,
    received: 0,
    injected: 0,
    cited: 0,
    used: 0,
  });
  const receipt = { traceId, ref, event: "used" };
  for (const denied of [
    call(receipt, "codex"),
    call(receipt, "qoder", dirname(home)),
    call({ ...receipt, text: "untrusted" }),
    call({ ...receipt, ref: "pctx-ref-" + "0".repeat(64) }),
  ])
    expect(denied.error).toBeDefined();
  expect(dreamStats(store).received).toBe(0);
  for (const event of ["received", "used", "used", "cited"])
    expect(call({ ...receipt, event }).error).toBeUndefined();
  expect(dreamStats(store)).toMatchObject({
    written: 1,
    received: 1,
    injected: 1,
    cited: 0,
    agentCited: 1,
    agentUsed: 1,
    used: 0,
  });
  const stats = recallStats(store, "qoder");
  expect(stats.recent[0].diagnostics).toMatchObject({ written: 1, injected: 1, agentUsed: 1 });
  expect(JSON.stringify(stats)).not.toContain(ref);
  const active = await query("codex");
  expect(
    call({ traceId: active.response.traceId, ref, event: "used" }, "codex").error,
  ).toBeUndefined();
  expect(dreamStats(store)).toMatchObject({
    written: 1,
    received: 2,
    injected: 1,
    agentUsed: 2,
    used: 0,
  });
  store.put("withdrawn", store.all<{ evidence: string }>("dreamNote")[0].evidence, true);
  expect(call(receipt).error).toBeDefined();
});

it("rejects missing writes, stale turns and expired or revoked feedback", async () => {
  const { store, event, runtime, state, home, cloud } = await reusableDream();
  const { hookWritten, recordDreamReceipt } = await import("../src/v3/recall.ts");
  const { dreamStats } = await import("../src/v3/dream-reuse.ts");
  const ask = event("UserPromptSubmit", { prompt: "青桃项目采用什么布局？", turn_id: "first" });
  const { response } = await runtime.engine.projectRecall!({ ...ask!.request!, cloud: false });
  const ref = response.items[0].id;
  const report = () =>
    recordDreamReceipt(
      store,
      state.loadConfig(),
      "qoder",
      home,
      response.traceId,
      ref,
      "used",
      () => !!cloud.publicClaims().length,
    );
  expect(report).toThrow();
  hookWritten(store, "qoder", response.traceId, 1);
  event("Stop", { turn_id: "other", last_assistant_message: "[" + ref + "]" });
  expect(dreamStats(store).cited).toBe(0);
  const now = store.now();
  const clock = vi.spyOn(store, "now").mockReturnValue(now + 3600001);
  expect(report).toThrow();
  clock.mockRestore();
  store.put("hostGeneration", "qoder", "next");
  expect(report).toThrow();
  expect(dreamStats(store).received).toBe(0);
});
it.each(["right", "privacy", "version"])(
  "does not use an unverified chat alongside daily evidence after %s loss",
  async (loss) => {
    const { b, host, row, state, sent } = await setupDws();
    applySetupPatch(state, { channels: { groups: "auto", direct: "auto" } });
    const store = b.archive!.store;
    await host.ingestMessages([
      { ...row, text: "海岛手册离线地图", timestamp: new Date().toISOString() },
    ]);
    const chat = store.all<import("../src/v3/dream-ledger.ts").Note>("dreamNote")[0];
    const proof = store.require<import("../src/v3/registry.ts").Evidence>(
      "evidence",
      chat.evidence!,
    );
    const source = store.require<import("../src/v3/registry.ts").Source>("source", proof.source);
    if (loss === "privacy") store.drop("privacyRecord", chat.parents!.at(-1)!);
    if (loss === "right")
      store.put("source", proof.source, { ...source, rights: ["read", "retain"] });
    if (loss === "version")
      store.put("source", proof.source, { ...source, desired: source.desired + 1 });
    await b.engine.curate({ text: "海岛手册码头说明" });
    const before = sent.length;
    expect((await b.dream.run({ dryRun: true })).cloud?.count).toBe(1);
    expect((await b.dream.run()).cloud?.count).toBe(1);
    expect(sent).toHaveLength(before);
    expect(store.all("dreamOutput")).toHaveLength(0);
    await b.pluginHost.stopAll();
  },
);
it("combines two groups, direct chat, two host projects and daily originals without inferring joint citations", async () => {
  const { b, host, row, state, home, flags, sent } = await setupDws();
  applySetupPatch(state, { channels: { groups: "auto", direct: "auto" } });
  const store = b.archive!.store,
    cloud = b.archive!.cloudDream!;
  const messages = ["地图离线可查", "须显示潮汐表", "正文包含船期"];
  for (const [index, detail] of messages.entries()) {
    await host.ingestMessages([
      {
        ...row,
        id: "object" + index,
        bucketId: "room" + index,
        chatKind: index === 2 ? "private" : "group",
        text: "【来源" + index + "】海岛手册" + detail,
        timestamp: new Date().toISOString(),
      },
    ]);
  }
  for (const agent of ["codex", "qoder"] as const) {
    const cwd = join(home, agent);
    mkdirSync(cwd, { recursive: true });
    store.put("hostInstall", agent, { home, dir: home, token: "fixture" });
    for (const name of ["SessionStart", "UserPromptSubmit"])
      receive(
        store,
        state.loadConfig(),
        agent,
        "fixture",
        name,
        {
          cwd,
          session_id: "island-" + agent,
          hook_event_name: name,
          turn_id: "turn",
          prompt: "海岛手册" + (agent === "codex" ? "保留登船说明" : "记录码头位置"),
        },
        cwd,
        true,
      );
  }
  await b.engine.curate({ text: "海岛手册包含安全须知" });
  await b.engine.curate({ text: "海岛手册补充天气说明" });
  const before = sent.length;
  expect((await b.dream.run({ dryRun: true })).cloud).toMatchObject({
    count: 7,
    jointCandidates: 1,
  });
  expect(sent).toHaveLength(before);
  flags.synthesis = (raw) => {
    const originals = JSON.parse(raw) as { text: string }[];
    const daily = originals.flatMap((item, index) =>
      /天气说明|安全须知/u.test(item.text) ? [index] : [],
    );
    return Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              scope: "default",
              until: Number.MAX_SAFE_INTEGER,
              conflicts: [],
              conclusions: [{ claim: "海岛手册提供天气说明与安全须知", evidence: daily }],
            }),
          },
        },
      ],
    });
  };
  await b.dream.run();
  expect(cloud.history(true).items[0]).toMatchObject({
    counts: { jointCandidates: 1, jointRequests: 1, jointClaims: 0, eligible: 7 },
    sentBySource: {
      "dingtalk.group": 2,
      "dingtalk.direct": 1,
      "agents.codex": 1,
      "agents.qoder": 1,
      daily: 2,
    },
  });
  expect(cloud.reuseInventory()[0]).toMatchObject({ jointClaims: 0, sourcesReusable: true });
  settings(
    store,
    state.loadConfig(),
    { source: "dingtalk.direct", options: { dream: "off" } },
    readPolicy(store).version,
  );
  expect(cloud.publicClaims()).toHaveLength(0);
  await b.pluginHost.stopAll();
});
it("replaces the two whole audience groups with one long topic and isolates unrelated neighbours", async () => {
  const { groupTopics } = await import("../src/v3/dream-ledger.ts");
  const make = (text: string, index: number) => ({
    text,
    note: {
      key: String(index),
      segment: String(index),
      hash: String(index),
      at: index,
      journal: index < 9 ? "dws" : "agent",
      audience: index < 9 ? "group" : "project",
      grant: "current",
      state: "waiting" as const,
    },
  });
  const items = Array.from({ length: 18 }, (_, index) =>
    make("【" + (index < 9 ? "群聊" : "Codex") + "】海岛手册新增章节" + index, index),
  );
  const groups = groupTopics([
    ...items,
    make("【群聊】桥梁施工封路", 18),
    make("【Codex】月度预算审批", 19),
  ]);
  expect(groups.map((batch) => batch.length)).toEqual([18, 1, 1]);
  expect(
    groupTopics(
      ["海岛手册增加路线", "海岛手册和车站指南一起印刷", "车站指南补充位置"].map(make),
    ).map((batch) => batch.length),
  ).toEqual([2, 1]);
  expect(groupTopics(["【星河项目】海外报税", "【星河项目】屏幕排版"].map(make))).toHaveLength(2);
  expect(
    groupTopics(["【群聊】海岛手册封面", "【日记】海岛手册封面。"].map(make)).flat(),
  ).toHaveLength(1);
});
