import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { parse } from "yaml";
import { expect, test } from "vite-plus/test";

function workflow(name) {
  return parse(
    readFileSync(new URL("../../.github/workflows/" + name + ".yml", import.meta.url), "utf8"),
  );
}

const start = workflow("release-start");
const validate = start.jobs["validate-entry"].steps[0].run;
const defaults = {
  START_ENABLED: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_REF_TYPE: "branch",
  GITHUB_STEP_SUMMARY: "/dev/null",
  START_MODE: "stable",
  START_CHANNEL: "",
};

test.each([
  ["stable on main", {}, 0],
  ["stable on another branch", { GITHUB_REF: "refs/heads/feature" }, 1],
  ["automation disabled", { START_ENABLED: "false" }, 1],
  [
    "channel from branch",
    { START_MODE: "channel", START_CHANNEL: "mcp", GITHUB_REF: "refs/heads/feature" },
    0,
  ],
  ["channel from tag", { START_MODE: "channel", START_CHANNEL: "mcp", GITHUB_REF_TYPE: "tag" }, 1],
  ...["latest", "stable", "manifest", "beta", "alpha", "next", "rc", "canary", "dev"].map(
    (channel) => [
      "reserved channel " + channel,
      { START_MODE: "channel", START_CHANNEL: channel },
      1,
    ],
  ),
])("%s", (_label, env, expected) => {
  const result = spawnSync("bash", ["-c", validate], { env: { ...defaults, ...env } });
  expect(result.status).toBe(expected);
});

test("reconciliation and recovery serialize with stable preparation", () => {
  const gate = workflow("release-gate").jobs;
  expect(gate.gate.concurrency).toEqual(gate["recover-publish"].concurrency);
  expect(start.concurrency.group).toContain("'" + gate.gate.concurrency.group + "'");
  expect(start.concurrency.queue).toBe("max");
});

test("preview job uses a read-only token and disables setup-node package caching", () => {
  const preview = workflow("publish").jobs.preview;
  expect(preview.permissions).toEqual({ contents: "read" });
  expect(preview.environment).toBeUndefined();
  expect(
    preview.steps.find((step) => step.uses?.startsWith("actions/checkout@")).with[
      "persist-credentials"
    ],
  ).toBe(false);
  const setup = preview.steps.find((step) => step.uses?.startsWith("actions/setup-node@")).with;
  expect(setup.cache).toBeUndefined();
  expect(setup["package-manager-cache"]).toBe(false);
});
