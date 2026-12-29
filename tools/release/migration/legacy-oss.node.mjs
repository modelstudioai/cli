import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matrixAssetNames } from "../lib/binary-build.mjs";
import { publishCdn, previousPointers } from "./stable-pointers.mjs";
import { deliverLegacyOss } from "./legacy-oss.mjs";
import { begin, reserveOss, requireOssExecution, grantsFor } from "./repository-ledger.mjs";
import { validateSelection } from "./dispatch-policy.mjs";

for (const mode of ["stable", "channel"]) {
  for (const scenario of [
    "ok",
    "disabled",
    "offline preflight",
    "dry-run",
    "lost prepare",
    "ambiguous tickets",
    "partial PUT",
    "lost finalize",
    "lost release finalize",
    ...(mode === "stable" ? ["unknown pointer", "older version"] : []),
  ]) {
    test(mode + " " + scenario, async (t) => {
      const bundle = mkdtempSync(join(tmpdir(), "legacy-client-"));
      t.after(() => rmSync(bundle, { recursive: true, force: true }));
      const version = mode === "stable" ? "2.0.1" : "0.0.0-beta-abcdef1-202612100000";
      const tag = "v" + version;
      const files = [...matrixAssetNames(version), "SHA256SUMS"];
      const pointer = mode === "stable" ? "latest.json" : "sync-release.json";
      mkdirSync(join(bundle, "native"));
      const body = { version };
      for (const file of files) writeFileSync(join(bundle, "native", file), file);
      writeFileSync(join(bundle, "native", pointer), JSON.stringify(body));
      for (const file of ["CHANGELOG.md", "CHANGELOG.zh.md"])
        writeFileSync(join(bundle, file), file);
      const env = {
        FC_TRIGGER_URL: ["disabled", "offline preflight"].includes(scenario)
          ? ""
          : "https://fc.invalid",
        FC_RELEASE_AUDIENCE: "lab",
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture",
        ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.invalid/token",
      };
      for (const [key, value] of Object.entries(env)) {
        const before = process.env[key];
        process.env[key] = value;
        t.after(() =>
          before === undefined ? delete process.env[key] : (process.env[key] = before),
        );
      }
      let oidc = 0;
      const calls = [],
        put = [],
        expected = new Map();
      t.mock.method(globalThis, "fetch", async (url, req) => {
        if (url === "https://oidc.invalid/token?audience=lab") {
          assert.equal(req.headers.Authorization, "bearer fixture");
          return Response.json({ value: "proof-" + ++oidc });
        }
        if (req.method === "PUT") {
          assert.equal(req.redirect, "error");
          const slot = expected.get(url);
          assert.deepEqual(req.headers, { "Content-Type": slot.contentType });
          assert.equal(req.body.toString(), slot.bytes);
          put.push(slot.key);
          if (scenario === "partial PUT" && slot.name === "CHANGELOG.zh.md")
            throw TypeError("fetch failed");
          return new Response();
        }
        assert.equal(req.method, "POST");
        assert.equal(req.headers.Authorization, "Bearer proof-" + oidc);
        const data = JSON.parse(req.body);
        calls.push(data);
        if (url === "https://fc.invalid/release-prepare") {
          if (scenario === "lost prepare") throw TypeError("fetch failed");
          const prefix = calls.length === 1 ? "static" : "release";
          const names =
            prefix === "static"
              ? ["CHANGELOG.md", "CHANGELOG.zh.md"]
              : [...files.sort(), ...(mode === "channel" ? [pointer] : [])];
          assert.deepEqual(
            data.files.map((f) => f.name),
            names,
          );
          return Response.json({
            success: true,
            uploads: data.files.map((f) => {
              const expectedTag = prefix === "static" || f.name === pointer ? "" : tag;
              const contentType = f.name.endsWith(".md")
                ? "text/markdown; charset=utf-8"
                : f.name.endsWith(".zip")
                  ? "application/zip"
                  : f.name.endsWith(".gz")
                    ? "application/gzip"
                    : f.name.endsWith(".json")
                      ? "application/json"
                      : "application/octet-stream";
              assert.deepEqual(f, { name: f.name, tag: expectedTag, prefix, contentType });
              const key = [prefix, expectedTag, f.name].filter(Boolean).join("/");
              const putUrl = "https://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/" + key;
              expected.set(putUrl, {
                key,
                contentType,
                name: f.name,
                bytes: f.name === pointer ? JSON.stringify(body) : f.name,
              });
              return {
                key: scenario === "ambiguous tickets" ? "duplicate" : key,
                contentType,
                putUrl: putUrl.replace("https:", "http:"),
              };
            }),
          });
        }
        assert.equal(url, "https://fc.invalid/release-finalize");
        if (data.manifest) {
          assert.deepEqual(data, { files: [], manifest: { tag, body } });
          return Response.json(
            scenario === "unknown pointer"
              ? { success: true }
              : {
                  success: true,
                  manifestUpdated: scenario !== "older version",
                  latest: scenario === "older version" ? "v3.0.0" : tag,
                },
          );
        }
        for (const f of data.files)
          assert.deepEqual(f, {
            key: f.key,
            size: Buffer.byteLength(
              expected.get("https://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/" + f.key).bytes,
            ),
          });
        if (
          scenario === "lost finalize" ||
          (scenario === "lost release finalize" && calls.length === 4)
        )
          throw TypeError("fetch failed");
        return Response.json({ success: true });
      });
      const run = async () => {
        const dryRun = ["dry-run", "offline preflight"].includes(scenario);
        const plan = { version, tag, mode };
        await deliverLegacyOss(bundle, plan, dryRun);
        if (mode === "stable" && !dryRun) {
          assert.equal(calls.length, 4);
          const read = async () => Buffer.from('{"version":"2.0.0"}');
          await publishCdn(bundle, plan, { predecessor: await previousPointers(plan, read) }, read);
        }
      };
      if (["ok", "older version", "offline preflight", "dry-run"].includes(scenario)) await run();
      else await assert.rejects(run);
      const counts = {
        disabled: 0,
        "offline preflight": 0,
        "dry-run": 0,
        "lost prepare": 1,
        "ambiguous tickets": 1,
        "partial PUT": 1,
        "lost finalize": 2,
        "lost release finalize": 4,
      };
      assert.equal(calls.length, counts[scenario] ?? (mode === "stable" ? 5 : 4));
      if (scenario === "ambiguous tickets") assert.equal(put.length, 0);
      assert.equal(new Set(put).size, put.length);
      assert.equal(oidc, calls.length);
    });
  }
}
test("exclusive OSS execution, no selective repair, later generations blocked until completion", () => {
  const id = { generation: 3 },
    state = begin(null, id);
  assert.throws(() => reserveOss(state, id, "42/1"));
  state.github = true;
  reserveOss(state, id, "42/1");
  requireOssExecution(state, id, "42/1");
  for (const execution of ["42/2", "43/1"]) {
    assert.throws(() => reserveOss(state, id, execution));
    assert.throws(() => requireOssExecution(state, id, execution));
  }
  assert.throws(() => begin(state, { generation: 4 }));
  for (const dest of ["oss", "oss-once", "activate-oss"])
    assert.throws(() => validateSelection(dest, "all", "2.0.1"));
  state.oss.complete = true;
  assert.throws(() => requireOssExecution(state, id, "42/1"));
});
void test("npm grants bind predecessor, release and invocation; only the writer can issue", () => {
  const id = { generation: 1 };
  let state = begin(null, id);
  const ledger = { read: () => state, change: (fn) => (state = fn(structuredClone(state))) };
  const reserve = (phase, run, before) =>
    grantsFor(ledger, id, phase, run).reserve(id, "npm/pkg/latest", "2", before);
  reserve("npm-plan", "1/1", "1");
  assert.equal(reserve("npm-write", "1/1", "1").issue, true);
  assert.throws(() => reserve("npm-write", "1/2", "1"));
  assert.throws(() => reserve("npm-write", "1/1", "3"));
  assert.throws(() => reserve("npm-confirm", "1/1", "1"));
  assert.equal(reserve("npm-write", "2/1", "2").issue, false);
});
void test("one runner preserves delivery order, stops on failed writes and keeps a repair archive", async () => {
  const { parse } = await import("yaml");
  const { readFileSync } = await import("node:fs");
  const w = parse(
    readFileSync(new URL("../../../.github/workflows/publish.yml", import.meta.url), "utf8"),
  );
  assert.deepEqual(Object.keys(w.on.workflow_dispatch.inputs), ["mode", "channel", "repair"]);
  assert.equal(w.on.workflow_dispatch.inputs.repair.required, false);
  const jobs = w.jobs;
  const sequence = [
    "claim",
    "github",
    "github-pointer",
    "oss-reserve",
    "oss-once",
    "oss-confirm",
    "github-public",
    "npm-plan",
    "npm-write",
    "npm-confirm",
    "cdn",
    "complete",
  ];
  const delivery = jobs.delivery;
  const steps = delivery.steps;
  const controls = steps.filter((step) => step.run?.includes("migration/control.mjs"));
  assert.deepEqual(
    controls.map((step) => step.run.split(/\s+/)[2]),
    sequence,
  );
  assert.equal(delivery.needs, undefined);
  assert.equal(steps.filter((step) => step.uses?.startsWith("actions/checkout@")).length, 1);
  const upload = steps.filter((step) => step.uses?.startsWith("actions/upload-artifact@"));
  assert.equal(upload.length, 1);
  assert.equal(upload[0].with["retention-days"], 7);
  assert.equal(upload[0].if, "github.event_name == 'repository_dispatch'");
  assert.equal(steps.find((step) => step.id === "build").if, upload[0].if);
  assert.equal(controls.at(-1).name, "Confirm automatic delivery");
  assert.equal(controls.at(-1).env.FC_TRIGGER_URL, "${{ vars.FC_TRIGGER_URL }}");
  assert.match(controls.at(-1).if, /destination == 'sync-skills'/);
  assert.doesNotMatch(JSON.stringify(jobs["publish-channel"]), /sync-skills|control\.mjs complete/);
  const ordinary = parse(
    readFileSync(new URL("../../../.github/workflows/publish-skills.yml", import.meta.url), "utf8"),
  );
  assert.ok(ordinary.on.push.branches.includes("main"));
  assert.deepEqual(ordinary.on.push.paths, ["skills/**"]);
  assert.match(ordinary.jobs.poke.steps[0].run, /publish-skills\?repo=modelstudioai\/cli&branch=/);
  assert.equal(
    controls.find((step) => step.id === "npm_confirm").env.NPM_WRITE_EXECUTION,
    "${{ steps.npm.outputs.execution }}",
  );
  for (const step of controls) assert.doesNotMatch(step.if ?? "", /always\(|failure\(/);
  assert.deepEqual(
    Object.keys(jobs).filter((key) => jobs[key].permissions?.["id-token"] === "write"),
    ["publish-channel", "delivery"],
  );
  assert.equal(jobs["publish-channel"].environment, undefined);
  assert.ok(!jobs.prepare && !jobs.claim && !jobs.route && !jobs["npm-write"]);
});
test("workflow shell entry gates reject stale refs, missing FC, mode confusion and reruns", async () => {
  const { parse } = await import("yaml");
  const { readFileSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const jobs = (name) =>
    parse(
      readFileSync(new URL("../../../.github/workflows/" + name + ".yml", import.meta.url), "utf8"),
    ).jobs;
  const start = jobs("publish")["validate-entry"].steps[0].run;
  const delivery = jobs("publish");
  const admission = delivery.delivery.steps[0].run;
  const main = {
    GITHUB_REPOSITORY: "modelstudioai/cli",
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ATTEMPT: "1",
    RELEASE_ENTRY: "prepared",
    GITHUB_OUTPUT: "/dev/null",
    CHANNEL: "",
    REPAIR: "",
    AGENT_RELEASE_LIVE_ENABLED: "true",
    FC: "https://fc.invalid",
  };
  const run = (script, env) =>
    spawnSync("/bin/bash", ["-e", "-c", script], { env: { ...main, ...env } }).status === 0;
  const publish = {
    MODE: "正式版",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    RELEASE_AUTOMATION_ENABLED: "true",
  };
  const event = {
    AUTOMATION: "true",
    SENDER: "github-actions[bot]",
    GITHUB_EVENT_NAME: "repository_dispatch",
    RECEIPT_PR: "100",
    ACTION: "agent-release-live",
    ITEM: "all",
  };
  for (const [script, env] of [
    [start, publish],
    [admission, event],
  ]) {
    assert.ok(run(script, env));
    for (const override of [
      { FC: "" },
      { GITHUB_REF: "refs/heads/topic" },
      { AGENT_RELEASE_LIVE_ENABLED: "false" },
      { RELEASE_ENTRY: "manual" },
    ])
      assert.ok(!run(script, { ...env, ...override }), JSON.stringify([env, override]));
  }
  const invalidStableModes = ["beta 版", "beta", "channel", "stable", "live", "test", ""];
  for (const MODE of invalidStableModes) assert.ok(!run(start, { ...publish, MODE }));
  assert.ok(!run(start, { ...publish, CHANNEL: "mcp" }));
  for (const override of [
    { GITHUB_RUN_ATTEMPT: "2" },
    { SENDER: "developer" },
    { FC: "   " },
    { GITHUB_EVENT_NAME: "workflow_dispatch" },
  ])
    assert.ok(!run(admission, { ...event, ...override }));
  const repair = {
    ...event,
    GITHUB_EVENT_NAME: "workflow_dispatch",
    MODE: "正式版",
    REPAIR: "100:npm:bailian-cli",
    FC: "",
  };
  assert.ok(run(admission, repair));
  const dir = mkdtempSync(join(tmpdir(), "release-request-"));
  try {
    for (const { request, destination, item, evidence } of [
      { request: event, destination: "all", item: "all", evidence: "" },
      { request: repair, destination: "npm", item: "bailian-cli", evidence: "" },
      {
        request: { ...repair, REPAIR: "100:reconcile-oss:101" },
        destination: "reconcile-oss",
        item: "all",
        evidence: "101",
      },
    ]) {
      const output = join(dir, destination);
      assert.ok(run(admission, { ...request, GITHUB_OUTPUT: output }));
      assert.deepEqual(readFileSync(output, "utf8").trimEnd().split("\n"), [
        "pr=100",
        "destination=" + destination,
        "item=" + item,
        "evidence=" + evidence,
      ]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(!run(admission, { ...repair, REPAIR: "100:finish-npm" }));
  for (const REPAIR of [
    "100:github:SHA256SUMS",
    "100:npm",
    "100:resume-before-oss",
    "100:finish-npm",
    "100:promote",
    "100:confirm-cdn",
    "100:sync-skills",
    "100:reconcile-oss:101",
  ])
    assert.ok(run(admission, { ...repair, REPAIR, FC: main.FC }), REPAIR);
  for (const REPAIR of [
    "",
    "100:all",
    "100:oss",
    "100:reconcile-oss",
    "100:promote:npm",
    "100:sync-skills:other",
    "100:npm:bad/path",
    "100:npm\nITEM=all",
    "0:npm",
    "100:finish-npm-413",
    "100:repair-oss-413",
  ])
    assert.ok(!run(admission, { ...repair, REPAIR, FC: main.FC }), REPAIR);
  for (const MODE of invalidStableModes) assert.ok(!run(admission, { ...repair, MODE }));
  assert.ok(!run(admission, { ...repair, CHANNEL: "beta" }));
  assert.ok(!run(admission, { ...event, ACTION: "agent-release-test-receipt" }));
  for (const env of [event, repair])
    for (const BUILD of ["success", "failure", "skipped", "cancelled"])
      assert.equal(
        run(delivery.delivery.steps.find((step) => step.id === "route").run, { ...env, BUILD }),
        BUILD === (env === event ? "success" : "skipped"),
      );
});
test("only ledger steps receive the App token, never build or publishing tools", async () => {
  const { parse } = await import("yaml");
  const { readFileSync } = await import("node:fs");
  const { jobs } = parse(
    readFileSync(new URL("../../../.github/workflows/publish.yml", import.meta.url), "utf8"),
  );
  for (const [key, job] of Object.entries(jobs)) {
    if (!["delivery", "reconcile"].includes(key)) {
      assert.doesNotMatch(JSON.stringify(job), /LEDGER_TOKEN/);
      if (!["gate", "open", "request-review"].includes(key))
        assert.doesNotMatch(JSON.stringify(job), /RELEASE_APP_PRIVATE_KEY/);
      continue;
    }
    assert.equal(job.environment, "release-automation");
    const ledger = job.steps.filter((step) => step.id === "ledger");
    assert.equal(ledger.length, 1);
    assert.match(ledger[0].uses, /^actions\/create-github-app-token@[0-9a-f]{40}$/);
    assert.equal(ledger[0].with["permission-contents"], "write");
    assert.equal(job.env?.LEDGER_TOKEN, undefined);
    assert.deepEqual(
      job.steps.filter((step) => step.env?.LEDGER_TOKEN).map((step) => step.id),
      key === "delivery"
        ? [
            "claim",
            "github_pointer",
            "oss_reserve",
            "oss_confirm",
            "npm_plan",
            "npm_confirm",
            "confirm",
          ]
        : ["reconcile"],
    );
  }
});
test("a ledger mutation cannot fall back to the ordinary workflow token", async () => {
  const { repositoryLedger } = await import("./repository-ledger.mjs");
  assert.throws(
    () => repositoryLedger("modelstudioai/cli").change(() => {}),
    /Missing release ledger identity/,
  );
});

test("strict FC tickets map by exact object and keep signed URL and headers", async () => {
  const { normalizeTickets } = await import("../lib/oss-direct-upload.mjs");
  const jobs = ["CHANGELOG.md", "CHANGELOG.zh.md"].map((name) => ({ job: { name, tag: "" } }));
  const tickets = jobs.map(({ job }) => ({
    key: "static/" + job.name,
    putUrl: "http://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/static/" + job.name + "?fixture=1",
    contentType: "text/markdown;charset=UTF-8",
  }));
  const ordered = normalizeTickets("static", jobs, [...tickets].reverse());
  assert.deepEqual(ordered, tickets);
  const first = tickets[0];
  for (const change of [
    { key: "other/CHANGELOG.md" },
    { contentType: "text/html" },
    { putUrl: "not a url" },
    { putUrl: first.putUrl.replace("bailian-wiki", "other") },
    { putUrl: tickets[1].putUrl },
    tickets[1],
  ]) {
    assert.throws(
      () => normalizeTickets("static", jobs, [{ ...first, ...change }, tickets[1]]),
      (e) => e.message.includes("release-prepare") && !e.message.includes("fixture=1"),
    );
  }
});
