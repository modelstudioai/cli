import { afterEach, expect, test } from "vite-plus/test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const fixtures = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
});

// Run real release entry scripts in an isolated repository, replacing only
// external build/publish operations. No test can publish npm or push git tags.
function setup() {
  const root = mkdtempSync(join(tmpdir(), "publish-test-"));
  fixtures.push(root);
  cpSync(new URL("./", import.meta.url), join(root, "tools/release"), { recursive: true });
  const write = (path, content) => writeFileSync(join(root, "tools/release", path), content);
  write(
    "lib/git.mjs",
    `
    export const headSha7 = () => 'abcdef0';
    export const utcDateStamp = () => '202610190900';
    export const currentBranch = () => 'main';
    export const isWorkingTreeClean = () => true;
    export const tagExists = () => false;
    export const createTag = (tag) => console.log('CREATE_TAG', tag);
    export const pushTag = (tag) => console.log('PUSH_TAG', tag);
  `,
  );
  write(
    "lib/npm.mjs",
    `
    import { readFileSync } from "node:fs";
    export const npmViewExists = () => process.env.TEST_PUBLISHED === 'yes';
    export const pnpmPublish = (pkg, { dryRun }) => {
      if (dryRun) { console.log("NPM_DRY_RUN", pkg.name); return; }
      const version = JSON.parse(readFileSync(new URL('../../../' + pkg.dir + '/package.json', import.meta.url))).version;
      console.log('NPM_PUBLISH', pkg.name, version);
    };
    export const pnpmPack = () => { throw new Error('unexpected pack'); };
  `,
  );
  write("lib/proc.mjs", `export const run = () => {};`);
  write(
    "check.mjs",
    `import { ALL_PACKAGES } from './lib/packages.mjs';
    import { loadAndValidatePackages } from './lib/validate.mjs';
    export async function runCheck() { return loadAndValidatePackages({ packages: ALL_PACKAGES }); }`,
  );
  write(
    "lib/binary-release.mjs",
    `export async function releaseBinaryArtifacts({ dryRun }) {
    if (dryRun) { console.log("BINARY_DRY_RUN"); return; }
    if (process.env.TEST_BINARY_FAIL) throw new Error('binary failed');
    console.log('BINARY');
  }`,
  );
  for (const directory of [
    "core",
    "runtime",
    "commands",
    "cli",
    "kscli",
    "bailian-kb-dsh",
    "bailian-memo-dsh",
  ]) {
    mkdirSync(join(root, "packages", directory), { recursive: true });
    writeFileSync(
      join(root, "packages", directory, "package.json"),
      JSON.stringify({
        name: directory.startsWith("bailian-")
          ? directory
          : directory === "kscli"
            ? "knowledge-studio-cli"
            : directory === "cli"
              ? "bailian-cli"
              : `bailian-cli-${directory}`,
        version: "1.2.0",
      }),
    );
  }
  const run = (script, args = [], env = {}) =>
    spawnSync(process.execPath, [join(root, "tools/release", script), ...args], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, CI: "true", ...env },
      cwd: root,
    });
  return { root, run };
}

test.each(["stable", "channel"])(
  "%s includes all seven packages with one version and publishes binaries first",
  (mode) => {
    const fixture = setup();
    const result = fixture.run(
      `publish-${mode}.mjs`,
      mode === "channel" ? ["--channel", "mcp"] : [],
    );
    expect(result.status, result.stderr).toBe(0);
    const published = result.stdout.split("\n").filter((line) => line.startsWith("NPM_PUBLISH"));
    const version = mode === "channel" ? "0.0.0-beta-abcdef0-202610190900" : "1.2.0";
    expect(published).toEqual(
      [
        "NPM_PUBLISH bailian-cli-core",
        "NPM_PUBLISH bailian-cli-runtime",
        "NPM_PUBLISH bailian-cli-commands",
        "NPM_PUBLISH bailian-cli",
        "NPM_PUBLISH knowledge-studio-cli",
        "NPM_PUBLISH bailian-kb-dsh",
        "NPM_PUBLISH bailian-memo-dsh",
      ].map((line) => `${line} ${version}`),
    );
    expect(result.stdout.indexOf("BINARY")).toBeLessThan(result.stdout.indexOf("NPM_PUBLISH"));
    expect(
      JSON.parse(readFileSync(join(fixture.root, "packages/kscli/package.json"))).version,
    ).toBe("1.2.0");
  },
);

test("a plugin version mismatch fails before any release writes", () => {
  const fixture = setup();
  const path = join(fixture.root, "packages/bailian-memo-dsh/package.json");
  const json = JSON.parse(readFileSync(path));
  json.version = "0.1.0";
  writeFileSync(path, JSON.stringify(json));
  const result = fixture.run("publish-stable.mjs");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("all package versions must match");
  expect(result.stdout).not.toMatch(/BINARY|NPM_PUBLISH|CREATE_TAG|PUSH_TAG/);
});

test("binary failure prevents npm publication and restores all seven channel versions", () => {
  const fixture = setup();
  const result = fixture.run("publish-channel.mjs", ["--channel", "mcp"], {
    TEST_BINARY_FAIL: "yes",
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("binary failed");
  expect(result.stdout).not.toContain("NPM_PUBLISH");
  for (const directory of [
    "core",
    "runtime",
    "commands",
    "cli",
    "kscli",
    "bailian-kb-dsh",
    "bailian-memo-dsh",
  ]) {
    expect(
      JSON.parse(readFileSync(join(fixture.root, "packages", directory, "package.json"))).version,
    ).toBe("1.2.0");
  }
});

test("an automated channel retry stays on the requested version and skips completed writes", () => {
  const fixture = setup();
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: fixture.root, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  git("init", "--quiet");
  git(
    "-c",
    "user.name=Release Test",
    "-c",
    "user.email=release@example.com",
    "commit",
    "--allow-empty",
    "-m",
    "fixture",
  );
  const sha = git("rev-parse", "HEAD");
  const version = "0.0.0-beta-" + sha.slice(0, 7) + "-202612090900-42";
  const request = { RELEASE_EXPECTED_SHA: sha, RELEASE_CHANNEL_VERSION: version };
  const publish = (extra = {}) =>
    fixture.run("publish-channel.mjs", ["--channel", "mcp"], { ...request, ...extra });
  const first = publish();
  expect(first.status, first.stderr).toBe(0);
  expect(first.stdout).toContain("NPM_PUBLISH bailian-cli " + version);
  const replay = publish({ TEST_PUBLISHED: "yes" });
  expect(replay.status, replay.stderr).toBe(0);
  expect(replay.stdout).toContain(version);
  expect(replay.stdout).not.toMatch(/BINARY|NPM_PUBLISH/);
  const invalid = publish({ RELEASE_EXPECTED_SHA: "f".repeat(40) });
  expect(invalid.status).toBe(1);
  expect(invalid.stdout).not.toMatch(/BINARY|NPM_PUBLISH/);
});

test.each(["stable", "channel"])("%s preview passes dry-run to every writer", (mode) => {
  const fixture = setup();
  const args = mode === "stable" ? ["--dry-run"] : ["--channel", "mcp", "--dry-run"];
  const result = fixture.run("publish-" + mode + ".mjs", args);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.match(/^NPM_DRY_RUN /gm)).toHaveLength(7);
  expect(result.stdout).toMatch(/^BINARY_DRY_RUN$/m);
  expect(result.stdout).not.toMatch(/^(CREATE_TAG|PUSH_TAG|NPM_PUBLISH|BINARY)\b/m);
});
