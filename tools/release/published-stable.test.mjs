import { test, expect } from "vite-plus/test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
    expect(input).not.toContain("bailian-release-capability-list");
    expect(input).toContain("只修改这九个文件");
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

test("stable generator enables capability reconciliation when both assets exist", () => {
  const dir = mkdtempSync(join(tmpdir(), "cli-release-capabilities-"));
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
  const old = "## [2.22.0] - 2026-12-10\n\n- Released.\n";
  const draft = "## [2.23.0] - 2026-12-11\n\n- Draft.\n\n" + old;
  try {
    git("init", "-q");
    for (const skillDir of [
      "skills/bailian-release-changelog",
      "skills/bailian-release-capability-list",
    ]) {
      const skill = readFileSync(new URL("./" + skillDir + "/SKILL.md", import.meta.url), "utf8");
      mkdirSync(join(dir, "tools/release", skillDir), { recursive: true });
      writeFileSync(join(dir, "tools/release", skillDir, "SKILL.md"), skill);
    }
    const capabilityDir = "skills/bailian-protocol/references/guides";
    mkdirSync(join(dir, capabilityDir), { recursive: true });
    writeFileSync(join(dir, capabilityDir, "capability-list.md"), "# Capability list\n");
    writeFileSync(join(dir, capabilityDir, "related-domains.md"), "# Related capability domains\n");
    for (const { dir: pkg } of ALL_PACKAGES) {
      mkdirSync(join(dir, pkg), { recursive: true });
      writeFileSync(join(dir, pkg, "package.json"), JSON.stringify({ version }));
    }
    writeFileSync(join(dir, "package.json"), "{}\n");
    for (const name of ["CHANGELOG.md", "CHANGELOG.zh.md"]) writeFileSync(join(dir, name), old);
    git("add", ".");
    git("commit", "-qm", "published");
    const published = git("rev-parse", "HEAD");
    git("tag", "v2.22.0");
    for (const { dir: pkg } of ALL_PACKAGES)
      writeFileSync(join(dir, pkg, "package.json"), JSON.stringify({ version: "2.23.0" }));
    for (const name of ["CHANGELOG.md", "CHANGELOG.zh.md"]) writeFileSync(join(dir, name), draft);
    git("commit", "-qam", "test merge");
    const base = git("rev-parse", "HEAD");
    const fakeBin = join(dir, ".git", "bin");
    mkdirSync(fakeBin);
    const prompt = join(dir, ".git", "agent-prompt");
    writeFileSync(
      join(fakeBin, "codex"),
      '#!/bin/sh\ncat > "$FIXTURE_PROMPT"\n' +
        "printf '# Capability list\\n\\n| id | name |\\n| --- | --- |\\n| doctor | 诊断 |\\n' > " +
        capabilityDir +
        "/capability-list.md\n",
      { mode: 0o755 },
    );
    const generate = spawnSync(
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
          RELEASE_BODY_FILE: join(dir, ".git", "body"),
          FIXTURE_PROMPT: prompt,
        },
      },
    );
    expect(generate.status).toBe(0);
    const input = readFileSync(prompt, "utf8");
    expect(input).toContain("name: bailian-release-capability-list");
    expect(input).toContain("先按 bailian-release-changelog");
    expect(input).toContain("再按 bailian-release-capability-list");
    expect(input).toContain(
      "只修改七个 package.json、两份 changelog、capability-list.md 和 related-domains.md",
    );
    expect(readFileSync(join(dir, capabilityDir, "capability-list.md"), "utf8")).toBe(
      "# Capability list\n\n| id     | name |\n| ------ | ---- |\n| doctor | 诊断 |\n",
    );
    expect(readFileSync(join(dir, capabilityDir, "related-domains.md"), "utf8")).toBe(
      "# Related capability domains\n",
    );
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("stable generator fails closed when the capability skill is empty", () => {
  const dir = mkdtempSync(join(tmpdir(), "cli-release-capabilities-empty-skill-"));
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
  const old = "## [2.22.0] - 2026-12-10\n\n- Released.\n";
  const draft = "## [2.23.0] - 2026-12-11\n\n- Draft.\n\n" + old;
  try {
    git("init", "-q");
    for (const skillDir of [
      "skills/bailian-release-changelog",
      "skills/bailian-release-capability-list",
    ]) {
      mkdirSync(join(dir, "tools/release", skillDir), { recursive: true });
      writeFileSync(
        join(dir, "tools/release", skillDir, "SKILL.md"),
        skillDir.endsWith("capability-list")
          ? "\n"
          : readFileSync(new URL("./" + skillDir + "/SKILL.md", import.meta.url), "utf8"),
      );
    }
    const capabilityDir = "skills/bailian-protocol/references/guides";
    mkdirSync(join(dir, capabilityDir), { recursive: true });
    writeFileSync(join(dir, capabilityDir, "capability-list.md"), "# Capability list\n");
    writeFileSync(join(dir, capabilityDir, "related-domains.md"), "# Related capability domains\n");
    for (const { dir: pkg } of ALL_PACKAGES) {
      mkdirSync(join(dir, pkg), { recursive: true });
      writeFileSync(join(dir, pkg, "package.json"), JSON.stringify({ version }));
    }
    for (const name of ["CHANGELOG.md", "CHANGELOG.zh.md"]) writeFileSync(join(dir, name), old);
    git("add", ".");
    git("commit", "-qm", "published");
    const published = git("rev-parse", "HEAD");
    git("tag", "v2.22.0");
    for (const { dir: pkg } of ALL_PACKAGES)
      writeFileSync(join(dir, pkg, "package.json"), JSON.stringify({ version: "2.23.0" }));
    for (const name of ["CHANGELOG.md", "CHANGELOG.zh.md"]) writeFileSync(join(dir, name), draft);
    git("commit", "-qam", "test merge");
    const base = git("rev-parse", "HEAD");
    const fakeBin = join(dir, ".git", "bin");
    mkdirSync(fakeBin);
    writeFileSync(join(fakeBin, "codex"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const generate = spawnSync(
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
          RELEASE_BODY_FILE: join(dir, ".git", "body"),
        },
      },
    );
    expect(generate.status).not.toBe(0);
    expect(generate.stderr).toMatch(/Capability skill is empty/);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("stable generator fails closed when capability assets exist without the skill", () => {
  const dir = mkdtempSync(join(tmpdir(), "cli-release-capabilities-skill-"));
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
  const old = "## [2.22.0] - 2026-12-10\n\n- Released.\n";
  const draft = "## [2.23.0] - 2026-12-11\n\n- Draft.\n\n" + old;
  try {
    git("init", "-q");
    const skillDir = "skills/bailian-release-changelog";
    const skill = readFileSync(new URL("./" + skillDir + "/SKILL.md", import.meta.url), "utf8");
    mkdirSync(join(dir, "tools/release", skillDir), { recursive: true });
    writeFileSync(join(dir, "tools/release", skillDir, "SKILL.md"), skill);
    const capabilityDir = "skills/bailian-protocol/references/guides";
    mkdirSync(join(dir, capabilityDir), { recursive: true });
    writeFileSync(join(dir, capabilityDir, "capability-list.md"), "# Capability list\n");
    writeFileSync(join(dir, capabilityDir, "related-domains.md"), "# Related capability domains\n");
    for (const { dir: pkg } of ALL_PACKAGES) {
      mkdirSync(join(dir, pkg), { recursive: true });
      writeFileSync(join(dir, pkg, "package.json"), JSON.stringify({ version }));
    }
    for (const name of ["CHANGELOG.md", "CHANGELOG.zh.md"]) writeFileSync(join(dir, name), old);
    git("add", ".");
    git("commit", "-qm", "published");
    const published = git("rev-parse", "HEAD");
    git("tag", "v2.22.0");
    for (const { dir: pkg } of ALL_PACKAGES)
      writeFileSync(join(dir, pkg, "package.json"), JSON.stringify({ version: "2.23.0" }));
    for (const name of ["CHANGELOG.md", "CHANGELOG.zh.md"]) writeFileSync(join(dir, name), draft);
    git("commit", "-qam", "test merge");
    const base = git("rev-parse", "HEAD");
    const fakeBin = join(dir, ".git", "bin");
    mkdirSync(fakeBin);
    writeFileSync(join(fakeBin, "codex"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const generate = spawnSync(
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
          RELEASE_BODY_FILE: join(dir, ".git", "body"),
        },
      },
    );
    expect(generate.status).not.toBe(0);
    expect(generate.stderr).toMatch(/bailian-release-capability-list\/SKILL\.md/);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("live validator skips missing capability assets and keeps date-only candidates non-substantive", async () => {
  const { SKILL_MANIFESTS } = await import("./release-automation.mjs");
  const dir = mkdtempSync(join(tmpdir(), "cli-release-no-capability-"));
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
    for (const file of SKILL_MANIFESTS) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), '---\nversion: "2.23.0"\n---\n');
    }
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
    git("commit", "-qam", "unpublished candidate");
    const base = git("rev-parse", "HEAD");
    for (const name of logs) writeFileSync(join(dir, name), draft.replace("12-11", "12-12"));
    writeFileSync(out, "");
    const validate = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./validate-prepared-release.mjs", import.meta.url))],
      {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          CANDIDATE_MODE: "live",
          RELEASE_BASE: base,
          RELEASE_PUBLISHED_SHA: published,
          RELEASE_PUBLISHED_VERSION: version,
          GITHUB_OUTPUT: out,
        },
      },
    );
    expect(validate.status).toBe(0);
    expect(validate.stdout).toContain("Only release formatting or dates changed");
    expect(readFileSync(out, "utf8")).toBe("");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("live validator treats capability asset edits as substantive on an unpublished same-version candidate", async () => {
  const { SKILL_MANIFESTS, CAPABILITY_ASSETS } = await import("./release-automation.mjs");
  const dir = mkdtempSync(join(tmpdir(), "cli-release-capability-substantive-"));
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
  const capabilityList = `# Capability list

Capability list (1 entries).

## Full-pull section titles (hard)

| 能力域 | 展示名（固定） |
| --- | --- |
| bailian-cli | 平台与通用能力 |

## Capability rows

| id | name (zh) | 能力域 | purpose (zh) | entry | changelog |
| --- | --- | --- | --- | --- | --- |
| text-chat | 文本对话 | [bailian-cli](../../../bailian-cli/SKILL.md) | chat | bl text chat --message <你的问题> | 1.0.0 |
`;
  const relatedDomains = `# Related capability domains

| domain skill | prefer (ordered list \`id\`s) | notes |
| --- | --- | --- |
| bailian-cli | text-chat | chat |
`;
  try {
    git("init", "-q");
    for (const file of SKILL_MANIFESTS) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), '---\nversion: "2.23.0"\n---\n');
    }
    const commandReference = join(dir, "skills/bailian-cli/references/commands/text.md");
    mkdirSync(dirname(commandReference), { recursive: true });
    writeFileSync(commandReference, "### `bl text chat`\n");
    mkdirSync(dirname(join(dir, CAPABILITY_ASSETS[0])), { recursive: true });
    writeFileSync(join(dir, CAPABILITY_ASSETS[0]), capabilityList);
    writeFileSync(join(dir, CAPABILITY_ASSETS[1]), relatedDomains);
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
    git("commit", "-qam", "unpublished candidate");
    const base = git("rev-parse", "HEAD");
    writeFileSync(
      join(dir, CAPABILITY_ASSETS[0]),
      capabilityList.replace("chat | bl text chat", "chat updated | bl text chat"),
    );
    writeFileSync(out, "");
    const validate = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./validate-prepared-release.mjs", import.meta.url))],
      {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          CANDIDATE_MODE: "live",
          RELEASE_BASE: base,
          RELEASE_PUBLISHED_SHA: published,
          RELEASE_PUBLISHED_VERSION: version,
          GITHUB_OUTPUT: out,
        },
      },
    );
    expect(validate.status).toBe(0);
    expect(validate.stdout).toContain("Prepared stable candidate 2.23.0");
    expect(readFileSync(out, "utf8")).toBe("version=2.23.0\n");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
