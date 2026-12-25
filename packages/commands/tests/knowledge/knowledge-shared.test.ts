import { describe, expect, test } from "vite-plus/test";
import { ExitCode } from "bailian-cli-core";
import { resolveWorkspaceId, truncateLine } from "../../src/commands/knowledge/shared.ts";

describe("resolveWorkspaceId", () => {
  function context(modelWorkspaceId?: string) {
    return {
      client: { modelWorkspaceId },
      localize: (text: { "en-US": string }) => text["en-US"],
    } as unknown as Parameters<typeof resolveWorkspaceId>[0];
  }

  test("uses the workspace selected for this model endpoint", () => {
    expect(resolveWorkspaceId(context("ws-model"))).toBe("ws-model");
  });

  test("a missing checkpoint identity suggests the workspace endpoint first", () => {
    try {
      resolveWorkspaceId(context());
      expect.unreachable("should throw");
    } catch (error) {
      expect(error).toMatchObject({
        exitCode: ExitCode.USAGE,
        hint: expect.stringMatching(/--base-url.*--workspace-id/),
      });
    }
  });
});

describe("truncateLine", () => {
  test("非 TTY 下不截断", () => {
    const longLine = "x".repeat(500);
    expect(truncateLine(longLine)).toBe(longLine);
  });
});
