import { afterEach, expect, test, vi } from "vite-plus/test";
import type { OpenApiCredentialProvider } from "../src/auth/aliyun-types.ts";
import { Client, CredentialError, httpTransport, type Settings } from "../src/index.ts";

const identity = {
  binName: "bl",
  version: "test",
  npmPackage: "bailian-cli",
  clientName: "bailian-cli-test",
};

const settings = {
  timeout: 5,
  dryRun: false,
  output: "json" as const,
  quiet: true,
  verbose: false,
  telemetry: true,
  consoleRegion: "cn-beijing",
  consoleSite: "domestic" as const,
} as Settings;

afterEach(() => vi.restoreAllMocks());

test("consoleReadOnly client never calls GenerateCLIAccessToken when session is missing", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockImplementation(async () => {
    throw new Error("doctor must not mint console tokens");
  });
  const client = new Client({
    identity,
    settings,
    baseUrl: "https://dashscope.aliyuncs.com",
    consoleReadOnly: true,
    resolveConsoleOpenApiCredential: () => ({
      accessKeyId: "fixture-id",
      accessKeySecret: "fixture-secret",
      source: "config",
    }),
  });

  await expect(client.console("fixture.api", {})).rejects.toThrow(/console access token/i);
  expect(fetch).not.toHaveBeenCalled();
});

test("peekConsoleCredential uses peekConsoleCredential and never getCredential", async () => {
  const getCredential = vi.fn(async () => {
    throw new Error("peek must not resolve OpenAPI credentials");
  });
  const peekConsoleCredential = vi.fn(async () => ({
    token: "cached-console",
    source: "config" as const,
    region: "cn-beijing",
    site: "domestic" as const,
    method: "aliyun-oauth" as const,
    sessionRef: "session",
    configurationFingerprint: "fp",
  }));
  const client = new Client({
    identity,
    settings,
    baseUrl: "https://dashscope.aliyuncs.com",
    openApiProvider: {
      getCredential,
      assertAvailable: () => undefined,
      resolveHost: (host: string) => host,
      resolveConsoleTarget: (target) => target,
      getConsoleCredential: async () => {
        throw new Error("peek must not call getConsoleCredential on bound wrappers");
      },
      peekConsoleCredential,
      saveConsoleCredential: async () => undefined,
    },
  });

  await expect(client.peekConsoleCredential()).resolves.toEqual({
    state: "ready",
    credential: expect.objectContaining({ token: "cached-console" }),
  });
  expect(peekConsoleCredential).toHaveBeenCalledOnce();
  expect(getCredential).not.toHaveBeenCalled();
});

test("peekConsoleCredential reports unreadable cache as indeterminate, not absent", async () => {
  const getCredential = vi.fn(async () => {
    throw new Error("an unreadable cache must not be resolved");
  });
  const client = new Client({
    identity,
    settings,
    baseUrl: "https://dashscope.aliyuncs.com",
    openApiProvider: {
      getCredential,
      assertAvailable: () => undefined,
      resolveHost: (host: string) => host,
      resolveConsoleTarget: (target) => target,
      getConsoleCredential: async () => {
        throw new Error("an unreadable cache must not be resolved");
      },
      saveConsoleCredential: async () => {
        throw new Error("an unreadable cache must not be saved");
      },
      peekConsoleCredential: async () => {
        throw new Error("cache unreadable: EACCES");
      },
    },
  });

  const peek = await client.peekConsoleCredential();
  expect(peek.state).toBe("indeterminate");
  if (peek.state !== "indeterminate") throw new Error("expected indeterminate");
  expect(peek.message).toContain("EACCES");
  expect(getCredential).not.toHaveBeenCalled();
});

test("peekConsoleCredential reports a missing session record as absent, not unreadable", async () => {
  const provider: OpenApiCredentialProvider = {
    getCredential: async () => {
      throw new Error("peek must not resolve credentials");
    },
    assertAvailable: () => undefined,
    resolveHost: (host: string) => host,
    resolveConsoleTarget: (target) => target,
    getConsoleCredential: async () => {
      throw new Error("peek must not resolve a Console session");
    },
    saveConsoleCredential: async () => {
      throw new Error("peek must not persist a Console session");
    },
    peekConsoleCredential: async () => {
      throw new CredentialError("missing-aliyun-session", "The Aliyun OAuth session is missing.");
    },
  };
  // The session record itself says there is nothing cached, which is a known
  // answer; only a read that never completed is indeterminate.
  const absentSession = new Client({
    identity,
    settings,
    baseUrl: "https://dashscope.aliyuncs.com",
    openApiProvider: provider,
  });
  await expect(absentSession.peekConsoleCredential()).resolves.toEqual({ state: "absent" });

  // An endpoint with no supported Console token region has no cache any command
  // could use either.
  const unsupportedTarget = new Client({
    identity,
    settings: { ...settings, consoleRegion: undefined },
    baseUrl: "https://gateway.example.invalid",
    openApiProvider: provider,
  });
  await expect(unsupportedTarget.peekConsoleCredential()).resolves.toEqual({ state: "absent" });
});

test("withReadOnlyConsole does not mint after NotLogined", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.includes("generateAccessToken")) {
      throw new Error("doctor must not mint console tokens");
    }
    return Response.json({
      data: { success: false, errorCode: "BailianGateway.Login.NotLogined" },
    });
  });
  const client = new Client({
    identity,
    settings,
    baseUrl: "https://dashscope.aliyuncs.com",
    resolveConsoleOpenApiCredential: () => ({
      accessKeyId: "fixture-id",
      accessKeySecret: "fixture-secret",
      source: "config",
    }),
  }).withReadOnlyConsole({
    token: "expired-console",
    source: "config",
    region: "cn-beijing",
    site: "domestic",
  });

  await expect(client.console("fixture.api", {})).rejects.toMatchObject({
    reason: "expired-console-session",
  });
  expect(
    fetch.mock.calls.every((call) => {
      const url = new URL(call[0] instanceof Request ? call[0].url : call[0]);
      return !url.pathname.includes("generateAccessToken");
    }),
  ).toBe(true);
});
