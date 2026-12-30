/**
 * Opt-in positional arguments: registry declaration guards, locate leftover
 * acceptance, and resolve help / usage-error / run routing. Commands without
 * `positionals` keep the strict no-positional behavior.
 */
import { describe, expect, test } from "vite-plus/test";
import { defineCommand } from "bailian-cli-core";
import { CommandRegistry } from "../src/registry.ts";
import { resolve } from "../src/resolve.ts";

const positionalCommand = defineCommand({
  description: { "en-US": "Route an error code", "zh-CN": "路由错误码" },
  auth: "none",
  flags: {
    http: {
      type: "number",
      valueHint: "<status>",
      description: { "en-US": "HTTP status", "zh-CN": "HTTP 状态码" },
    },
  },
  positionals: [
    { name: "code", valueHint: "<code>" },
    { name: "message", valueHint: "<message>", required: false },
  ],
  async run() {},
});

const strictCommand = defineCommand({
  description: { "en-US": "No positionals", "zh-CN": "无位置参数" },
  auth: "none",
  async run() {},
});

const registry = new CommandRegistry(
  { "doctor error": positionalCommand, "model list": strictCommand },
  "bl",
);

describe("registry positional declaration guards", () => {
  test("a positional colliding with an own flag is rejected", () => {
    expect(
      () =>
        new CommandRegistry(
          {
            bad: defineCommand({
              description: "bad",
              auth: "none",
              flags: {
                code: { type: "string", valueHint: "<code>", description: "code" },
              },
              positionals: [{ name: "code", valueHint: "<code>" }],
              async run() {},
            }),
          },
          "bl",
        ),
    ).toThrow(/collides with a flag name/);
  });

  test("a positional colliding with a reserved global flag is rejected", () => {
    expect(
      () =>
        new CommandRegistry(
          {
            bad: defineCommand({
              description: "bad",
              auth: "none",
              positionals: [{ name: "output", valueHint: "<format>" }],
              async run() {},
            }),
          },
          "bl",
        ),
    ).toThrow(/collides with a flag name/);
  });

  test("duplicate positional names are rejected", () => {
    expect(
      () =>
        new CommandRegistry(
          {
            bad: defineCommand({
              description: "bad",
              auth: "none",
              positionals: [
                { name: "code", valueHint: "<code>" },
                { name: "code", valueHint: "<again>" },
              ],
              async run() {},
            }),
          },
          "bl",
        ),
    ).toThrow(/redeclares positional/);
  });

  test("a required positional after an optional one is rejected", () => {
    expect(
      () =>
        new CommandRegistry(
          {
            bad: defineCommand({
              description: "bad",
              auth: "none",
              positionals: [
                { name: "first", valueHint: "<first>", required: false },
                { name: "second", valueHint: "<second>" },
              ],
              async run() {},
            }),
          },
          "bl",
        ),
    ).toThrow(/required positional after an optional/);
  });
});

describe("registry locate with positionals", () => {
  test("trailing bare tokens within the declared count are accepted", () => {
    expect(registry.locate(["doctor", "error", "InvalidApiKey"])).toMatchObject({
      kind: "leaf",
      matched: ["doctor", "error"],
      positionalValues: ["InvalidApiKey"],
    });
    expect(
      registry.locate(["doctor", "error", "InvalidApiKey", "Invalid API-key provided."]),
    ).toMatchObject({
      kind: "leaf",
      positionalValues: ["InvalidApiKey", "Invalid API-key provided."],
    });
  });

  test("more tokens than declared positionals stay an unexpected-argument error", () => {
    expect(registry.locate(["doctor", "error", "a", "b", "c"])).toMatchObject({
      kind: "unknown",
      error: { name: "UsageError" },
    });
  });

  test("commands without positionals keep the strict leftover rejection", () => {
    expect(registry.locate(["model", "list", "extra"])).toMatchObject({
      kind: "unknown",
      error: { name: "UsageError" },
    });
    expect(registry.locate(["model", "list"])).toMatchObject({ kind: "leaf" });
  });
});

describe("resolve with positionals", () => {
  test("a bare invocation still shows help", () => {
    expect(resolve(["doctor", "error"], registry)).toMatchObject({
      kind: "help",
      path: ["doctor", "error"],
    });
  });

  test("flags without the required positional are a usage error", () => {
    expect(resolve(["doctor", "error", "--http", "429"], registry)).toMatchObject({
      kind: "usageError",
      error: { name: "UsageError", exitCode: 2 },
    });
  });

  test("the required positional plus flags resolves to run with keyed values", () => {
    expect(resolve(["doctor", "error", "InvalidApiKey", "--http", "401"], registry)).toMatchObject({
      kind: "run",
      path: ["doctor", "error"],
      positionals: { code: "InvalidApiKey" },
      parsedFlags: { http: 401 },
    });
  });

  test("the optional second positional is captured when present", () => {
    expect(
      resolve(["doctor", "error", "InvalidApiKey", "Invalid API-key provided."], registry),
    ).toMatchObject({
      kind: "run",
      positionals: { code: "InvalidApiKey", message: "Invalid API-key provided." },
    });
  });

  test("--help wins over positional enforcement", () => {
    expect(resolve(["doctor", "error", "--help"], registry)).toMatchObject({
      kind: "help",
      path: ["doctor", "error"],
    });
  });

  test("run resolutions without positionals carry an empty record", () => {
    expect(resolve(["model", "list"], registry)).toMatchObject({
      kind: "run",
      positionals: {},
    });
  });
});
