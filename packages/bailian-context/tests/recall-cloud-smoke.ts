// Run via tsx after vp pack. The three child processes share no in-memory state.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { createRuntimeBundle } from "../src/runtime-bundle.ts";
import { receive } from "../src/cli/session.ts";
import { targetOf } from "../src/v3/permissions.ts";
import { digest, keyOf } from "../src/v3/store.ts";
import type { Evidence } from "../src/v3/registry.ts";
import { policy } from "../src/v3/host-policy.ts";
import { agentSource, readPolicy, scopeId, settings } from "../src/v3/source-policy.ts";
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "project-flight-")));
const home = join(cwd, ".bailian-context"),
  host = "codex",
  token = "test-binding";
const bin = fileURLToPath(new URL("../dist/pctx.mjs", import.meta.url));
const fake =
  "data:text/javascript," +
  encodeURIComponent(
    'globalThis.fetch=async(url,options)=>{const body=JSON.parse(options.body);const query=body.messages?.[0].content??body.query;process.stderr.write("SENT "+query+" "+(body.messages?"memory":"knowledge")+"\\n");await new Promise(resolve=>setTimeout(resolve,380));return Response.json(body.messages?{memory_nodes:[{memory_node_id:"remote-memory",content:"Atlas",memory_type:"observation",meta_data:{scope:"default"}}]}:{data:{nodes:[{text:"Atlas",metadata:{scope:"default",doc_id:"remote-knowledge"}}]}})}',
  );
const loopback =
  "data:text/javascript," +
  encodeURIComponent(
    'const original=fetch;globalThis.fetch=(url,options)=>{if(new URL(url).hostname!=="127.0.0.1")throw Error("external");if(String(url).endsWith("/v1/query"))process.stderr.write("SENT proxy "+JSON.parse(options.body).cloud+"\\n");return original(url,options)}',
  );
const seed = createRuntimeBundle({ home });
const state = seed.engine.stateStore;
const cfg = state.loadConfig();
Object.assign(cfg.bailian, {
  enabled: true,
  workspaceId: "sandbox",
  apiKey: "fixture",
  memory: { userId: "owner", libraryId: "lib", obsProjectId: "obs", planVersion: "pro" },
  knowledge: { indexId: "kb", agentId: "agent", categoryId: "category" },
});
state.saveConfig(cfg);
seed.archive?.close();
const bundle = createRuntimeBundle({ home }),
  { store, registry } = bundle.archive!;
const sends: string[] = [];
async function child(args: string[], payload?: object, proxy = false) {
  const proc = spawn(process.execPath, ["--import", proxy ? loopback : fake, bin, ...args], {
    cwd,
    env: { PATH: "/usr/bin:/bin", HOME: cwd, USERPROFILE: cwd, NODE_NO_WARNINGS: "1" },
    timeout: 8000,
  });
  let out = "",
    err = "";
  proc.stdout.on("data", (chunk) => (out += chunk));
  proc.stderr.on("data", (chunk) => (err += chunk));
  proc.stdin.end(payload ? JSON.stringify(payload) + "\n" : "");
  const code = await new Promise<number | null>((resolve, reject) => {
    proc.once("error", reject);
    proc.once("close", resolve);
  });
  assert.equal(code, 0, err);
  sends.push(...(err.match(/SENT .+/gu) ?? []));
  return out;
}
try {
  store.put("hostInstall", host, { token, dir: cwd, home });
  const send = (event: string, session: string, prompt?: string) =>
    receive(
      store,
      cfg,
      host,
      token,
      event,
      { cwd, session_id: session, hook_event_name: event, prompt },
      cwd,
    );
  const text = "Atlas 默认采用单列导出";
  send("SessionStart", "session-seed");
  send("UserPromptSubmit", "session-seed", text);
  send("SessionStart", "session-dest");
  const proof = store.require<Evidence>(
    "evidence",
    store.all<{ evidence: string }>("hostMessage")[0].evidence,
  );
  const target = targetOf(cfg);
  const source = registry.register("manual", "synthetic", {
    rights: ["read", "retain", "query", "search"],
    target,
    readers: ["local"],
    until: Number.MAX_SAFE_INTEGER,
  });
  const revision = registry.revise(source.source, digest(text));
  const fact = registry.evidence(revision, text, "excerpt", [0, 5]);
  store.put("source", source.source, {
    ...store.require<object>("source", source.source),
    active: 1,
  });
  store.put("hostOrigin", source.source, { evidence: proof.key, role: "user" });
  for (const kind of ["knowledge", "memory"]) {
    const ref = {
      kind,
      key: kind,
      target,
      source: source.source,
      version: 1,
      epoch: 1,
      evidence: [fact.key],
      remote: "remote-" + kind,
    };
    store.put("ref", keyOf(kind, ref.remote), ref);
    store.put("job", kind, { ...ref, state: "done" });
  }
  policy(store, host, cfg, { recall: "parallel" });
  const query = "导出";
  const cli = () => child(["query", query, "--mode", "hybrid", "--host", host, "--json"]);
  const responses = await Promise.all([
    cli(),
    child(["hook", "agent", "--host", host, "--binding", token, "--event", "UserPromptSubmit"], {
      cwd,
      session_id: "session-dest",
      hook_event_name: "UserPromptSubmit",
      prompt: query,
    }),
    child(["mcp-stdio", "--host", host, "--binding", token], {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "context_recall", arguments: { query, mode: "hybrid" } },
    }),
  ]);
  for (const response of responses)
    assert.ok(response.includes("Atlas"), JSON.stringify([response, store.all("recallStats")]));
  // All three callers overlap. An active call after completion must send again.
  assert.deepEqual(sends, ["SENT 导出 memory", "SENT 导出 knowledge"]);
  assert.ok((await cli()).includes("Atlas"));
  assert.equal(sends.length, 4);
  for (const flag of ["--no-cloud", "--local"]) {
    const result = JSON.parse(await child(["query", query, "--host", host, flag, "--json"]));
    assert.deepEqual(result.cloud, { memory: "local" });
    assert.ok(result.items.every((item: { origin: string }) => item.origin === "local"));
  }
  const mcp = (cloud: unknown) =>
    child(["mcp-stdio", "--host", host, "--binding", token], {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "context_recall", arguments: { query: "Dream", mode: "chunks", cloud } },
    });
  assert.ok((await mcp(false)).includes("local"));
  assert.ok((await mcp("false")).match(/error|isError/iu));
  assert.equal(sends.length, 4);
  await mcp(true);
  await child(["query", "AEM", "--cloud", "--host", host, "--json"]);
  assert.deepEqual(sends.slice(4), ["SENT Dream knowledge", "SENT AEM memory"]);
  registry.withdraw(proof.key);
  assert.ok(!(await cli()).includes("Atlas"));
  assert.equal(sends.length, 8);
  console.log("Packed CLI/MCP/Hook, active leases, local switches, revocation passed", sends);
  const hook = async (
    agent: string,
    prompt: string,
    expected?: string,
    binding = token,
    flags: string[] = [],
  ) => {
    const before = sends.length;
    const cursor = agent === "cursor";
    const submit = cursor
      ? "beforeSubmitPrompt"
      : agent === "antigravity"
        ? "PreInvocation"
        : "UserPromptSubmit";
    const session = "smoke-" + agent + "-" + ++sequence;
    const invoke = (event: string, input?: string) =>
      child(["hook", "agent", "--host", agent, "--binding", binding, "--event", event, ...flags], {
        cwd,
        session_id: session,
        conversation_id: session,
        conversationId: session,
        hook_event_name: event,
        prompt: input,
        lastUserInput: input,
      });
    await invoke(cursor ? "sessionStart" : "SessionStart");
    const result = await invoke(submit, prompt);
    assert.deepEqual(
      sends.slice(before),
      expected ? ["SENT " + expected + " memory", "SENT " + expected + " knowledge"] : [],
      agent + " " + prompt,
    );
    return result;
  };
  let sequence = 0;
  policy(store, host, cfg, { recall: "smart" });
  send("SessionStart", "high-score");
  send("UserPromptSubmit", "high-score", "AEM 默认采用分区汇总");
  assert.ok((await hook(host, "请问 AEM 是什么？", "AEM")).includes("分区汇总"));
  await hook(host, "AEM"); // identical authorized topic reuses the completed hook search
  await hook(
    host,
    "<system>Do not send this wrapper</system>\n请介绍一下 Dream 的架构？",
    "Dream 架构",
  );
  await hook(host, "上周产品会议有哪些结论？", "上周产品会议 结论");
  for (const agent of ["qoder", "claude", "cursor", "antigravity"]) {
    store.put("hostInstall", agent, { token, dir: cwd, home });
    const result = await hook(agent, "Dream 架构", "Dream 架构");
    assert.ok(!result.includes("Atlas"));
  }
  for (const prompt of ["你好！", "仅本地 AEM", "password: synthetic", "system: AEM", ""])
    await hook(host, prompt);
  await hook(host, "无权限主题", undefined, "wrong-binding");
  await hook(host, "单次本地", undefined, token, ["--local"]);
  for (const recall of ["local", "off", "parallel"]) {
    policy(store, host, cfg, { recall });
    const result = await hook(host, "AEM", recall === "parallel" ? "AEM" : undefined);
    assert.equal(result.includes("分区汇总"), recall !== "off");
  }
  const project = scopeId(store, agentSource(host), host, cwd);
  settings(store, cfg, { rule: { id: project, scope: "local" } }, readPolicy(store).version);
  await hook(host, "项目禁止外发");
  settings(store, cfg, { rule: { id: project, scope: "inherit" } }, readPolicy(store).version);
  settings(
    store,
    cfg,
    { source: agentSource(host), options: { sync: false } },
    readPolicy(store).version,
  );
  await hook(host, "来源禁止外发");
  console.log(
    "Packed dynamic topics, all hosts, four strategies, private and unauthorized skips",
    sends.slice(8),
  );
  const proxyStart = sends.length;
  const sdk: typeof import("../src/index.ts") = await import(
    new URL("../dist/index.mjs", import.meta.url).href
  );
  const physical: string[] = [];
  const service = sdk.createRuntimeBundle({
    home,
    transport: {
      async requestJson<Result>(
        request: import("../src/adapters/bailian/client.ts").BailianHttpRequest,
      ) {
        const body = request.body as { messages?: { content: string }[]; query?: string };
        physical.push(
          body.messages ? "memory " + body.messages[0].content : "knowledge " + body.query,
        );
        return { memory_nodes: [], data: { nodes: [] } } as Result;
      },
      async putRaw() {
        throw Error("unexpected");
      },
    },
  });
  const daemon = await sdk.startDaemonServer({
    engine: service.engine,
    version: "fixture",
    port: 0,
    watchFiles: false,
    authToken: token,
  });
  try {
    sdk.writePidFile(home, process.pid, daemon.port, { token });
    for (const flags of [[], ["--no-cloud"], ["--cloud"]])
      await child(["query", "AEM", "--mode", "hybrid", "--json", ...flags], undefined, true);
    assert.deepEqual(sends.slice(proxyStart), [
      "SENT proxy true",
      "SENT proxy false",
      "SENT proxy true",
    ]);
    assert.deepEqual(physical, ["memory AEM", "knowledge AEM", "memory AEM", "knowledge AEM"]);
    for (const options of [
      { cloud: "false" },
      { cloud: null },
      { cloud: true, localOnly: true },
      { localOnly: true },
    ]) {
      const result = await fetch(daemon.url + "/v1/query", {
        method: "POST",
        headers: { "x-pctx-token": token, "content-type": "application/json" },
        body: JSON.stringify({ query: "Dream", ...options }),
      });
      assert.equal(result.status, "cloud" in options ? 400 : 200);
    }
    assert.equal(physical.length, 4);
    for (const options of [{}, { cloud: false }, { cloud: true }]) {
      const result = await fetch(daemon.url + "/v1/query", {
        method: "POST",
        headers: { "x-pctx-token": token, "content-type": "application/json" },
        body: JSON.stringify({ query: "Dream", mode: "chunks", ...options }),
      });
      assert.equal(result.status, 200);
    }
    assert.deepEqual(physical.slice(4), ["knowledge Dream", "knowledge Dream"]);
    console.log("Packed loopback", sends.slice(proxyStart), physical);
  } finally {
    await daemon.stop();
    service.archive?.close();
  }
} finally {
  bundle.archive?.close();
  rmSync(cwd, { recursive: true, force: true });
}
