import { expect, it } from "vitest";
import { UsageFrames, UsageLedger, pctxWriter, type UsageEvent } from "../src/v3/usage.ts";
import { fixture } from "./v3-fixture.ts";
const day = Date.parse("2026-12-20T00:00:00+08:00");
const params = "from=2026-12-20&to=2026-12-21&tz=Asia/Shanghai";
function sample() {
  const { store, clock } = fixture();
  clock.now = day + 86700000;
  const rights = { epoch: 1, detail: true, aggregate: true };
  const ledger = new UsageLedger(store, () => rights);
  const events: UsageEvent[] = [];
  function add(
    name: string,
    traceId: string,
    seconds: number,
    operation: string,
    outcomes: string,
    usage?: number[],
    invocation?: string,
    command?: string,
  ) {
    const startedAt = day + seconds * 1000;
    const kind = name[0] === "M" ? "memory" : name[0] === "K" ? "knowledge" : "model";
    const model =
      kind === "model"
        ? operation === "route"
          ? "decision-model"
          : operation === "other"
            ? undefined
            : "qwen-plus"
        : undefined;
    const event: UsageEvent = {
      id: name,
      producer: "fixture",
      event: name,
      revision: 1,
      traceId,
      startedAt,
      kind,
      operation,
      source: "fixture",
      model,
      purpose: kind === "model" ? operation : undefined,
      status: outcomes.endsWith("x") ? "failed" : outcomes === "!" ? "interrupted" : "success",
      cache: !outcomes,
      invocation,
      command,
      attempts: Array.from(outcomes).map((value, index) => {
        const [input, output, total] = index === 0 && name === "R1" ? [0, 0, 0] : (usage ?? []);
        return {
          id: name + "-" + index,
          sentAt: startedAt + index,
          status: value === "x" ? "failed" : value === "!" ? "interrupted" : "success",
          retryOf: index > 0 && outcomes[index - 1] === "x" ? name + "-0" : undefined,
          pollFor: value === "p" ? traceId : undefined,
          tokens: kind === "model" ? { input, output, total } : undefined,
        };
      }),
    };
    events.push(event);
  }
  add("R0", "T0", -1, "split", "+", [9, 1, 10]);
  add("R1", "T1", 0, "split", "x+", [100, 20, 120]);
  add("M1", "T2", 1, "add", "+");
  add("M2", "T2", 2, "event.get", "p");
  add("M3", "T2", 3, "event.get", "p");
  add("R6", "T1", 4, "route", "+", [150]);
  add("R7", "T1", 5, "route", "+", [160]);
  add("K1", "T3", 60, "syncFile", "++++", undefined, "I3", "pctx.kb.sync");
  add("K2", "T3", 61, "job.status", "p", undefined, "I3", "pctx.kb.sync");
  add("K3", "T3", 62, "search", "+", undefined, "I3", "pctx.kb.sync");
  add("M4", "T4", 120, "search", "");
  add("M5", "T5", 180, "search", "x+");
  add("K4", "T6", 240, "search", "x+", undefined, "I6", "knowledge.search");
  add("K5", "T7", 300, "doc.list", "x", undefined, "I7", "knowledge.doc.list");
  add("K6", "T8", 360, "search", "+");
  add("R2", "T9", 420, "synthesis", "+", [200, 40, 240]);
  add("R3", "T10", 420, "split", "!");
  add("R4", "T11", 480, "other", "+", [5, 0, 5]);
  add("R5", "T12", 86399, "split", "+", [30, 5, 35]);
  add("K7", "T13", 86400, "search", "+");
  for (let index = 1; index <= 6; index++) {
    const name = "D" + index;
    events.push({
      producer: "fixture",
      event: name,
      revision: 1,
      id: name,
      traceId: "T" + [1, 2, 3, 10, 12, 14][index - 1],
      startedAt: day,
      kind: "decision",
      status: "success",
      operation: [1, 4, 5].includes(index) ? "split" : "rule",
      source: "fixture",
      attempts: [],
    });
  }
  // Original V3 fixture: M5 and K6 are independent SDK callers. R4 is external.
  // K4 and K5 are standalone bl and kscli commands. No pctx capability is present.
  const external = new Set(["M5", "K4", "K5", "K6", "R4"]);
  for (const row of [...events].reverse()) {
    if (external.has(row.id)) expect(ledger.record(row)).toBe(false);
    else expect(ledger.record(row, pctxWriter)).toBe(true);
  }
  const list = (filter = "") =>
    ledger.query(
      "list",
      new URLSearchParams(
        filter.includes("snapshot") || filter.includes("cursor") ? filter : params + "&" + filter,
      ),
    );
  return { events, ledger, list, clock, rights, store };
}
it("16 only the pctx executor records its own command", () => {
  const { list, ledger, store } = sample();
  expect(list("kind=knowledge&view=command").summary).toMatchObject({ calls: 1, attempts: 6 });
  expect(list("kind=knowledge&view=command&command=pctx.kb.sync").summary.attempts).toBe(6);
  expect(list("trace=T1").matched).toBe(3);
  expect(list("view=attempt").matched).toBe(16);
  expect(list("view=attempt&activity=retry").matched).toBe(1);
  expect(list("view=attempt&activity=poll").matched).toBe(3);
  expect(list("activity=cache").matched).toBe(1);
  expect(list("view=attempt&activity=failed").matched).toBe(2);
  expect(list().gaps).toBe(0);
  expect(
    store.db
      .prepare("SELECT count(*) AS count FROM pctx_usage WHERE span IN ('K4','K5','K6','M5','R4')")
      .get()?.count,
  ).toBe(0);
  expect(ledger.query("summary", new URLSearchParams(params)).matched).toBe(13);
});
it("17 section 13.6 full reconciliation, out of order, pagination and late correction", () => {
  const { events, list, ledger } = sample();
  const full = list();
  expect(full.summary).toMatchObject({
    calls: 13,
    attempts: 16,
    failed: 1,
    sendFailed: 2,
    retries: 1,
    polls: 3,
  });
  expect(list("kind=decision").matched).toBe(6);
  expect(list("kind=decision&operation=split").matched).toBe(3);
  expect(list("kind=memory").summary).toMatchObject({
    calls: 4,
    attempts: 3,
    polls: 2,
    cache: 1,
    sendFailed: 0,
  });
  expect(list("kind=knowledge").summary).toMatchObject({
    calls: 3,
    attempts: 6,
    polls: 1,
    failed: 0,
    sendFailed: 0,
  });
  const models = list("kind=model");
  expect(models.items.map((item) => item.id)).toEqual(["R5", "R3", "R2", "R7", "R6", "R1"]);
  expect(models.summary).toMatchObject({
    calls: 6,
    attempts: 7,
    retries: 1,
    failed: 1,
    sendFailed: 2,
    full: 3,
    partial: 2,
    unknown: 1,
    known: { input: { sum: 640 }, output: { sum: 65 }, total: { sum: 395, missing: 3 } },
  });
  const filter = "kind=model&model=qwen-plus&purpose=split&limit=2";
  const first = list(filter);
  expect(first.items.map((item) => item.id)).toEqual(["R5", "R3"]);
  expect(first.summary).toMatchObject({
    attempts: 4,
    known: { input: { sum: 130 }, output: { sum: 25 }, total: { sum: 155 } },
  });
  expect(list("kind=model&model=decision-model").summary.known.output.sum).toBeNull();
  const change = structuredClone(events.find((row) => row.id === "R3")!);
  change.revision = 2;
  change.event = "R3-correction";
  change.attempts[0].tokens = { input: 12, output: 3, total: 15 };
  expect(ledger.record(change, pctxWriter)).toBe(true);
  expect(ledger.record(change, pctxWriter)).toBe(false);
  const second = list("cursor=" + first.nextCursor);
  expect(second.items.map((item) => item.id)).toEqual(["R1"]);
  expect(second.summary.known.total.sum).toBe(155);
  expect(list(filter).summary.known).toMatchObject({
    input: { sum: 142 },
    output: { sum: 28 },
    total: { sum: 170 },
  });
  expect(list("kind=model").summary.known).toMatchObject({
    input: { sum: 652 },
    output: { sum: 68 },
    total: { sum: 410 },
  });
  for (const mode of ["delta", "cumulative"] as const) {
    const frames = new UsageFrames(mode);
    frames.push(1, { input: 2 });
    frames.push(2, { input: mode === "delta" ? 3 : 5 });
    frames.push(2, { input: mode === "delta" ? 3 : 5 });
    expect(frames.result(false)).toEqual({});
    expect(frames.result(true).input).toBe(5);
  }
});
it("18 rejects invalid filters, stale grants and cursor mutation, observes telemetry failure", () => {
  const { list, rights, clock, store, events, ledger } = sample();
  for (const filter of [
    "model=bad",
    "kind=memory&purpose=route",
    "limit=101",
    "kind=model&kind=memory",
    "tz=bad",
    "kind=memory&operation=syncFile",
  ])
    expect(() => list(filter)).toThrow();
  const page = list("kind=model&limit=2");
  expect(() => list("cursor=" + page.nextCursor + "&model=other")).toThrow();
  expect(list("kind=model&model=unknown").matched).toBe(0);
  rights.epoch++;
  expect(() => list("cursor=" + page.nextCursor)).toThrow();
  clock.now += 900001;
  expect(() => list("snapshot=" + page.snapshot)).toThrow();
  const dst = ledger.query(
    "summary",
    new URLSearchParams("tz=America/New_York&from=2026-03-08&to=2026-03-09"),
  );
  expect(dst.window.end - dst.window.start).toBe(23 * 3600000);
  store.db.exec("PRAGMA query_only=ON");
  expect(ledger.record(events[0], pctxWriter)).toBe(false);
  store.db.exec("PRAGMA query_only=OFF");
  expect(list().gaps).toBe(1);
});
