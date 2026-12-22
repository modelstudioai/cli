import { expect, it } from "vitest";
import { fixture } from "./v3-fixture.ts";
import { DwsIngress, type DwsMessage } from "../src/v3/dws.ts";
import { Journal, journalParts } from "../src/v3/governance.ts";
import { Router, type Purpose, type Models } from "../src/v3/routing.ts";
import { hostEvent } from "../src/v3/delivery.ts";
import type { Evidence } from "../src/v3/registry.ts";
import { digest } from "../src/v3/store.ts";
function setup() {
  const env = fixture();
  const dws = new DwsIngress(env.registry, {
    tenant: "team",
    account: "owner",
    allowed: ["group", "ignore"],
    ignored: ["ignore"],
    grant: env.grant,
    autoMinutes: [],
  });
  function msg(message: string, attrs: Partial<DwsMessage> = {}): DwsMessage {
    return {
      message,
      text: "sample",
      chat: "group",
      kind: "group",
      sent: 5,
      version: 1,
      senderId: "owner",
      subjectId: "owner",
      ...attrs,
    };
  }
  const calls: Purpose[] = [];
  const answer: { split?: string; route?: unknown; failed?: Purpose } = {};
  const models: Models = {
    async invoke(purpose, body) {
      calls.push(purpose);
      if (answer.failed === purpose) throw Error("unavailable");
      expect(body.model).toBe(purpose === "route" ? "decision-model" : "qwen-plus");
      if (purpose === "synthesis")
        return {
          scope: "default",
          until: env.grant.until,
          conclusions: [{ claim: "合并", evidence: [0, 1] }],
          conflicts: [],
        };
      if (purpose === "route")
        return answer.route ?? { choice: String(body.state).startsWith("我") ? "B" : "A" };
      const text = (body.messages as { content: string }[])[1].content;
      return answer.split ?? JSON.stringify(text.split("，").map((part) => [part, part]));
    },
  };
  const router = new Router(env.jobs, models);
  const journal = new Journal(env.jobs, env.grant, models);
  const route = (text: string) => router.evaluate(env.seed(text).evidence, text);
  return { ...env, dws, msg, answer, router, calls, journal, models, route };
}
it("05 poll and stream share identity, denied pages are discarded, cursor cannot cross failure", async () => {
  const { dws, msg, store } = setup();
  let requests = 0;
  const read = async (cursor: string) => {
    requests++;
    if (cursor) throw Error("gap");
    return {
      items: [
        msg("one"),
        msg("bad", { kind: "private" }),
        msg("bad2", { chat: "ignore" }),
        msg("bad3", { kind: "unknown" }),
      ],
      next: "page2",
    };
  };
  await dws.backfill("ignore", "group", 0, 10, read);
  expect(requests).toBe(0);
  await expect(dws.backfill("group", "group", 0, 10, read)).rejects.toThrow("gap");
  expect(dws.ingest(msg("one"))).toBeUndefined();
  await dws.backfill("group", "group", 0, 10, async (cursor) => {
    expect(cursor).toBe("page2");
    return { items: [msg("one"), msg("two")] };
  });
  expect(store.all("message")).toHaveLength(2);
  expect(store.all("evidence")).toHaveLength(2);
});
it("06 twelve per cycle, loop bounded, attachment denied, minutes held", async () => {
  const { dws, store } = setup();
  for (let index = 0; index < 13; index++)
    dws.enqueue({ id: String(index), kind: "document", chat: "group" });
  const resolve = async (item: { id: string }) => ({
    allowed: item.id !== "att",
    safe: true,
    shortcut: item.id === "0" ? "0" : undefined,
  });
  expect(await dws.documents(resolve)).toBe(12);
  dws.enqueue({ id: "att", kind: "attachment", chat: "group" });
  dws.enqueue({ id: "min", kind: "minutes", chat: "group" });
  expect(await dws.documents(resolve)).toBe(3);
  expect(
    store.all<{ state: string }>("artifact").filter((row) => row.state === "denied"),
  ).toHaveLength(2);
  expect(store.all("job")).toHaveLength(0);
});
it("07 proposal and opposition never become a resolution, withdrawal invalidates confirmed evidence", () => {
  const { dws, msg, store, registry } = setup();
  for (const status of ["proposal", "opposition"] as const)
    dws.decision(dws.ingest(msg(status))!, "rule", status, true);
  expect(store.all("resolution")).toHaveLength(0);
  const decision = dws.ingest(msg("confirm", { senderId: "other" }))!;
  dws.decision(decision, "rule", "confirmed", true);
  expect(store.all("resolution")).toEqual([decision.key]);
  dws.decision(dws.ingest(msg("withdraw"))!, "rule", "revoked", true);
  expect(() => registry.verify(decision)).toThrow();
  expect(store.all("resolution")).toHaveLength(0);
});
it("08 664 exclusions, interruption, read-only due preview, gap survives three days", async () => {
  const { journal, store, clock, open, models, grant } = setup();
  const parts = journalParts(
    "daily",
    Array.from(
      { length: 676 },
      (_, index) =>
        "### " +
        index +
        "\n> source: " +
        (index < 664 ? "dingtalk://chat/a" : "manual") +
        "\ntext\n",
    ).join(""),
  );
  const seen = new Set<string>();
  const process = async (item: Evidence) => {
    if (seen.has(item.key)) throw Error("duplicate");
    seen.add(item.key);
  };
  await journal.run(parts, process, { preview: true, due: true });
  expect(store.all("segment")).toHaveLength(0);
  await journal.run(parts, process);
  expect(store.get("cursor", "completed")).toBe(669);
  let failed = false;
  await journal.run(parts, async (item) => {
    if (!failed) {
      failed = true;
      throw Error("interrupted");
    }
    await process(item);
  });
  expect(store.get("cursor", "completed")).toBe(669);
  expect(seen.size).toBe(9);
  clock.now += 3 * 86400000;
  const recovered = new Journal(open().jobs, grant, models);
  await recovered.run([], process);
  expect(seen.size).toBe(12);
  expect(store.all("job")).toHaveLength(12);
  expect(store.get("cursor", "completed")).toBe(676);
});
it("10 whitelist route output, prevent escalation and hold low confidence", async () => {
  const { answer, route, grant, calls } = setup();
  for (const choice of ["A", "B", "C", "D"]) {
    answer.route = { choice };
    expect((await route(choice))[0].choice).toBe(choice);
  }
  answer.route = { choice: "A", url: "unsafe" };
  expect((await route("unknown"))[0].gate).toBe("review");
  answer.route = { choice: "B", confidence: 0.42 };
  expect((await route("low"))[0].gate).toBe("review");
  grant.rights = ["read", "retain"];
  const before = calls.length;
  expect((await route("blocked"))[0].gate).toBe("review");
  expect(calls).toHaveLength(before);
});
it("15 explicit rules bypass both models and unknown authors cannot create memory", async () => {
  const { seed, router, calls, dws, msg } = setup();
  for (const rule of [
    "formal",
    "remember",
    "derived",
    "temporary",
    "format",
    "duplicate",
    "forbidden",
  ] as const) {
    const decision = await router.evaluate(seed(rule).evidence, rule, rule);
    expect(decision[0].gate).toBe(["formal", "remember"].includes(rule) ? "candidate" : "skip");
  }
  const other = dws.ingest(msg("1", { senderId: "other" }))!;
  expect((await router.evaluate(other, "sample", "remember"))[0].gate).toBe("review");
  expect(calls).toHaveLength(0);
});
it("19 dream off stops manual, due and stop while ingestion and independent work stay live", async () => {
  const { journal, store, route, dws, msg, registry } = setup();
  journal.enabled = false;
  const parts = journalParts("daily", "### item\nhello");
  for (const due of [true, false])
    expect((await journal.run(parts, async () => {}, { due })).state).toBe("disabled");
  expect(hostEvent("claude", "stop", true, journal.enabled).wakeDream).toBe(false);
  expect(store.all("segment")).toHaveLength(0);
  const item = dws.ingest(msg("msg"))!;
  expect((await route("test"))[0].choice).toBe("A");
  registry.revoke(item.source);
  expect(() => registry.verify(item)).toThrow();
  journal.enabled = true;
  await journal.run(parts, async () => {});
  expect(store.get("cursor", "completed")).toBe(1);
});
it("21 two bindings, three purposes and no synthesis revival", async () => {
  const { seed, journal, calls, route, registry } = setup();
  await route("team");
  const inputs = ["one", "two"].map((text) => ({ text, evidence: seed(text).evidence }));
  const result = await journal.combine(inputs);
  expect(calls).toEqual(["split", "route", "synthesis"]);
  expect(journal.review(result!.key).state).toBe("review");
  expect(await journal.combine(inputs.reverse())).toBeUndefined();
  registry.revoke(inputs[0].evidence.source, true);
  expect(() => journal.review(result!.key)).toThrow();
});
it("22 and 25 bind Unicode spans separately, allow one withdrawal with Dream off", async () => {
  const { journal, answer, route, calls, registry, store } = setup();
  journal.enabled = false;
  const rows = await route("手册正式取消截图要求，我希望今后一直附图");
  expect(rows.map((item) => item.choice)).toEqual(["A", "B"]);
  expect(calls).toEqual(["split", "route", "route"]);
  const [rule, preference] = rows.map((item) => store.require<Evidence>("evidence", item.evidence));
  expect([rule.span, preference.span]).toEqual([
    [0, 10],
    [11, 20],
  ]);
  registry.withdraw(preference.key);
  expect(() => registry.verify(preference)).toThrow();
  expect(registry.verify(rule)).toBeTruthy();
  for (const text of [
    "发布规范定稿采用双审，我今后都要先看风险",
    "确认旧站关闭，我以后只看离线报告",
  ]) {
    answer.split = JSON.stringify([[text, text]]);
    expect((await route(text))[0].gate).toBe("review");
  }
});
it("23 preserves governing clauses, authors and retractions", async () => {
  const { answer, route } = setup();
  for (const text of [
    "上线手册重写并生效，新增三步自检",
    "我不再喜欢长邮件，今后发短讯",
    "我刚才说想用短句，撤回这句话",
  ])
    expect((await route(text))[0].gate).toBe("review");
  expect((await route("同事要英文，我还是一贯用中文")).map((item) => item.choice)).toEqual([
    "D",
    "B",
  ]);
  answer.split = JSON.stringify([["旧手册原样转发", "我旧手册原样转发"]]);
  expect((await route("旧手册原样转发"))[0].gate).toBe("review");
});
it("24 no implicit skip or full send on truncated, ambiguous, oversized or mixed outputs", async () => {
  const { route, answer } = setup();
  for (const text of ["1", "22", "3", "4"]) {
    answer.split = (
      {
        "1": "[",
        "22": '[["2","2"]]',
        "3": JSON.stringify(Array(9).fill(["3", "3"])),
        "4": '[["4","4"]]',
      } as Record<string, string>
    )[text];
    answer.route = { choice: "C" };
    expect((await route(text))[0].gate).toBe("review");
  }
});
it("26 no fallback across generation and classification", async () => {
  const { route, answer, calls } = setup();
  answer.failed = "split";
  await route("one");
  answer.failed = "route";
  await route("two");
  expect(calls).toEqual(["split", "split", "route"]);
});
it("27 live evidence linked in journal is not resubmitted", async () => {
  const { seed, router, journal, store, calls } = setup();
  const { evidence } = seed("live");
  await router.evaluate(evidence, "live");
  await router.evaluate(evidence, "live");
  await journal.run(
    [{ journal: "daily", anchor: "1", existing: evidence.key, text: "live", revision: "1" }],
    async () => {
      throw Error();
    },
  );
  expect(calls).toEqual(["split", "route"]);
  expect(store.all("job")).toHaveLength(0);
});
it("28 stable identities, quoted and missing authors, tombstone before replay", () => {
  const { dws, msg, registry, jobs, grant } = setup();
  for (const [index, attrs] of [
    { senderId: "sameName1" },
    { senderId: "sameName2" },
    { senderId: undefined },
    { quoted: true },
    { subjectId: "other" },
  ].entries()) {
    const evidence = dws.ingest(msg(String(index), attrs))!;
    expect(() =>
      jobs.approve("messages", [evidence], digest("sample"), "owner", grant.until),
    ).toThrow("unverified_subject");
    dws.ingest(msg(String(index), { withdrawn: true, version: 2 }));
    expect(() => registry.verify(evidence)).toThrow();
    expect(dws.ingest(msg(String(index)))).toBeUndefined();
  }
});
it("06 group membership never overrides file ACL and approval rechecks versions", async () => {
  const { dws, grant, registry, jobs, store } = setup();
  const key = dws.enqueue({ id: "synthetic", chat: "group", kind: "document" })!;
  await dws.documents(async () => ({ allowed: true, safe: true }));
  let reads = 0;
  const content = "synthetic manual";
  let version = 1;
  const resolve = async () => ({
    grant,
    version: String(version),
    safe: true,
    hash: digest(content),
  });
  const read = async () => {
    reads++;
    return content;
  };
  await expect(
    dws.prepare(
      key,
      async () => ({ ...(await resolve()), grant: { ...grant, readers: [] } }),
      read,
    ),
  ).rejects.toThrow("forbidden");
  expect(reads).toBe(0);
  await expect(
    dws.prepare(key, resolve, async () => {
      version++;
      return content;
    }),
  ).rejects.toThrow("stale_artifact");
  expect(store.all("job")).toHaveLength(0);
  const entry = await dws.prepare(key, resolve, read);
  expect(entry.approval).toBe("review");
  const job = jobs.approve(
    "knowledge",
    [entry.evidence],
    digest(entry.payload),
    "reviewer",
    grant.until,
  );
  registry.revoke(entry.evidence.source);
  expect(jobs.claim(job.key)).toBeUndefined();
});
