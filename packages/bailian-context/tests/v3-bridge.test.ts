import { expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./v3-fixture.ts";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";
import { handleMcpJsonRpc } from "../src/daemon/mcp.ts";
import { Gateway, stageKnowledge, digest, type Job, observeSend } from "../src/v3/index.ts";

it("01/03/19 MCP manifest to encrypted upload, paged job and probe with Dream off", async () => {
  const { home, grant, clock } = fixture();
  const root = join(home, "managed");
  mkdirSync(root);
  writeFileSync(join(root, "manual.md"), "synthetic manual");
  const initial = createRuntimeBundle({ home });
  const cfg = initial.engine.getConfig();
  cfg.dream.enabled = false;
  cfg.v3 = { mode: "shadow", tenant: "test", principal: "owner", epoch: 1, detail: true };
  initial.engine.stateStore.saveConfig(cfg);
  const keys = new Map<string, Buffer>();
  const unused = async () => {
    throw Error("unexpected");
  };
  let parsed = false;
  const append = vi.fn(async () => observeSend(async () => "ticket"));
  const bundle = createRuntimeBundle({
    home,
    archive: {
      grant,
      now: () => clock.now,
      manifest: {
        entries: new Map([["manual", "manual.md"]]),
        grant,
        root,
        extensions: [".md"],
        maxBytes: 512,
        contextRoot: join(home, "v3"),
        exclude: [],
      },
      keys: {
        get: (key) => keys.get(key),
        put: (key, value) => keys.set(key, value),
        remove: (key) => keys.delete(key),
      },
      remote: { submit: unused, event: unused, remove: unused, file: unused },
      stages: {
        upload: async (bytes) =>
          observeSend(async () => {
            expect(keys.size).toBe(1);
            expect(Buffer.from(bytes).toString()).toBe("synthetic manual");
            return "file";
          }),
        describe: async () => observeSend(async () => (parsed ? "PARSE_SUCCESS" : "PARSING")),
        append,
        status: async (_id, cursor) =>
          observeSend(async () => ({
            state: "COMPLETED",
            documents: [{ file: cursor ? "file" : "other", state: "FINISH" }],
            next: cursor ? undefined : "two",
          })),
        probe: async () => observeSend(async () => "file"),
      },
    },
  });
  const archive = bundle.archive!;
  try {
    const call = (args: Record<string, unknown>) =>
      handleMcpJsonRpc(
        bundle.engine,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "context_deliver", arguments: args },
        },
        "test",
      );
    expect(JSON.stringify(await call({ object: "manual", path: "other" }))).toContain("error");
    expect(
      JSON.stringify(await call({ object: "manual", taskEnded: true, final: true })),
    ).toContain("review");
    const [{ source }] = archive.store.all<{ source: string }>("delivery");
    const job = archive.approveDocument(source, 1, "reviewer", grant.until);
    await archive.sendDocument(job.key);
    expect(keys.size).toBe(0);
    expect(await archive.gateway!.poll(job.key)).toBe("pending");
    expect(append).not.toHaveBeenCalled();
    parsed = true;
    await Promise.all([archive.gateway!.poll(job.key), archive.gateway!.poll(job.key)]);
    expect(append).toHaveBeenCalledTimes(1);
    expect(archive.gateway!.expand(job.key, "file").version).toBe(1);
    expect(
      archive.usage.query("summary", new URLSearchParams("kind=knowledge")).summary,
    ).toMatchObject({ calls: 8, attempts: 8, polls: 5 });
    expect(
      archive.usage.query("summary", new URLSearchParams("kind=knowledge&operation=append"))
        .matched,
    ).toBe(1);
  } finally {
    archive.close();
  }
});
it("11 lost append blocks a second append and dependent Memory", async () => {
  const { jobs, seed, grant, store } = fixture();
  const { evidence } = seed("synthetic");
  const job = jobs.approve("knowledge", [evidence], evidence.hash, "owner", grant.until);
  const child = jobs.approve(
    "messages",
    [evidence],
    digest("message"),
    "owner",
    grant.until,
    job.key,
  );
  const fail = async () => {
    throw Error("unknown");
  };
  const append = vi.fn(fail);
  const gateway = new Gateway(
    jobs,
    stageKnowledge(
      jobs,
      {
        upload: async () => "file",
        describe: async () => "PARSE_SUCCESS",
        append,
        status: fail,
        probe: fail,
      },
      { submit: fail, event: fail, remove: fail },
    ),
  );
  await gateway.send(job.key, () => Buffer.from("synthetic"));
  await gateway.poll(job.key);
  await gateway.poll(job.key);
  expect(store.require<Job>("job", job.key).state).toBe("unknown");
  expect(append).toHaveBeenCalledTimes(1);
  expect(jobs.claim(child.key)).toBeUndefined();
});
it("08 actual Dream recovers only previously discovered segments beyond scanDays", async () => {
  const { home } = fixture();
  const initial = createRuntimeBundle({ home });
  const cfg = initial.engine.getConfig();
  cfg.dream.maxUnits = 1;
  cfg.v3 = { mode: "shadow", tenant: "test", principal: "owner", epoch: 1, detail: true };
  initial.engine.stateStore.saveConfig(cfg);
  const bundle = createRuntimeBundle({ home });
  try {
    for (const title of ["one", "two"]) await bundle.engine.curate({ title, text: title });
    expect((await bundle.dream.run()).governance?.count).toBe(1);
    await bundle.engine.curate({ title: "three", text: "three" });
    const now = new Date(Date.now() + 3 * 86400000);
    expect((await bundle.dream.run({ now })).governance?.count).toBe(1);
    expect(bundle.archive!.store.all("segment")).toHaveLength(2);
    expect(bundle.archive!.store.get("cursor", "completed")).toBe(2);
  } finally {
    bundle.archive!.close();
  }
});
it("27 explicitly authorized curate links to Dream without sending its metadata or replaying models", async () => {
  const { home, grant, clock } = fixture();
  const first = createRuntimeBundle({ home });
  const cfg = first.engine.getConfig();
  cfg.v3 = { mode: "shadow", tenant: "team", principal: "owner", epoch: 1, detail: true };
  cfg.models = { generation: "qwen-plus", classification: "decision-model" };
  cfg.split = { enabled: true, temperature: 0, maxTokens: 512, maxFacts: 8, enableThinking: false };
  cfg.route = { enabled: true, mode: "systemone", questionType: "choice" };
  first.engine.stateStore.saveConfig(cfg);
  const sent: string[] = [];
  const text = "规范正式启用";
  const bundle = createRuntimeBundle({
    home,
    archive: {
      grant,
      now: () => clock.now,
      dailyGrant: grant,
      enabled: { split: true, route: true, synthesis: false },
      modelSender: async (purpose, body) =>
        observeSend(async () => {
          sent.push(JSON.stringify(body));
          return { result: purpose === "route" ? { choice: "A" } : JSON.stringify([[text, text]]) };
        }),
    },
  });
  const archive = bundle.archive!;
  try {
    await bundle.engine.curate({ text, title: "local heading", files: ["excluded-path"] });
    expect(sent).toHaveLength(2);
    expect(sent.join("")).not.toContain("excluded-path");
    await bundle.dream.run();
    expect(archive.store.all("segment")).toMatchObject([{ reason: "linked" }]);
    expect(archive.store.all("job")).toHaveLength(0);
    expect(sent).toHaveLength(2);
    const snapshot = archive.usage.query("list", new URLSearchParams());
    expect(snapshot.matched).toBe(2);
    archive.registry.revoke(archive.store.all<{ source: string }>("source")[0].source);
    expect(
      archive.usage.query("list", new URLSearchParams("snapshot=" + snapshot.snapshot)).matched,
    ).toBe(0);
  } finally {
    archive.close();
  }
});
