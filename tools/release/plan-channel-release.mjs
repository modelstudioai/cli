import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { assertChannel } from "./lib/validate.mjs";

const { GITHUB_EVENT_PATH, GITHUB_OUTPUT, GITHUB_REPOSITORY } = process.env;
const { workflow_run: run } = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8"));

assert.equal(run.head_repository?.full_name, GITHUB_REPOSITORY);
assert.equal(run.event, "workflow_dispatch");
assert.equal(run.conclusion, "success");
assert.equal(run.path, ".github/workflows/release-start.yml");
assert.ok(run.head_branch);
assert.match(run.head_sha, /^[a-f0-9]{40}$/);
const request = String(run.id);
assert.match(request, /^[1-9][0-9]*$/);
const title = /^申请渠道发布 \[([a-z0-9-]+)\] \((preview|live)\)$/.exec(run.display_title);
assert.ok(title, "Invalid channel release request");
const [, channel, delivery] = title;
assertChannel(channel);
assert.notEqual(channel, "stable");
const stamp = new Date(run.created_at).toISOString().slice(0, 16).replace(/\D/g, "");
const version = "0.0.0-beta-" + run.head_sha.slice(0, 7) + "-" + stamp + "-" + request;

for (const [name, value] of Object.entries({ channel, delivery, version, sha: run.head_sha }))
  appendFileSync(GITHUB_OUTPUT, name + "=" + value + "\n");
