import { defineCommand } from "bailian-cli-core";
import { runInProcess } from "e2e/in-process";
import { buildIsolatedCliEnv } from "e2e/isolation";
import { expect, test, vi } from "vite-plus/test";
import { createCli } from "../src/create-cli.ts";

vi.mock(import("../src/utils/update-checker.ts"), async (importOriginal) => ({
  ...(await importOriginal()),
  checkForUpdate: async () => {},
  getPendingUpdatePlan: () => ({ action: "none" as const }),
}));

async function runProbe(
  overrides: NodeJS.ProcessEnv = {},
  command = "probe",
  version = "2.27.0",
  versionedSkills: readonly string[] | undefined = ["bailian-gen", "bailian-protocol"],
) {
  const isolated = buildIsolatedCliEnv({
    overrides: {
      BAILIAN_CALLER_TYPE: "agent",
      BAILIAN_CALLER_NAME: "codex",
      BAILIAN_SKILL_NAME: "bailian-gen",
      BAILIAN_SKILL_VERSION: "2.9.0",
      NO_UPDATE_NOTIFIER: "0",
      DO_NOT_TRACK: "1",
      ...overrides,
    },
  });
  const probe = defineCommand({
    auth: "none",
    description: "probe",
    async run(ctx) {
      ctx.output.result({ ok: true });
    },
  });
  const cli = createCli(
    { probe, update: probe, "skill update": probe },
    {
      binName: "bl",
      commandInvocation: { bin: "aliyun", path: ["bl"] },
      version,
      versionedSkills,
      clientName: "test",
      npmPackage: "test",
    },
  );
  const args = [...command.split(" "), "--output", "json", "--quiet"];
  try {
    const result = await runInProcess(() => cli.run(args), args, { env: isolated.env });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ ok: true });
    return result.stderr.trim();
  } finally {
    isolated.dispose();
  }
}

test.each(["bailian-gen", "bailian-protocol"])(
  "warns for an older %s on stderr without changing JSON output",
  async (skillName) => {
    const stderr = await runProbe({ BAILIAN_SKILL_NAME: skillName });
    expect(stderr).toContain("SKILL_VERSION_BEHIND");
    expect(JSON.parse(stderr).warning).toMatchObject({
      code: "SKILL_VERSION_BEHIND",
      details: {
        skill_name: skillName,
        skill_version: "2.9.0",
        cli_version: "2.27.0",
        update_command: "aliyun bl skill update --source oss",
      },
    });
  },
);

test.each([
  { BAILIAN_SKILL_NAME: "bailian-cost-check" },
  { BAILIAN_SKILL_NAME: "bailian-gen-custom" },
  { BAILIAN_SKILL_NAME: "" },
  { BAILIAN_SKILL_VERSION: "" },
  { BAILIAN_SKILL_VERSION: "invalid" },
  { BAILIAN_SKILL_VERSION: "2.27.0" },
  { BAILIAN_SKILL_VERSION: "2.27.1" },
  { BAILIAN_SKILL_VERSION: "0.0.0-beta.1" },
  { BAILIAN_CALLER_TYPE: "script" },
  { BAILIAN_CALLER_TYPE: "" },
  { NO_UPDATE_NOTIFIER: "1" },
])("ignores ineligible attribution or disabled checks %j", async (overrides) => {
  expect(await runProbe(overrides)).toBe("");
});

test("skips preview builds and hosts without versioned skills", async () => {
  expect(await runProbe({}, "probe", "2.28.0-beta.1")).toBe("");
  expect(await runProbe({}, "probe", "2.27.0", [])).toBe("");
});

test.each(["update", "skill update"])("does not warn during %s", async (command) => {
  expect(await runProbe({}, command)).toBe("");
});
