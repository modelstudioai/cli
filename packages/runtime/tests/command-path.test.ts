import { expect, test } from "vite-plus/test";
import { defineCommand } from "bailian-cli-core";
import { CommandRegistry } from "../src/registry.ts";

const command = defineCommand({ auth: "none", description: "Fixture", async run() {} });
test("reverse lookup uses each product's actual command path", () => {
  expect(new CommandRegistry({ "knowledge delete": command }, "bl").commandPath(command)).toEqual([
    "knowledge",
    "delete",
  ]);
  expect(new CommandRegistry({ "kb delete": command }, "kscli").commandPath(command)).toEqual([
    "kb",
    "delete",
  ]);
});
test("missing and ambiguous command paths have no guessed fallback", () => {
  expect(new CommandRegistry({}, "fixture").commandPath(command)).toBeUndefined();
  expect(
    new CommandRegistry({ first: command, second: command }, "fixture").commandPath(command),
  ).toBeUndefined();
});
test("editing a returned path cannot change registry routes", () => {
  const registry = new CommandRegistry({ "kb delete": command }, "fixture");
  const path = registry.commandPath(command)!;
  path[0] = "changed";
  expect(registry.commandPath(command)).toEqual(["kb", "delete"]);
});

test("a stale path under a hybrid command lists what is actually available", () => {
  const doctor = defineCommand({ auth: "none", description: "本机体检", async run() {} });
  const agent = defineCommand({ auth: "none", description: "逐宿主软链", async run() {} });
  const registry = new CommandRegistry({ doctor, "doctor agent": agent }, "bl");

  const located = registry.locate(["doctor", "model"]);
  expect(located.kind).toBe("unknown");
  if (located.kind !== "unknown") return;
  // Keep message single-line for JSON / telemetry; discovery lives on hint.
  expect(located.error.message).toBe("Unexpected argument: model");
  expect(located.error.message).not.toContain("\n");
  expect(located.error.hint).toContain("Available commands:");
  expect(located.error.hint).toContain("doctor agent");
});

test("Unknown command under a group-only node reuses the same discovery list", () => {
  const agent = defineCommand({ auth: "none", description: "逐宿主软链", async run() {} });
  const auth = defineCommand({ auth: "none", description: "凭证核验", async run() {} });
  // No leaf `doctor` — only subcommands, so a bad child is "Unknown command".
  const registry = new CommandRegistry({ "doctor agent": agent, "doctor auth": auth }, "bl");
  const located = registry.locate(["doctor", "model"]);
  expect(located.kind).toBe("unknown");
  if (located.kind !== "unknown") return;
  expect(located.error.message).toBe("Unknown command: bl doctor model");
  expect(located.error.message).not.toContain("\n");
  expect(located.error.hint).toContain("Available commands:");
  expect(located.error.hint).toContain("doctor agent");
  expect(located.error.hint).toContain("doctor auth");
});

test("a wide subcommand group collapses instead of flooding the error", () => {
  const many = Object.fromEntries(
    Array.from({ length: 20 }, (_, index) => [
      `group sub${index}`,
      defineCommand({ auth: "none", description: `第 ${index} 项`, async run() {} }),
    ]),
  );
  const registry = new CommandRegistry({ group: command, ...many }, "bl");
  const located = registry.locate(["group", "nope"]);
  if (located.kind !== "unknown") throw new Error("expected an unknown path");
  expect(located.error.message).toBe("Unexpected argument: nope");
  const listed = (located.error.hint?.match(/  group sub/g) ?? []).length;
  expect(listed).toBeLessThanOrEqual(12);
  expect(located.error.hint).toMatch(/\+\d+ more \(see --help\)|另有 \d+ 个/);
});
