import { expect, it } from "vitest";
import { fixture } from "./v3-fixture.ts";
import { episode, knowledgeView, recallPassages, knowledgeSupport } from "../src/v3/knowledge.ts";
import {
  Router,
  isTransientProcessStatement,
  validateSplit,
  type Purpose,
} from "../src/v3/routing.ts";
import { Journal } from "../src/v3/governance.ts";
import { reconsiderSupport, type Note } from "../src/v3/dream-ledger.ts";

function setup() {
  const env = fixture();
  const calls: Purpose[] = [];
  let fragment: Record<string, string> = {};
  const models = {
    async invoke(purpose: Purpose) {
      calls.push(purpose);
      if (purpose === "split") return JSON.stringify([fragment]);
      if (purpose === "route") return { choice: "A", subject: { choice: "T" } };
      return {
        scope: "default",
        until: env.grant.until,
        conflicts: [],
        conclusions: [{ claim: "独立记录均要求核对版本", evidence: [0, 1] }],
      };
    },
  };
  const router = new Router(env.jobs, models);
  const journal = new Journal(env.jobs, env.grant, models);
  async function ingest(
    quote: string,
    kind: string,
    fields: Record<string, string> = {},
    assistant = false,
  ) {
    const { source, evidence } = env.seed(quote);
    if (assistant) env.store.put("hostOrigin", source, { role: "assistant" });
    fragment = { quote, kind, ...fields };
    const decisions = await router.evaluate(evidence, quote);
    const view = () => knowledgeView(env.registry, evidence, quote);
    return { source, evidence, text: quote, view, decisions };
  }
  return { ...env, calls, ingest, router, journal };
}

it.each([
  ["迁移后保留审核人。", "还需解释冻结期间的操作限制。", "history"],
  ["首日交付核验清单。", "中间仅报故障，末日交付归档包。", "constraint"],
  ["数据校验已经完成。", "并行导入能否开启仍要咨询维护方。", "unknown"],
  ["现场版需要冗余。", "社区版允许扩展但不保证冗余。", "constraint"],
  ["新决定停用周刊。", "改为季度独立报告。", "revision"],
  ["取消旧表采集。", "是否改查流水尚待决定。", "proposal"],
  ["首轮核实系统版本。", "后续通过接口巡检。", "decision"],
] as const)(
  "preserves qualified history next to %s without promoting the second clause",
  async (first, last, kind) => {
    const { seed, jobs, registry } = fixture();
    const text = first + last;
    const { evidence } = seed(text);
    const calls: Purpose[] = [];
    const router = new Router(jobs, {
      async invoke(purpose, body) {
        calls.push(purpose);
        if (purpose === "split")
          return JSON.stringify([
            { kind: "decision", quote: first },
            { kind, quote: last },
          ]);
        return { choice: body.state === first ? "A" : "D" };
      },
    });
    const decisions = await router.evaluate(evidence, text);
    const facts = knowledgeView(registry, evidence, text)!;
    expect(recallPassages(facts).map((passage) => passage.text)).toEqual([text]);
    expect(facts[1].state).not.toBe("active");
    const automatic = recallPassages(facts, "automatic");
    expect(automatic[0].focus?.quote).toBe(first);
    expect(automatic[0].text).toBe(kind === "proposal" ? first : text);
    expect(
      automatic.filter((passage) => passage.decision).map((passage) => passage.focus?.quote),
    ).toEqual([first]);
    const event = episode(registry, evidence, text)!;
    expect(event.sections.decisions).toEqual([first]);
    if (kind !== "history") expect(event.sections.unknown).toContain(last);
    expect(calls).toEqual([
      "split",
      "route",
      ...(["history", "unknown", "proposal"].includes(kind) ? [] : ["route"]),
    ]);
    registry.withdraw(decisions[1].evidence);
    expect(recallPassages(knowledgeView(registry, evidence, text) ?? [], "automatic")).toEqual([]);
    expect(
      recallPassages(knowledgeView(registry, evidence, text)!).map((passage) => passage.text),
    ).toEqual([first]);
  },
);

it("does not splice across reviewed or stale spans and keeps the end of long inputs", () => {
  const rows = Array.from({ length: 6 }, (_, index) => ({
    evidence: String(index),
    parent: "root",
    source: "source",
    at: 1,
    fields: {},
    kind: "constraint" as const,
    state: index === 2 ? ("replaced" as const) : ("active" as const),
    review: index === 3,
    span: [index * 300, (index + 1) * 300] as [number, number],
    quote: String(index).repeat(300),
  }));
  const passages = recallPassages(rows);
  expect(passages.map((passage) => passage.text)).toEqual([
    rows[0].quote + rows[1].quote,
    rows[4].quote + rows[5].quote,
  ]);
});

it("ranks independent decisions by their own span and keeps exceptions on the same event", () => {
  const quotes = ["蓝桥选纸质单。", "仅停电时例外。", "绿桥选电子单。", "考虑改成口头交接。"];
  let offset = 0;
  const rows = quotes.map((quote, index) => {
    const start = offset;
    offset += Array.from(quote).length;
    return {
      quote,
      source: "local",
      parent: "parent",
      evidence: String(index),
      at: 12,
      review: false,
      event: index < 2 ? "blue" : "green",
      fields: {},
      span: [start, offset] as [number, number],
      state: index === 3 ? ("pending" as const) : ("active" as const),
      kind:
        index === 3
          ? ("proposal" as const)
          : index === 1
            ? ("exception" as const)
            : ("decision" as const),
    };
  });
  const auto = recallPassages(rows, "automatic");
  expect(auto.map((part) => part.focus?.quote)).toEqual(quotes.slice(0, 3));
  expect(auto.map((part) => part.text)).toEqual([
    quotes[0] + quotes[1],
    quotes[0] + quotes[1],
    quotes[2],
  ]);
  expect(recallPassages(rows, "lookup").at(-1)?.focus?.state).toBe("pending");
  rows[1].review = true;
  expect(recallPassages(rows, "automatic").map((part) => part.text)).toEqual([
    quotes[0],
    quotes[2],
  ]);
});

it("reopens only surviving structured peers after a delivery loses support", () => {
  const notes: Note[] = ["removed", "live", "legacy", "unrelated"].map((key) => ({
    key,
    evidence: key,
    job: key === "unrelated" ? "other" : "shared",
    mode: "active",
    state: "submitted",
    journal: "agent",
    at: 1,
    grant: "grant",
    segment: key,
    hash: key,
  }));
  const refreshed = reconsiderSupport(notes, (note) =>
    note.key === "legacy" ? undefined : note.key !== "removed",
  );
  expect(refreshed.filter((note) => note.state === "waiting").map((note) => note.key)).toEqual([
    "live",
  ]);
  expect(reconsiderSupport(refreshed, () => true)).toEqual(refreshed);
});

it("keeps legacy rows unclassified and rejects fabricated rationale", async () => {
  const env = setup();
  const old = env.seed("legacy");
  expect(knowledgeView(env.registry, old.evidence, "legacy")).toBeUndefined();
  expect(() =>
    validateSplit("同意", JSON.stringify([{ quote: "同意", kind: "decision", reason: "省钱" }])),
  ).toThrow("unverified_span");
  const row = await env.ingest("仓库甲冻结版本三", "constraint", { value: "版本三" });
  expect(row.view()?.[0].state).toBe("active");
  await env.router.evaluate(row.evidence, row.text);
  expect(env.calls).toEqual(["split", "route"]);
  const reopened = env.open();
  expect(knowledgeView(reopened.registry, row.evidence, row.text)).toEqual(row.view());
  expect(reopened.registry.verify(old.evidence)).toBeDefined();
});

it("retains the original failure reason without sending an unchanged input again", async () => {
  const env = setup();
  const row = await env.ingest("记录保留", "fact", { reason: "未出现的理由" });
  expect(row.decisions[0].reason).toBe("unverified_span");
  expect(knowledgeSupport(env.registry, row.evidence.key)).toBe(false);
  const peer = await env.ingest("已核实的记录", "decision");
  await expect(env.journal.combine([row, peer])).rejects.toThrow("invalid_source");
  expect(await env.router.evaluate(row.evidence, row.text)).toEqual(row.decisions);
  expect(env.calls).toEqual(["split", "split", "route"]);
});

it.each([
  ["机器人模板定时通知", "history", false],
  ["本次临时允许访问", "history", false],
  ["一般性编程常识", "history", false],
  ["建议下轮调整", "proposal", false],
  ["助手声称已决定", "decision", true],
  ["版本范围尚不明确", "unknown", false],
] as const)("keeps %s out of current rules", async (quote, kind, assistant) => {
  const env = setup();
  const row = await env.ingest(quote, kind, {}, assistant);
  expect(row.decisions[0].gate).toBe("skip");
  expect(row.view()?.[0].state).not.toBe("active");
  expect(env.calls).toEqual(["split"]);
});

it("limits explicit replacement to a single current object, sends ambiguity to review", async () => {
  const env = setup();
  const group = { actor: "平台组", scope: "测试区", object: "格式" };
  const old = await env.ingest("平台组测试区格式用甲", "decision", { ...group, value: "甲" });
  const other = await env.ingest("平台组生产区格式用甲", "decision", {
    ...group,
    scope: "生产区",
    value: "甲",
  });
  const current = await env.ingest("平台组测试区格式从甲改乙", "revision", {
    ...group,
    previous: "甲",
    value: "乙",
  });
  expect(old.view()?.[0].state).toBe("replaced");
  expect(recallPassages(old.view() ?? [], "lookup")[0].text).toBe(old.text);
  expect(recallPassages(old.view() ?? [], "automatic")).toEqual([]);
  expect((await env.router.evaluate(old.evidence, old.text))[0].gate).toBe("skip");
  expect(() => env.registry.verify(old.evidence, ["query"])).toThrow();
  expect(current.view()?.[0].replaces).toBe(old.decisions[0].evidence);
  expect(other.view()?.[0].state).toBe("active");
  const clash = await env.ingest("平台组测试区格式用丙", "constraint", { ...group, value: "丙" });
  expect(clash.decisions[0].gate).toBe("review");
  expect(current.view()?.[0].state).toBe("conflict");
  expect(() => env.registry.verify(old.evidence, ["publish"])).toThrow();
});

it("keeps proposals and unresolved temporal requirements searchable only on demand", async () => {
  const env = setup();
  for (const row of [
    await env.ingest("建议本次启用蓝色", "proposal"),
    await env.ingest("仅昨天启用红色", "constraint", { effective: "昨天" }),
    await env.ingest("系统要求永久授权", "decision", {}, true),
  ]) {
    const facts = row.view() ?? [];
    expect(recallPassages(facts, "lookup")[0].text).toBe(row.text);
    expect(recallPassages(facts, "automatic")).toEqual([]);
    expect(knowledgeSupport(env.registry, row.evidence.key)).toBe(false);
  }
});

it("retains one-off local requirements without granting publication or reusing a failed split", async () => {
  const env = setup();
  const item = await env.ingest("临时要求这次提交附上校验记录", "constraint");
  expect(item.view()?.[0]).toMatchObject({ localOnly: true, kind: "constraint", state: "history" });
  expect(recallPassages(item.view() ?? [], "lookup")[0].text).toBe(item.text);
  expect(item.decisions[0].gate).toBe("skip");
  expect(env.calls).toEqual(["split"]);
  const text = "旧版未抽取的本地记录";
  const { evidence } = env.seed(text);
  expect(knowledgeView(env.registry, evidence, text)).toBeUndefined();
  const broken = new Router(env.jobs, {
    async invoke() {
      return "invalid";
    },
  });
  expect((await broken.evaluate(evidence, text))[0].gate).toBe("review");
  expect(knowledgeView(env.registry, evidence, text)).toEqual([]);
});

it("recovers a broken quotation from L1 only during an authorized lookup", async () => {
  const env = setup();
  const text = "原始通知。后续条件。";
  const { evidence } = env.seed(text);
  const router = new Router(env.jobs, {
    async invoke() {
      return JSON.stringify([{ quote: "原始通知。", kind: "decision" }]);
    },
  });
  expect((await router.evaluate(evidence, text))[0].reason).toBe("lost_context");
  const read = () => knowledgeView(env.registry, evidence, text, "lookup") ?? [];
  expect(recallPassages(read(), "lookup")[0].text).toBe(text);
  expect(recallPassages(read(), "automatic")).toEqual([]);
  expect(knowledgeView(env.registry, evidence, text)).toEqual([]);
  env.registry.withdraw(evidence.key);
  expect(read()).toEqual([]);
});

it("stops using withdrawn, revoked and expired evidence, including a linked original", async () => {
  const env = setup();
  const original = env.seed("original", "来源授权测试");
  const derived = env.seed("derived", "来源授权测试");
  env.store.put("hostOrigin", derived.source, { role: "user", evidence: original.evidence.key });
  const models = {
    async invoke(purpose: Purpose) {
      return purpose === "split"
        ? JSON.stringify([{ quote: "来源授权测试", kind: "fact" }])
        : { choice: "A", subject: { choice: "T" } };
    },
  };
  await new Router(env.jobs, models).evaluate(derived.evidence, "来源授权测试");
  expect(knowledgeView(env.registry, original.evidence, "来源授权测试")?.[0].state).toBe("active");
  env.registry.withdraw(original.evidence.key);
  expect(knowledgeView(env.registry, derived.evidence, "来源授权测试")).toEqual([]);
  const row = await env.ingest("另一来源授权测试", "fact");
  env.registry.withdraw(row.evidence.key);
  expect(row.view()).toEqual([]);
  const removed = await env.ingest("独立结论", "decision");
  env.registry.revoke(removed.source, true);
  expect(removed.view()).toEqual([]);
  const expired = await env.ingest("即将到期", "fact");
  env.clock.now = env.grant.until;
  expect(expired.view()).toEqual([]);
});

it("requires two independent events and skips unchanged batches", async () => {
  const env = setup();
  const first = await env.ingest("任务甲核对版本", "decision", { event: "任务甲" });
  const copy = await env.ingest("任务甲核对版本通过", "result", { event: "任务甲" });
  expect(episode(env.registry, copy.evidence, copy.text)?.sections.results).toEqual([copy.text]);
  expect(await env.journal.combine([first, copy])).toBeUndefined();
  const duplicate = env.seed("duplicate", first.text);
  expect(
    await env.journal.combine([first, { text: first.text, evidence: duplicate.evidence }]),
  ).toBeUndefined();
  const trace = JSON.stringify(env.store.all("synthesis"));
  expect(trace).toContain("selected");
  expect(trace).not.toContain(first.text);
  expect(env.calls).not.toContain("synthesis");
  const next = await env.ingest("任务乙核对版本", "decision", { event: "任务乙" });
  expect(await env.journal.combine([first, next])).toBeDefined();
  await env.journal.combine([next, first]);
  expect(env.calls.filter((purpose) => purpose === "synthesis")).toHaveLength(1);
});

it("classifies transient startup, progress and routine test-pass notices as history without suppressing durable norms", async () => {
  expect(isTransientProcessStatement("开始核查配置文件并准备排查")).toBe(true);
  expect(isTransientProcessStatement("单元测试全部通过，构建正常")).toBe(true);
  expect(isTransientProcessStatement("已完成第2步，正在等待下一阶段")).toBe(true);
  expect(isTransientProcessStatement("单元测试通过后必须锁定发布版本，不得跳过校验")).toBe(false);
  expect(isTransientProcessStatement("默认改为只读模式，不再自动写入")).toBe(false);

  const env = setup();
  const progress = await env.ingest("开始核查模块并运行测试", "result");
  expect(progress.decisions[0]).toMatchObject({ gate: "skip", reason: "history", choice: "D" });
  expect(progress.view()?.[0].state).toBe("history");
  expect(env.calls).toEqual(["split"]);

  const assistantProgress = await env.ingest("单元测试全部通过", "history", {}, true);
  expect(assistantProgress.decisions[0]).toMatchObject({ gate: "skip", reason: "history" });
  expect(assistantProgress.view()?.[0].state).toBe("history");

  // Legacy plain-string split fallback still prevents assistant text from reaching route.
  const legacyEnv = fixture();
  const legacyCalls: Purpose[] = [];
  const legacyRouter = new Router(legacyEnv.jobs, {
    async invoke(purpose) {
      legacyCalls.push(purpose);
      return purpose === "split" ? JSON.stringify(["模块统一采用只读回放"]) : { choice: "A" };
    },
  });
  const seeded = legacyEnv.seed("模块统一采用只读回放");
  legacyEnv.store.put("hostOrigin", seeded.source, { role: "assistant" });
  const legacyDecisions = await legacyRouter.evaluate(seeded.evidence, "模块统一采用只读回放");
  expect(legacyDecisions[0]).toMatchObject({ gate: "skip", reason: "proposal", choice: "D" });
  expect(legacyCalls).toEqual(["split"]);
});

it("preserves self-contained multi-sentence negations while rejecting severed conditions and unbalanced quotes", () => {
  const selfContained = "服务端口不得暴露公网。日志默认保留七天。";
  const parts = validateSplit(
    selfContained,
    JSON.stringify([
      { quote: "服务端口不得暴露公网。", kind: "constraint" },
      { quote: "日志默认保留七天。", kind: "decision" },
    ]),
  );
  expect(parts).toHaveLength(2);

  // Balanced quotes inside a single sentence split cleanly across sentence boundaries.
  const quoted = "“核心模块”禁止跳过校验。审计配置保持默认。";
  expect(
    validateSplit(
      quoted,
      JSON.stringify([
        { quote: "“核心模块”禁止跳过校验。", kind: "constraint" },
        { quote: "审计配置保持默认。", kind: "decision" },
      ]),
    ),
  ).toHaveLength(2);

  // Unbalanced quotes across a split still throw lost_context.
  expect(() =>
    validateSplit(
      "说明：“模块不得直连。继续保持隔离”。",
      JSON.stringify(["说明：“模块不得直连。", "继续保持隔离”。"]),
    ),
  ).toThrow("lost_context");

  // Dangling dependent clause at the start of a subsequent part still throws lost_context.
  expect(() =>
    validateSplit(
      "允许自动发布。除非灰度校验失败。",
      JSON.stringify(["允许自动发布。", "除非灰度校验失败。"]),
    ),
  ).toThrow("lost_context");

  // Single-speaker conditional preference is accepted; mixed-subject is rejected.
  expect(
    validateSplit(
      "对于导出配置，我习惯保留版本号。",
      JSON.stringify([{ quote: "对于导出配置，我习惯保留版本号。", kind: "preference" }]),
    ),
  ).toHaveLength(1);
  expect(() =>
    validateSplit(
      "团队采用红纸，我偏好蓝纸。",
      JSON.stringify([{ quote: "团队采用红纸，我偏好蓝纸。", kind: "preference" }]),
    ),
  ).toThrow("mixed_subject");
});

it("passes within-message context and safe same-session priorTurn to route even without self verification", async () => {
  const env = fixture();
  const seenStates: string[] = [];
  const router = new Router(env.jobs, {
    async invoke(purpose, body) {
      if (purpose === "split")
        return JSON.stringify([
          { quote: "确认去除多余字段。", kind: "decision" },
          { quote: "保留原索引结构。", kind: "decision" },
        ]);
      seenStates.push(String(body.state));
      return { choice: "A" };
    },
  });
  const now = env.clock.now;
  env.store.put("hostMessage", "prev-msg", {
    host: "codex",
    id: "sess-1",
    project: "proj-1",
    at: now - 30_000,
    role: "user",
    text: "关于指标表的字段设计，是否去除多余字段？",
    evidence: "ev-prev",
  });
  env.store.put("hostMessage", "prev-private", {
    host: "codex",
    id: "sess-1",
    project: "proj-1",
    at: now - 10_000,
    role: "user",
    text: "机密：密码是 secret1234567890",
    evidence: "ev-priv",
  });
  const currentText = "确认去除多余字段。保留原索引结构。";
  const { source, revision } = env.seed(currentText);
  const proof = env.registry.evidence(revision, currentText, "turn-2", undefined, {
    speaker: "user",
    self: "unknown",
  });
  env.store.put("hostMessage", "cur-msg", {
    host: "codex",
    id: "sess-1",
    project: "proj-1",
    at: now,
    role: "user",
    text: currentText,
    evidence: proof.key,
  });
  env.store.put("hostOrigin", source, {
    role: "user",
    object: "cur-msg",
    evidence: proof.key,
  });

  await router.evaluate(proof, currentText);
  expect(seenStates).toHaveLength(2);
  const parsed = JSON.parse(seenStates[0]) as {
    context: string;
    target: string;
    priorTurn?: string;
  };
  expect(parsed.context).toBe(currentText);
  expect(parsed.target).toBe("确认去除多余字段。");
  // Skips the restricted message and picks the safe same-session prior turn.
  expect(parsed.priorTurn).toBe("关于指标表的字段设计，是否去除多余字段？");
});
