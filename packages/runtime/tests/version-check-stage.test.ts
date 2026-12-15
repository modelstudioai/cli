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

function makeContext(path: readonly string[] = ["auth", "login"]): RunContext {
  return {
    identity: {
      binName: "bl",
      version: "1.24.0",
      clientName: "bailian-cli-test",
      npmPackage: "bailian-cli",
    },
    path,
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
  expect(updateMocks.checkForUpdate).toHaveBeenCalledWith(
    "1.24.0",
    "bailian-cli",
    "bailian-cli-test",
    { awaitOfficialConfirm: false },
  );
  expect(updateMocks.performAutoUpdate).toHaveBeenCalledWith(
    "1.24.0",
    "2.2.1",
    "bailian-cli",
    "bailian-cli-test",
    { output: context.output, binName: "bl", commandPrefix: "aliyun bl" },
  );
});

test("显式 update 命令会等待官方确认，普通命令不会", async () => {
  const ordinary = makeContext();
  await versionCheckStage(ordinary, async () => {});
  expect(updateMocks.checkForUpdate).toHaveBeenCalledWith(
    "1.24.0",
    "bailian-cli",
    "bailian-cli-test",
    { awaitOfficialConfirm: false },
  );

  updateMocks.checkForUpdate.mockClear();
  updateMocks.performAutoUpdate.mockClear();
  const explicit = makeContext(["update"]);
  await versionCheckStage(explicit, async () => {});
  expect(updateMocks.checkForUpdate).toHaveBeenCalledWith(
    "1.24.0",
    "bailian-cli",
    "bailian-cli-test",
    { awaitOfficialConfirm: true },
  );
  expect(updateMocks.performAutoUpdate).not.toHaveBeenCalled();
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
      { awaitOfficialConfirm: false },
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

test("an unpublished release installs the older version and says so when install is skipped", async () => {
  updateMocks.getPendingUpdatePlan.mockReturnValue({
    action: "install",
    version: "2.21.1",
    reason: "unpublished",
  });
  const context = makeContext();
  context.identity.version = "2.22.0";
  await versionCheckStage(context, async () => {});
  expect(updateMocks.performAutoUpdate).toHaveBeenCalledWith(
    "2.22.0",
    "2.21.1",
    "bailian-cli",
    "bailian-cli-test",
    { output: context.output, binName: "bl", allowDowngrade: true },
  );

  updateMocks.canSilentlyInstall.mockReturnValue(false);
  updateMocks.performAutoUpdate.mockClear();
  const quiet = makeContext();
  quiet.identity.version = "2.22.0";
  const warning = vi.spyOn(quiet.output, "warning").mockImplementation(() => {});
  await versionCheckStage(quiet, async () => {});
  expect(updateMocks.performAutoUpdate).not.toHaveBeenCalled();
  const notice = warning.mock.calls[0]?.[0] as {
    message: { "en-US": string; "zh-CN": string };
  };
  expect(notice.message["en-US"]).toContain("no longer published");
  expect(notice.message["en-US"]).toContain("2.21.1");
  expect(notice.message["zh-CN"]).toContain("撤回");
  expect(notice.message["zh-CN"]).toContain("2.21.1");
});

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
