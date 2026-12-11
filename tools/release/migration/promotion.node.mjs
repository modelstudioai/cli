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
  globalThis.fetch = async (url) => {
    const n = decodeURIComponent(new URL(url).pathname.slice(1));
    return Response.json({
      versions: { "2.0.0": { dist: { integrity: integrities[n] } } },
      "dist-tags": { latest: JSON.parse(readFileSync(state))[n] ?? "1.0.0" },
    });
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
  await assert.rejects(promoteNpm(service, {}, plan, root), /third/);
  fail = false;
  await promoteNpm(service, {}, plan, root);
  await promoteNpm(service, {}, plan, root);
  assert.deepEqual(
    readFileSync(log, "utf8").trim().split("\n"),
    ALL_PACKAGES.map((p) => p.name),
  );
});
import { promoteGithub } from "./promotion.mjs";
test("GitHub keeps previous asset by ID and can finish a gap without deleting or clobbering it", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "release-gh-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "native"));
  const previous = "0.0.0-beta-abababa-202612101200",
    version = "0.0.0-beta-acacaca-202612101230",
    canonical = "sync-release.json";
  const data = (v) => Buffer.from(JSON.stringify({ version: v }));
  const bytes = data(version);
  const h = (b) => createHash("sha256").update(b).digest("hex");
  writeFileSync(join(root, "native", canonical), bytes);
  const assets = [{ id: 1, name: canonical, bytes: data(previous) }],
    commands = [];
  const info = (a) => ({ name: a.name, id: a.id, digest: "sha256:" + h(a.bytes) });
  const reply = (x) => Buffer.from(JSON.stringify(x));
  const gh = (...args) => {
    commands.push(args);
    let path = args.find((x) => x.startsWith("repos/") || x.startsWith("https://"));
    if (args[0] === "release" && args[1] === "view")
      return reply({
        tagName: "channel-sync-release",
        isPrerelease: true,
        assets: assets.map(info),
      });
    if (args.includes("PATCH")) {
      const a = assets.find((x) => x.id === Number(path.split("/").at(-1)));
      a.name = args.at(-1).slice(5);
      return reply({});
    }
    if (args.includes("POST")) {
      assets.push({ id: 2, name: new URL(path).searchParams.get("name"), bytes });
      return reply({});
    }
    if (path.endsWith("releases?per_page=100"))
      return reply([[{ tag_name: "channel-sync-release" }]]);
    if (path.endsWith("assets?per_page=100")) return reply([assets.map(info)]);
    if (path.includes("/tags/")) return reply({ id: 11 });
    if (args.includes("Accept: application/octet-stream"))
      return assets.find((x) => x.id === Number(path.split("/").at(-1))).bytes;
    throw Error("Unexpected fixture call " + args);
  };
  let fail = true;
  const service = {
    reserve: async (id, key, expected, predecessor) => {
      if (fail && key === "github/canonical") {
        fail = false;
        throw Error("interrupt after retaining");
      }
      return { id: key, key, expected, predecessor, issue: true };
    },
    confirm: async () => {},
  };
  const plan = { mode: "channel", version, files: { ["native/" + canonical]: h(bytes) } };
  const run = () => promoteGithub(service, {}, plan, root, "example/lab", gh);
  await assert.rejects(run(), /interrupt after retaining/);
  assert.equal(
    assets.find((x) => x.name === canonical),
    undefined,
  );
  await run();
  await run();
  assert.equal(assets.find((x) => x.name === canonical).id, 2);
  assert.equal(assets[0].name, "prior-" + h(data(previous)) + ".json");
  const renames = commands.filter((args) => args.includes("PATCH")).length;
  assets.find((x) => x.name === canonical).bytes = Buffer.from(
    JSON.stringify({ version, changed: true }),
  );
  await assert.rejects(run(), /Different rolling bytes/);
  assert.equal(commands.filter((args) => args.includes("PATCH")).length, renames);
  assert.ok(commands.every((args) => !args.includes("DELETE") && !args.includes("--clobber")));
});
