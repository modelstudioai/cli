import { test, expect } from "vite-plus/test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { publishedStable } from "./lib/published-stable.mjs";
import { matrixAssetNames } from "./lib/binary-build.mjs";
import { ALL_PACKAGES } from "./lib/packages.mjs";

const version = "2.22.0",
  sha = "a".repeat(40),
  main = "b".repeat(40);
function fixture() {
  const release = {
    tag_name: "v" + version,
    draft: false,
    prerelease: false,
    published_at: "2026-12-11",
    assets: [...matrixAssetNames(version), "SHA256SUMS"].map((name) => ({
      name,
      state: "uploaded",
      size: 1,
    })),
  };
  const releases = [release];
  const tags = [{ name: release.tag_name, commit: { sha } }];
  const compare = { status: "ahead", merge_base_commit: { sha } };
  const data = new Map(
    ALL_PACKAGES.map(({ name }) => [
      name,
      { name, "dist-tags": { latest: version }, versions: { [version]: { version } } },
    ]),
  );
  const pointers = { "manifest.json": { version }, "latest.json": { version } };
  const api = {
    get: async (path) => {
      if (path === "/releases/latest") return release;
      expect(path).toBe("/compare/" + sha + "..." + main);
      return compare;
    },
    list: async (path) => {
      if (path === "/releases") return releases;
      expect(path).toBe("/tags");
      return tags;
    },
  };
  const read = async (url) => {
    const name = new URL(url).pathname.split("/").at(-1);
    return data.get(name) ?? pointers[name];
  };
  return {
    releases,
    release,
    tags,
    compare,
    data,
    pointers,
    run: () => publishedStable(api, main, read),
  };
}
test("official release, complete assets, seven registry tips, ancestry and both CDN pointers agree", async () => {
  expect(await fixture().run()).toEqual({ version, sha });
});
test("numbered beta releases, claims and npm versions do not advance the stable baseline", async () => {
  const state = fixture();
  const beta = "2.23.0-beta.358";
  state.releases.push({ tag_name: "v" + beta, prerelease: true });
  state.tags.push({ name: "v" + beta }, { name: "release-ownership/" + beta });
  for (const data of state.data.values()) data.versions[beta] = { version: beta };
  expect(await state.run()).toEqual({ version, sha });
});
test.each([
  ["draft", (f) => (f.release.draft = true)],
  ["prerelease", (f) => (f.release.prerelease = true)],
  ["newer draft release", (f) => f.releases.push({ tag_name: "v2.23.0", draft: true })],
  ["missing archive", (f) => f.release.assets.pop()],
  ["unknown baseline", (f) => f.tags.pop()],
  ["tag already occupied", (f) => f.tags.push({ name: "v2.23.0" })],
  ["unfinished owner", (f) => f.tags.push({ name: "release-ownership/2.23.0" })],
  ["diverged source", (f) => (f.compare.status = "diverged")],
  ["one package missing", (f) => f.data.delete("bailian-cli")],
  ["one stale npm tip", (f) => (f.data.get("bailian-memo-dsh")["dist-tags"].latest = "2.21.0")],
  [
    "version occupied without dist-tag",
    (f) => (f.data.get("knowledge-studio-cli").versions["2.23.0"] = {}),
  ],
  ["split CDN pointer", (f) => (f.pointers["latest.json"].version = "2.23.0")],
])("%s stops selection", async (_name, change) => {
  const f = fixture();
  change(f);
  await expect(f.run()).rejects.toThrow();
});

test("validator entry on pinned main permits revising an unpublished bilingual draft", () => {
  const dir = mkdtempSync(join(tmpdir(), "cli-release-baseline-"));
  const out = join(dir, ".git", "release-outputs");
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgSign=false",
        ...args,
      ],
      { cwd: dir, encoding: "utf8" },
    ).trim();
  const logs = ["CHANGELOG.md", "CHANGELOG.zh.md"];
  const old = "## [2.22.0] - 2026-12-10\n\n- Released.\n";
  const draft = "## [2.23.0] - 2026-12-11\n\n- Draft.\n\n" + old;
  try {
    git("init", "-q");
    const skillDir = "skills/bailian-release-changelog";
    const skill = readFileSync(
      new URL("./" + skillDir + "/SKILL.md", import.meta.url),
      "utf8",
    ).trim();
    mkdirSync(join(dir, "tools/release", skillDir), { recursive: true });
    writeFileSync(join(dir, "tools/release", skillDir, "SKILL.md"), skill);
    for (const { dir: pkg } of ALL_PACKAGES) {
      mkdirSync(join(dir, pkg), { recursive: true });
      writeFileSync(join(dir, pkg, "package.json"), JSON.stringify({ version }));
    }
    for (const name of logs) writeFileSync(join(dir, name), old);
    git("add", ".");
    git("commit", "-qm", "published");
    const published = git("rev-parse", "HEAD");
    git("tag", "v2.22.0");
    for (const { dir: pkg } of ALL_PACKAGES)
      writeFileSync(join(dir, pkg, "package.json"), JSON.stringify({ version: "2.23.0" }));
    for (const name of logs) writeFileSync(join(dir, name), draft);
    git("commit", "-qam", "test merge");
    const base = git("rev-parse", "HEAD");
    const fakeBin = join(dir, ".git", "bin");
    mkdirSync(fakeBin);
    const prompt = join(dir, ".git", "agent-prompt");
    const body = join(dir, ".git", "body");
    writeFileSync(
      join(fakeBin, "codex"),
      '#!/bin/sh\ncat > "$FIXTURE_PROMPT"\nprintf "RELEASE_DECISION: %s\\n\\nNotes\\n" "$FIXTURE_DECISION" > "$RELEASE_BODY_FILE"\n',
      { mode: 0o755 },
    );
    const runGeneration = (policy, decision) =>
      spawnSync(
        process.execPath,
        [fileURLToPath(new URL("./generate-stable-candidate.mjs", import.meta.url))],
        {
          cwd: dir,
          encoding: "utf8",
          env: {
            PATH: fakeBin + ":" + process.env.PATH,
            RELEASE_BASE: base,
            RELEASE_PUBLISHED_VERSION: version,
            RELEASE_PUBLISHED_SHA: published,
            RELEASE_CODEX_BASE_URL: "https://fixture.invalid/v1",
            RELEASE_CODEX_MODEL: "fixture",
            RELEASE_CODEX_API_KEY: "fake-test-input",
            RELEASE_BODY_FILE: body,
            RELEASE_POLICY: policy,
            FIXTURE_DECISION: decision,
            FIXTURE_PROMPT: prompt,
          },
        },
      );
    const generate = runGeneration("automatic", "minor");
    expect(generate.status).toBe(0);
    const input = readFileSync(prompt, "utf8");
    expect(input.split(skill)).toHaveLength(2);
    expect(input).not.toMatch(/\*\*(更新|Updates) · /);
    expect(input).toContain("### CLI 更新\n\n- [变更] **`--to` 版本固定（不兼容变更）**：");
    expect(input).toContain(
      "### CLI updates\n\n- [Changed] **`--to` version pinning (Breaking change)**: ",
    );
    expect(input).not.toMatch(/### (安全|Security)|\[(安全|Security)\]/);
    expect(input).toContain("对应能力下，使用 [修复] / [Fixed]");
    for (const field of ["restored", "unchanged", "reason"])
      expect(input).toContain("`" + field + "`");
    const examples = skill.split("\n").filter((line) => line.startsWith("- ["));
    expect(examples.length).toBeGreaterThan(0);
    for (const line of examples) {
      const separator = /^- \[[a-z]+\]/i.test(line) ? ": " : "：";
      expect(line.split("**")[2]?.startsWith(separator)).toBe(true);
    }
    expect(skill).not.toMatch(/【不兼容】|\*\*Breaking:\*\*/);
    expect(input).toContain("先按用户任务归并");
    expect(input).toContain("全范围证据清单");
    expect(input).toContain("新增 → 变更 → 修复（Added → Changed → Fixed）");
    expect(input).toContain("用证据清单反查两份正文");
    expect(input).toContain("证据不足时仅在 PR 正文列为待核实，不写入日志");
    expect(input).toContain("v2.22.0 的提交是 " + published);
    const validate = (policy = "automatic") => {
      writeFileSync(out, "");
      return spawnSync(
        process.execPath,
        [fileURLToPath(new URL("./validate-prepared-release.mjs", import.meta.url))],
        {
          cwd: dir,
          encoding: "utf8",
          env: {
            ...process.env,
            RELEASE_BASE: base,
            RELEASE_PUBLISHED_SHA: published,
            RELEASE_PUBLISHED_VERSION: version,
            GITHUB_OUTPUT: out,
            RELEASE_POLICY: policy,
            RELEASE_BODY_FILE: body,
          },
        },
      );
    };
    expect(validate().status).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("");
    for (const name of logs) writeFileSync(join(dir, name), draft.replace("12-11", "12-12"));
    expect(validate().status).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("");
    for (const name of logs)
      writeFileSync(join(dir, name), draft.replace("Draft.", "Revised candidate."));
    expect(validate().status).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("version=2.23.0\n");
    for (const text of [
      draft.replace("Released.", "Rewritten history."),
      draft + draft,
      draft.replace("2.23.0", "2.22.0"),
    ]) {
      writeFileSync(join(dir, logs[0]), text);
      expect(validate().status).not.toBe(0);
    }
    writeFileSync(join(dir, logs[0]), draft);
    expect(runGeneration("automatic", "hold").status).not.toBe(0);
    expect(runGeneration("major", "major").status).toBe(0);
    expect(readFileSync(prompt, "utf8")).toContain("用户明确要求大版本");
    for (const { dir: pkg } of ALL_PACKAGES)
      writeFileSync(join(dir, pkg, "package.json"), JSON.stringify({ version: "3.0.0" }));
    for (const name of logs) writeFileSync(join(dir, name), draft.replace("2.23.0", "3.0.0"));
    expect(validate().status).not.toBe(0);
    expect(validate("major").status).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("version=3.0.0\n");
    writeFileSync(join(dir, "unexpected.txt"), "unexpected");
    expect(validate("major").status).not.toBe(0);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
