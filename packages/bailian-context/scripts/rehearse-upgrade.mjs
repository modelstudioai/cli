import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  renameSync,
  symlinkSync,
  readdirSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";

const root = mkdtempSync(join(tmpdir(), "dream-switch-"));
const home = join(root, "synthetic");
const env = { HOME: root, PATH: process.env.PATH, NODE_NO_WARNINGS: "1" };
const [installed, service, candidate] = process.argv.slice(2).map((path) => resolve(path));
const hash = (value) => createHash("sha256").update(value).digest("hex");
const fingerprint = (dir) => hash(readFileSync(join(dir, "pctx.mjs")));
const old = fingerprint(installed),
  next = fingerprint(candidate);
assert.equal(old, fingerprint(service));
assert.notEqual(old, next);
console.log(root, old, next);
symlinkSync(resolve("node_modules"), join(root, "node_modules"));
for (const [label, source] of [
  ["oldcli", installed],
  ["oldserver", service],
  ["new", candidate],
]) {
  cpSync(source, join(root, label), { recursive: true });
  assert.equal(fingerprint(join(root, label)), label === "new" ? next : old);
}
const roles = ["cli", "server"];
function switchBoth(upgrade) {
  for (const role of roles) {
    const link = join(root, role);
    symlinkSync(join(root, upgrade ? "new" : "old" + role), link + ".next");
    renameSync(link + ".next", link);
    assert.equal(fingerprint(link), upgrade ? next : old);
  }
}
const guard =
  'globalThis.fetch=async(url)=>{if(String(url)!=="http://127.0.0.1:4321/health")console.error("BLOCKED_REQUEST");throw Error("offline")};';
const args = (role, command) => [
  "--import",
  "data:text/javascript," + encodeURIComponent(guard),
  join(root, role, "pctx.mjs"),
  ...command.split(" "),
  "--home",
  home,
  "--json",
];
function run(command) {
  const result = spawnSync(process.execPath, args("cli", command), {
    env,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /BLOCKED_REQUEST/);
  return JSON.parse(result.stdout);
}
async function boot(fail = false) {
  const child = spawn(
    process.execPath,
    args("server", "serve --foreground --host 127.0.0.1 --port 0"),
    { env },
  );
  let log = "";
  child.stderr.on("data", (chunk) => (log += chunk));
  try {
    const [line] = await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
    const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(url, log);
    const health = await (await fetch(url + "/health")).json();
    assert.equal(health.ok, true);
    assert.equal(health.pid, child.pid);
    console.log(url, child.pid);
    await wait(2600);
    if (fail) throw Error("injected post-health failure");
  } finally {
    const stopped = once(child, "exit", { signal: AbortSignal.timeout(5000) });
    child.kill("SIGTERM");
    await stopped;
    assert.doesNotMatch(log, /BLOCKED_REQUEST/);
  }
}
switchBoth(false);
run("init --mode local");
run(
  "setup --mode manual --api-key fixture --workspace-id sandbox --category-id category --index-id kb --agent-id agent",
);
run("dream enable-cloud --knowledge");
const config = join(home, "config.json");
const original = JSON.parse(readFileSync(config));
// Current installers already set this field. Simulate a legacy ungranted fixture.
delete original.dream.chatSince;
writeFileSync(config, JSON.stringify(original));
assert.equal(original.dream.chatSince, undefined);
const databases = readdirSync(join(home, "v3"))
  .map((name) => join(home, "v3", name, "catalog.sqlite"))
  .filter(existsSync);
assert.equal(databases.length, 1);
const database = databases[0];
const db = new DatabaseSync(database);
const put = db.prepare("INSERT OR REPLACE INTO records VALUES(?,?,?)");
for (const state of ["unknown", "done"]) {
  const receipt = { state, ids: [state + "-id"] };
  put.run(
    "job",
    state,
    JSON.stringify({
      key: state,
      state,
      action: "knowledge",
      target: original.dream.autoKnowledge.target,
      source: "test",
      attempts: 1,
      receipt,
    }),
  );
  put.run("receipt", state, JSON.stringify({ receipt }));
}
for (const name of ["dreamDiscovery", "dreamCompleted"]) put.run("cursor", name, "17");
db.close();
function snapshot() {
  const current = new DatabaseSync(database, { readOnly: true });
  try {
    return current
      .prepare(
        "SELECT * FROM records WHERE kind IN ('job','receipt','cursor','settings') ORDER BY kind,id",
      )
      .all();
  } finally {
    current.close();
  }
}
function verify() {
  assert.deepEqual(JSON.parse(readFileSync(config)), original);
  assert.deepEqual(snapshot(), baseline);
}
let baseline = snapshot();
await boot();
verify();
switchBoth(true);
assert.equal(run("privacy show").version, 0);
for (const source of ["dingtalk.group", "dingtalk.direct"]) {
  assert.equal(run("sources list").effective.find((row) => row.source === source).dream, "off");
}
run("sources set dingtalk.direct --collect off --sync off --dream off");
assert.deepEqual(
  snapshot().filter((row) => row.kind !== "settings"),
  baseline,
);
baseline = snapshot();
const revoked = JSON.parse(baseline.find((row) => row.kind === "settings").value);
assert.equal(revoked.sources["dingtalk.direct"].collect, false);
assert.equal(revoked.privacy.semantic, false);
assert.equal(revoked.privacy.syncPrivate, false);
await assert.rejects(boot(true), /injected post-health failure/);
verify();
switchBoth(false);
// Old builds do not enforce the new policy. Roll back offline only.
await boot();
verify();
switchBoth(true);
await boot();
assert.equal(run("privacy show").version, revoked.version);
assert.equal(
  run("sources list").effective.find((row) => row.source === "dingtalk.direct").collect,
  false,
);
run("dream --if-due");
verify();
console.log(
  "PASS 4 boots, unchanged config, revoked source, cursors and receipts, no business fetch attempts",
);
