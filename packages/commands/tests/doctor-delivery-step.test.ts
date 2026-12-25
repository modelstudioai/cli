import { describe, expect, test, vi } from "vite-plus/test";
import type { Client } from "bailian-cli-core";
import type { LocalizedText } from "bailian-cli-core";
import {
  deliveryEnableCommand,
  deliveryStep,
  deliveryStepText,
} from "../src/commands/shared/delivery-step.ts";
import { readSlrState, requireTelemetrySlrAuthorized } from "../src/commands/shared/telemetry.ts";
import logStatusCommand, {
  logNext,
  logSuggestionText,
  type LogServiceStatus,
} from "../src/commands/log/status.ts";

const ready = { openStatus: true, instanceStatus: "Ready" } as const;

describe("shared delivery step", () => {
  test.each([
    [null, {}, null, "verify_role"],
    [false, ready, true, "authorize"],
    [true, {}, true, "verify_service"],
    [true, { openStatus: false }, true, "activate"],
    [true, { openStatus: true, instanceStatus: "NotExist" }, null, "provision"],
    [true, { openStatus: true, instanceStatus: "NotReady" }, true, "verify_instance"],
    [true, ready, false, "enable_switch"],
    [true, ready, null, "enable_switch"],
    [true, ready, true, "ready"],
  ] as const)("routes auth=%s service=%j switch=%s to %s", (auth, service, enabled, step) => {
    expect(deliveryStep(auth, service, enabled)).toBe(step);
  });

  test("only actionable steps emit an enable command", () => {
    for (const step of ["activate", "provision", "enable_switch"] as const) {
      expect(deliveryEnableCommand(step, "bl enable")).toBe("bl enable");
    }
    for (const step of [
      "verify_role",
      "authorize",
      "verify_service",
      "verify_instance",
      "ready",
    ] as const) {
      expect(deliveryEnableCommand(step, "bl enable")).toBeUndefined();
    }
  });

  test("historical backfill wording only accompanies actionable steps", () => {
    for (const step of [
      "verify_role",
      "authorize",
      "verify_service",
      "verify_instance",
      "ready",
    ] as const) {
      const text = deliveryStepText(step, "bl status");
      expect(text).toMatchObject({
        "en-US": expect.not.stringContaining("historical"),
        "zh-CN": expect.not.stringContaining("历史"),
      });
    }
    expect(deliveryStepText("activate", "bl enable")).toMatchObject({
      "zh-CN": expect.stringContaining("不会补投历史数据"),
    });
  });
});

describe("nullable SLR reads", () => {
  test.each([
    [true, true],
    [false, false],
    [null, null],
    ["true", null],
  ])("preserves %j as %j without refreshing credentials", async (payload, expected) => {
    const consoleRequest = vi.fn(async () => payload);
    const client = { console: consoleRequest } as unknown as Client;
    await expect(readSlrState(client, "Cms", "workspace-a")).resolves.toBe(expected);
    expect(consoleRequest).toHaveBeenCalledWith(
      "zeldaEasy.bailian-telemetry.activate.getTelemetrySlrStatus",
      { reqDTO: { workspaceId: "workspace-a", slrType: "Cms" } },
    );
  });
});

describe("SLR authorization enforcement", () => {
  const localize = (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]);

  test("an authorized role passes without extra calls", async () => {
    const consoleRequest = vi.fn(async () => true);
    const client = { console: consoleRequest } as unknown as Client;
    await expect(
      requireTelemetrySlrAuthorized(client, "Log", "workspace-a", localize),
    ).resolves.toBeUndefined();
    expect(consoleRequest).toHaveBeenCalledOnce();
  });

  test.each([
    [false, "not authorized"],
    [null, "could not be verified"],
    ["true", "could not be verified"],
  ] as const)("SLR %j asks to %s without mutating the account", async (payload, message) => {
    const consoleRequest = vi.fn(async () => payload);
    const client = { console: consoleRequest } as unknown as Client;
    await expect(
      requireTelemetrySlrAuthorized(client, "Xtrace", "workspace-a", localize),
    ).rejects.toThrow(message);
    expect(consoleRequest).toHaveBeenCalledOnce();
  });
});

describe("log delivery ordering", () => {
  function status(overrides: Partial<LogServiceStatus> = {}): LogServiceStatus {
    return {
      slrAuthorized: true,
      audit: ready,
      auditSwitch: true,
      inference: ready,
      inferenceSwitch: true,
      ...overrides,
    };
  }

  test("a ready audit delivery advances to inference", () => {
    expect(logNext(status({ inferenceSwitch: false }))).toEqual({
      target: "inference",
      step: "enable_switch",
    });
  });

  test("an unknown audit prerequisite is never skipped", () => {
    expect(logNext(status({ audit: {}, inferenceSwitch: false }))).toEqual({
      target: "audit",
      step: "verify_service",
    });
    expect(logNext(status({ auditSwitch: false, inferenceSwitch: false }))).toEqual({
      target: "audit",
      step: "enable_switch",
    });
  });

  test("unknown role state is reported before service advice", () => {
    expect(logNext(status({ slrAuthorized: null, audit: { openStatus: false } }))).toEqual({
      target: "audit",
      step: "verify_role",
    });
  });

  test("suggestions keep audit ahead of inference", () => {
    const suggestion = logSuggestionText(status({ auditSwitch: false, inferenceSwitch: false }), {
      binName: "bl",
    });
    expect(suggestion).toMatchObject({
      "en-US": expect.stringContaining("bl log audit enable"),
      "zh-CN": expect.stringContaining("审计"),
    });
    expect(JSON.stringify(suggestion)).not.toContain("log inference enable");
  });

  test("suggestions advance to inference only after audit is ready", () => {
    expect(logSuggestionText(status({ inferenceSwitch: false }), { binName: "bl" })).toMatchObject({
      "en-US": expect.stringContaining("bl log inference enable"),
    });
  });

  test("unknown states ask for verification instead of enable", () => {
    const suggestion = logSuggestionText(
      status({ slrAuthorized: null, audit: {}, inference: {} }),
      { binName: "bl" },
    );
    expect(suggestion).toMatchObject({
      "en-US": expect.stringContaining("bl log status"),
    });
    expect(JSON.stringify(suggestion)).not.toContain(" enable");
  });

  test.each([
    ["audit", { audit: { openStatus: false }, auditSwitch: true }],
    ["audit", { audit: { openStatus: false }, auditSwitch: false }],
    ["inference", { inference: { openStatus: false }, inferenceSwitch: true }],
    ["inference", { inference: { openStatus: false }, inferenceSwitch: false }],
  ] as const)("closed %s service suggests status, never enable", (target, overrides) => {
    const suggestion = logSuggestionText(status(overrides), { binName: "bl" });
    const text = JSON.stringify(suggestion);
    expect(text).toContain("bl log status");
    expect(text).not.toContain(`log ${target} enable`);
    expect(text).not.toMatch(/historical|历史数据/);
  });

  test("suggestions preserve the selected workspace and profile with shell-safe quoting", () => {
    const suggestion: LocalizedText | undefined = logSuggestionText(
      status({ auditSwitch: false }),
      { binName: "bl" },
      {
        workspaceId: "space name'; echo injected",
        configName: "team's profile",
        platform: "linux",
      },
    );
    expect(suggestion).toMatchObject({
      "en-US": expect.stringContaining(
        "--workspace-id 'space name'\\''; echo injected' --config 'team'\\''s profile'",
      ),
      "zh-CN": expect.stringContaining("--workspace-id 'space name'\\''; echo injected'"),
    });
  });

  test("Windows suggestions do not hand back a value either shell would expand", () => {
    const suggestion = logSuggestionText(
      status({ audit: {} }),
      { binName: "bl" },
      { workspaceId: "space name", configName: "team profile", platform: "win32" },
    );
    // cmd.exe and PowerShell need different quoting, and a copied command that
    // silently breaks is worse than one that names its own gap.
    expect(suggestion).toMatchObject({
      "en-US": expect.stringContaining("bl log status --workspace-id <value> --config <value>"),
    });
  });

  test("the log status command preserves its selected workspace and profile", async () => {
    const result = vi.fn();
    const localize = (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]);
    const client = {
      console: vi.fn(async (api: string, request: { reqDTO: { workspaceId: string } }) => {
        if (api.endsWith("listMyWorkSpaces"))
          return {
            list: [{ workspaceId: "space name", tenantId: 22 }],
            total: 1,
          };
        if (api.endsWith("getTelemetrySlrStatus")) return { data: { result: true } };
        if (api.endsWith("getTelemetryServiceStatus"))
          return { data: { openStatus: true, instanceStatus: "Ready" } };
        if (api.endsWith("getTelemetryGroupStatus"))
          return {
            data: [{ workspaceId: request.reqDTO.workspaceId, telemetryStatus: "disable" }],
          };
        throw new Error(`unexpected request: ${api}`);
      }),
      withConsoleSwitchAgent() {
        return this;
      },
    } as unknown as Client;
    await logStatusCommand.run!({
      client,
      identity: { binName: "bl" },
      localize,
      settings: {
        consoleRegion: "cn-beijing",
        output: "text",
        workspaceId: "space name",
        configName: "team profile",
      },
      output: { result },
    } as never);
    expect(result).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        text: expect.stringContaining(
          // The Console target is repeated so the suggested command lands on the
          // same region this report described, even when a flag overrode it.
          `bl log audit enable --workspace-id 'space name' --console-region cn-beijing --config 'team profile'`,
        ),
      }),
    );
  });

  test("a ready delivery has no suggestion", () => {
    expect(logSuggestionText(status(), { binName: "bl" })).toBeUndefined();
  });
});
