import { fixture } from "./v3-fixture.ts";
import { Archive } from "../src/v3/runtime.ts";
import { Script } from "node:vm";
import { it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";
import { startDaemonServer } from "../src/daemon/server.ts";
import type { BailianHttpRequest } from "../src/adapters/bailian/client.ts";
import { renderLocalWebUi } from "../src/web-ui/index.ts";
import { applySetupPatch, inspectSetupStatus } from "../src/adapters/bailian/cloud-init.ts";

it("escapes the local token and keeps untrusted identifiers out of handlers", () => {
  const html = renderLocalWebUi("test", "</script><script>alert(1)</script>");
  expect(html.match(/<script>/gu)).toHaveLength(1);
  expect(html).not.toMatch(/\sonclick=/u);
  expect(() => new Script(html.split("<script>")[1].split("</script>")[0])).not.toThrow();
});

it("pages the bound cloud index, checks owner and revocation, meters sends and saves only permitted settings", async () => {
  const home = mkdtempSync(join(tmpdir(), "directory-"));
  const seed = createRuntimeBundle({ home });
  const state = seed.engine.stateStore;
  const cfg = state.loadConfig();
  cfg.v3 = {
    mode: "shadow",
    tenant: "local",
    principal: "local",
    epoch: 1,
    detail: true,
    cloud: "manual",
    automation: "manual",
  };
  Object.assign(cfg.bailian, {
    enabled: true,
    workspaceId: "sandbox",
    apiKey: "test-key",
    memory: { libraryId: "lib", userId: "owner", obsProjectId: "obs", planVersion: "pro" },
    knowledge: { indexId: "bound", agentId: "agent", categoryId: "category" },
  });
  state.saveConfig(cfg);
  seed.archive?.close();
  const requests: URL[] = [];
  let reject = false;
  const bundle = createRuntimeBundle({
    home,
    transport: {
      async putRaw() {
        throw Error("unexpected");
      },
      async requestJson<Result>(request: BailianHttpRequest) {
        const url = new URL(request.url);
        requests.push(url);
        await request.observe!(async () => new Response("{}"));
        if (reject) throw Error("test-key");
        const node = {
          memory_type: "observation",
          project_id: "obs",
          user_id: "owner",
          status: "valid",
          memory_node_id: "node",
          content: "allowed",
        };
        return (
          url.pathname.endsWith("memory_nodes")
            ? {
                memory_nodes: [
                  node,
                  { ...node, user_id: "other", content: "other-owner" },
                  { ...node, memory_type: "skill", content: "pending" },
                ],
              }
            : {
                data: {
                  rows:
                    url.searchParams.get("page_num") === "1"
                      ? [{ doc_id: "outside", doc_name: "external", secret: "test-key" }]
                      : [],
                  total_count: 11,
                },
              }
        ) as Result;
      },
    },
  });
  const daemon = await startDaemonServer({
    engine: bundle.engine,
    version: "test",
    port: 0,
    watchFiles: false,
    authToken: "test",
    extensions: {
      directory: bundle.archive?.directory,
      permissions: async () => inspectSetupStatus(state).permissions,
      setupUpdate: async (patch) => applySetupPatch(state, patch),
    },
  });
  try {
    const headers = { "x-pctx-token": "test", "content-type": "application/json" };
    const post = (body: object, path = "/v1/cloud/directory") =>
      fetch(daemon.url + path, { method: "POST", body: JSON.stringify(body), headers });
    expect((await fetch(daemon.url + "/v1/cloud/directory", { method: "POST" })).status).toBe(401);
    expect(requests).toHaveLength(0);
    const first = await post({ kind: "knowledge", page: 1, indexId: "other" });
    expect(await first.json()).toEqual({ rows: [{ title: "external", detail: "" }], more: true });
    expect(requests[0].searchParams.get("index_id")).toBe("bound");
    expect(await (await post({ kind: "knowledge", page: 2 })).json()).toEqual({
      rows: [],
      more: false,
    });
    expect(requests[1].searchParams.get("page_num")).toBe("2");
    expect(await (await post({ kind: "memory", page: 1 })).json()).toEqual({
      rows: [{ title: "allowed", detail: "allowed" }],
      more: false,
    });
    const usage = await fetch(daemon.url + "/v1/usage/summary", { headers });
    expect(await usage.json()).toMatchObject({ summary: { attempts: 3, calls: 3 } });
    reject = true;
    const denied = await post({ kind: "knowledge", page: 1 });
    expect(denied.status).toBe(403);
    expect(await denied.text()).not.toContain("test-key");
    expect((await post({ controls: { reserveFen: 0 } }, "/v1/permissions")).status).toBe(400);
    const saved = await post(
      { channels: { direct: "local" }, controls: { daily: "local" } },
      "/v1/permissions",
    );
    expect(await saved.json()).toMatchObject({
      controls: { daily: "local" },
      dingtalkChannels: { direct: "local" },
    });
    cfg.v3.epoch++;
    state.saveConfig(cfg);
    expect((await post({ kind: "knowledge", page: 1 })).status).toBe(403);
    expect(requests).toHaveLength(4);
  } finally {
    await daemon.stop();
    bundle.archive?.close();
    rmSync(home, { recursive: true, force: true });
  }
});
it("shows only retained readable job metadata and hides revoked traces without an online probe", () => {
  const { home, grant, clock, jobs, seed, registry } = fixture();
  const { source, evidence } = seed("test-job", "private payload");
  const job = jobs.approve("knowledge", [evidence], evidence.hash, "actor", grant.until);
  const archive = new Archive({
    home,
    grant,
    tenant: "local",
    principal: "owner",
    now: () => clock.now,
    access: () => ({ aggregate: true, detail: true, epoch: 1 }),
  });
  try {
    const rows = archive.recentJobs();
    expect(rows).toMatchObject([{ action: "knowledge", time: clock.now, trace: job.traceId }]);
    expect(JSON.stringify(rows)).not.toContain(job.payload);
    const created = clock.now;
    clock.now += 8 * 86400000;
    expect(archive.recentJobs()).toHaveLength(1);
    clock.now = grant.until;
    expect(archive.recentJobs()).toEqual([]);
    clock.now = created;
    registry.replaceGrant(source, { ...grant, rights: [] }, evidence.epoch);
    expect(archive.recentJobs()).toEqual([]);
  } finally {
    archive.close();
  }
});
