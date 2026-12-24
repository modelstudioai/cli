import { legacyHome } from "./legacy-home.ts";
import { it, expect, vi } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./v3-fixture.ts";
import { Archive, observeSend, usageForHome, digest, type Remote } from "../src/v3/index.ts";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";
import { runCli } from "../src/cli/main.ts";
import { startDaemonServer, writePidFile, handleMcpJsonRpc } from "../src/daemon/index.ts";
import type { BailianHttpRequest } from "../src/adapters/bailian/client.ts";
import { pctxEntry } from "../src/v3/meter.ts";

function setup() {
  const { home } = fixture();
  legacyHome(home);
  const sent = vi.fn();
  const transport = {
    async requestJson<Result>(request: BailianHttpRequest) {
      return observeSend(async () => {
        await Promise.resolve();
        sent(request.method);
        return {} as Result;
      });
    },
    async putRaw() {
      throw Error("unexpected");
    },
  };
  const bundle = createRuntimeBundle({ home, transport });
  const cfg = bundle.engine.getConfig();
  cfg.bailian.enabled = true;
  cfg.bailian.workspaceId = "ws_synthetic";
  cfg.bailian.memory.userId = "person";
  cfg.bailian.knowledge.agentId = "agent";
  bundle.engine.stateStore.saveConfig(cfg);
  const list = (params = "") => usageForHome(home, cfg, "list", new URLSearchParams(params));
  return { home, bundle, list, sent };
}
it("16 standalone callers with the same adapter, account and operation are invisible, including concurrent calls", async () => {
  const { bundle, list, sent } = setup();
  const search = () => bundle.bailianMemory.searchMemory("fixture", ["default"], 1);
  for (const _origin of ["bl", "kscli", "external-sdk", "host"]) await search();
  expect(list()).toMatchObject({ matched: 0, gaps: 0, items: [], coverage: "pctx_only" });
  await Promise.all(
    Array.from({ length: 24 }, (_, index) => (index % 2 ? search() : pctxEntry("sdk", search))),
  );
  expect(sent).toHaveBeenCalledTimes(28);
  const result = list();
  expect(result.summary).toMatchObject({ calls: 12, attempts: 12 });
  expect(new Set(result.items.map((row) => row.traceId)).size).toBe(12);
  expect(result.items.every((row) => row.source === "sdk" && row.attempts.length === 1)).toBe(true);
  expect(list("source=bl").matched).toBe(0);
  expect(list("source=kscli").matched).toBe(0);
});
it("16 CLI proxy and MCP record only the executor, Web and CLI usage queries never count themselves", async () => {
  const { bundle, home, list, sent } = setup();
  const daemon = await startDaemonServer({
    engine: bundle.engine,
    version: "fixture",
    port: 0,
    watchFiles: false,
    authToken: "test",
  });
  writePidFile(home, process.pid, daemon.port, { token: "test" });
  const hooks = { createBundle: () => bundle };
  const headers = {
    "x-pctx-token": "test",
    origin: daemon.url,
    "content-type": "application/json",
  };
  try {
    for (const flags of [
      ["--cloud", "--local"],
      ["--no-cloud", "--cloud"],
      ["--cloud=false"],
      ["--cloud", "false"],
      ["--no-cluod"],
    ])
      await expect(
        runCli(["query", "synthetic", ...flags, "--home", home], hooks),
      ).rejects.toThrow();
    expect(sent).not.toHaveBeenCalled();
    await runCli(["query", "synthetic", "--mode", "hybrid", "--home", home, "--json"], hooks);
    expect(sent).toHaveBeenCalledTimes(2);
    expect(list("source=daemon").summary).toMatchObject({ calls: 2, attempts: 2 });
    expect(list("source=cli").matched).toBe(0);
    expect(new Set(list().items.map((row) => row.traceId)).size).toBe(1);
    await handleMcpJsonRpc(
      bundle.engine,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "context_recall", arguments: { query: "other", mode: "memories" } },
      },
      "test",
    );
    expect(list("source=mcp").summary.attempts).toBe(1);
    const query = await fetch(daemon.url + "/v1/query", {
      method: "POST",
      headers,
      body: JSON.stringify({ query: "another", mode: "chunks" }),
    });
    expect(query.status).toBe(200);
    expect(list("source=web").matched).toBe(1);
    await runCli(["usage", "summary", "--home", home, "--json"], hooks);
    for (const path of ["events", "summary"]) {
      const page = await fetch(daemon.url + "/v1/usage/" + path, { headers });
      expect(page.status).toBe(200);
      expect(await page.json()).toMatchObject({ matched: 4 });
    }
    expect(list().summary).toMatchObject({ attempts: 4, calls: 4 });
    const path = join(home, "synthetic.md");
    writeFileSync(path, "fixture");
    await runCli(["kb", "sync", path, "--home", home, "--local", "--dry-run", "--json"], hooks);
    expect(list("view=command&command=pctx.kb.sync").summary).toMatchObject({
      calls: 1,
      attempts: 0,
    });
  } finally {
    await daemon.stop();
  }
});
it("17 background recovery retains pctx ownership and a single submit across restarts", async () => {
  const { home, grant, clock } = fixture();
  const submit = vi.fn(async () => observeSend(async () => ["event"]));
  const remote: Remote = {
    submit,
    event: async () => observeSend(async () => ({ state: "SUCCEEDED" as const, nodes: ["node"] })),
    file: async () => {
      throw Error();
    },
    remove: async () => true,
  };
  const config = { home, tenant: "team", principal: "owner", now: () => clock.now, grant, remote };
  const first = new Archive(config);
  const { source } = first.registry.register("manual", "one", grant);
  const revision = first.registry.revise(source, digest("synthetic"));
  const evidence = first.registry.evidence(revision, "synthetic", "one", undefined, {
    self: "self",
    speaker: "owner",
    subject: "owner",
  });
  const { job, payload } = first.approveMessages([evidence], "synthetic", "owner", grant.until);
  await first.gateway!.send(job.key, () => payload);
  first.close();
  const restored = new Archive(config);
  try {
    await restored.gateway!.send(job.key, () => payload);
    await restored.gateway!.poll(job.key);
    expect(submit).toHaveBeenCalledTimes(1);
    const list = restored.usage.query("list", new URLSearchParams("kind=memory"));
    expect(list.summary).toMatchObject({ calls: 2, attempts: 2, polls: 1 });
    expect(list.items.every((row) => row.traceId === job.traceId)).toBe(true);
  } finally {
    restored.close();
  }
});
it("17 safe retry after restart is one logical operation with two attempts", async () => {
  const { home, grant, clock } = fixture();
  const { RejectedSend } = await import("../src/v3/gateway.ts");
  let sends = 0;
  const remote: Remote = {
    submit: async () =>
      observeSend(async () => {
        if (++sends === 1) throw new RejectedSend("temporary");
        return ["event"];
      }),
    event: async () => observeSend(async () => ({ state: "SUCCEEDED" as const, nodes: [] })),
    file: async () => {
      throw Error();
    },
    remove: async () => true,
  };
  const config = {
    home,
    tenant: "team",
    principal: "owner",
    now: () => clock.now,
    grant,
    remote,
    dream: false,
  };
  const first = new Archive(config);
  const { source } = first.registry.register("manual", "one", grant);
  const revision = first.registry.revise(source, digest("synthetic"));
  const evidence = first.registry.evidence(revision, "synthetic", "one", undefined, {
    self: "self",
    speaker: "owner",
    subject: "owner",
  });
  const { job, payload } = first.approveMessages([evidence], "synthetic", "owner", grant.until);
  await first.gateway!.send(job.key, () => payload);
  const old = first.usage.query("list", new URLSearchParams());
  first.close();
  const restored = new Archive({ ...config, reloadPayload: () => payload });
  try {
    await restored.maintain();
    expect(sends).toBe(1);
    clock.now += 90000;
    await restored.maintain();
    await restored.maintain();
    const snapshot = restored.usage.query("list", new URLSearchParams("snapshot=" + old.snapshot));
    expect(snapshot.summary).toMatchObject({ calls: 1, failed: 1, attempts: 1 });
    const latest = restored.usage.query("list", new URLSearchParams("kind=memory&operation=add"));
    expect(latest.summary).toMatchObject({
      calls: 1,
      failed: 0,
      attempts: 2,
      retries: 1,
      sendFailed: 1,
    });
    expect(restored.usage.query("list", new URLSearchParams()).summary.polls).toBe(1);
  } finally {
    restored.close();
  }
});
it("16 repeated active recall meters each actual search without cached legs", async () => {
  const { bundle, list, sent } = setup();
  const query = () =>
    pctxEntry("sdk", () => bundle.engine.query({ query: "example", mode: "hybrid" }));
  expect((await query()).tier).toBe("T2");
  expect((await query()).tier).toBe("T2");
  expect(list().summary).toMatchObject({ calls: 4, attempts: 4, cache: 0 });
  expect(sent).toHaveBeenCalledTimes(4);
});
