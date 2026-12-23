import test from "node:test";
import assert from "node:assert/strict";
import { deliverNpmArchive } from "./npm-delivery.mjs";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL_PACKAGES, tarballFileName } from "../lib/packages.mjs";
import { advance } from "./promotion.mjs";
import { begin, recordNpmSuccess } from "./repository-ledger.mjs";

void test("publish exit status wins even if a later read would disagree", async () => {
  for (const failure of [false, true]) {
    let reads = 0,
      writes = 0;
    const run = advance(
      {
        reserve: () => ({ key: "key", expected: "new", predecessor: "old", issue: true }),
      },
      {},
      "key",
      "new",
      () => (++reads === 1 ? "old" : failure ? "new" : "stale"),
      () => {
        writes++;
        if (failure) throw Error("publish failed");
      },
    );
    if (failure) await assert.rejects(run, /publish failed/);
    else await run;
    assert.equal(reads, 1);
    assert.equal(writes, 1);
  }
});

function fixture(context, exitCode = 0) {
  const root = mkdtempSync(join(tmpdir(), "npm-commands-"));
  const originalPath = process.env.PATH;
  context.after(() => {
    process.env.PATH = originalPath;
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(root, "npm"));
  mkdirSync(join(root, "bin"));
  const log = join(root, "calls");
  writeFileSync(log, "");
  writeFileSync(
    join(root, "bin", "npm"),
    '#!/bin/sh\ntest "$1 $7 $8" = "publish --tag latest" || exit 87\necho "$1" >> "' +
      log +
      '"\nexit ' +
      exitCode +
      "\n",
    { mode: 0o755 },
  );
  process.env.PATH = join(root, "bin");
  const name = "bailian-cli-core",
    version = "2.24.0",
    file = "npm/" + tarballFileName(name, version);
  writeFileSync(join(root, file), "fixture");
  const plan = {
    mode: "stable",
    distTag: "latest",
    version,
    files: { [file]: createHash("sha256").update("fixture").digest("hex") },
  };
  const integrity = "sha512-" + createHash("sha512").update("fixture").digest("base64");
  const metadata = (digest = integrity) =>
    Response.json({ name, version, dist: { integrity: digest } });
  const run = () => deliverNpmArchive(root, plan, name);
  return { run, metadata, calls: () => readFileSync(log, "utf8"), plan };
}

void test("a successful npm publish requires no registry query", async (context) => {
  const { run, calls, plan } = fixture(context);
  context.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected registry read");
  });
  assert.equal(await run(), "published");
  assert.equal(calls(), "publish\n");
  assert.equal(fetch.mock.callCount(), 0);
  plan.files = {};
  await assert.rejects(run());
  assert.equal(calls(), "publish\n");
});

void test("publish failure stops even if the registry would report matching bytes", async (context) => {
  const { run, calls, metadata } = fixture(context, 17);
  context.mock.method(globalThis, "fetch", async () => metadata());
  await assert.rejects(run(), { status: 17 });
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(calls(), "publish\n");
});

void test("CDN needs a successful writer from this attempt and the full approved tag plan", (t) => {
  const id = { version: "2.24.0", distTag: "latest", generation: 11 };
  const state = begin(null, id);
  state.github = true;
  state.oss = { complete: true, execution: "41/1" };
  for (const { name } of ALL_PACKAGES) {
    const key = "npm/" + name + "/latest";
    state.grants[key] = { key, expected: id.version, execution: "42/1" };
  }
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected registry read");
  });
  for (const attempt of [undefined, "42/2", "41/1"])
    assert.throws(() => recordNpmSuccess(state, "42/1", attempt));
  const broken = structuredClone(state);
  delete broken.grants["npm/" + ALL_PACKAGES.at(-1).name + "/latest"];
  assert.throws(() => recordNpmSuccess(broken, "42/1", "42/1"));
  assert.equal(state.cdnExecution, undefined);
  const next = recordNpmSuccess(state, "42/1", "42/1");
  assert.equal(next.cdnExecution, "42/1");
  assert.throws(() => recordNpmSuccess(next, "42/2", "42/2"));
  assert.equal(fetch.mock.callCount(), 0);
});
