// Run after vp pack. All outbound responses are synthetic, including the index probe.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
  readFileSync,
  rmSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
const bin = fileURLToPath(new URL("../dist/pctx.mjs", import.meta.url));
const userHome = realpathSync(mkdtempSync(join(tmpdir(), "proof-packed-")));
const home = join(userHome, ".bailian-context");
const env = { HOME: userHome, PATH: "/usr/bin:/bin", NODE_NO_WARNINGS: "1" };
const text = "以后默认附上示例";
function fixture() {
  let upload = "";
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
    const ok = Response.json.bind(Response);
    if (path.endsWith("/chat/completions")) {
      const fact = body.messages[1].content;
      return ok({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: body.messages[0].content.includes("判断片段是否")
                ? "ordinary"
                : JSON.stringify([[fact, fact]]),
            },
          },
        ],
        usage: { total_tokens: 8 },
      });
    }
    if (path.endsWith("/systemone")) {
      if (!body.questions.subject) throw Error("missing question");
      return ok({
        answers: { route: { choice: "B", confidence: 1 }, subject: { choice: "S", confidence: 1 } },
        usage: { input_tokens: 12 },
      });
    }
    const flags = { delay: false, ingesting: false, wrongDoc: false, timeout: false };
    if (path.endsWith("/add-async")) {
      if (flags.timeout) throw Error("unknown delivery");
      return ok({ event_id: "e1", events: [{ event_id: "e1" }, { event_id: "e2" }] });
    }
    if (path.includes("/events/"))
      return ok({
        events: [
          {
            event_id: path.split("/").pop(),
            status: flags.delay ? "RUNNING" : "SUCCEEDED",
            result: [{ event: "ADD", memory_node_id: "m1" }],
          },
        ],
      });
    if (path.endsWith("/applyFileUploadLease"))
      return ok({
        data: {
          leaseId: "lease",
          param: { url: "https://fixture.oss-cn-beijing.aliyuncs.com/upload" },
        },
      });
    if (path === "/upload") {
      upload = Buffer.from(init.body).toString();
      return ok({});
    }
    if (path.endsWith("/addFile")) return ok({ data: { fileId: "k1" } });
    if (path.endsWith("/describeFile"))
      return ok({ data: { fileId: "k1", status: "PARSE_SUCCESS" } });
    if (path.endsWith("/index/job/create")) return ok({ data: { ingestionId: "ticket" } });
    if (path.endsWith("/index_job/status"))
      return ok({
        data: {
          ingestion_status: flags.ingesting ? "RUNNING" : "COMPLETED",
          total_count: 1,
          rows: [{ doc_id: "k1", code: "FINISH" }],
        },
      });
    if (path.endsWith("/knowledge/search"))
      return ok({
        data: {
          nodes: [
            {
              text: upload,
              metadata: { doc_id: flags.wrongDoc ? "k2" : "k1", doc_name: "kb.md" },
            },
            { text: "hidden", metadata: { doc_id: "hidden", scope: "private" } },
          ],
        },
      });

    throw Error("unexpected synthetic service request");
  };
}
const args = [
  "--import",
  "data:text/javascript," + encodeURIComponent("(" + fixture.toString() + ")()"),
  bin,
];
function run(params, input, cwd = userHome) {
  const result = spawnSync(process.execPath, [...args, ...params], {
    env,
    cwd,
    encoding: "utf8",
    timeout: 8000,
    input: input ? JSON.stringify(input) + "\n" : "",
  });
  assert.equal(result.status, 0, result.stderr);
}
let service;
async function tick() {
  service = spawn(
    process.execPath,
    [...args, "serve", "--foreground", "--host", "127.0.0.1", "--port", "0"],
    { env, cwd: userHome, stdio: ["ignore", "pipe", "inherit"] },
  );
  await once(service.stdout, "data", { signal: AbortSignal.timeout(8000) });
  await wait(3800);
  service.kill();
  await once(service, "exit");
  service = undefined;
}
try {
  run(["init", "--mode", "local", "--json"]);
  run(["connect", "qoder", "--json"]);
  const config = join(home, "config.json");
  const cfg = JSON.parse(readFileSync(config, "utf8"));
  cfg.v3 = {
    mode: "shadow",
    tenant: "local",
    principal: "local",
    epoch: 1,
    detail: true,
    cloud: "manual",
  };
  cfg.models = { generation: "qwen-plus", classification: "decision-model" };
  cfg.route = { enabled: true, mode: "systemone", questionType: "choice" };
  cfg.split = { enabled: true, temperature: 0, maxFacts: 8, maxTokens: 512, enableThinking: false };
  Object.assign(cfg.bailian, {
    enabled: true,
    workspaceId: "sandbox",
    apiKey: "fixture",
    memory: { libraryId: "lib", userId: "owner", obsProjectId: "obs", planVersion: "pro" },
    knowledge: { indexId: "kb", agentId: "agent", categoryId: "category" },
  });

  cfg.v3.automation = "auto";
  cfg.dream.enabled = false;
  cfg.documents = { agent: "auto", attachments: "local", since: Date.now() - 10000 };
  cfg.scopes.default = "default";
  writeFileSync(config, JSON.stringify(cfg));
  const store = new DatabaseSync(
    join(home, "v3", readdirSync(join(home, "v3"))[0], "catalog.sqlite"),
  );
  const rows = (kind) =>
    store
      .prepare("SELECT value FROM records WHERE kind=?")
      .all(kind)
      .map((row) => JSON.parse(row.value));
  const root = join(userHome, "Library/Application Support/Orca");
  const project = join(userHome, ".orca/bots/fixture");
  mkdirSync(project, { recursive: true });
  mkdirSync(root, { recursive: true });

  const journal = new DatabaseSync(join(root, "agent-session-domain.db"));
  const items = new DatabaseSync(join(root, "bot-items.sqlite"));

  const chat = "12345678-1234-1234-1234-123456789abc",
    uploadId = "12345678-1234-1234-1234-123456789def";
  journal.exec(`CREATE TABLE agent_session_records(session_id,record_json);
    CREATE TABLE agent_session_attachment_claims(upload_id,session_id,claimed_at);
    CREATE TABLE journal_submission_attempts(session_id,epoch,item_id,message_id,current,dispatch_state,admitted_personal,recovered,queued,signed_out,submitted_at,payload_json,codex_thread_id,codex_turn_id);
    CREATE TABLE journal_items(session_id,epoch,item_id,root,hidden,message_role,payload_json);`);
  items.exec(`CREATE TABLE items(uid,owner_bot_id,chat_id,status);
    CREATE TABLE item_events(id,item_uid,created_at,kind,actor,data);`);

  journal.prepare("INSERT INTO agent_session_records VALUES (?,?)").run(
    chat,
    JSON.stringify({
      provider: "qoder",
      launchDirectory: project,
      location: { executionHostId: "local", workspaceKind: "folder" },
      providerHandleChain: [{ handle: { agent: "qoder", nativeId: "sample-session" } }],
    }),
  );
  journal
    .prepare(
      "INSERT INTO journal_submission_attempts VALUES (?,1,1,'unique',1,'accepted',1,0,0,0,?,?,NULL,NULL)",
    )
    .run(chat, Date.now(), JSON.stringify({ origin: "client", source: { kind: "user" } }));
  journal.prepare("INSERT INTO journal_items VALUES (?,1,1,1,0,'user',?)").run(
    chat,
    JSON.stringify({
      body: { typedBy: { by: "device", own: true }, blocks: [{ type: "text", text }] },
    }),
  );
  const hooks = JSON.parse(readFileSync(join(userHome, ".qoder/settings.json"), "utf8")).hooks;
  run(
    hooks.UserPromptSubmit[0].hooks[0].command.split(" ").slice(1),
    {
      cwd: project,
      session_id: "sample-session",
      hook_event_name: "UserPromptSubmit",
      prompt: text,
    },
    project,
  );
  await tick();
  assert.equal(rows("ownerProof").length, 1);
  assert.equal(rows("orcaSince").length, 1);
  const folder = join(root, "agent-session-attachments", uploadId);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "result.html");
  writeFileSync(file, "<h1>Approved report</h1><table><tr><td>Item</td><td>42</td></tr></table>");
  items.prepare("INSERT INTO items VALUES (1,'bot',?,'done')").run(chat);
  const at = Date.now();
  items
    .prepare("INSERT INTO item_events VALUES (1,1,?,'commented',?,?)")
    .run(
      at,
      JSON.stringify({ kind: "bot", botId: "bot", chatId: chat }),
      JSON.stringify({ text: file }),
    );

  journal
    .prepare("INSERT INTO agent_session_attachment_claims VALUES (?,?,?)")
    .run(uploadId, chat, at);
  await tick();
  await tick();
  const jobs = rows("job");
  console.log(
    "synthetic receipts",
    jobs.map((job) => [job.action, job.state, job.receipt?.state]),
  );
  assert.equal(rows("projection").length, 1);
  for (const action of ["messages", "knowledge"])
    assert.equal(
      jobs.filter(
        (job) => job.action === action && job.state === "done" && job.receipt?.state === "done",
      ).length,
      1,
    );
  assert.equal(jobs.length, 2);
  journal.close();
  items.close();
  store.close();
} finally {
  if (service?.exitCode === null) service.kill();
  rmSync(userHome, { recursive: true, force: true });
}
