import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

const updateMocks = vi.hoisted(() => ({
  checkForUpdate: vi.fn(),
  getPendingUpdateNotification: vi.fn(),
  getPendingUpdatePlan: vi.fn(() => ({ action: "install", version: "2.2.1", reason: "major" })),
  canSilentlyInstall: vi.fn(() => true),
  pinRecordStatus: vi.fn((): "missing" | "unreadable" | "open" => "missing"),
  readPinnedVersion: vi.fn((): string | null => null),
  performAutoUpdate: vi.fn(),
  shouldAutoUpdate: vi.fn(),
}));

vi.mock("../src/utils/update-checker.ts", () => updateMocks);

import { versionCheckStage, type RunContext } from "../src/middleware.ts";
import { createOutputReporter } from "../src/output/reporter.ts";

function makeContext(): RunContext {
  return {
    identity: {
      binName: "bl",
      version: "1.24.0",
      clientName: "bailian-cli-test",
      npmPackage: "bailian-cli",
    },
    path: ["auth", "login"],
    command: { auth: "none", description: "Test command", async run() {} },
    settings: { quiet: false },
    output: createOutputReporter({ settings: { output: "json", quiet: false, verbose: false } })
      .output,
  } as unknown as RunContext;
}

test("hosted auto-update keeps product identity and derives the display prefix", async () => {
  const context = makeContext();
  context.identity.commandInvocation = { bin: "aliyun", path: ["bl"] };
  await versionCheckStage(context, async () => {});
  expect(updateMocks.performAutoUpdate).toHaveBeenCalledWith(
    "1.24.0",
    "2.2.1",
    "bailian-cli",
    "bailian-cli-test",
    { output: context.output, binName: "bl", commandPrefix: "aliyun bl" },
  );
});

beforeEach(() => {
  vi.stubEnv("NO_UPDATE_NOTIFIER", undefined);
  updateMocks.checkForUpdate.mockResolvedValue(undefined);
  updateMocks.getPendingUpdateNotification.mockReturnValue("2.2.1");
  updateMocks.getPendingUpdatePlan.mockReturnValue({
    action: "install",
    version: "2.2.1",
    reason: "major",
  });
  updateMocks.canSilentlyInstall.mockReturnValue(true);
  updateMocks.pinRecordStatus.mockReturnValue("missing");
  updateMocks.readPinnedVersion.mockReturnValue(null);
  updateMocks.shouldAutoUpdate.mockReturnValue(true);
  updateMocks.performAutoUpdate.mockResolvedValue(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

test("NO_UPDATE_NOTIFIER=1 skips update checks and installation while running the command", async () => {
  vi.stubEnv("NO_UPDATE_NOTIFIER", "1");
  const next = vi.fn(async () => {});

  await versionCheckStage(makeContext(), next);

  expect(next).toHaveBeenCalledOnce();
  expect(updateMocks.checkForUpdate).not.toHaveBeenCalled();
  expect(updateMocks.getPendingUpdatePlan).not.toHaveBeenCalled();
  expect(updateMocks.performAutoUpdate).not.toHaveBeenCalled();
});

test.each([undefined, "0"])(
  "normal update behavior is preserved when the opt-out is %s",
  async (envValue) => {
    vi.stubEnv("NO_UPDATE_NOTIFIER", envValue);
    const next = vi.fn(async () => {});

    await versionCheckStage(makeContext(), next);

    expect(next).toHaveBeenCalledOnce();
    expect(updateMocks.checkForUpdate).toHaveBeenCalledWith(
      "1.24.0",
      "bailian-cli",
      "bailian-cli-test",
    );
    expect(updateMocks.performAutoUpdate).toHaveBeenCalledWith(
      "1.24.0",
      "2.2.1",
      "bailian-cli",
      "bailian-cli-test",
      { output: expect.any(Object), binName: "bl" },
    );
  },
);

test.each([undefined, "1"])(
  "command errors propagate unchanged when the opt-out is %s",
  async (envValue) => {
    vi.stubEnv("NO_UPDATE_NOTIFIER", envValue);
    const commandError = new Error("command failed");
    const next = vi.fn(async () => {
      throw commandError;
    });

    await expect(versionCheckStage(makeContext(), next)).rejects.toBe(commandError);

    expect(next).toHaveBeenCalledOnce();
    expect(updateMocks.performAutoUpdate).not.toHaveBeenCalled();
  },
);

test("a pin equal to the running version reports the update instead of installing it", async () => {
  updateMocks.readPinnedVersion.mockReturnValue("1.24.0");
  const context = makeContext();
  const warning = vi.spyOn(context.output, "warning").mockImplementation(() => {});
  await versionCheckStage(context, async () => {});
  expect(updateMocks.performAutoUpdate).not.toHaveBeenCalled();
  expect(warning).toHaveBeenCalledWith(expect.objectContaining({ code: "UPDATE_AVAILABLE" }));
});

test("an update failure after the command does not fail the command", async () => {
  updateMocks.performAutoUpdate.mockRejectedValue(new Error("EISDIR: state write"));
  await expect(versionCheckStage(makeContext(), async () => {})).resolves.toBeUndefined();
});

test("a skipped auto-update still reports that an update is available", async () => {
  updateMocks.performAutoUpdate.mockResolvedValue("skipped");
  const context = makeContext();
  const warning = vi.spyOn(context.output, "warning").mockImplementation(() => {});
  await versionCheckStage(context, async () => {});
  expect(updateMocks.performAutoUpdate).toHaveBeenCalledOnce();
  expect(warning).toHaveBeenCalledWith(expect.objectContaining({ code: "UPDATE_AVAILABLE" }));
});

test("non-interactive sessions report the update instead of installing it", async () => {
  updateMocks.canSilentlyInstall.mockReturnValue(false);
  const context = makeContext();
  const warning = vi.spyOn(context.output, "warning").mockImplementation(() => {});
  await versionCheckStage(context, async () => {});
  expect(updateMocks.performAutoUpdate).not.toHaveBeenCalled();
  expect(warning).toHaveBeenCalledWith(
    expect.objectContaining({
      code: "UPDATE_AVAILABLE",
      details: expect.objectContaining({ latest_version: "2.2.1" }),
    }),
  );
});
