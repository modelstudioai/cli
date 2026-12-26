import { it, expect } from "vitest";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  appendFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";
import { startDaemonServer } from "../src/daemon/server.ts";
import { inspectSetupStatus } from "../src/adapters/bailian/cloud-init.ts";
import { pctxWriter } from "../src/v3/usage.ts";
import { formatDateYmd } from "../src/shared/index.ts";

it("keeps diagnostic history behind the host and live detail guards", async () => {
  const home = mkdtempSync(join(tmpdir(), "pctx-history-"));
  const bundle = createRuntimeBundle({ home });
  const archive = bundle.archive!;
  const daemon = await startDaemonServer({
    engine: bundle.engine,
    port: 0,
    watchFiles: false,
    authToken: "fixture",
    version: "test",
    extensions: {
      archive,
      hostPolicy: () => {
        throw Error("unexpected policy operation");
      },
    },
  });
  try {
    const read = (body: object) =>
      fetch(daemon.url + "/v1/hosts", {
        method: "POST",
        headers: { "x-pctx-token": "fixture", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await read({ history: "codex" })).status).toBe(403);
    expect((await read({ history: "general", flags: {} })).status).toBe(403);
    await bundle.engine.query({ query: "SyntheticPrivateTopic", cloud: false });
    const response = await read({ history: "general" });
    expect(response.status).toBe(200);
    const data = await response.text();
    expect(data).toContain("diagnostics");
    expect(data).not.toMatch(/SyntheticPrivateTopic|fixture|traceId/);
    const cfg = bundle.engine.stateStore.loadConfig();
    cfg.v3!.detail = false;
    bundle.engine.stateStore.saveConfig(cfg);
    expect((await read({ history: "general" })).status).toBe(403);
  } finally {
    await daemon.stop();
    archive.close();
    rmSync(home, { recursive: true, force: true });
  }
});

it("pages retained days without losing tied records, rejects stale drafts and preserves newer configuration fields", async () => {
  const home = mkdtempSync(join(tmpdir(), "pctx-workspace-"));
  const seed = createRuntimeBundle({ home });
  const state = seed.engine.stateStore;
  const config = state.loadConfig();
  config.v3 = {
    tenant: "local",
    principal: "local",
    epoch: 3,
    mode: "shadow",
    detail: true,
    cloud: "manual",
    automation: "manual",
  };
  state.saveConfig(config);
  seed.archive?.close();
  const bundle = createRuntimeBundle({ home });
  const archive = bundle.archive!;
  const daemon = await startDaemonServer({
    engine: bundle.engine,
    port: 0,
    watchFiles: false,
    authToken: "fixture",
    version: "test",
    extensions: { archive, permissions: async () => inspectSetupStatus(state).permissions },
  });
  try {
    const headers = { "x-pctx-token": "fixture", "content-type": "application/json" };
    type Page = {
      count: number;
      matched: number;
      cursor: string;
      items: { title: string; trace: string }[];
      revision: string;
    };
    const get = async (path: string) =>
      fetch(daemon.url + "/v1/" + path, { headers }) as Promise<
        Omit<Response, "json"> & { json: () => Promise<Page> }
      >;
    const save = (body: object) =>
      fetch(daemon.url + "/v1/preferences", {
        headers,
        method: "POST",
        body: JSON.stringify(body),
      });
    expect((await fetch(daemon.url + "/v1/history")).status).toBe(401);
    expect((await fetch(daemon.url + "/v1/privacy")).status).toBe(401);
    const changeSources = (preview: boolean) =>
      fetch(daemon.url + "/v1/sources", {
        headers,
        method: "POST",
        body: JSON.stringify({
          version: 0,
          preview,
          patch: { source: "agents.codex", options: { collect: false } },
        }),
      });
    expect((await changeSources(true)).status).toBe(200);
    expect(await (await get("privacy")).json()).toMatchObject({
      version: 0,
      privacy: { enabled: true, logic: true, semantic: false, syncPrivate: false },
    });
    expect((await changeSources(false)).status).toBe(200);
    expect((await changeSources(false)).status).toBe(409);
    await expect(bundle.engine.curate({ host: "codex", text: "synthetic" })).rejects.toThrow(
      /Collection disabled/u,
    );
    const now = Date.now(),
      before = now - 86400000;
    const entries = Array.from({ length: 345 }, (_, index) => ({
      ts: new Date(index < 320 ? before : now).toISOString(),
      event: "fixture-" + index,
      module: "engine",
      message: "Bearer hidden-key-material",
      level: "info",
      pid: 1,
    }));
    const cache = state.paths.cacheDir;
    mkdirSync(cache, { recursive: true });
    const day = (value: number) => formatDateYmd(new Date(value));
    const file = (prefix: string, time: number) => join(cache, prefix + "-" + day(time) + ".jsonl");
    const lines = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
    appendFileSync(file("app", before), lines(entries.slice(0, 320)));
    appendFileSync(file("app", now), lines(entries.slice(320)));
    appendFileSync(
      file("trace", before),
      lines(
        Array.from({ length: 251 }, (_, index) => ({
          timestamp: new Date(before).toISOString(),
          kind: "query",
          traceId: "trace-" + index,
          query: "marker" + index + "!",
        })),
      ),
    );
    for (let index = 0; index < 143; index++) {
      const id = "span-" + index;
      archive.usage.record(
        {
          id,
          event: id,
          producer: "fixture",
          traceId: "link-" + index,
          kind: "memory",
          source: "web",
          operation: "search",
          startedAt: before + index,
          status: "success",
          attempts: [],
          revision: 1,
        },
        pctxWriter,
      );
    }
    const titles = new Set<string>();
    let cursor = "";
    for (let offset = 0; offset < 345; offset += 12) {
      const result = await get(
        "history?keyword=fixture-&offset=" + offset + (cursor ? "&cursor=" + cursor : ""),
      );
      const data = await result.json();
      expect(data.count).toBe(345);
      expect(JSON.stringify(data)).not.toContain("hidden-key-material");
      for (const row of data.items) titles.add(row.title);
      if (!cursor)
        appendFileSync(file("app", now), lines([{ ...entries[0], event: "fixture-insert" }]));
      cursor = data.cursor;
    }
    expect(titles.size).toBe(345);
    expect(titles.has("fixture-insert")).toBe(false);
    expect((await (await get("history?type=7&keyword=marker0!")).json()).count).toBe(1);
    expect(
      (await (await get("history?type=7&from=" + day(before) + "&to=" + day(before))).json()).count,
    ).toBe(251);
    const calls = await (await get("history?type=6")).json();
    expect(calls.count).toBe(143);
    const next = await (await get("history?type=6&offset=132&cursor=" + calls.cursor)).json();
    const trace = next.items.at(-1)!.trace;
    expect(trace).toBe("link-0");
    expect(
      (await (await get("usage/events?trace=" + trace + "&from=" + day(before))).json()).matched,
    ).toBe(1);
    archive.store.put("hiddenTrace", trace, true);
    expect(
      (await (await get("history?type=6&offset=132&cursor=" + calls.cursor)).json()).items,
    ).toHaveLength(10);
    const query = "distinctivebodyword";
    await bundle.engine.curate({
      kind: "wiki",
      title: "无关键词",
      text: "普通正文".repeat(100) + query,
    });
    const results = await fetch(daemon.url + "/v1/local-search", {
      method: "POST",
      headers,
      body: JSON.stringify({ query }),
    });
    expect(await results.json()).toMatchObject({ documents: [{ title: "无关键词" }] });
    expect(
      (
        await fetch(daemon.url + "/v1/hosts", {
          method: "POST",
          headers,
          body: JSON.stringify({ host: "codex", flags: {} }),
        })
      ).status,
    ).toBe(403);
    const first = await (await get("preferences")).json();
    const raw = JSON.parse(readFileSync(state.paths.config, "utf8"));
    raw.future = { flag: 1 };
    raw.retrieval.more = "retain";
    writeFileSync(state.paths.config, JSON.stringify(raw));
    expect((await save({ revision: first.revision, extra: { defaultTopK: 20 } })).status).toBe(409);
    const current = await (await get("preferences")).json();
    expect((await save({ revision: current.revision, extra: { cloud: true } })).status).toBe(403);
    expect((await save({ revision: current.revision, extra: { time: "24:00" } })).status).toBe(400);
    const saved = await save({
      revision: current.revision,
      patch: { controls: { daily: "local" } },
      extra: { time: "21:45", enabled: true, defaultTopK: 12 },
    });
    expect(await saved.json()).toMatchObject({
      time: "21:45",
      pending: true,
      defaultTopK: 12,
      controls: { daily: "local" },
    });
    expect(JSON.parse(readFileSync(state.paths.config, "utf8"))).toMatchObject({
      future: { flag: 1 },
      retrieval: { more: "retain", defaultTopK: 12 },
      dream: { cron: "45 21 * * *" },
    });
    config.v3.epoch++;
    state.saveConfig(config);
    expect((await get("history?type=6&cursor=" + calls.cursor)).status).toBe(410);
  } finally {
    await daemon.stop();
    archive.close();
    rmSync(home, { recursive: true, force: true });
  }
});
