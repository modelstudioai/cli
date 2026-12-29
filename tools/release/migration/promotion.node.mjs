import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { advance, compareVersion, publishNpm } from "./promotion.mjs";
import { begin, grantsFor } from "./repository-ledger.mjs";
import { ALL_PACKAGES, tarballFileName } from "../lib/packages.mjs";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

void test("stable and channel refuse rollback, including two hashes from one UTC minute", () => {
  compareVersion("stable", "1.9.9", "1.10.0");
  assert.throws(() => compareVersion("stable", "2.0.0", "1.10.0"));
  assert.throws(() =>
    compareVersion("channel", "0.0.0-beta-abababa-202612101330", "0.0.0-beta-acacaca-202612101330"),
  );
});

void test("lost acknowledgement fails the current attempt; a later repair skips an existing tag", async () => {
  let value = "old",
    issued = false,
    calls = 0;
  const service = {
    reserve: async (id, key, expected, predecessor) => {
      const issue = !issued;
      issued = true;
      return { key, expected, predecessor, issue, id: "grant" };
    },
  };
  const run = () =>
    advance(
      service,
      {},
      "tag",
      "new",
      async () => value,
      async () => {
        calls++;
        value = "new";
        throw Error("lost");
      },
    );
  await assert.rejects(run(), /lost/);
  await run();
  assert.equal(calls, 1);
  value = "unexpected";
  await assert.rejects(run(), /Pending/);
  assert.equal(calls, 1);
});

function registry(t) {
  const root = mkdtempSync(join(tmpdir(), "direct-npm-"));
  const old = process.env.PATH;
  t.after(() => {
    process.env.PATH = old;
    rmSync(root, { recursive: true, force: true });
  });
  const bin = join(root, "bin");
  mkdirSync(bin);
  mkdirSync(join(root, "npm"));
  const log = join(root, "commands");
  const failure = join(root, "fail");
  writeFileSync(log, "");
  writeFileSync(
    join(bin, "npm"),
    [
      "#!/bin/sh",
      'test "$1 $3 $4 $5 $6 $7 $8" = "publish --ignore-scripts --provenance --registry https://registry.npmjs.org/ --tag latest" || exit 80',
      'echo "${2##*/}" >> "' + log + '"',
      'if [ -f "' +
        failure +
        '" ] && [ "${2##*/}" = "$( /bin/cat "' +
        failure +
        '" )" ]; then exit 17; fi',
      "exit 0",
    ].join("\n") + "\n",
    { mode: 0o755 },
  );
  process.env.PATH = bin;
  const plan = { files: {}, version: "2.24.0", mode: "stable", distTag: "latest" };
  const names = ALL_PACKAGES.map((p) => p.name);
  const files = names.map((n) => tarballFileName(n, plan.version));
  const existing = new Map();
  const latest = new Map();
  const hashes = new Map();
  for (const [index, name] of names.entries()) {
    const file = "npm/" + files[index];
    writeFileSync(join(root, file), name);
    plan.files[file] = createHash("sha256").update(name).digest("hex");
    hashes.set(name, "sha512-" + createHash("sha512").update(name).digest("base64"));
  }
  const id = { generation: 1, version: plan.version, distTag: plan.distTag };
  let state = begin(null, id);
  const ledger = { read: () => state, change: (fn) => (state = fn(structuredClone(state))) };
  const calls = () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
  const reset = () => {
    writeFileSync(log, "");
    rmSync(failure, { force: true });
  };
  const mark = (n) => {
    existing.set(n, hashes.get(n));
    latest.set(n, plan.version);
  };
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = new URL(url).pathname;
    const tag = path.match(/^\/-\/package\/([^/]+)\/dist-tags$/);
    const name = tag ? tag[1] : path.split("/")[1];
    assert.ok(names.includes(name));
    assert.ok(
      !calls().includes(tarballFileName(name, plan.version)),
      "unexpected post-write lookup",
    );
    if (tag) return Response.json({ latest: latest.get(name) ?? "2.23.0" });
    assert.equal(path, "/" + name + "/" + plan.version);
    if (!existing.has(name)) return new Response(null, { status: 404 });
    return Response.json({ name, version: plan.version, dist: { integrity: existing.get(name) } });
  });
  async function run(execution = "1/1", options = {}) {
    for (const phase of ["npm-plan", "npm-write"]) {
      await publishNpm(grantsFor(ledger, id, phase, execution), id, plan, root, {
        ...options,
        planOnly: phase === "npm-plan",
      });
    }
  }
  return {
    calls,
    reset,
    names,
    files,
    run,
    mark,
    latest,
    existing,
    fail: (index) => writeFileSync(failure, files[index]),
  };
}
for (const count of [0, 5, 6, 7]) {
  void test(
    "publish latest in dependency order, recover after " + count + " successes",
    async (t) => {
      const { run, calls, names, files, mark, reset, fail } = registry(t);
      assert.deepEqual(names, [
        "bailian-cli-core",
        "bailian-cli-runtime",
        "bailian-cli-commands",
        "bailian-cli",
        "knowledge-studio-cli",
        "bailian-kb-dsh",
        "bailian-memo-dsh",
      ]);
      if (count < 7) {
        fail(count);
        await assert.rejects(run(), { status: 17 });
      } else await run();
      assert.deepEqual(calls(), files.slice(0, count + 1));
      reset();
      names.slice(0, count).forEach(mark);
      await run("2/1", { recovery: true });
      assert.deepEqual(calls(), files.slice(count));
    },
  );
}
void test("recovery skips a lost success, refuses conflicting bytes, stale latest and missing evidence", async (t) => {
  const { run, calls, names, mark, latest, existing } = registry(t);
  names.forEach(mark);
  await assert.rejects(run());
  await run("2/1", { recovery: true, verifyOnly: true });
  const last = names.at(-1);
  existing.set(last, "wrong");
  await assert.rejects(run("3/1", { recovery: true }), /conflicts/);
  mark(last);
  latest.set(last, "2.23.0");
  await assert.rejects(run("4/1", { recovery: true }), /latest/);
  latest.set(last, "2.25.0");
  await assert.rejects(run("5/1", { recovery: true }), /regress/);
  mark(last);
  existing.delete(last);
  await assert.rejects(run("6/1", { recovery: true }));
  latest.delete(last);
  await assert.rejects(run("7/1", { recovery: true, verifyOnly: true }));
  assert.deepEqual(calls(), []);
});
void test("selective repair checks predecessors and only writes the selected archive", async (t) => {
  const { run, calls, names, files, mark } = registry(t);
  const options = { recovery: true, selector: names[3] };
  await assert.rejects(run("2/1", options));
  names.slice(0, 3).forEach(mark);
  await run("3/1", options);
  assert.deepEqual(calls(), [files[3]]);
});
void test("a failed registry observation stops recovery before publishing", async (t) => {
  const { run, calls } = registry(t);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  await assert.rejects(run("2/1", { recovery: true }), /503/);
  assert.deepEqual(calls(), []);
});

void test("numbered betas advance by workflow number across base versions", () => {
  compareVersion("channel", "2.27.1-beta.459", "2.28.0-beta.476");
  compareVersion("channel", "2.28.0-beta.475", "2.28.0-beta.476");
  assert.throws(() => compareVersion("channel", "2.28.0-beta.476", "2.29.0-beta.475"));
});
