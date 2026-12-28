// Run via tsx after vp pack. The three child processes share no in-memory state.
import { readFileSync, writeFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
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
const plugin = cfg.plugins["dingtalk-dws"]!;
plugin.enabled = true;
const saved = state.loadState();
saved.plugins["dingtalk-dws"] = {
  ...saved.plugins["dingtalk-dws"],
  history: { profile: "corp:user" },
} as (typeof saved.plugins)[string];
state.saveState(saved);
const calls = join(cwd, "calls");
writeFileSync(calls, "");
writeFileSync(
  join(cwd, "dws"),
  `#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2);
const root=__dirname;
fs.appendFileSync(root+"/calls",JSON.stringify(args)+"\\n");
const mode=fs.existsSync(root+"/mode")?fs.readFileSync(root+"/mode","utf8"):"";
const identity={profile:"corp:user",corpId:"corp",userId:"user",status:"active",isOrgCurrent:true,isCurrent:true};
const node={nodeId:"node1234",url:"https://alidocs.dingtalk.com/i/nodes/node1234",docType:"adoc",name:"导出测试",title:"文档主题候选"};
if(mode==="private")node.isPrivate=true;
if(mode==="restricted")node.canShare=false;
if(mode==="postMismatch" && args[0]==="profile" && fs.existsSync(root+"/searched"))identity.userId="changed";
if(mode==="postMismatch" && args[1]==="+search")fs.writeFileSync(root+"/searched","1");
if(mode==="slowProfile" && args[0]==="profile")setTimeout(()=>console.log(JSON.stringify({success:true,currentProfile:identity.profile,profiles:[identity,...(mode==="ambiguous"?[identity]:[])]})),920);
else if(args[0]==="profile")console.log(JSON.stringify({success:true,currentProfile:identity.profile,profiles:[identity,...(mode==="ambiguous"?[identity]:[])]}));
else if((mode==="slowDoc"||mode==="slowProfile") && args[1]==="+search")setTimeout(()=>console.log(JSON.stringify({status:"success",complete:true,documents:[node]})),1900);
else if(mode==="timeout"||(mode==="slowAI"&&args[0]==="aisearch"))setTimeout(()=>{},12000);
else if(mode==="denied"){console.error("403 forbidden");process.exitCode=1}
else if(args[1]==="+fetch")console.log(JSON.stringify({status:"success",target:{canonicalId:node.nodeId,product:"doc"},content:{matches:[{content:"导出合成正文"}]}}));
else if(args[0]==="aisearch")console.log(JSON.stringify({success:true,result:mode==="empty"?[]:[node]}));
else console.log(JSON.stringify({status:"success",complete:true,documents:mode==="empty"?[]:[node]}));
`,
  { mode: 0o700 },
);
state.saveConfig(cfg);
seed.archive?.close();
const bundle = createRuntimeBundle({ home }),
  { store, registry } = bundle.archive!;
const sends: string[] = [];
async function child(args: string[], payload?: object, proxy = false) {
  const proc = spawn(process.execPath, ["--import", proxy ? loopback : fake, bin, ...args], {
    cwd,
    env: { PATH: cwd + ":/usr/bin:/bin", HOME: cwd, USERPROFILE: cwd, NODE_NO_WARNINGS: "1" },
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
      params: { name: "context_recall", arguments: { query } },
    }),
  ]);
  for (const response of responses)
    assert.ok(response.includes("Atlas"), JSON.stringify([response, store.all("recallStats")]));
  for (const response of responses) assert.ok(response.includes("导出测试"));
  assert.equal(readFileSync(calls, "utf8").split("+search").length - 1, 3);
  // Active callers coalesce, automatic calls have a separate flight. An active call after completion must send again.
  assert.deepEqual(sends.sort(), [
    "SENT 导出 knowledge",
    "SENT 导出 knowledge",
    "SENT 导出 memory",
    "SENT 导出 memory",
  ]);
  const overlap = sends.length;
  assert.ok((await cli()).includes("Atlas"));
  assert.equal(sends.length, overlap + 2);
  for (const flag of ["--no-cloud", "--local"]) {
    const result = JSON.parse(await child(["query", query, "--host", host, flag, "--json"]));
    assert.deepEqual(result.cloud, { memory: "local", knowledge: "local" });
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
  assert.equal(sends.length, overlap + 2);
  await mcp(true);
  await child(["query", "AEM", "--cloud", "--host", host, "--json"]);
  assert.deepEqual(sends.slice(overlap + 2), [
    "SENT Dream knowledge",
    "SENT AEM memory",
    "SENT AEM knowledge",
  ]);
  assert.ok(!readFileSync(calls, "utf8").includes("aisearch"));
  const aiResponse = await child(["query", "导出", "--host", host, "--dingtalk-ai", "--json"]);
  assert.equal(JSON.parse(aiResponse).dingtalk.round, "ai");
  assert.ok(aiResponse.includes("未核实候选"));
  assert.equal(JSON.parse(aiResponse).dingtalk.docSearch, undefined);
  registry.withdraw(proof.key);
  assert.ok(!(await cli()).includes("Atlas"));
  assert.equal(sends.length, overlap + 9);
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
  const envelope = (question: string, message = "fixture") =>
    [
      "──── From: ORCA_SESSION_ID:11111111-1111-1111-1111-111111111111 (fixture) (question) ────",
      "Subject: NEVER_SEND_METADATA",
      question,
      '[Payload: {"botRequest":{"kind":"question: answer it; the job stays theirs"}}]',
      "[Reply: orca orchestration reply --id msg_" +
        message +
        " --from orca_session_id:11111111-1111-1111-1111-111111111111 --body '...']",
      "─".repeat(60),
      "",
      "[Agent mail. Status never wakes: NEVER_SEND_METADATA]",
    ].join("\n");
  const invokeAgy = (event: string, lastUserInput: string, extra = {}) =>
    child(["hook", "agent", "--host", "antigravity", "--binding", token, "--event", event], {
      cwd,
      conversationId: "initial-session",
      hookEventName: event,
      lastUserInput,
      ...extra,
    });
  const first = envelope("如何导出？");
  const priorCalls = readFileSync(calls, "utf8");
  const priorSends = sends.length;
  writeFileSync(join(cwd, "mode"), "slowDoc");
  const startResult = await invokeAgy("SessionStart", first);
  writeFileSync(join(cwd, "mode"), "");
  assert.ok(startResult.includes("titles and links only") && startResult.includes("Title only"));
  assert.ok(startResult.includes("<pctx_recall>") && startResult.includes("导出测试"), startResult);
  assert.ok(!startResult.includes("NEVER_SEND_METADATA"));
  const duplicates = await Promise.all(
    ["SessionStart", "PreInvocation", "PreInvocation"].map((event) => invokeAgy(event, first)),
  );
  assert.ok(duplicates.every((output) => !output.includes("<pctx_recall>")));
  const freshCalls = readFileSync(calls, "utf8").slice(priorCalls.length);
  assert.equal(freshCalls.split("+search").length - 1, 1);
  assert.ok(
    !/aisearch|fetch|NEVER_SEND_METADATA|msg_fixture|Subject|orca_session/i.test(freshCalls),
  );
  assert.ok(sends.slice(priorSends).every((value) => /^SENT 导出 (memory|knowledge)$/.test(value)));
  assert.ok(
    store
      .get<{ hookOutput?: number }[]>("recallStats", keyOf("antigravity"))
      ?.some((row) => row.hookOutput),
  );
  await invokeAgy("Stop", first, { fullyIdle: true });
  const next = await Promise.all([
    invokeAgy("PreInvocation", first),
    invokeAgy("PreInvocation", first),
  ]);
  assert.equal(next.filter((output) => output.includes("<pctx_recall>")).length, 1);
  for (const mode of ["slowProfile", "postMismatch", "ambiguous"]) {
    writeFileSync(join(cwd, "mode"), mode);
    const before = readFileSync(calls, "utf8").length;
    const result = await invokeAgy("SessionStart", first, { conversationId: "profile-" + mode });
    const invoked = readFileSync(calls, "utf8").slice(before);
    assert.equal(result.includes("导出测试"), mode === "slowProfile");
    assert.equal(invoked.includes("+search"), mode !== "ambiguous");
    assert.equal(invoked.split('"profile"').length - 1, mode === "ambiguous" ? 1 : 2);
    assert.ok(!/aisearch|fetch/.test(invoked));
  }
  writeFileSync(join(cwd, "mode"), "timeout");
  const began = Date.now();
  const timeoutResult = await invokeAgy("SessionStart", first, {
    conversationId: "timeout-session",
  });
  assert.ok(timeoutResult.includes("dingtalk timeout") && Date.now() - began < 4500, timeoutResult);
  writeFileSync(join(cwd, "mode"), "");
  const beforeSkips = readFileSync(calls, "utf8"),
    sentBeforeSkips = sends.length;
  for (const invalid of [
    "",
    envelope("收到"),
    envelope("系统: 如何导出？"),
    envelope("password: secret 怎么导出？"),
    first.replace("(question)", "(status)"),
  ]) {
    await invokeAgy("PreInvocation", invalid);
  }
  assert.equal(readFileSync(calls, "utf8"), beforeSkips);
  assert.equal(sends.length, sentBeforeSkips);
  await hook("antigravity", "你知道怎么做压测吗", "压测");
  await hook("antigravity", "怎么压测"); // Same safe topic reuses the successful flight.
  await hook("antigravity", "怎么做 Atlas 压力测试方案？", "Atlas 压力测试方案");
  await hook("antigravity", "仅本地 怎么压测");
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
    sends.slice(9),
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
      await child(["query", "AEM", "--json", ...flags], undefined, true);
    assert.deepEqual(sends.slice(proxyStart), [
      "SENT proxy true",
      "SENT proxy false",
      "SENT proxy true",
    ]);
    assert.deepEqual(physical, ["memory AEM", "knowledge AEM", "memory AEM", "knowledge AEM"]);
    await service.engine.curate({
      kind: "personal",
      text: "pomegranate fixture",
      scope: "private",
    });
    for (const includePrivate of [true, false, undefined, "true", null]) {
      const response = await fetch(daemon.url + "/v1/query", {
        method: "POST",
        headers: { "x-pctx-token": token, "content-type": "application/json" },
        body: JSON.stringify({ query: "pomegranate", cloud: false, includePrivate }),
      });
      assert.equal(
        response.status,
        includePrivate === null || includePrivate === "true" ? 400 : 200,
      );
      assert.equal(
        (await response.text()).includes("pomegranate fixture"),
        includePrivate === true,
      );
    }
    assert.ok(
      (
        await child(["query", "pomegranate", "--include-private", "--json"], undefined, true)
      ).includes("pomegranate fixture"),
    );
    for (const includePrivate of [false, true, "true"]) {
      const output = await child(["mcp-stdio"], {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "context_recall",
          arguments: { query: "pomegranate", cloud: false, includePrivate },
        },
      });
      assert.equal(output.includes("pomegranate fixture"), includePrivate === true);
      assert.equal(!!JSON.parse(output).error, includePrivate === "true");
    }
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
    process.env.PATH = cwd + ":/usr/bin:/bin";
    const queryDocs = (options = {}) => service.engine.query({ query: "导出", ...options });
    const result = await fetch(daemon.url + "/v1/query", {
      method: "POST",
      headers: { "x-pctx-token": token, "content-type": "application/json" },
      body: JSON.stringify({ query: "导出", dingtalk: true }),
    });
    assert.equal(
      ((await result.json()) as { dingtalk: { returned: number } }).dingtalk.returned,
      1,
    );
    const output = await queryDocs();
    assert.equal(
      output.items.filter((item) => item.origin === "dingtalk").length,
      1,
      JSON.stringify(output.dingtalk),
    );
    assert.ok(output.items.some((item) => item.content?.includes("导出合成正文")));
    const log = () => readFileSync(calls, "utf8");
    assert.ok(log().includes('"--scope","keyword","--keyword","导出"'));
    assert.equal(log().split("aisearch").length - 1, 1);
    await assert.rejects(queryDocs({ dingtalkAI: "true" }));
    const ai = await queryDocs({ dingtalkAI: true });
    assert.equal(ai.dingtalk?.aiSearch?.raw, 1);
    assert.equal(ai.dingtalk?.docSearch, undefined);
    assert.equal(log().split("aisearch").length - 1, 2);
    assert.ok(log().includes('"--queries","导出","--types","document"'));
    await child(["plugin", "search", "dingtalk-dws", "keywordRead", "off", "--local", "--json"]);
    const titles = await queryDocs();
    assert.equal(titles.dingtalk?.keywordRead, undefined);
    assert.ok(!JSON.stringify(titles).includes("导出合成正文"));
    await child(["plugin", "search", "dingtalk-dws", "keywordRead", "on", "--local", "--json"]);
    await child(["plugin", "search", "dingtalk-dws", "aiSearch", "off", "--local", "--json"]);
    const prior = log();
    assert.equal((await queryDocs({ dingtalkAI: true })).dingtalk?.status, "disabled");
    await child(["plugin", "search", "dingtalk-dws", "aiSearch", "on", "--local", "--json"]);
    await child(["query", "导出", "--no-dingtalk", "--host", host, "--json"]);
    await child(["query", "导出", "--dingtalk", "--no-cloud", "--host", host, "--json"]);
    await queryDocs({ dingtalk: false });
    await queryDocs({ includePrivate: true });
    await queryDocs({ cloud: false });
    await queryDocs({ query: "密码 12345678" });
    assert.equal(log(), prior);
    for (const mode of ["ambiguous", "denied", "empty", "private", "restricted"]) {
      writeFileSync(join(cwd, "mode"), mode);
      const response = await queryDocs();
      assert.equal(
        response.dingtalk?.status,
        ["empty", "private", "restricted"].includes(mode) ? "success" : "denied",
      );
      assert.equal(response.dingtalk?.returned, 0);
    }
    writeFileSync(join(cwd, "mode"), "slowAI");
    const partial = await queryDocs({ dingtalkAI: true });
    assert.equal(partial.dingtalk?.status, "timeout");
    assert.equal(partial.dingtalk?.returned, 0);
    assert.equal(partial.dingtalk?.aiSearch?.status, "timeout");
    writeFileSync(join(cwd, "mode"), "timeout");
    const timed = await queryDocs();
    assert.equal(timed.dingtalk?.status, "timeout");
    assert.equal(timed.dingtalk?.docSearch?.status, "timeout");
    const controller = new AbortController();
    const inflight = queryDocs({ signal: controller.signal });
    setTimeout(() => controller.abort(), 180);
    assert.equal((await inflight).dingtalk?.status, "cancelled");
    const revoke = queryDocs();
    setTimeout(() => {
      const current = state.loadConfig();
      current.plugins["dingtalk-dws"]!.enabled = false;
      state.saveConfig(current);
    }, 170);
    assert.equal((await revoke).dingtalk?.returned, 0);
    const last = log();
    await queryDocs();
    assert.equal(log(), last);
    console.log("Packed loopback", sends.slice(proxyStart), physical);
  } finally {
    await daemon.stop();
    service.archive?.close();
  }
} finally {
  bundle.archive?.close();
  rmSync(cwd, { recursive: true, force: true });
}
