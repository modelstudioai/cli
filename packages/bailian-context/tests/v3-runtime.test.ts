import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { fixture } from "./v3-fixture.ts";
import {
  Archive,
  createModelSender,
  Migration,
  Facts,
  digest,
  observeSend,
  usageForHome,
} from "../src/v3/index.ts";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";
import { startDaemonServer } from "../src/daemon/server.ts";
import { renderLocalWebUi } from "../src/web-ui/index.ts";
import { runCli } from "../src/cli/main.ts";
import type { BailianHttpRequest } from "../src/adapters/bailian/client.ts";

it("clears only resolved reconciliation reviews after polling or reopening, without resending", async () => {
  const { home, grant, clock, seed, jobs, store } = fixture();
  const { source, evidence } = seed("paper");
  const job = jobs.approve("knowledge", [evidence], evidence.hash, "owner", grant.until);
  const submit = vi.fn(async () => observeSend(async () => ["file"]));
  let polls = 0;
  const open = () =>
    new Archive({
      home,
      tenant: "local",
      principal: "owner",
      grant,
      now: () => clock.now,
      manualTarget: grant.target,
      remote: {
        submit,
        event: async () => {
          throw Error("unexpected event");
        },
        remove: async () => true,
        file: async () =>
          observeSend(async () => {
            if (++polls === 1) throw Error("temporary");
            return {
              file: "file",
              probe: "file",
              parse: "PARSE_SUCCESS",
              job: "COMPLETED",
              document: "FINISH",
            };
          }),
      },
    });
  const review = { source, reason: "reconcile" };
  const archive = open();
  try {
    await archive.gateway!.send(job.key, () => Buffer.from("paper"));
    await archive.maintain();
    expect(store.get("review", job.key)).toEqual(review);
    clock.now += 59999;
    await archive.maintain();
    expect(polls).toBe(1);
    clock.now++;
    await archive.maintain();
    expect(store.get("job", job.key)).toMatchObject({ state: "done" });
    expect(store.get("review", job.key)).toBeUndefined();
    expect(store.get("nextPoll", job.key)).toBeUndefined();
  } finally {
    archive.close();
  }
  const unresolved = ["unknown", "failed", "done"].map((state) => {
    const key = "unresolved-" + state;
    store.put("job", key, { ...job, key, state, receipt: { state: "pending", ids: ["ticket"] } });
    store.put("review", key, review);
    return key;
  });
  store.put("cleanup", job.key, { source, state: "pending", due: grant.until });
  for (const state of ["empty", "done"]) {
    const key = "memory-" + state;
    store.put("job", key, {
      ...job,
      key,
      action: "messages",
      state,
      receipt: { state, ids: ["event"], nodes: state === "done" ? ["node"] : [] },
    });
    store.put("review", key, review);
  }
  for (const reason of ["reconcile", "budget_exceeded"]) {
    store.put("review", job.key, { source, reason });
    store.put("review", "unrelated", review);
    const reopened = open();
    try {
      await reopened.maintain();
      expect(store.get("review", job.key)).toEqual(
        reason === "reconcile" ? undefined : { source, reason },
      );
      expect(store.get("review", "unrelated")).toEqual(review);
      for (const key of unresolved) expect(store.get("review", key)).toEqual(review);
      expect(store.get("review", "memory-empty")).toBeUndefined();
      expect(store.get("review", "memory-done")).toBeUndefined();
      expect(store.get("cleanup", job.key)).toMatchObject({ state: "pending" });
    } finally {
      reopened.close();
    }
  }
  expect(submit).toHaveBeenCalledTimes(1);
  expect(polls).toBe(2);
});

it("source to approval to event and usage via fake ports, no material in ledger", async () => {
  const { grant, home, clock } = fixture();
  const sent: BailianHttpRequest[] = [];
  const text = "手册正式取消截图要求，我希望今后一直附图";
  const sender = createModelSender(
    {
      async requestJson<Result>(request: BailianHttpRequest): Promise<Result> {
        sent.push(request);
        const choice = sent.length === 2 ? "A" : "B";
        return observeSend(
          async () =>
            (request.url.endsWith("systemone")
              ? { answers: { route: { choice } }, usage: { input_tokens: 25 } }
              : {
                  choices: [
                    {
                      message: {
                        content: JSON.stringify(text.split("，").map((part) => [part, part])),
                      },
                    },
                  ],
                  usage: { prompt_tokens: 12, completion_tokens: 32, total_tokens: 44 },
                }) as Result,
        );
      },
      async putRaw() {
        throw Error();
      },
    },
    "synthetic",
  );
  const archive = new Archive({
    tenant: "team",
    principal: "owner",
    grant,
    home,
    now: () => clock.now,
    enabled: { split: true, route: true, synthesis: false },
    modelSender: sender,
    remote: {
      submit: async (action, bytes) =>
        observeSend(async () => {
          expect(action).toBe("messages");
          expect(JSON.parse(Buffer.from(bytes).toString())).toEqual(["我希望今后一直附图"]);
          return ["event"];
        }),
      event: async () =>
        observeSend(async () => ({ state: "SUCCEEDED" as const, nodes: ["verified"] })),
      file: async () => {
        throw Error();
      },
      remove: async () => true,
    },
  });
  try {
    const { source } = archive.registry.register("manual", "s1", grant);
    const rev = archive.registry.revise(source, digest(text));
    const input = archive.registry.evidence(rev, text, "note", undefined, {
      self: "self",
      speaker: "owner",
      subject: "owner",
    });
    const result = await archive.evaluate(input, text);
    expect(result.map((row) => row.choice)).toEqual(["A", "B"]);
    expect(() => archive.approveMessages([input], text, "owner", grant.until)).toThrow(
      "select_individual_spans",
    );
    expect(() =>
      archive.approveMessages(
        [archive.store.require("evidence", result[0].evidence)],
        text,
        "owner",
        grant.until,
      ),
    ).toThrow("review_required");
    expect(sent.map((row) => new URL(row.url).pathname)).toEqual([
      "/compatible-mode/v1/chat/completions",
      "/compatible-mode/v1/systemone",
      "/compatible-mode/v1/systemone",
    ]);
    expect(sent[0].body).toMatchObject({
      model: "qwen-plus",
      enable_thinking: false,
      temperature: 0,
      max_tokens: expect.any(Number),
    });
    expect(sent[2].body).toMatchObject({ model: "decision-model", state: "我希望今后一直附图" });
    const { job, payload } = archive.approveMessages(
      [archive.store.require("evidence", result[1].evidence)],
      text,
      "reviewer",
      grant.until,
    );
    await archive.gateway!.send(job.key, () => payload);
    expect(await archive.gateway!.poll(job.key)).toBe("done");
    const usage = archive.usage.query("list", new URLSearchParams());
    expect(usage.summary).toMatchObject({
      calls: 5,
      attempts: 5,
      polls: 1,
      known: { input: { sum: 62 }, total: { sum: 44 } },
    });
    expect(new Set(usage.items.map((item) => item.traceId)).size).toBe(1);
    expect(JSON.stringify(usage)).not.toContain("附图");
    archive.registry.withdraw(result[1].evidence);
    expect(() => archive.gateway!.expand(job.key, "verified")).toThrow();
  } finally {
    archive.close();
  }
});
it("shadow runtime blocks legacy transport, protects web usage and makes preview dominant", async () => {
  const { home } = fixture();
  const initial = createRuntimeBundle({ home });
  const cfg = initial.engine.getConfig();
  cfg.v3 = { tenant: "fixture", principal: "local", epoch: 1, detail: true, mode: "shadow" };
  initial.engine.stateStore.saveConfig(cfg);
  const legacy = vi.fn(async () => {
    throw Error("network");
  });
  const bundle = createRuntimeBundle({ home, transport: { requestJson: legacy, putRaw: legacy } });
  const archive = bundle.archive!;
  const daemon = await startDaemonServer({
    engine: bundle.engine,
    version: "test",
    port: 0,
    watchFiles: false,
    authToken: "fake",
    extensions: { renderWebUi: () => renderLocalWebUi("test", "fake") },
  });
  try {
    expect(() =>
      bundle.transport.requestJson({ method: "GET", url: "https://invalid.invalid" }),
    ).toThrow("V3");
    expect(legacy).not.toHaveBeenCalled();
    await bundle.engine.curate({ text: "synthetic", title: "sample" });
    await runCli(["dream", "--home", home, "--if-due", "--dry-run", "--local", "--json"], {
      createBundle: () => bundle,
    });
    expect(archive.store.all("segment")).toHaveLength(0);
    expect((await bundle.dream.run()).governance?.count).toBe(1);
    expect((await bundle.dream.run()).governance?.count).toBe(0);
    cfg.dream.enabled = false;
    initial.engine.stateStore.saveConfig(cfg);
    expect((await bundle.dream.run()).reason).toBe("disabled");
    const endpoint = daemon.url + "/v1/usage/events";
    expect((await fetch(endpoint)).status).toBe(401);
    const headers = { "x-pctx-token": "fake" };
    const res = await fetch(endpoint, { headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ matched: 0 });
    const page = await (await fetch(daemon.url + "/")).text();
    expect(page).toContain("用量与调用明细");
    expect((await fetch(endpoint + "?model=invalid", { headers })).status).toBe(400);
    expect(usageForHome(home, cfg, "summary", new URLSearchParams()).matched).toBe(0);
    await runCli(["usage", "list", "--home", home, "--json"], { createBundle: () => bundle });
  } finally {
    await daemon.stop();
    archive.close();
  }
});
it("inventory, verified backup, metadata-only recovery and rollback never replay sends", async () => {
  const { home, seed, grant, jobs, registry, store } = fixture();
  const migration = new Migration(store);
  const { source, evidence } = seed("v1");
  const job = jobs.approve("messages", [evidence], digest("v1"), "owner", grant.until);
  const path = join(home, "backup.sqlite");
  expect(migration.inventory([{ object: "old", hash: "fake" }])[0].state).toBe("unclaimed");
  expect(await migration.backup(path)).toBeGreaterThan(0);
  registry.revoke(source, true);
  migration.reconcile(path);
  expect(() => seed("v1")).toThrow("deleted");
  expect(jobs.claim(job.key)).toBeUndefined();
  expect(store.all("memoryLock")).toHaveLength(1);
});
it("fact provenance merges independent support, applies revisions, blocks unresolved conflict", () => {
  const { registry, seed, clock, grant } = fixture();
  const facts = new Facts(registry);
  const claim = {
    subject: "team",
    predicate: "export",
    scope: "test",
    valueHash: digest("csv"),
    from: clock.now,
    until: grant.until,
  };
  const first = seed("one");
  const row = facts.propose(claim, first.evidence);
  facts.approve(row.key, "reviewer");
  facts.propose(claim, seed("two").evidence);
  expect(facts.active()[0].refs).toHaveLength(2);
  registry.withdraw(first.evidence.key);
  expect(facts.active()[0].refs).toHaveLength(1);
  const updated = facts.propose(
    { ...claim, valueHash: digest("pdf") },
    seed("three").evidence,
    row.key,
  );
  facts.approve(updated.key, "reviewer");
  expect(facts.active().map((item) => item.key)).toEqual([updated.key]);
  facts.propose({ ...claim, valueHash: digest("html") }, seed("four").evidence);
  expect(facts.active()).toHaveLength(0);
});
