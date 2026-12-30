import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matrixAssetNames } from "../lib/binary-build.mjs";
import { reconcileOss, readPublicObject } from "./oss-reconciliation.mjs";

for (const mode of ["stable", "channel"])
  for (const scenario of [
    "ok",
    "missing changelog",
    "changed archive",
    "superseded pointer",
    "different attempt",
    "different approval",
    "unbound older reservation",
    "review revoked",
    "changed ledger",
    "changelog advanced during review",
    "pointer advanced during review",
    ...(mode === "stable" ? ["alias differs", "deferred CDN", "deferred CDN changed"] : []),
  ]) {
    test(mode + " reconciliation: " + scenario, async (t) => {
      const version = mode === "stable" ? "2.1.0" : "0.0.0-beta-abcdef1-202612100000";
      const id = { mode, version, generation: 12, digest: "a".repeat(64), source: "b".repeat(40) };
      const plan = { mode, version, tag: "v" + version, files: {} };
      const dir = mkdtempSync(join(tmpdir(), "reconcile-test-"));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      mkdirSync(join(dir, "native"));
      const pointer = mode === "stable" ? "latest.json" : "sync-release.json";
      const objects = new Map();
      function add(key, file, data) {
        objects.set(key, Buffer.from(data));
        plan.files[file] = createHash("sha256").update(data).digest("hex");
      }
      const body = JSON.stringify({ version });
      writeFileSync(join(dir, "native", pointer), body);
      add("release/" + pointer, "native/" + pointer, body);
      if (mode === "stable") add("release/manifest.json", "native/" + pointer, body);
      for (const f of matrixAssetNames(version).concat("SHA256SUMS"))
        add("release/" + plan.tag + "/" + f, "native/" + f, f);
      for (const f of ["CHANGELOG.md", "CHANGELOG.zh.md"]) add("static/" + f, f, f);
      const approval = {
        pr: 10,
        commit: "c".repeat(40),
        reviewId: 9,
        artifactId: 11,
        artifactDigest: "sha256:" + "d".repeat(64),
      };
      let state = {
        id,
        github: true,
        done: false,
        oss: { execution: "123/2", complete: false, approval },
      };
      if (scenario.startsWith("deferred")) {
        const previous = Buffer.from('{"version":"2.0.0"}');
        state.oss.predecessor = createHash("sha256").update(previous).digest("hex");
        objects.set("release/latest.json", previous);
        if (scenario === "deferred CDN") objects.set("release/manifest.json", previous);
      }
      const review = {
        pr: 20,
        commit: "e".repeat(40),
        reviewId: 22,
        target: structuredClone({ id, approval, execution: "123/2", status: "pending" }),
      };
      if (scenario === "missing changelog") objects.delete("static/CHANGELOG.zh.md");
      if (scenario === "changed archive")
        objects.set("release/" + plan.tag + "/SHA256SUMS", Buffer.from("bad"));
      if (scenario === "superseded pointer")
        objects.set("release/" + pointer, Buffer.from('{"version":"3.0.0"}'));
      if (scenario === "alias differs") objects.set("release/manifest.json", Buffer.from("{}"));
      if (scenario === "different attempt") review.target.execution = "123/1";
      if (scenario === "different approval") review.target.approval.pr = 3;
      if (scenario === "unbound older reservation") delete state.oss.approval;
      const ledger = {
        read: () => structuredClone(state),
        change: (fn) => {
          if (scenario === "changed ledger") state.id = { ...id, generation: 13 };
          state = fn(state);
        },
      };
      const run = () =>
        reconcileOss({
          ledger,
          id,
          plan,
          dir,
          approval,
          review,
          read: async (key) => {
            assert.ok(objects.has(key));
            return objects.get(key);
          },
          validate: () => {
            assert.notEqual(scenario, "review revoked");
            if (scenario === "changelog advanced during review")
              objects.set("static/CHANGELOG.md", Buffer.from("new"));
            if (scenario === "pointer advanced during review")
              objects.set("release/" + pointer, Buffer.from("new"));
          },
        });
      if (scenario === "ok" || scenario === "deferred CDN") {
        await run();
        assert.ok(state.oss.complete);
        assert.equal(Object.keys(state.oss.reconciliation.proofs).length, objects.size);
        await assert.rejects(run);
      } else {
        await assert.rejects(run);
        assert.equal(state.oss.complete, false);
      }
    });
  }
test("public reader only uses the repository release origin; only the two fixed static keys are readable", async (t) => {
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    seen.push(url);
    assert.equal(init.method, "GET");
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    return new Response("bytes");
  });
  assert.equal((await readPublicObject("release/v1.0.0/SHA256SUMS")).toString(), "bytes");
  for (const key of ["static/CHANGELOG.md", "static/CHANGELOG.zh.md"])
    assert.equal((await readPublicObject(key)).toString(), "bytes");
  for (const bad of [
    "static/CHANGELOG.en.md",
    "https://other.invalid/x",
    "release/../x",
    "release/key?signature=test",
  ])
    await assert.rejects(() => readPublicObject(bad));
  assert.deepEqual(seen, [
    "https://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/release/v1.0.0/SHA256SUMS",
    "https://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/static/CHANGELOG.md",
    "https://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/static/CHANGELOG.zh.md",
  ]);
});
test("manual reconciliation runs alone with no OSS identity and the delivery writer lock", async () => {
  const { parse } = await import("yaml");
  const w = parse(
    (await import("node:fs")).readFileSync(
      new URL("../../../.github/workflows/publish.yml", import.meta.url),
      "utf8",
    ),
  );
  assert.match(
    w.jobs.reconcile.if,
    /github.event_name == 'workflow_dispatch'.*contains\(inputs.repair, ':reconcile-oss:'\)/,
  );
  assert.match(w.jobs.delivery.if, /!contains\(inputs.repair, ':reconcile-oss:'\)/);
  assert.deepEqual(w.jobs.reconcile.steps[0], w.jobs.delivery.steps[0]);
  assert.match(w.jobs.delivery.steps[0].run, /reconcile-oss/);
  assert.equal(w.on.workflow_dispatch.inputs.approval_source, undefined);
  assert.match(w.concurrency.group, /release-prepared-writers/);
  assert.deepEqual(w.jobs.reconcile.permissions, {
    contents: "read",
    actions: "read",
    checks: "read",
    issues: "read",
    "pull-requests": "read",
  });
  assert.equal(
    w.jobs.reconcile.steps.at(-1).run,
    "node tools/release/migration/control.mjs oss-reconcile all",
  );
});
