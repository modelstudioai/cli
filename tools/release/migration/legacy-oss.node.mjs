import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matrixAssetNames } from "../lib/binary-build.mjs";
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
                putUrl,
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
      const run = () =>
        deliverLegacyOss(
          bundle,
          { version, tag, mode },
          ["dry-run", "offline preflight"].includes(scenario),
        );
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
test("npm grants bind predecessor, release and invocation; read-only verification cannot issue", () => {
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
  assert.equal(reserve("npm-confirm", "2/1", "2").issue, false);
});
test("workflow gates npm on acknowledged one-shot OSS and keeps provider identities separate", async () => {
  const { parse } = await import("yaml");
  const { readFileSync } = await import("node:fs");
  const w = parse(
    readFileSync(
      new URL("../../../.github/workflows/deliver-prepared.yml", import.meta.url),
      "utf8",
    ),
  );
  assert.deepEqual(w.on.workflow_dispatch.inputs.destination.options, [
    "all",
    "github",
    "npm",
    "promote",
    "reconcile-oss",
  ]);
  const jobs = w.jobs;
  for (const [job, previous] of [
    ["oss-reserve", "github-pointer"],
    ["oss-once", "oss-reserve"],
    ["oss-confirm", "oss-once"],
    ["npm-write", "npm-plan"],
    ["npm-confirm", "npm-write"],
  ]) {
    assert.deepEqual(jobs[job].needs, [previous]);
    assert.equal(
      jobs[job].if,
      job.startsWith("npm-")
        ? "always() && !cancelled() && needs." + previous + ".result == 'success'"
        : "success()",
    );
  }
  assert.match(jobs.npm.if, /needs\.oss-confirm\.result == 'success'/);
  assert.equal(jobs["oss-once"].permissions.contents, "read");
  assert.deepEqual(
    Object.keys(jobs).filter((name) => jobs[name].environment === "release-npm-publish"),
    ["npm", "npm-write"],
  );
  for (const name of ["npm", "npm-write"]) {
    assert.equal(jobs[name].permissions["id-token"], "write");
    assert.equal(jobs[name].permissions.contents, "read");
  }
  assert.deepEqual(jobs["npm-plan"].needs, ["claim", "npm"]);
  assert.match(jobs["npm-plan"].if, /needs\.npm\.result == 'success'/);
  for (const job of ["oss-reserve", "oss-confirm", "npm-plan", "npm-confirm"])
    assert.equal(jobs[job].permissions["id-token"], undefined);
});

test("full dispatch rejects missing FC before checkout; isolated preflight is independent", async () => {
  const { parse } = await import("yaml");
  const { readFileSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const workflow = parse(
    readFileSync(
      new URL("../../../.github/workflows/deliver-prepared.yml", import.meta.url),
      "utf8",
    ),
  );
  const step = workflow.jobs.claim.steps[0];
  assert.equal(step.env.FC_TRIGGER_URL, "${{ vars.FC_TRIGGER_URL }}");
  for (const [dest, url, ok] of [
    ["all", "", false],
    ["all", "   ", false],
    ["all", "https://fc.invalid", true],
    ["npm", "", true],
  ]) {
    const result = spawnSync("bash", ["-e", "-c", step.run], {
      env: {
        ...process.env,
        DEST: dest,
        FC_TRIGGER_URL: url,
        ITEM: "all",
        GITHUB_REF: "refs/heads/main",
        RELEASE_ENTRY: "prepared",
      },
    });
    assert.equal(result.status === 0, ok);
  }
});

test("only ledger mutation jobs get the release App, never registry or OSS writers", async () => {
  const { parse } = await import("yaml");
  const { readFileSync } = await import("node:fs");
  const w = parse(
    readFileSync(
      new URL("../../../.github/workflows/deliver-prepared.yml", import.meta.url),
      "utf8",
    ),
  );
  const writers = [
    "claim",
    "github-pointer",
    "oss-reserve",
    "oss-confirm",
    "npm-plan",
    "npm-confirm",
    "reconcile",
  ];
  for (const [name, job] of Object.entries(w.jobs)) {
    const steps = (job.steps ?? []).filter((step) => step.id === "ledger");
    assert.equal(steps.length, Number(writers.includes(name)), name);
    if (!writers.includes(name)) {
      assert.doesNotMatch(JSON.stringify(job), /RELEASE_APP_PRIVATE_KEY|LEDGER_TOKEN/);
      continue;
    }
    assert.equal(job.environment, "release-automation");
    assert.equal(job.permissions["id-token"], undefined);
    assert.match(steps[0].uses, /^actions\/create-github-app-token@[0-9a-f]{40}$/);
    assert.deepEqual(Object.keys(steps[0].with).sort(), [
      "app-id",
      "permission-contents",
      "private-key",
    ]);
    assert.equal(steps[0].with["permission-contents"], "write");
    assert.match(job.steps.at(-1).env.LEDGER_TOKEN, /steps\.ledger\.outputs\.token/);
    assert.equal(job.steps.filter((step) => step.env?.LEDGER_TOKEN).length, 1);
    if (!["claim", "github-pointer"].includes(name)) assert.equal(job.permissions.contents, "read");
  }
});
test("a ledger mutation cannot fall back to the ordinary workflow token", async () => {
  const { repositoryLedger } = await import("./repository-ledger.mjs");
  assert.throws(
    () => repositoryLedger("modelstudioai/cli").change(() => {}),
    /Missing release ledger identity/,
  );
});

test("live delivery forwards only the ledger environment key and canonicalizes the upload digest", async () => {
  const { parse } = await import("yaml");
  const { readFileSync } = await import("node:fs");
  const workflow = (name) =>
    parse(
      readFileSync(new URL("../../../.github/workflows/" + name + ".yml", import.meta.url), "utf8"),
    );
  const caller = workflow("prepare-release").jobs;
  const callee = workflow("deliver-prepared");
  assert.deepEqual(caller.deliver.secrets, {
    RELEASE_APP_PRIVATE_KEY: "${{ secrets.RELEASE_APP_PRIVATE_KEY }}",
  });
  assert.deepEqual(callee.on.workflow_call.secrets, {
    RELEASE_APP_PRIVATE_KEY: { required: true },
  });
  assert.doesNotMatch(JSON.stringify(caller.prepare), /RELEASE_APP_PRIVATE_KEY/);
  assert.equal(
    caller.deliver.with.artifact_digest,
    "sha256:${{ needs.prepare.outputs.artifact_digest }}",
  );
  assert.match(caller.prepare.if, /inputs.mode != 'finish-npm-413'/);
  assert.match(caller.deliver.with.destination, /workflow_dispatch.*finish-npm.*all/);
  assert.doesNotMatch(callee.jobs.github.if, /finish-npm/);
  assert.match(callee.jobs.npm.if, /finish-npm/);
  assert.match(callee.jobs["npm-plan"].if, /finish-npm.*needs.npm.result == 'success'/);
  assert.match(caller.deliver.if, /needs.prepare.result == 'skipped'/);
  assert.equal(
    callee.jobs.claim.steps.find((s) => s.uses?.includes("actions/checkout")).with["fetch-depth"],
    2,
  );
});

test("strict FC tickets map by exact object, upgrade transport and keep signed headers", async () => {
  const { normalizeTickets } = await import("../lib/oss-direct-upload.mjs");
  const jobs = ["CHANGELOG.md", "CHANGELOG.zh.md"].map((name) => ({ job: { name, tag: "" } }));
  const tickets = jobs.map(({ job }) => ({
    key: "static/" + job.name,
    putUrl: "http://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/static/" + job.name + "?fixture=1",
    contentType: "text/markdown;charset=UTF-8",
  }));
  const ordered = normalizeTickets("static", jobs, [...tickets].reverse());
  assert.deepEqual(
    ordered,
    tickets.map((t) => ({ ...t, putUrl: t.putUrl.replace("http:", "https:") })),
  );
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
