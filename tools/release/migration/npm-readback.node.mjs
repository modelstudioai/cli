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
  let elapsed = 0;
  const wait = (ms) => {
    elapsed += ms;
  };
  assert.equal(await readBack(() => null, null, wait), null);
  assert.equal(elapsed, 900000);
  elapsed = 0;
  assert.equal(
    await readBack(() => (elapsed < 308000 ? null : "approved"), null, wait),
    "approved",
  );
  assert.equal(elapsed, 330000);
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
test("npm 404 after publish, eventual SHA512 match, resume skips core and conflict refuses", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "npm-lag-")),
    path = process.env.PATH,
    original = fetch;
  t.after(() => {
    process.env.PATH = path;
    globalThis.fetch = original;
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(root, "npm"));
  mkdirSync(join(root, "bin"));
  const log = join(root, "calls");
  writeFileSync(join(root, "bin", "npm"), '#!/bin/sh\necho "$1" >> "' + log + '"\n', {
    mode: 0o755,
  });
  process.env.PATH = join(root, "bin");
  const name = "bailian-cli-core",
    version = "2.23.0",
    file = "npm/" + tarballFileName(name, version);
  writeFileSync(join(root, file), "fixture");
  const plan = { version, files: { [file]: createHash("sha256").update("fixture").digest("hex") } };
  let integrity = "sha512-" + createHash("sha512").update("fixture").digest("base64"),
    count = 0;
  globalThis.fetch = async () =>
    ++count <= 2
      ? new Response(null, { status: 404 })
      : Response.json({ name, version, dist: { integrity } });
  const run = () => deliverNpmArchive(root, plan, name);
  assert.equal(await run(), "confirmed");
  assert.equal(await run(), "existing");
  integrity = "wrong";
  await assert.rejects(run(), /conflicts/);
  assert.equal(readFileSync(log, "utf8"), "publish\n");
});
