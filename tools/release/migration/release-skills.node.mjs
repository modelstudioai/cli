import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { skillObjects, syncReleaseSkills, skillScope } from "./release-skills.mjs";

void test("hash committed relative paths and raw bytes in byte order, ignoring working tree changes", (context) => {
  const cwd = mkdtempSync(join(tmpdir(), "release-skills-"));
  context.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  const root = join(cwd, "skills/bailian-test");
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, "docs/示 例"), Buffer.from([0, 10, 255]));
  const manifest = '---\nmetadata:\n  version: "1.2.3"\n---\nrelease';
  writeFileSync(join(root, "SKILL.md"), manifest);
  git("add", "skills");
  const tree = git("write-tree");
  writeFileSync(join(root, "SKILL.md"), "dirty");
  const digest = createHash("sha256")
    .update("SKILL.md" + manifest)
    .update("docs/示 例")
    .update(Buffer.from([0, 10, 255]))
    .digest("hex");
  assert.throws(() => skillObjects(tree, "1.2.4", cwd));
  assert.deepEqual(skillObjects(tree, "1.2.3", cwd), {
    "bailian-test": "sha256-" + digest + ".tar.br",
  });
});

const expected = { "bailian-test": "sha256-" + "a".repeat(64) + ".tar.br" };
const synced = {
  skills: {
    "bailian-test": { object: expected["bailian-test"], contentHash: "sha256:" + "a".repeat(64) },
    community: {},
  },
};
const stale = { skills: { "bailian-test": { object: "wrong" } } };
function fixture(responses, status = 202) {
  const writes = [];
  const options = {
    expected,
    canSync: () => true,
    trigger: "https://fc.invalid/base/",
    sleep: async () => {},
    request: async (url, init) => {
      assert.equal(init.redirect, "error");
      if (init.method === "POST") {
        writes.push(String(url));
        assert.equal(init.body, undefined);
        if (status === 0) throw new Error("lost response");
        return new Response(null, { status });
      }
      assert.equal(
        String(url),
        "https://bailian-wiki.oss-cn-hangzhou.aliyuncs.com/skills/index.json",
      );
      assert.equal(init.cache, "no-store");
      const next = responses.length > 1 ? responses.shift() : responses[0];
      return next === null ? new Response(null, { status: 503 }) : Response.json(next);
    },
  };
  return { options, writes };
}
void test("one FC poke despite index lag, transient read errors and missing entries", async () => {
  const { options, writes } = fixture([null, stale, null, { skills: {} }, synced]);
  await syncReleaseSkills(options);
  assert.deepEqual(writes, [
    "https://fc.invalid/base/publish-skills?repo=modelstudioai/cli&branch=main",
  ]);
});
void test("stale objects block completion even on HTTP success, repair checks first", async () => {
  const reads = [stale];
  const { options, writes } = fixture(reads);
  await assert.rejects(syncReleaseSkills(options), /bailian-test/);
  assert.equal(writes.length, 1);
  reads.unshift(synced);
  await syncReleaseSkills(options);
  assert.equal(writes.length, 1);
});
void test("failed FC response is recoverable and lost response is reconciled by digest", async () => {
  const failure = fixture([stale], 503);
  await assert.rejects(syncReleaseSkills(failure.options), /503/);
  assert.equal(failure.writes.length, 1);
  const lost = fixture([stale, synced], 0);
  await syncReleaseSkills(lost.options);
  assert.equal(lost.writes.length, 1);
});
void test("read-only confirmation, changed main and unavailable index cannot issue a POST", async () => {
  for (const overrides of [{ readOnly: true }, { canSync: () => false }]) {
    const { options, writes } = fixture([stale]);
    await assert.rejects(syncReleaseSkills({ ...options, ...overrides }));
    assert.equal(writes.length, 0);
  }
  const offline = fixture([null]);
  await assert.rejects(syncReleaseSkills(offline.options));
  assert.equal(offline.writes.length, 0);
  const already = fixture([synced]);
  await syncReleaseSkills({ ...already.options, canSync: () => false });
  assert.equal(already.writes.length, 0);
});

void test("a mismatched contentHash blocks completion even with the right filename", async () => {
  const invalid = structuredClone(synced);
  invalid.skills["bailian-test"].contentHash = "sha256:" + "b".repeat(64);
  const { options } = fixture([invalid]);
  await assert.rejects(syncReleaseSkills(options), /bailian-test/);
});

void test("only explicit repair can acknowledge a same-version successor, without FC writes", () => {
  const original = {
    source: "first",
    tip: "next",
    target: "sync-skills",
    original: expected,
    current: expected,
  };
  assert.equal(skillScope(original).readOnly, false);
  const changed = {
    ...original,
    current: { "bailian-test": "sha256-" + "b".repeat(64) + ".tar.br" },
  };
  assert.deepEqual(skillScope(changed), {
    expected: changed.current,
    skillsSource: "next",
    readOnly: true,
  });
  assert.throws(() => skillScope({ ...changed, target: "all" }), /sync-skills/);
  assert.throws(() => skillScope({ ...changed, current: {} }));
});
