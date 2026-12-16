import test from "node:test";
import assert from "node:assert/strict";
import { advance, compareVersion } from "./promotion.mjs";
test("stable and channel refuse rollback, including two hashes from one UTC minute", () => {
  compareVersion("stable", "1.9.9", "1.10.0");
  assert.throws(() => compareVersion("stable", "2.0.0", "1.10.0"));
  assert.throws(() =>
    compareVersion("channel", "0.0.0-beta-abababa-202612101330", "0.0.0-beta-acacaca-202612101330"),
  );
});
test("lost acknowledgement is recovered without issuing the pointer command twice", async () => {
  let value = "old",
    issued = false,
    confirmed = 0,
    calls = 0;
  const service = {
    reserve: async (id, key, expected, predecessor) => {
      const issue = !issued;
      issued = true;
      return { key, expected, predecessor, issue, id: "grant" };
    },
    confirm: async () => {
      confirmed++;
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
  await run();
  await run();
  assert.equal(calls, 1);
  assert.equal(confirmed, 2);
  value = "unexpected";
  await assert.rejects(run(), /Pending/);
  assert.equal(calls, 1);
});
import { createHash } from "node:crypto";
import { promoteNpm } from "./promotion.mjs";
import { ALL_PACKAGES, tarballFileName } from "../lib/packages.mjs";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("seven-package promotion resumes from the third package without reissuing completed writes", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "release-tag-")),
    original = fetch,
    old = process.env.PATH;
  t.after(() => {
    globalThis.fetch = original;
    process.env.PATH = old;
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(root, "npm"));
  const state = join(root, "tags.json"),
    log = join(root, "calls");
  writeFileSync(state, "{}");
  writeFileSync(log, "");
  writeFileSync(
    join(root, "npm-cli.cjs"),
    'const fs=require("fs");const a=process.argv.slice(2);if(a[0]!=="dist-tag"||a[1]!=="add")process.exit(2);const [n,v]=a[2].split("@");const path=' +
      JSON.stringify(state) +
      ";const tags=JSON.parse(fs.readFileSync(path));tags[n]=v;fs.writeFileSync(path,JSON.stringify(tags));fs.appendFileSync(" +
      JSON.stringify(log) +
      ',n+"\\n");',
  );
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "npm"),
    '#!/bin/sh\nexec node "' + join(root, "npm-cli.cjs") + '" "$@"\n',
    { mode: 0o755 },
  );
  process.env.PATH = bin + ":" + old;
  const plan = { files: {}, version: "2.0.0", mode: "stable", distTag: "latest" };
  const integrities = {};
  for (const { name } of ALL_PACKAGES) {
    const file = tarballFileName(name, plan.version),
      bytes = Buffer.from(name);
    writeFileSync(join(root, "npm", file), bytes);
    plan.files["npm/" + file] = createHash("sha256").update(bytes).digest("hex");
    integrities[name] = "sha512-" + createHash("sha512").update(bytes).digest("base64");
  }
  let stagedInRun = true;
  let versionReads = 0;
  globalThis.fetch = async (url) => {
    const path = new URL(url).pathname;
    const distTags = path.match(/^\/-\/package\/([^/]+)\/dist-tags$/);
    if (distTags)
      return Response.json({ latest: JSON.parse(readFileSync(state))[distTags[1]] ?? "1.0.0" });
    assert.equal(stagedInRun, false, "Fresh promotion cannot wait for version visibility");
    const [, name, version] = path.split("/");
    assert.equal(version, plan.version);
    versionReads++;
    if (!integrities[name]) return new Response(null, { status: 404 });
    return Response.json({ name, version, dist: { integrity: integrities[name] } });
  };
  let fail = true;
  const issued = new Set();
  const service = {
    reserve: async (id, key, expected, predecessor) => {
      if (fail && issued.size === 2) throw Error("interrupted before third");
      const issue = !issued.has(key);
      issued.add(key);
      return { key, expected, predecessor, issue, id: key };
    },
    confirm: async () => {},
  };
  const promote = () => promoteNpm(service, {}, plan, root, { stagedInRun });
  await assert.rejects(promote(), /third/);
  assert.equal(versionReads, 0);
  stagedInRun = false;
  fail = false;
  const lastName = ALL_PACKAGES.at(-1).name;
  const lastIntegrity = integrities[lastName];
  delete integrities[lastName];
  await assert.rejects(promote(), /Package version missing/);
  assert.equal(issued.size, 2);
  integrities[lastName] = "wrong";
  await assert.rejects(promote(), /conflicts/);
  assert.equal(issued.size, 2);
  integrities[lastName] = lastIntegrity;
  versionReads = 0;
  await promote();
  assert.equal(versionReads, 7);
  await promote();
  assert.deepEqual(
    readFileSync(log, "utf8").trim().split("\n"),
    ALL_PACKAGES.map((p) => p.name),
  );
});
// The GitHub rolling prerelease promotion test was removed with promoteGithub:
// immutable releases forbid mutating a published release, so the OSS
// sync-release.json is the sole rolling channel pointer.
