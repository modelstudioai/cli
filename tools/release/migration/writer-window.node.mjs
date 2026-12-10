import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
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
if(p.includes("matching-refs"))console.log(JSON.stringify(e.MISSING?[]:[{ref:"refs/heads/release-control/prepared-ledger",object:{sha:e.HEAD}}]));
else if(p.includes("git/commits"))console.log(JSON.stringify({message:"prepared release state v1\\n"+e.STATE}));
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
    state.done = false;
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
    for (const name of ["publish", "deliver-prepared", "reconcile-prepared-oss"])
      assert.notEqual(run({ BLOCK: name + ".yml/runs?status=" + status + "&" }), 0);
  for (const extra of [
    { RELEASE_ENTRY: "prepared" },
    { BLOCK: "runs?", COUNT: "null" },
    { BLOCK: "runs?", CODE: "1" },
    { GITHUB_REF: "refs/tags/old" },
  ])
    assert.notEqual(run(extra), 0);
  for (const group of [
    w.jobs.cleanup.concurrency,
    ...["publish", "deliver-prepared", "reconcile-prepared-oss"].map(
      (n) => workflow(n).concurrency,
    ),
  ]) {
    assert.match(group.group, /release-prepared-writers/);
    assert.equal(group["cancel-in-progress"], false);
  }
  for (const mode of ["stable", "channel"]) {
    const step = workflow("publish").jobs["publish-" + mode].steps.at(-1);
    assert.equal(step.env.RELEASE_ENFORCE_OWNERSHIP, "true");
    const script = readFileSync(new URL("../publish-" + mode + ".mjs", import.meta.url), "utf8");
    assert.match(script, /checkManualWindow\("manual"\);\s*claimRelease/);
  }
});
