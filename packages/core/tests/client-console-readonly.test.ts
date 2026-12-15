import { afterEach, expect, test, vi } from "vite-plus/test";
import { Client, httpTransport, type Settings } from "../src/index.ts";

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

test("peekCachedConsoleCredential uses peekConsoleCredential and never getCredential", async () => {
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

  await expect(client.peekCachedConsoleCredential()).resolves.toMatchObject({
    token: "cached-console",
  });
  expect(peekConsoleCredential).toHaveBeenCalledOnce();
  expect(getCredential).not.toHaveBeenCalled();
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
