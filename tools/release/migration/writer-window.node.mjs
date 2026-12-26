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
  const cleanup = (extra) => run({ ...both, ...extra }, "cleanup");
  assert.equal(cleanup({}), 0);
  assert.equal(cleanup({ RELEASE_ENTRY: "maintenance" }), 0);
  for (const extra of [
    feature,
    { RELEASE_ENTRY: "" },
    { RELEASE_ENTRY: "prepared" },
    { VIRGIN: "1", RELEASE_LEDGER_ROOT: "" },
    { MAIN: root },
    { MISSING: "1" },
  ])
    assert.notEqual(cleanup(extra), 0);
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
    assert.equal(cleanup(args()), 0);
    state.done = false;
    assert.notEqual(cleanup(args()), 0);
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
  const inputs = w.on.workflow_dispatch.inputs;
  assert.equal(inputs.dry_run.default, true);
  assert.equal(inputs.bailian_memo_dsh.default, false);
  const clean = w.jobs.cleanup.steps.at(-1);
  for (const { name } of ALL_PACKAGES) {
    const input = name.replaceAll("-", "_");
    assert.equal(inputs[input].description, name);
    assert.ok(Object.values(clean.env).includes("${{ inputs." + input + " }}"));
  }
  assert.equal(w.jobs.cleanup.concurrency.queue, "max");
  assert.match(w.jobs.cleanup.concurrency.group, /!inputs.dry_run && 'release-prepared-writers'/);
  assert.ok(
    w.jobs.cleanup.steps.some(
      (step) =>
        step.if === "inputs.dry_run == false" && step.run.includes('checkManualWindow("cleanup")'),
    ),
  );
  const step = w.jobs.admit.steps[0],
    dir = mkdtempSync(join(tmpdir(), "cleanup-admit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "gh"),
    `#!/bin/sh
case "$*" in
  *"api --method GET repos/modelstudioai/cli/actions/runs?status="*) ;;
  *) exit 1;;
esac
case "$*" in
  *"$BLOCK"*)
    if [ -n "$FIRST" ] && [ ! -e "$SEEN" ]; then
      touch "$SEEN"
      echo "$FIRST"
    else
      echo "$RESPONSE"
    fi
    exit "$CODE";;
  *) echo '{"total_count":0,"workflow_runs":[]}';;
esac
`,
  );
  chmodSync(join(dir, "gh"), 0o755);
  writeFileSync(join(dir, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const run = (extra) =>
    spawnSync("bash", ["-e", "-c", step.run], {
      env: {
        ...process.env,
        PATH: dir + ":" + process.env.PATH,
        GITHUB_REPOSITORY: "modelstudioai/cli",
        GITHUB_REF: "refs/heads/main",
        RELEASE_ENTRY: "maintenance",
        BLOCK: "never",
        FIRST: "",
        SEEN: join(mkdtempSync(join(dir, "read-")), "seen"),
        RESPONSE: "null",
        CODE: "0",
        ...extra,
      },
    }).status;
  assert.equal(run({}), 0);
  assert.equal(run({ RELEASE_ENTRY: "manual" }), 0);
  assert.notEqual(run({ RELEASE_ENTRY: "" }), 0);
  const active = (workflow_id, name = "ci", total_count = 1) =>
    JSON.stringify({
      total_count,
      workflow_runs: [{ workflow_id, path: ".github/workflows/" + name + ".yml" }],
    });
  assert.equal(run({ BLOCK: "runs?", RESPONSE: active(42) }), 0);
  // When a job leaves queued, GitHub can update the list before the count.
  const transient = {
    RELEASE_ENTRY: "manual",
    BLOCK: "status=queued&",
    FIRST: '{"total_count":1,"workflow_runs":[]}',
    RESPONSE: '{"total_count":0,"workflow_runs":[]}',
  };
  assert.equal(run(transient), 0);
  assert.equal(
    run({
      ...transient,
      BLOCK: "status=in_progress&",
      FIRST: active(42, "ci", 0),
      RESPONSE: active(42),
    }),
    0,
  );
  assert.notEqual(run({ ...transient, RESPONSE: active(1, "publish") }), 0);
  for (const FIRST of [
    active(1, "publish", 2),
    '{"total_count":101,"workflow_runs":[]}',
    '{"total_count":1,"workflow_runs":[{}]}',
    "null",
  ])
    assert.notEqual(run({ ...transient, FIRST }), 0);

  for (const status of ["queued", "pending", "requested", "waiting", "in_progress"])
    for (const RESPONSE of [
      active(1, "publish"),
      active(2, "prepare-release"),
      active(449307195),
      active(449307198),
    ])
      assert.notEqual(run({ BLOCK: "runs?status=" + status + "&", RESPONSE }), 0);
  for (const extra of [
    { RELEASE_ENTRY: "prepared" },
    { BLOCK: "runs?", RESPONSE: "null" },
    { BLOCK: "runs?", RESPONSE: '{"total_count":2,"workflow_runs":[]}' },
    { BLOCK: "runs?", RESPONSE: '{"total_count":1,"workflow_runs":[{}]}' },
    { BLOCK: "runs?", CODE: "1", RESPONSE: '{"total_count":0,"workflow_runs":[]}' },
    { GITHUB_REF: "refs/tags/old" },
  ])
    assert.notEqual(run(extra), 0);
  for (const group of [w.jobs.cleanup.concurrency, workflow("publish").concurrency]) {
    assert.match(group.group, /release-prepared-writers/);
    assert.equal(group["cancel-in-progress"], false);
  }
  const publish = workflow("publish");
  const channel = publish.jobs["publish-channel"];
  assert.equal(channel.steps.at(-1).env.RELEASE_ENFORCE_OWNERSHIP, "true");
  assert.match(
    readFileSync(new URL("../publish-channel.mjs", import.meta.url), "utf8"),
    /checkManualWindow\("manual-channel"\);\s+claimRelease/,
  );
  assert.equal(channel.steps.at(-1).env.RELEASE_CHANNEL, "${{ inputs.channel }}");
  assert.match(publish.jobs["channel-unavailable"].if, /inputs.mode == 'beta 版'/);
  for (const expr of [channel.if, publish.concurrency.group]) {
    assert.match(expr, /github.ref_type == 'branch'/);
    assert.match(expr, /inputs.mode == 'beta 版'/);
    assert.match(expr, /vars.RELEASE_ENTRY == 'manual'/);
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

test("one Publish entry, with separate agent opt-in and unchanged manual channel ownership", () => {
  const pub = workflow("publish");
  assert.equal(pub.jobs["publish-stable"], undefined);
  assert.equal(pub.jobs["publish-channel"].env.RELEASE_ENTRY, "${{ vars.RELEASE_ENTRY }}");
  assert.deepEqual(pub.on.workflow_dispatch.inputs.mode.options, [
    "beta 版",
    "正式版",
    "大版本（需开源审批）",
    "pctx-artifacts",
  ]);
  assert.deepEqual(Object.keys(pub.on.workflow_dispatch.inputs), ["mode", "channel", "repair"]);
  assert.match(
    pub.env.RELEASE_ENTRY,
    /vars.RELEASE_ENTRY == 'manual' && vars.AGENT_RELEASE_WITH_PUBLISH == 'true'/,
  );
  assert.match(pub.env.RELEASE_ENTRY, /vars.AGENT_RELEASE_LIVE_ENABLED == 'true'/);
  assert.match(pub.concurrency.group, /inputs.mode == '正式版' && inputs.repair != ''/);
  assert.match(pub.concurrency.group, /github.event.action == 'agent-release-live'/);
  assert.match(pub.jobs.plan.if, /github.ref == 'refs\/heads\/main'/);
  assert.match(pub.jobs.plan.if, /inputs.mode == '正式版'/);
  assert.match(
    pub.env.AGENT_START_MODE,
    /inputs.mode == '正式版' .*inputs.mode == '大版本（需开源审批）'.*inputs.repair == '' && 'live'/,
  );
  assert.equal(pub.on.workflow_call, undefined);
  assert.ok(pub.on.repository_dispatch.types.includes("agent-release-live"));
});

void test("actual Publish input guard accepts both stable choices only on enabled main without a channel", () => {
  const jobs = workflow("publish").jobs;
  const run = (mode, overrides = {}) =>
    spawnSync("bash", ["-c", jobs["validate-entry"].steps[0].run], {
      env: {
        GITHUB_REPOSITORY: "modelstudioai/cli",
        GITHUB_REF: "refs/heads/main",
        GITHUB_EVENT_NAME: "workflow_dispatch",
        RELEASE_AUTOMATION_ENABLED: "true",
        AGENT_RELEASE_LIVE_ENABLED: "true",
        RELEASE_ENTRY: "prepared",
        FC: "https://fixture.invalid",
        MODE: mode,
        CHANNEL: "",
        ...overrides,
      },
    }).status;
  for (const mode of ["正式版", "大版本（需开源审批）"]) {
    assert.equal(run(mode), 0);
    for (const overrides of [
      { CHANNEL: "mcp" },
      { GITHUB_REF: "refs/heads/feature" },
      { AGENT_RELEASE_LIVE_ENABLED: "false" },
      { FC: "" },
    ])
      assert.notEqual(run(mode, overrides), 0);
  }
  assert.notEqual(run("major"), 0);
});
