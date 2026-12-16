import test from "node:test";
import assert from "node:assert/strict";
import { readBack, deliverNpmArchive } from "./npm-delivery.mjs";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tarballFileName } from "../lib/packages.mjs";
import { advance } from "./promotion.mjs";
test("bounded reads stop at first conflict or time out without another write", async () => {
  let waits = 0;
  const wait = () => waits++;
  assert.equal(await readBack(() => null, null, wait), null);
  assert.equal(waits, 7);
  const values = ["old", "other", "approved"];
  assert.equal(await readBack(() => values.shift(), "old", wait), "other");
  assert.equal(values.length, 1);
});
test("stale latest after dist-tag add is reread without repeating the grant", async () => {
  let calls = 0;
  const values = ["old", "old", "new"];
  await advance(
    {
      reserve: () => ({ key: "key", expected: "new", predecessor: "old", issue: true }),
      confirm: () => {},
    },
    {},
    "key",
    "new",
    () => values.shift(),
    () => calls++,
  );
  assert.equal(calls, 1);
  assert.equal(values.length, 0);
});
function fixture(context, exitCode = 0) {
  const root = mkdtempSync(join(tmpdir(), "npm-lag-"));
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
    '#!/bin/sh\necho "$1" >> "' + log + '"\nexit ' + exitCode + "\n",
    { mode: 0o755 },
  );
  process.env.PATH = join(root, "bin");
  const name = "bailian-cli-core",
    version = "2.23.0",
    file = "npm/" + tarballFileName(name, version);
  writeFileSync(join(root, file), "fixture");
  const plan = { version, files: { [file]: createHash("sha256").update("fixture").digest("hex") } };
  const integrity = "sha512-" + createHash("sha512").update("fixture").digest("base64");
  const metadata = (digest = integrity) =>
    Response.json({ name, version, dist: { integrity: digest } });
  const run = (recovery = false) => deliverNpmArchive(root, plan, name, { recovery });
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
void test("repair checks the archive, skips identical bytes and refuses conflicts", async (context) => {
  const { run, calls, metadata } = fixture(context);
  const responses = [metadata(), metadata("wrong"), new Response(null, { status: 404 })];
  context.mock.method(globalThis, "fetch", async () => responses.shift());
  assert.equal(await run(true), "existing");
  await assert.rejects(run(true), /conflicts/);
  assert.equal(calls(), "");
  assert.equal(await run(true), "published");
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(calls(), "publish\n");
});
void test("an ambiguous npm exit is reconciled by SHA-512 after a transient 404 without another publish", async (context) => {
  const { run, calls, metadata } = fixture(context, 1);
  const responses = [new Response(null, { status: 404 }), metadata()];
  context.mock.method(globalThis, "fetch", async () => responses.shift());
  assert.equal(await run(), "reconciled");
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(calls(), "publish\n");
});
void test("failed publication cannot accept a conflicting or unreadable registry result", async (context) => {
  const { run, calls, metadata } = fixture(context, 1);
  context.mock.method(globalThis, "fetch", async () => metadata("wrong"));
  await assert.rejects(run(), /conflicts/);
  assert.equal(calls(), "publish\n");
  context.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  await assert.rejects(run(true), /Registry observation failed/);
  assert.equal(calls(), "publish\n");
});
