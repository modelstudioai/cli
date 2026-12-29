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
    export const npmViewExists = (name) => process.env.TEST_PUBLISHED === name;
    export const readRegistryTags = async () => ({mcp:process.env.TEST_TAG || "1.2.0-beta.358"});
    export const pnpmPublish = (pkg) => {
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
    `export async function releaseBinaryArtifacts() {
    if (process.env.TEST_BINARY_FAIL) throw new Error('binary failed');
    console.log('BINARY');
  }
  export async function finalizeRollingPointers() { console.log('POINTERS'); }`,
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
      env: {
        PATH: process.env.PATH,
        CI: "true",
        GITHUB_RUN_NUMBER: "358",
        GITHUB_RUN_ID: "9001",
        ...env,
      },
      cwd: root,
    });
  return { root, run };
}

test("channel includes all seven packages with one version and publishes binaries first", () => {
  const fixture = setup();
  const result = fixture.run("publish-channel.mjs", ["--channel", "mcp"]);
  expect(result.status, result.stderr).toBe(0);
  const published = result.stdout.split("\n").filter((line) => line.startsWith("NPM_PUBLISH"));
  const version = "1.2.0-beta.358";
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
  expect(result.stdout.indexOf("NPM_PUBLISH")).toBeLessThan(result.stdout.indexOf("POINTERS"));
  expect(JSON.parse(readFileSync(join(fixture.root, "packages/kscli/package.json"))).version).toBe(
    "1.2.0",
  );
});

test("new dispatches get distinct versions, retries resume the original version", () => {
  const { run } = setup();
  const publish = (env) => run("publish-channel.mjs", ["--channel", "mcp"], env);
  const retry = publish({ GITHUB_RUN_ATTEMPT: "2", TEST_PUBLISHED: "bailian-cli-core" });
  expect(retry.status, retry.stderr).toBe(0);
  expect(retry.stdout).toContain("bailian-cli-core@1.2.0-beta.358: already published");
  expect(retry.stdout).not.toContain("NPM_PUBLISH bailian-cli-core");
  expect(retry.stdout.match(/NPM_PUBLISH .* 1\.2\.0-beta\.358/g)).toHaveLength(6);
  const next = publish({ GITHUB_RUN_NUMBER: "359", GITHUB_RUN_ID: "9002" });
  expect(next.status, next.stderr).toBe(0);
  expect(next.stdout).toContain("version=1.2.0-beta.359");
});

test("only dry runs can omit the Publish run number", () => {
  const { run } = setup();
  for (const runNumber of [undefined, "", "0", "0358", "358.1", "abc"]) {
    const result = run("publish-channel.mjs", ["--channel", "mcp"], {
      GITHUB_RUN_NUMBER: runNumber,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("GITHUB_RUN_NUMBER");
    expect(result.stdout).not.toMatch(/BINARY|NPM_PUBLISH|POINTERS/);
  }
  const preview = run("publish-channel.mjs", ["--channel", "test", "--dry-run"], {
    GITHUB_RUN_NUMBER: undefined,
    GITHUB_RUN_ID: undefined,
  });
  expect(preview.status, preview.stderr).toBe(0);
  expect(preview.stdout).toContain("version=1.2.0-beta.1");
});

test("a plugin version mismatch fails before any release writes", () => {
  const fixture = setup();
  const path = join(fixture.root, "packages/bailian-memo-dsh/package.json");
  const json = JSON.parse(readFileSync(path));
  json.version = "0.1.0";
  writeFileSync(path, JSON.stringify(json));
  const result = fixture.run("publish-stable.mjs", ["--dry-run"]);
  const beta = fixture.run("publish-channel.mjs", ["--channel", "mcp"]);
  expect(beta.status).toBe(1);
  expect(beta.stderr).toContain("all package versions must match");
  expect(beta.stdout).not.toMatch(/BINARY|NPM_PUBLISH|POINTERS/);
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

test("channel guarded fallback checks the selected branch tip and release window before claiming", () => {
  const fixture = setup(),
    sha = "1".repeat(40),
    initial = "2".repeat(40);
  const gh = join(fixture.root, "gh");
  writeFileSync(
    gh,
    `#!/usr/bin/env node
const p=process.argv.at(-1),e=process.env;
if(p.endsWith("heads/feat/tts-training")) console.log(JSON.stringify({object:{sha:e.FEATURE}}));
else if(p.endsWith("heads/main")) console.log(JSON.stringify({object:{sha:e.MAIN}}));
else if(p.includes("matching-refs/tags/release-control/activated"))console.log(JSON.stringify(e.VIRGIN?[]:[{ref:"refs/tags/release-control/activated",object:{type:"commit",sha:e.MARKER||e.RELEASE_LEDGER_ROOT}}]));
else if(p.includes("matching-refs")) console.log(JSON.stringify(e.VIRGIN?[]:[{ref:"refs/heads/release-control/prepared-ledger",object:{sha:e.HEAD}}]));
else if(p.includes("git/commits")) console.log(JSON.stringify({message:"prepared release state v1\\n"+e.RECORD}));
else process.exit(1);`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(fixture.root, "tools/release/migration/ownership.mjs"),
    'export function claimRelease(remote, claim){console.log("CLAIM_VERSION", claim.version, claim.runId, claim.requireExisting)}',
  );
  const env = {
    PATH: fixture.root + ":" + process.env.PATH,
    RELEASE_ENFORCE_OWNERSHIP: "true",
    GITHUB_REF: "refs/heads/main",
    GITHUB_REPOSITORY: "modelstudioai/cli",
    GITHUB_SHA: sha,
    RELEASE_LEDGER_ROOT: initial,
    MAIN: sha,
    HEAD: initial,
  };
  const run = (overrides) =>
    fixture.run("publish-channel.mjs", ["--channel", "mcp"], {
      ...env,
      ...overrides,
    });
  const result = run({ VIRGIN: "1", RELEASE_LEDGER_ROOT: "" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.indexOf("CLAIM_VERSION")).toBeGreaterThan(-1);
  expect(result.stdout.indexOf("BINARY")).toBeGreaterThan(result.stdout.indexOf("CLAIM_VERSION"));
  const feature = { GITHUB_REF: "refs/heads/feat/tts-training", FEATURE: sha, MAIN: initial };
  const branchRun = run(feature);

  expect(branchRun.status, branchRun.stderr).toBe(0);
  expect(branchRun.stdout).toContain("CLAIM_VERSION 1.2.0-beta.358 9001 false");
  expect(branchRun.stdout).toContain("NPM_PUBLISH");
  const partialRetry = run({ ...feature, TEST_PUBLISHED: "bailian-cli-core" });
  expect(partialRetry.stdout).toContain("CLAIM_VERSION 1.2.0-beta.358 9001 true");

  const stale = run({ ...feature, FEATURE: initial });
  expect(stale.status).toBe(1);
  expect(stale.stdout).not.toMatch(/CLAIM_VERSION|BINARY|NPM_PUBLISH/);
  const same = "0.0.0-beta-abcdef0-202610190900";
  for (const version of [same, "0.0.0-beta-abcdef0-202610190901"]) {
    const id = {
      mode: "channel",
      version,
      distTag: "mcp",
      source: sha,
      digest: "a".repeat(64),
      generation: 3,
    };
    const partial = run({
      HEAD: sha,
      RECORD: JSON.stringify({ state: { id, github: true, oss: null, grants: {}, done: false } }),
    });
    expect(partial.stderr).toContain("requires original approved repair");
    expect(partial.status).toBe(1);
    expect(partial.stdout).not.toMatch(/CLAIM_VERSION|BINARY|NPM_PUBLISH|CREATE_TAG|PUSH_TAG/);
  }
});

test("retired stable writer rejects direct CI use and preserves the local validation command", () => {
  const { run } = setup();
  for (const [args, ok] of [
    [[], false],
    [["--dry-run"], true],
    [["--dry-run", "--skip-binary"], true],
  ]) {
    const result = run("publish-stable.mjs", args);
    expect(result.status, result.stderr).toBe(ok ? 0 : 1);
    if (!ok) expect(result.stderr).toContain("Publish → 正式版");
    expect(result.stdout).not.toMatch(/NPM_PUBLISH|CREATE_TAG|PUSH_TAG|POINTERS/);
  }
});

test("an existing beta on the wrong dist-tag stops before binary and CDN writes", () => {
  const { run } = setup();
  const result = run("publish-channel.mjs", ["--channel", "mcp"], {
    TEST_PUBLISHED: "bailian-cli-core",
    TEST_TAG: "1.2.0-beta.359",
  });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("mcp");
  expect(result.stdout).not.toMatch(/BINARY|NPM_PUBLISH|POINTERS/);
});
