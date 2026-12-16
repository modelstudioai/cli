import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { requireRecovery } from "./repository-ledger.mjs";
import { ALL_PACKAGES } from "../lib/packages.mjs";

const workflow = (name) =>
  parse(
    readFileSync(new URL("../../../.github/workflows/" + name + ".yml", import.meta.url), "utf8"),
  );
const guard = new URL("./repository-ledger.mjs", import.meta.url).href;
test("real read-only admission against isolated GitHub responses", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "manual-window-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sha = "1".repeat(40),
    root = "2".repeat(40);
  const cmd = join(dir, "gh");
  writeFileSync(
    cmd,
    `#!/usr/bin/env node
const a=process.argv.slice(2),p=a.at(-1),e=process.env;
if(e.FAIL_API)process.exit(1);
if(p.includes("matching-refs/tags/release-control/activated"))console.log(JSON.stringify(e.VIRGIN?[]:[{ref:"refs/tags/release-control/activated",object:{type:"commit",sha:e.MARKER||e.RELEASE_LEDGER_ROOT}}]));
else if(p.includes("matching-refs"))console.log(JSON.stringify(e.MISSING||e.VIRGIN?[]:[{ref:"refs/heads/release-control/prepared-ledger",object:{sha:e.HEAD}}]));
else if(p.includes("git/commits"))console.log(JSON.stringify({message:"prepared release state v1\\n"+e.STATE}));
else if(p.endsWith("heads/feat/tts-training"))console.log(JSON.stringify({object:{sha:e.FEATURE}}));
else if(p.endsWith("heads/main"))console.log(JSON.stringify({object:{sha:e.MAIN}}));
else process.exit(1);`,
  );
  chmodSync(cmd, 0o755);
  const base = {
    ...process.env,
    PATH: dir + ":" + process.env.PATH,
    MAIN: sha,
    GITHUB_SHA: sha,
    GITHUB_REF: "refs/heads/main",
    GITHUB_REPOSITORY: "modelstudioai/cli",
    RELEASE_LEDGER_ROOT: root,
    HEAD: root,
    RELEASE_ENTRY: "",
  };
  const run = (extra, op = "manual") =>
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import {checkManualWindow} from "${guard}";checkManualWindow("${op}")`,
      ],
      { env: { ...base, ...extra } },
    ).status;
  assert.equal(run({}), 0);
  const feature = { GITHUB_REF: "refs/heads/feat/tts-training", FEATURE: sha, MAIN: root };
  const channel = (extra) => run({ ...feature, ...extra }, "manual-channel");
  const both = {
    RELEASE_ENTRY: "manual",
    AGENT_RELEASE_WITH_PUBLISH: "true",
    AGENT_RELEASE_LIVE_ENABLED: "true",
  };
  assert.equal(channel(both), 0);
  assert.equal(run(both), 0);
  assert.equal(channel({}), 0);
  assert.equal(channel({ VIRGIN: "1", RELEASE_LEDGER_ROOT: "" }), 0);
  assert.equal(run({}, "manual-channel"), 0);
  assert.notEqual(run(feature), 0);
  assert.notEqual(run({ ...feature, RELEASE_ENTRY: "maintenance" }, "maintenance"), 0);
  for (const extra of [
    { FEATURE: root, MAIN: sha },
    { GITHUB_REF: "refs/tags/feat" },
    { GITHUB_REF: "refs/pull/123/merge" },
    { RELEASE_ENTRY: "prepared" },
    { RELEASE_ENTRY: "maintenance" },
    { MISSING: "1" },
    { FAIL_API: "1" },
  ])
    assert.notEqual(channel(extra), 0);
  assert.equal(run({ VIRGIN: "1", RELEASE_LEDGER_ROOT: "" }), 0);
  assert.notEqual(
    run({ VIRGIN: "1", RELEASE_LEDGER_ROOT: "", RELEASE_ENTRY: "maintenance" }, "maintenance"),
    0,
  );
  assert.notEqual(run({ MARKER: "f".repeat(40) }), 0);
  assert.notEqual(run({ MISSING: "1", MARKER: root, RELEASE_LEDGER_ROOT: "" }), 0);
  assert.equal(run({ RELEASE_ENTRY: "maintenance" }, "maintenance"), 0);
  for (const extra of [
    { HEAD: "3".repeat(40), STATE: "{}" },
    { MISSING: "1" },
    { MAIN: root },
    { GITHUB_REF: "refs/tags/old" },
    { RELEASE_ENTRY: "prepared" },
    { RELEASE_ENTRY: "maintenance" },
    { RELEASE_LEDGER_ROOT: "" },
    { FAIL_API: "1" },
  ])
    assert.notEqual(run(extra), 0);
  for (const mode of ["stable", "channel"]) {
    const version = mode === "stable" ? "2.1.0" : "0.0.0-beta-abcdef1-202612100000",
      distTag = mode === "stable" ? "latest" : "beta";
    const state = {
      id: { mode, version, distTag, generation: 1, source: sha, digest: "a".repeat(64) },
      done: true,
      github: true,
      oss: { complete: true, execution: "1/1" },
      grants: {},
    };
    for (const { name } of ALL_PACKAGES) {
      const key = "npm/" + name + "/" + distTag;
      state.grants[key] = { key, expected: version, execution: "1/1" };
    }
    const args = () => ({ HEAD: "3".repeat(40), STATE: JSON.stringify({ state }) });
    assert.equal(run(args()), 0);
    assert.equal(channel(args()), 0);
    state.done = false;
    assert.notEqual(channel({ ...args(), ...both }), 0);
    assert.notEqual(run({ ...args(), ...both }), 0);
    assert.notEqual(channel(args()), 0);
    for (const op of ["manual", "maintenance"])
      assert.notEqual(run({ ...args(), RELEASE_ENTRY: op }, op), 0);
    state.done = true;
    delete state.grants[Object.keys(state.grants)[0]];
    assert.notEqual(run(args()), 0);
  }
});
test("destructive cleanup verifies quiet window before joining the common writer group", (t) => {
  const w = workflow("cleanup-npm-tags");
  assert.equal(w.concurrency, undefined);
  assert.equal(w.jobs.cleanup.needs, "admit");
  const step = w.jobs.admit.steps[0],
    dir = mkdtempSync(join(tmpdir(), "cleanup-admit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "gh"),
    '#!/bin/sh\ncase "$*" in *"$BLOCK"*) echo "$COUNT"; exit "$CODE";; *) echo 0;; esac\n',
  );
  chmodSync(join(dir, "gh"), 0o755);
  const run = (extra) =>
    spawnSync("bash", ["-e", "-c", step.run], {
      env: {
        ...process.env,
        PATH: dir + ":" + process.env.PATH,
        GITHUB_REPOSITORY: "modelstudioai/cli",
        GITHUB_REF: "refs/heads/main",
        RELEASE_ENTRY: "maintenance",
        BLOCK: "never",
        COUNT: "1",
        CODE: "0",
        ...extra,
      },
    }).status;
  assert.equal(run({}), 0);
  for (const status of ["queued", "pending", "requested", "waiting", "in_progress"])
    for (const name of ["publish.yml", "deliver-prepared.yml", "449307198"])
      assert.notEqual(run({ BLOCK: name + "/runs?status=" + status + "&" }), 0);
  for (const extra of [
    { RELEASE_ENTRY: "prepared" },
    { BLOCK: "runs?", COUNT: "null" },
    { BLOCK: "runs?", CODE: "1" },
    { GITHUB_REF: "refs/tags/old" },
  ])
    assert.notEqual(run(extra), 0);
  for (const group of [
    w.jobs.cleanup.concurrency,
    ...["publish", "deliver-prepared"].map((n) => workflow(n).concurrency),
  ]) {
    assert.match(group.group, /release-prepared-writers/);
    assert.equal(group["cancel-in-progress"], false);
  }
  for (const mode of ["stable", "channel"]) {
    const step = workflow("publish").jobs["publish-" + mode].steps.at(-1);
    assert.equal(step.env.RELEASE_ENFORCE_OWNERSHIP, "true");
    const script = readFileSync(new URL("../publish-" + mode + ".mjs", import.meta.url), "utf8");
    const operation = mode === "channel" ? "manual-channel" : "manual";
    assert.ok(script.includes('checkManualWindow("' + operation + '");\n    claimRelease'));
    const publish = workflow("publish");
    const refCheck =
      mode === "channel" ? "github.ref_type == 'branch'" : "github.ref == 'refs/heads/main'";
    assert.ok(publish.jobs["publish-" + mode].if.includes(refCheck));
    assert.ok(publish.concurrency.group.includes(refCheck));
  }
});

for (const mode of ["stable", "channel"])
  test(mode + " recovery after main advances only for the original unfinished generation", () => {
    const id = {
      source: "a".repeat(40),
      generation: 5,
      mode,
      version: mode === "stable" ? "2.1.0" : "0.0.0-beta-aaaaaaa-202612100000",
    };
    const binding = {
      pr: 41,
      commit: "b".repeat(40),
      reviewId: 13,
      artifactId: 8,
      artifactDigest: "sha256:" + "c".repeat(64),
      runId: 77,
      attempt: 2,
    };
    const state = { id, done: false, approval: binding },
      ahead = () => ({ status: "ahead", merge_base_commit: { sha: id.source } });
    requireRecovery(state, id, binding, ahead);
    for (const changed of [
      null,
      { ...state, done: true },
      { ...state, id: { ...id, generation: 6 } },
      { ...state, approval: { ...binding, attempt: 1 } },
      { ...state, approval: { ...binding, commit: "d".repeat(40) } },
    ])
      assert.throws(() => requireRecovery(changed, id, binding, ahead));
    for (const lineage of [
      { status: "diverged", merge_base_commit: { sha: id.source } },
      { status: "ahead", merge_base_commit: { sha: "d".repeat(40) } },
    ])
      assert.throws(() => requireRecovery(state, id, binding, () => lineage));
  });

test("ledger uses the App only for state mutations and propagates a rejected conditional update", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-writer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = "1".repeat(40);
  const cmd = join(dir, "gh");
  writeFileSync(
    cmd,
    `#!/usr/bin/env node
const assert=require("node:assert/strict");
const [,,method,path]=process.argv.slice(2);
const root=process.env.RELEASE_LEDGER_ROOT;
assert.equal(process.env.GH_TOKEN,method==="GET"?"ordinary":"app");
if (path.includes("matching-refs/")) console.log(JSON.stringify([{ref:"refs/"+path.split("matching-refs/")[1],object:{sha:root,type:"commit"}}]));
else if(method==="GET")console.log(JSON.stringify({tree:{sha:root}}));
else {
 const body=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
 if(method==="POST"){assert.deepEqual(body.parents,[root]);console.log(JSON.stringify({sha:"2".repeat(40)}));}
 else {
 assert.equal(method,"PATCH");
 assert.equal(path,"repos/example/test/git/refs/heads/release-control/prepared-ledger");
 assert.deepEqual(body,{sha:"2".repeat(40),force:false});
 if(process.env.CONFLICT==="yes")process.exit(1);
 console.log("{}");
 }
}`,
    { mode: 0o755 },
  );
  for (const conflict of ["no", "yes"]) {
    const run = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import {repositoryLedger} from "${guard}";repositoryLedger("example/test","app").change(()=>({done:false}));`,
      ],
      {
        env: {
          PATH: dir + ":" + process.env.PATH,
          RELEASE_LEDGER_ROOT: root,
          GH_TOKEN: "ordinary",
          CONFLICT: conflict,
        },
        encoding: "utf8",
      },
    );
    assert.equal(run.status, conflict === "yes" ? 1 : 0, run.stderr);
  }
});

test("coexistence preserves manual Publish and only admits live Agent handoff and its repair", () => {
  const start = workflow("agent-release-start"),
    prep = workflow("prepare-release"),
    delivery = workflow("deliver-prepared");
  const optIn =
    "(vars.RELEASE_ENTRY == 'manual' && vars.AGENT_RELEASE_WITH_PUBLISH == 'true' && vars.AGENT_RELEASE_LIVE_ENABLED == 'true')";
  const agentOnly =
    "(github.event_name == 'repository_dispatch' && github.event.action == 'agent-release-live' || github.event_name == 'workflow_dispatch' && inputs.approval_source == 'agent')";
  const effective = (condition) => "${{ " + condition + " && 'prepared' || vars.RELEASE_ENTRY }}";
  assert.equal(start.env.RELEASE_ENTRY, effective(optIn));
  assert.equal(prep.jobs.admission.steps.at(-1).env.RELEASE_ENTRY, effective(optIn));
  assert.ok(prep.jobs.admission.if.includes(optIn));
  const permitted = optIn + " && " + agentOnly;
  assert.equal(delivery.env.RELEASE_WINDOW, "${{ vars.RELEASE_ENTRY }}");
  assert.equal(delivery.env.RELEASE_ENTRY, effective(permitted));
  assert.ok(delivery.concurrency.group.includes(permitted));
  assert.ok(delivery.jobs.reconcile.if.includes(permitted));
  for (const job of Object.values(delivery.jobs))
    for (const step of job.steps ?? []) assert.equal(step.env?.RELEASE_ENTRY, undefined);
  for (const mode of ["stable", "channel"]) {
    const pub = workflow("publish");
    assert.ok(pub.jobs["publish-" + mode].if.includes("vars.RELEASE_ENTRY == 'manual'"));
    assert.ok(pub.concurrency.group.includes("vars.RELEASE_ENTRY == 'manual'"));
  }
});

void test("fresh writers require both native runners on the dispatched commit", () => {
  const native = workflow("release-memory-sync");
  assert.deepEqual(Object.keys(native.on), ["workflow_call"]);
  assert.deepEqual(native.permissions, { contents: "read" });
  for (const platform of ["macos", "windows"]) {
    const job = native.jobs[platform];
    assert.equal(job["runs-on"], platform + "-latest");
    assert.equal(job.steps[0].with.ref, "${{ github.sha }}");
    assert.equal(job.steps[0].with["persist-credentials"], false);
    assert.ok(
      job.steps.some((step) => /memory-sync.test.ts .*memory-sync.e2e.test.ts/.test(step.run)),
    );
    assert.equal(job.steps.at(-1).id, "verify");
    assert.equal(job.outputs.source, "${{ steps.verify.outputs.source }}");
  }
  const commands = native.jobs.windows.steps.map((step) => step.run).join("\n");
  assert.match(commands, /pack --pack-destination/);
  assert.match(commands, /smoke-memory-package.mjs/);
  assert.match(commands, /--file \$unc/);
  assert.equal(
    native.on.workflow_call.outputs.source.value,
    "${{ jobs.macos.outputs.source == github.sha && jobs.windows.outputs.source == github.sha && github.sha || '' }}",
  );
  const publish = workflow("publish").jobs;
  const delivery = workflow("deliver-prepared").jobs;
  for (const jobs of [publish, delivery]) {
    const gate = jobs["memory-sync"];
    assert.equal(gate.uses, "./.github/workflows/release-memory-sync.yml");
    assert.deepEqual(gate.permissions, { contents: "read" });
    assert.equal(gate.secrets, undefined);
  }
  const proof =
    "needs.memory-sync.result == 'success' && needs.memory-sync.outputs.source == github.sha";
  for (const writer of [publish["publish-stable"], publish["publish-channel"], delivery.claim]) {
    assert.equal(writer.needs, "memory-sync");
    assert.ok(writer.if.includes(proof));
  }
  assert.equal(
    delivery.claim.if,
    "!cancelled() && ((inputs.destination == 'all' && " +
      proof +
      ") || (inputs.destination != 'all' && inputs.destination != 'reconcile-oss' && needs.memory-sync.result == 'skipped'))",
  );
});
