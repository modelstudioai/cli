import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALL_PACKAGES } from "./lib/packages.mjs";
import { assertChannel } from "./lib/validate.mjs";

const env = process.env;
const operation = process.argv[2];
const directory = join(env.RUNNER_TEMP, "release-rehearsal");
const run = JSON.parse(readFileSync(join(env.RUNNER_TEMP, "rehearsal-run.json"), "utf8"));
const read = (file) => readFileSync(join(directory, file), "utf8");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const preparing = operation === "prepare";
assert.ok(["prepare", "approve", "reject", "cancel"].includes(operation), "Unknown rehearsal step");
assert.equal(env.GITHUB_REF, "refs/heads/main");
assert.equal(run.repository.full_name, env.GITHUB_REPOSITORY);
assert.equal(run.path, ".github/workflows/release-start.yml");
assert.equal(run.event, "workflow_dispatch");
assert.equal(run.head_branch, "main");
assert.match(env.PREVIEW_RUN, /^[1-9][0-9]*$/);
assert.equal(String(run.id), env.PREVIEW_RUN);
assert.match(run.head_sha, /^[0-9a-f]{40}$/);
assert.equal(
  run.head_sha,
  env.GITHUB_SHA,
  "Source changed. Prepare a new rehearsal on current main.",
);
assert.equal(git("rev-parse", "HEAD"), run.head_sha);
assert.equal(
  readFileSync(join(env.RUNNER_TEMP, "rehearsal-main"), "utf8").trim(),
  run.head_sha,
  "Main advanced. Prepare a new rehearsal.",
);
const age = Date.now() - Date.parse(run.created_at);
assert.ok(age >= 0 && age < 7 * 86400000, "Rehearsal expired. Prepare a new rehearsal.");
if (preparing) assert.equal(String(run.id), env.GITHUB_RUN_ID);
else {
  assert.equal(run.conclusion, "success", "Preparation must complete successfully");
  assert.ok(!env.CHANNEL, "Review the channel recorded in the preparation");
}

const channel = preparing ? env.CHANNEL || "" : JSON.parse(read("plan.json")).channel;
if (channel !== "") {
  assertChannel(channel);
  assert.notEqual(channel, "stable");
}
assert.equal(
  run.display_title,
  "发布预演 · prepare · " + (channel || "stable"),
  "Source run or channel mismatch",
);
const versions = ALL_PACKAGES.map(
  ({ dir }) => JSON.parse(git("show", "HEAD:" + dir + "/package.json")).version,
);
assert.equal(new Set(versions).size, 1, "Package versions disagree");
const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(versions[0]);
assert.ok(match, "Expected a stable source version");
const version = channel
  ? "0.0.0-beta-" + run.head_sha.slice(0, 7) + "-" + run.id
  : match[1] + "." + match[2] + "." + (BigInt(match[3]) + 1n);
// Walk manifest changes on main, including merges, and compare the JSON value.
const manifest = "packages/core/package.json";
const history = git("log", "--first-parent", "--format=%H", "HEAD", "--", manifest);
let base;
for (const commit of history.split("\n")) {
  const [, parent] = git("rev-list", "--parents", "-1", commit).split(" ");
  if (
    !parent ||
    !git("ls-tree", parent, "--", manifest) ||
    JSON.parse(git("show", parent + ":" + manifest)).version !== versions[0]
  ) {
    base = commit;
    break;
  }
}
assert.ok(base, "Missing version history");
const changes = git("log", "--first-parent", "--format=%H %s", base + "..HEAD");
const paths = git("diff", "--name-only", base + "..HEAD")
  .split("\n")
  .filter(Boolean);
const packagesChanged = ALL_PACKAGES.filter(({ dir }) =>
  paths.some((path) => path.startsWith(dir + "/")),
).map(({ name }) => name);
const englishImpact =
  paths.length +
  " changed files. Release packages touched: " +
  (packagesChanged.join(", ") || "none") +
  ".";
const chineseImpact =
  "共变更 " + paths.length + " 个文件，涉及发布包：" + (packagesChanged.join("、") || "无") + "。";
const plan = {
  rehearsal: true,
  repository: env.GITHUB_REPOSITORY,
  sourceRun: run.id,
  sourceSha: run.head_sha,
  base,
  channel,
  version,
  packages: ALL_PACKAGES.map(({ name }) => name),
};
const files = {
  "plan.json": JSON.stringify(plan, null, 2) + "\n",
  "CHANGELOG.en.txt":
    "Release rehearsal " +
    version +
    "\nChanges since " +
    versions[0] +
    " (original commit subjects)\n" +
    englishImpact +
    "\n" +
    (changes || "No new commits.") +
    "\n",
  "CHANGELOG.zh.txt":
    "发布预演 " +
    version +
    "\n自 " +
    versions[0] +
    " 以来的变更（保留原提交标题）\n" +
    chineseImpact +
    "\n" +
    (changes || "没有新增提交。") +
    "\n",
};
if (preparing) mkdirSync(directory, { recursive: true });
for (const [name, contents] of Object.entries(files)) {
  if (preparing) writeFileSync(join(directory, name), contents);
  else assert.equal(read(name), contents, "Rehearsal artifact mismatch: " + name);
}
const outcome = {
  prepare: "已准备，请下载工件核对双语草稿",
  approve: "模拟批准",
  reject: "模拟拒绝",
  cancel: "模拟取消",
}[operation];
const summary =
  "发布预演 · " +
  outcome +
  "\n\n来源运行 " +
  run.id +
  " · " +
  (channel || "stable") +
  " · " +
  version +
  " · " +
  run.head_sha +
  "\n";
console.log(summary);
if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
