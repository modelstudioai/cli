import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { ALL_PACKAGES } from "./lib/packages.mjs";

const script = fileURLToPath(new URL("./rehearsal.mjs", import.meta.url));
const workflow = parse(
  readFileSync(new URL("../../.github/workflows/release-start.yml", import.meta.url), "utf8"),
);
let root, cwd, sha;
const git = (...args) =>
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

function commit(message) {
  git("add", ".");
  git(
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-qm",
    message,
  );
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "release-rehearsal-"));
  cwd = join(root, "repo");
  mkdirSync(cwd);
  git("init", "-q");
  for (const { dir } of ALL_PACKAGES) {
    mkdirSync(join(cwd, dir), { recursive: true });
    writeFileSync(join(cwd, dir, "package.json"), JSON.stringify({ version: "2.10.9" }));
  }
  commit("prepare release");
  writeFileSync(join(cwd, "packages/core/change.txt"), "local change");
  commit("fix(core): improve input validation");
  sha = git("rev-parse", "HEAD");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function context(id = 41, channel = "") {
  const temp = join(root, String(id));
  mkdirSync(temp);
  const meta = {
    id,
    repository: { full_name: "modelstudioai/cli" },
    event: "workflow_dispatch",
    path: ".github/workflows/release-start.yml",
    head_branch: "main",
    head_sha: sha,
    created_at: new Date().toISOString(),
    conclusion: "success",
    display_title: "发布预演 · prepare · " + (channel || "stable"),
  };
  const metadata = () => writeFileSync(join(temp, "rehearsal-run.json"), JSON.stringify(meta));
  metadata();
  writeFileSync(join(temp, "rehearsal-main"), sha);
  const directory = join(temp, "release-rehearsal");
  const args = (op) => ({
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      RUNNER_TEMP: temp,
      GITHUB_RUN_ID: op === "prepare" ? String(id) : "99",
      PREVIEW_RUN: String(id),
      GITHUB_REF: "refs/heads/main",
      GITHUB_SHA: sha,
      GITHUB_REPOSITORY: "modelstudioai/cli",
      CHANNEL: op === "prepare" ? channel : "",
    },
  });
  const run = (op) => spawnSync(process.execPath, [script, op], args(op));
  return { run, meta, metadata, directory, args };
}

test.each(["", "mcp"])("prepare and rehearse all decisions for channel %j", (channel) => {
  const { run, directory } = context(41, channel);
  expect(run("prepare").status).toBe(0);
  const file = join(directory, "plan.json");
  const first = readFileSync(file, "utf8");
  expect(JSON.parse(first)).toMatchObject({
    sourceSha: sha,
    version: channel ? "0.0.0-beta-" + sha.slice(0, 7) + "-41" : "2.10.10",
  });
  for (const name of ["CHANGELOG.en.txt", "CHANGELOG.zh.txt"])
    expect(readFileSync(join(directory, name), "utf8")).toContain(
      "fix(core): improve input validation",
    );
  for (const [op, label] of [
    ["approve", "模拟批准"],
    ["reject", "模拟拒绝"],
    ["cancel", "模拟取消"],
    ["approve", "模拟批准"],
  ]) {
    const result = run(op);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(label);
  }
  expect(run("prepare").status).toBe(0);
  expect(readFileSync(file, "utf8")).toBe(first);
  expect(git("status", "--porcelain")).toBe("");
});

test("expired, stale, failed or unrelated sources fail review", () => {
  const { run, meta, metadata } = context();
  expect(run("prepare").status).toBe(0);
  for (const [key, value] of [
    ["created_at", "2020-01-01T00:00:00Z"],
    ["head_sha", "0".repeat(40)],
    ["conclusion", "failure"],
    ["path", ".github/workflows/ci.yml"],
    ["repository", { full_name: "example/other" }],
    ["display_title", "unrelated"],
  ]) {
    const old = meta[key];
    meta[key] = value;
    metadata();
    expect(run("approve").status).toBe(1);
    meta[key] = old;
  }
});

test("missing and damaged artifacts require regeneration of the original plan", () => {
  const { run, directory } = context();
  expect(run("approve").status).toBe(1);
  expect(run("prepare").status).toBe(0);
  for (const name of ["plan.json", "CHANGELOG.en.txt", "CHANGELOG.zh.txt"]) {
    rmSync(join(directory, name));
    expect(run("approve").status).toBe(1);
    writeFileSync(join(directory, name), "damaged");
    expect(run("approve").status).toBe(1);
    expect(run("prepare").status).toBe(0);
    expect(run("approve").status).toBe(0);
  }
});

test("parallel preparations use separate artifacts and stable per-run versions", async () => {
  const results = await Promise.all(
    [41, 42].map(async (id) => {
      const x = context(id, "mcp");
      const { execFile } = await import("node:child_process");
      await new Promise((resolve, reject) =>
        execFile(process.execPath, [script, "prepare"], x.args("prepare"), (e) =>
          e ? reject(e) : resolve(),
        ),
      );
      return JSON.parse(readFileSync(join(x.directory, "plan.json"), "utf8")).version;
    }),
  );
  expect(new Set(results).size).toBe(2);
});

test("the dispatch workflow only reads repository data and exchanges run artifacts", () => {
  expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
  expect(workflow.permissions).toEqual({ contents: "read", actions: "read" });
  expect(Object.keys(workflow.jobs)).toEqual(["rehearse"]);
  const job = workflow.jobs.rehearse;
  expect(job.environment).toBeUndefined();
  expect(job.permissions).toBeUndefined();
  expect(job.steps.map((s) => s.uses).filter(Boolean)).toEqual([
    "actions/checkout@v6",
    "actions/download-artifact@v8",
    "actions/upload-artifact@v7",
  ]);
  expect(job.steps.find((s) => s.uses === "actions/checkout@v6").with["persist-credentials"]).toBe(
    false,
  );
  expect(job.steps.find((s) => s.name === "执行发布预演").run).toBe(
    'node tools/release/rehearsal.mjs "$OPERATION"',
  );
});

test("rerunning an old review after main advances fails at the command entry point", () => {
  const x = context();
  expect(x.run("prepare").status).toBe(0);
  writeFileSync(join(root, "41", "rehearsal-main"), "f".repeat(40));
  const result = x.run("approve");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Main advanced");
});

test.each([
  ["prepare", "", "", 0],
  ["approve", "41", "", 0],
  ["cancel", "41", "", 0],
  ["prepare", "41", "", 1],
  ["approve", "", "", 1],
  ["approve", "bad", "", 1],
  ["approve", "41", "mcp", 1],
  ["publish", "41", "", 1],
])("dispatch input %s / %j / %j yields %i", (operation, source, channel, expected) => {
  const command = workflow.jobs.rehearse.steps[0].run;
  const result = spawnSync("bash", ["-c", command], {
    env: {
      GITHUB_REPOSITORY: "modelstudioai/cli",
      GITHUB_REF: "refs/heads/main",
      GITHUB_RUN_ID: "99",
      GITHUB_ENV: join(root, "env"),
      OPERATION: operation,
      SOURCE_RUN: source,
      CHANNEL: channel,
    },
  });
  expect(result.status).toBe(expected);
});

test("reformatting the manifest after a feature preserves the release boundary", () => {
  const release = git("rev-parse", "HEAD^");
  writeFileSync(
    join(cwd, "packages/core/package.json"),
    JSON.stringify({ name: "core", version: "2.10.9" }, null, 2),
  );
  commit("format manifest");
  sha = git("rev-parse", "HEAD");
  const x = context();
  expect(x.run("prepare").status).toBe(0);
  expect(JSON.parse(readFileSync(join(x.directory, "plan.json"))).base).toBe(release);
  expect(readFileSync(join(x.directory, "CHANGELOG.en.txt"), "utf8")).toContain(
    "improve input validation",
  );
});
test("a merged version bump starts the first-parent changelog at the merge", () => {
  const original = git("branch", "--show-current");
  git("checkout", "-qb", "fixture-bump");
  for (const { dir } of ALL_PACKAGES)
    writeFileSync(join(cwd, dir, "package.json"), JSON.stringify({ version: "2.11.0" }));
  commit("bump on release branch");
  git("checkout", "-q", original);
  git(
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "merge",
    "--no-ff",
    "-qm",
    "merge release",
    "fixture-bump",
  );
  const boundary = git("rev-parse", "HEAD");
  writeFileSync(join(cwd, "packages/core/feature"), "new");
  commit("feature after release");
  sha = git("rev-parse", "HEAD");
  const x = context();
  expect(x.run("prepare").status).toBe(0);
  expect(JSON.parse(readFileSync(join(x.directory, "plan.json")))).toMatchObject({
    version: "2.11.1",
    base: boundary,
  });
  const notes = readFileSync(join(x.directory, "CHANGELOG.zh.txt"), "utf8");
  expect(notes).toContain("feature after release");
  expect(notes).not.toContain("improve input validation");
});
test("decision titles reference the request while prepare titles preserve channel identity", () => {
  expect(workflow["run-name"]).toBe(workflow["run-name"].trim());
  expect(workflow["run-name"]).toContain(
    "inputs.operation == 'prepare' && (inputs.channel || 'stable') || format('申请 #{0}', inputs.source_run)",
  );
});
