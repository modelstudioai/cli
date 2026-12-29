import { test, expect } from "vite-plus/test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { publishedStable } from "./lib/published-stable.mjs";
import { validateCapabilityAssetRegions, validateCapabilityAssets } from "./release-automation.mjs";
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

test("stable workflow installs the formatter only when capability assets exist", async () => {
  const { parse } = await import("yaml");
  const workflow = parse(
    readFileSync(new URL("../../.github/workflows/publish.yml", import.meta.url), "utf8"),
  );
  const steps = workflow.jobs.generate.steps;
  const probe = steps.find((step) => step.id === "capability-assets");
  const install = steps.find((step) => step.name === "安装隔离格式化工具");
  expect(probe).toBeDefined();
  expect(install.if).toBe("steps.capability-assets.outputs.present == 'true'");
  expect(install.run).toContain("npm install --global oxfmt@0.68.0");
  const paths = [
    "skills/bailian-protocol/references/guides/capability-list.md",
    "skills/bailian-protocol/references/guides/related-domains.md",
  ];
  for (const present of [[], paths, [paths[0]]]) {
    const dir = mkdtempSync(join(tmpdir(), "cli-release-formatter-probe-"));
    try {
      const git = (...args) =>
        execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
          cwd: dir,
          encoding: "utf8",
        }).trim();
      git("init", "-q");
      for (const path of present) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), "fixture\n");
      }
      git("add", ".");
      git(
        "-c",
        "user.name=fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "--allow-empty",
        "-qm",
        "fixture",
      );
      const output = join(dir, "output");
      const result = spawnSync("bash", ["-euo", "pipefail", "-c", probe.run], {
        cwd: dir,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          RELEASE_BASE: git("rev-parse", "HEAD"),
          GITHUB_OUTPUT: output,
        },
      });
      if (present.length === 1) {
        expect(result.status).not.toBe(0);
        expect(result.stdout).toContain("must be added together");
      } else {
        expect(result.status).toBe(0);
        expect(readFileSync(output, "utf8")).toBe(
          "present=" + (present.length === 2 ? "true" : "false") + "\n",
        );
      }
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }
  const failureDir = mkdtempSync(join(tmpdir(), "cli-release-formatter-probe-failure-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: failureDir });
    const output = join(failureDir, "output");
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", probe.run], {
      cwd: failureDir,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        RELEASE_BASE: "not-a-commit",
        GITHUB_OUTPUT: output,
      },
    });
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("present=");
    expect(result.stderr).toContain("not-a-commit");
  } finally {
    rmSync(failureDir, { force: true, recursive: true });
  }
});

test("stable generator formats capability tables and rejects formatter-time mutations", () => {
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
  const capabilityBefore = [
    "Capability list (1 entries)",
    "",
    "* keep this bullet marker",
    "",
    "Snapshot baseline: fixture",
    "",
    "## Full-pull section titles (hard)",
    "",
    "| 能力域 | 展示名（固定） |",
    "| --- | --- |",
    "| bailian-cli | CLI |",
    "",
    "## Capability rows",
    "",
    "| id | name (zh) | 能力域 | purpose (zh) | entry | changelog |",
    "| --- | --- | --- | --- | --- | --- |",
    "| doctor | 诊断 | [bailian-cli](../../../bailian-cli/SKILL.md) | 诊断问题 | bl doctor | fixture |",
    "",
    "* keep this trailing bullet marker",
    "",
  ].join("\n");
  const relatedBefore = [
    "# Related capability domains",
    "",
    "* keep this related bullet marker",
    "",
    "| domain skill | prefer (ordered list `id`s) | notes |",
    "| --- | --- | --- |",
    "| bailian-cli | doctor | fixture |",
    "",
    "* keep this related trailing bullet marker",
    "",
  ].join("\n");
  const capabilityAfter = capabilityBefore.replace("诊断问题", "体检与诊断");
  const relatedAfter = relatedBefore.replace("fixture |", "updated fixture |");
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
    writeFileSync(join(dir, capabilityDir, "capability-list.md"), capabilityBefore);
    writeFileSync(join(dir, capabilityDir, "related-domains.md"), relatedBefore);
    for (const { dir: pkg } of ALL_PACKAGES) {
      mkdirSync(join(dir, pkg), { recursive: true });
      writeFileSync(join(dir, pkg, "package.json"), JSON.stringify({ version }));
    }
    writeFileSync(join(dir, "package.json"), "{}\n");
    writeFileSync(
      join(dir, "vite.config.ts"),
      'throw new Error("workspace formatter config must not execute");\n',
    );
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
    const fsmonitorMarker = join(dir, ".git", "fsmonitor-marker");
    const formatterMutationMarker = join(dir, ".git", "formatter-mutation");
    const fsmonitorScript = join(dir, ".git", "fsmonitor.cjs");
    const fsmonitorSource =
      "require('node:fs').writeFileSync(" +
      JSON.stringify(fsmonitorMarker) +
      ", process.env.RELEASE_CODEX_API_KEY || 'no-secret');\n";
    writeFileSync(
      join(fakeBin, "codex"),
      "#!/usr/bin/env node\n" +
        "const fs = require('node:fs');\n" +
        "const cp = require('node:child_process');\n" +
        "fs.writeFileSync(process.env.FIXTURE_PROMPT, fs.readFileSync(0, 'utf8'));\n" +
        "fs.writeFileSync(" +
        JSON.stringify(join(capabilityDir, "capability-list.md")) +
        ", " +
        JSON.stringify(capabilityAfter) +
        ");\n" +
        "fs.writeFileSync(" +
        JSON.stringify(join(capabilityDir, "related-domains.md")) +
        ", " +
        JSON.stringify(relatedAfter) +
        ");\n" +
        "fs.writeFileSync(" +
        JSON.stringify(fsmonitorScript) +
        ", " +
        JSON.stringify(fsmonitorSource) +
        ");\n" +
        "cp.execFileSync('git', ['config', 'core.fsmonitor', process.execPath + ' ' + " +
        JSON.stringify(fsmonitorScript) +
        "], { cwd: process.cwd() });\n",
      { mode: 0o755 },
    );
    const require = createRequire(import.meta.url);
    const vitePlusRequire = createRequire(require.resolve("vite-plus/package.json"));
    const oxfmtBin = join(dirname(vitePlusRequire.resolve("oxfmt/package.json")), "bin", "oxfmt");
    const formatter = join(fakeBin, "oxfmt");
    writeFileSync(
      formatter,
      "#!/usr/bin/env node\n" +
        "const fs = require('node:fs');\n" +
        "if (process.env.RELEASE_CODEX_API_KEY || process.env.FIXTURE_SECRET) process.exit(97);\n" +
        "void import(" +
        JSON.stringify(pathToFileURL(oxfmtBin).href) +
        ").then(() => {\n" +
        "  if (fs.existsSync(" +
        JSON.stringify(formatterMutationMarker) +
        ")) fs.appendFileSync(" +
        JSON.stringify(join(dir, capabilityDir, "capability-list.md")) +
        ", '\\nconcurrent edit\\n');\n" +
        "});\n",
      { mode: 0o755 },
    );
    const generateEnvironment = {
      PATH: fakeBin + ":" + process.env.PATH,
      RELEASE_BASE: base,
      RELEASE_PUBLISHED_VERSION: version,
      RELEASE_PUBLISHED_SHA: published,
      RELEASE_CODEX_BASE_URL: "https://fixture.invalid/v1",
      RELEASE_CODEX_MODEL: "fixture",
      RELEASE_CODEX_API_KEY: "fake-test-input",
      RELEASE_BODY_FILE: join(dir, ".git", "body"),
      RELEASE_FORMATTER: formatter,
      FIXTURE_SECRET: "must-not-reach-formatter",
      FIXTURE_PROMPT: prompt,
    };
    const generate = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./generate-stable-candidate.mjs", import.meta.url))],
      {
        cwd: dir,
        encoding: "utf8",
        env: generateEnvironment,
      },
    );
    expect(generate.status).toBe(0);
    expect(existsSync(fsmonitorMarker)).toBe(false);
    const input = readFileSync(prompt, "utf8");
    expect(input).toContain("name: bailian-release-capability-list");
    expect(input).toContain("先按 bailian-release-changelog");
    expect(input).toContain("再按 bailian-release-capability-list");
    expect(input).toContain(
      "只修改七个 package.json、两份 changelog、capability-list.md 和 related-domains.md",
    );
    const formattedCapabilityList = readFileSync(
      join(dir, capabilityDir, "capability-list.md"),
      "utf8",
    );
    const formattedRelatedDomains = readFileSync(
      join(dir, capabilityDir, "related-domains.md"),
      "utf8",
    );
    expect(formattedCapabilityList).toContain("* keep this bullet marker");
    expect(formattedCapabilityList).toContain("* keep this trailing bullet marker");
    expect(formattedRelatedDomains).toContain("* keep this related bullet marker");
    expect(formattedRelatedDomains).toContain("* keep this related trailing bullet marker");
    expect(formattedCapabilityList).not.toContain("- keep this");
    expect(formattedRelatedDomains).not.toContain("- keep this");
    expect(formattedCapabilityList).toContain("| doctor |");
    expect(formattedRelatedDomains).toContain(
      "| domain skill | prefer (ordered list `id`s) | notes           |\n" +
        "| ------------ | --------------------------- | --------------- |\n" +
        "| bailian-cli  | doctor                      | updated fixture |",
    );
    expect(() =>
      validateCapabilityAssetRegions(
        capabilityBefore,
        formattedCapabilityList,
        relatedBefore,
        formattedRelatedDomains,
      ),
    ).not.toThrow();
    expect(() =>
      validateCapabilityAssets(formattedCapabilityList, formattedRelatedDomains, {
        commands: new Map([["bl doctor", new Set(["bailian-cli"])]]),
      }),
    ).not.toThrow();

    writeFileSync(formatterMutationMarker, "mutate after formatting\n");
    const mutatedGenerate = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./generate-stable-candidate.mjs", import.meta.url))],
      {
        cwd: dir,
        encoding: "utf8",
        env: generateEnvironment,
      },
    );
    expect(mutatedGenerate.status).not.toBe(0);
    expect(mutatedGenerate.stderr).toMatch(/Capability asset changed before formatting/);
    const mutatedCapabilityList = readFileSync(
      join(dir, capabilityDir, "capability-list.md"),
      "utf8",
    );
    expect(mutatedCapabilityList).toContain("concurrent edit");
    expect(mutatedCapabilityList).toContain("体检与诊断");
    expect(existsSync(fsmonitorMarker)).toBe(false);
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
