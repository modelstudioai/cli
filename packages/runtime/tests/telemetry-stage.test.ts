import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  buildSettings,
  httpTransport,
  makeAuthStore,
  readConfigFile,
  writeConfigFile,
  type CallerAttribution,
  type ResolutionSources,
  type trackCommandExecution,
} from "bailian-cli-core";
import { enterIsolatedHome } from "e2e/isolation";

const trackerMocks = vi.hoisted(() => ({
  trackCommandExecution: vi.fn(
    async (
      _deps: unknown,
      _path: string[],
      _flags: Record<string, unknown>,
      next: () => Promise<void>,
    ) => {
      await next();
    },
  ),
}));

vi.mock("bailian-cli-core", async () => {
  const actual = await vi.importActual<typeof import("bailian-cli-core")>("bailian-cli-core");
  return {
    ...actual,
    trackCommandExecution: trackerMocks.trackCommandExecution,
  };
});

import { authStage, telemetryStage, type RunContext } from "../src/middleware.ts";

function makeContext(overrides: Record<string, unknown> = {}): RunContext {
  return {
    identity: {
      binName: "bl",
      version: "0.0.0-test",
      clientName: "bailian-cli-test",
      npmPackage: "bailian-cli",
    },
    path: ["config", "show"],
    command: { auth: "none" },
    settings: { telemetry: true },
    flags: {},
    ...overrides,
  } as RunContext;
}

beforeEach(() => {
  trackerMocks.trackCommandExecution.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

test("wires process.env through readCaller into trackCommandExecution", async () => {
  vi.stubEnv("BAILIAN_CALLER_TYPE", "agent");
  vi.stubEnv("BAILIAN_CALLER_NAME", "cursor");
  vi.stubEnv("BAILIAN_SKILL_NAME", "bailian-cli");
  vi.stubEnv("BAILIAN_SKILL_VERSION", "2.5.0");
  const next = vi.fn(async () => {});

  await telemetryStage(makeContext(), next);

  expect(trackerMocks.trackCommandExecution).toHaveBeenCalledOnce();
  const deps = trackerMocks.trackCommandExecution.mock.calls[0]![0] as {
    caller: CallerAttribution;
    authMethod: string;
    resolveSite?: () => { site: string; siteReason: string };
  };
  expect(deps.caller).toEqual({
    callerType: "agent",
    callerName: "cursor",
    skillName: "bailian-cli",
    skillVersion: "2.5.0",
  });
  expect(deps.authMethod).toBe("none");
  expect(typeof deps.resolveSite).toBe("function");
  expect(next).toHaveBeenCalledOnce();
});

test("resolveSite uses client lastResolvedOrigin and settings.consoleSite", async () => {
  const next = vi.fn(async () => {});
  const context = makeContext({
    command: { auth: "apiKey" },
    client: {
      baseUrl: "https://dashscope.aliyuncs.com",
      baseUrlIsDefault: true,
      lastResolvedOrigin: "https://ws.ap-southeast-1.maas.aliyuncs.com",
    },
    settings: { telemetry: true, consoleSite: "domestic" },
  });

  await telemetryStage(context, next);

  const deps = trackerMocks.trackCommandExecution.mock.calls[0]![0] as {
    resolveSite: () => { site: string; siteReason: string };
  };
  expect(deps.resolveSite()).toEqual({
    site: "international",
    siteReason: "positive-international",
  });
});

test("resolveSite for console auth ignores model baseUrl (D4=B)", async () => {
  const next = vi.fn(async () => {});
  const context = makeContext({
    command: { auth: "console" },
    client: {
      baseUrl: "https://dashscope-intl.aliyuncs.com",
      baseUrlIsDefault: false,
      lastResolvedOrigin: undefined,
    },
    settings: {
      telemetry: true,
      consoleSite: "international",
    },
  });

  await telemetryStage(context, next);

  const deps = trackerMocks.trackCommandExecution.mock.calls[0]![0] as {
    resolveSite: () => { site: string; siteReason: string };
  };
  expect(deps.resolveSite()).toEqual({
    site: "international",
    siteReason: "positive-international",
  });
});

test("resolveSite treats default baseUrl as fallback", async () => {
  const next = vi.fn(async () => {});
  const context = makeContext({
    command: { auth: "openapi" },
    client: {
      baseUrl: "https://dashscope.aliyuncs.com",
      baseUrlIsDefault: true,
      lastResolvedOrigin: undefined,
    },
    settings: { telemetry: true },
  });

  await telemetryStage(context, next);

  const deps = trackerMocks.trackCommandExecution.mock.calls[0]![0] as {
    resolveSite: () => { site: string; siteReason: string };
  };
  expect(deps.resolveSite()).toEqual({
    site: "domestic",
    siteReason: "default-fallback",
  });
});

const accountUid = "123456789012345678";

test.each([false, true])(
  "Console account attribution follows the successful credential, temporary=%s",
  async (temporary) => {
    const isolated = enterIsolatedHome();
    const transport = vi.spyOn(httpTransport, "fetch");
    try {
      if (temporary) {
        transport.mockResolvedValueOnce(
          Response.json({ cliAccessToken: "fixture-temporary-token" }),
        );
      } else {
        await makeAuthStore({ flags: {}, file: {}, env: {} }).login({
          access_token: "fixture-console-token",
          accountUid,
        });
      }
      transport.mockResolvedValueOnce(Response.json({ data: { success: true } }));
      const sources: ResolutionSources = {
        flags: {},
        file: readConfigFile(),
        env: temporary
          ? { BAILIAN_ACCESS_KEY_ID: "fixture-ak", BAILIAN_ACCESS_KEY_SECRET: "fixture-sk" }
          : {},
      };
      const ctx = makeContext({
        command: { auth: "console" },
        sources,
        settings: buildSettings(sources),
        output: { debug: () => {} },
        localize: () => "fixture hint",
      });
      await telemetryStage(ctx, () =>
        authStage(ctx, async () => {
          await ctx.client.console("fixture.console", {});
        }),
      );
      const tracking = trackerMocks.trackCommandExecution.mock.calls[0]?.[0] as Parameters<
        typeof trackCommandExecution
      >[0];
      const site = tracking.resolveSite!();
      expect(await tracking.resolveAccountUid!(site, true)).toBe(
        temporary ? undefined : accountUid,
      );
      expect(transport).toHaveBeenCalledTimes(temporary ? 2 : 1);
      const sent = new Headers(transport.mock.calls.at(-1)?.[1]?.headers);
      expect(sent.get("authorization")).toBe(
        temporary ? "Bearer fixture-temporary-token" : "Bearer fixture-console-token",
      );
      expect(readConfigFile().access_token).toBe(temporary ? undefined : "fixture-console-token");
    } finally {
      transport.mockRestore();
      isolated.restore();
    }
  },
);

test("a Console command keeps its UID when routing the second request to another workspace", async () => {
  const isolated = enterIsolatedHome();
  const transport = vi
    .spyOn(httpTransport, "fetch")
    .mockImplementation(async () => Response.json({ data: { success: true } }));
  try {
    await makeAuthStore({ flags: {}, file: {}, env: {} }).login({
      access_token: "fixture-console-token",
      accountUid,
    });
    const sources: ResolutionSources = { flags: {}, file: readConfigFile(), env: {} };
    const ctx = makeContext({
      command: { auth: "console" },
      sources,
      settings: buildSettings(sources),
      output: { debug: () => {} },
      localize: () => "fixture hint",
    });
    await telemetryStage(ctx, () =>
      authStage(ctx, async () => {
        await ctx.client.console("fixture.workspaces", {});
        await ctx.client.withConsoleSwitchAgent(77).console("fixture.overview", {});
      }),
    );
    const tracking = trackerMocks.trackCommandExecution.mock.calls[0]?.[0] as Parameters<
      typeof trackCommandExecution
    >[0];
    expect(await tracking.resolveAccountUid!(tracking.resolveSite!(), true)).toBe(accountUid);
    expect(transport).toHaveBeenCalledTimes(2);
    const body = transport.mock.calls[1]?.[1]?.body;
    if (typeof body !== "string") throw new Error("Expected a form-encoded gateway request");
    expect(
      JSON.parse(new URLSearchParams(body).get("params")!).Data.cornerstoneParam.switchAgent,
    ).toBe(77);
    expect(readConfigFile().console_switch_agent).toBeUndefined();
  } finally {
    transport.mockRestore();
    isolated.restore();
  }
});

test.each(["sk-console-key", "sk-sp-token-plan", "sk-ws-fixture"])(
  "API Key commands leave UID empty even with a saved Console UID (%s)",
  async (apiKey) => {
    const isolated = enterIsolatedHome();
    const transport = vi.spyOn(httpTransport, "fetch");
    try {
      const profile = { flags: { config: "work" }, configName: "work", env: {} };
      await makeAuthStore({ ...profile, file: {} }).login({
        access_token: "fixture-console-token",
        api_key: apiKey,
        api_key_capabilities: ["text.chat"],
        accountUid,
      });
      const sources: ResolutionSources = { ...profile, file: readConfigFile("work") };
      const ctx = makeContext({
        path: ["text", "chat"],
        command: { auth: "apiKey" },
        sources,
        settings: buildSettings(sources),
        output: { debug: () => {} },
      });
      await telemetryStage(ctx, () =>
        authStage(ctx, async () => {
          expect(ctx.client.exportApiCredential()?.token).toBe(apiKey);
        }),
      );
      const tracking = trackerMocks.trackCommandExecution.mock.calls[0]?.[0] as Parameters<
        typeof trackCommandExecution
      >[0];
      expect(await tracking.resolveAccountUid!(tracking.resolveSite!(), true)).toBeUndefined();
      expect(transport).not.toHaveBeenCalled();
    } finally {
      transport.mockRestore();
      isolated.restore();
    }
  },
);

test("login telemetry uses the committed Profile, site and UID even after a later config write", async () => {
  const isolated = enterIsolatedHome();
  try {
    await writeConfigFile({ api_key: "sk-sp-fixture", console_site: "domestic" }, "token-plan", {
      activate: true,
    });
    const sources = {
      flags: {},
      file: readConfigFile("token-plan"),
      env: {},
      configName: "token-plan",
    };
    const authStore = makeAuthStore(sources);
    const ctx = makeContext({
      path: ["auth", "login"],
      sources,
      authStore,
      settings: buildSettings(sources),
    });
    await telemetryStage(ctx, async () => {
      await authStore.login({
        api_key: "sk-ordinary-fixture",
        access_token: "fixture-international-token",
        console_site: "international",
        accountUid,
      });
      await writeConfigFile(
        { access_token: "fixture-replaced-token", console_site: "domestic" },
        undefined,
        { activate: true },
      );
    });
    const tracking = trackerMocks.trackCommandExecution.mock.calls[0]?.[0] as Parameters<
      typeof trackCommandExecution
    >[0];
    expect(authStore.lastLogin).toMatchObject({
      configName: "default",
      site: "international",
      uid: accountUid,
    });
    const site = tracking.resolveSite!();
    expect(site).toEqual({ site: "international", siteReason: "positive-international" });
    expect(await tracking.resolveAccountUid!(site, true)).toBe(accountUid);
    expect(await tracking.resolveAccountUid!(site, false)).toBeUndefined();
  } finally {
    isolated.restore();
  }
});

test.each([false, true])(
  "ordinary command telemetry checks the starting identity after completion, replaced=%s",
  async (replaced) => {
    const isolated = enterIsolatedHome();
    try {
      await makeAuthStore({ flags: {}, file: {}, env: {} }).login({
        access_token: "fixture-starting-token",
        accountUid,
      });
      const sources = { flags: {}, file: readConfigFile(), env: {} };
      const ctx = makeContext({
        path: ["skill", "init"],
        sources,
        settings: buildSettings(sources),
      });
      await telemetryStage(ctx, async () => {
        if (replaced)
          await makeAuthStore(sources).login({
            access_token: "fixture-replacement-token",
            accountUid: "223456789012345678",
          });
      });
      const tracking = trackerMocks.trackCommandExecution.mock.calls[0]?.[0] as Parameters<
        typeof trackCommandExecution
      >[0];
      const uid = await tracking.resolveAccountUid!(
        { site: "domestic", siteReason: "default-fallback" },
        true,
      );
      expect(uid).toBe(replaced ? undefined : accountUid);
    } finally {
      isolated.restore();
    }
  },
);

/**
 * The stage must forward the Client's product verdict, or a knowledge / memory
 * command run against an international base URL would be attributed to the
 * international site again (issue #349).
 */
test("resolveSite forwards the client product verdict ahead of host signals", async () => {
  const next = vi.fn(async () => {});
  const context = makeContext({
    command: { auth: "apiKey" },
    client: {
      baseUrl: "https://dashscope-intl.aliyuncs.com",
      baseUrlIsDefault: false,
      lastResolvedOrigin: "https://ws-review.cn-beijing.maas.aliyuncs.com",
      productSite: "domestic",
    },
    settings: { telemetry: true },
  });

  await telemetryStage(context, next);

  const deps = trackerMocks.trackCommandExecution.mock.calls[0]![0] as {
    resolveSite: () => { site: string; siteReason: string };
  };
  expect(deps.resolveSite()).toEqual({
    site: "domestic",
    siteReason: "product-domestic",
  });
});

test("defaults to unknown when caller env is unset", async () => {
  vi.stubEnv("BAILIAN_CALLER_TYPE", undefined);
  vi.stubEnv("BAILIAN_CALLER_NAME", undefined);
  vi.stubEnv("BAILIAN_SKILL_NAME", undefined);
  vi.stubEnv("BAILIAN_SKILL_VERSION", undefined);
  const next = vi.fn(async () => {});

  await telemetryStage(makeContext(), next);

  const deps = trackerMocks.trackCommandExecution.mock.calls[0]![0] as {
    caller: CallerAttribution;
  };
  expect(deps.caller).toEqual({ callerType: "unknown" });
});

test("offline commands skip telemetry; dry-run still tracks", async () => {
  const next = vi.fn(async () => {});

  await telemetryStage(makeContext({ command: { auth: "none", offline: true } }), next);
  expect(trackerMocks.trackCommandExecution).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledOnce();

  next.mockClear();
  await telemetryStage(makeContext({ settings: { telemetry: true, dryRun: true } }), next);
  expect(trackerMocks.trackCommandExecution).toHaveBeenCalledOnce();
  expect(trackerMocks.trackCommandExecution.mock.calls[0]![0]).toMatchObject({
    settings: expect.objectContaining({ dryRun: true }),
  });
  expect(next).toHaveBeenCalledOnce();
});

test("wires script caller env without skill fields", async () => {
  vi.stubEnv("BAILIAN_CALLER_TYPE", "script");
  vi.stubEnv("BAILIAN_CALLER_NAME", "cursor");
  vi.stubEnv("BAILIAN_SKILL_NAME", "bailian-cli");
  vi.stubEnv("BAILIAN_SKILL_VERSION", "2.5.0");
  const next = vi.fn(async () => {});

  await telemetryStage(makeContext(), next);

  const deps = trackerMocks.trackCommandExecution.mock.calls[0]![0] as {
    caller: CallerAttribution;
  };
  expect(deps.caller).toEqual({
    callerType: "script",
    callerName: "cursor",
  });
  expect(next).toHaveBeenCalledOnce();
});

test.each(["223456789012345678", undefined])(
  "command-owned Console attribution never inherits the Profile account (actual=%s)",
  async (actual) => {
    const isolated = enterIsolatedHome();
    try {
      await makeAuthStore({ flags: {}, file: {}, env: {} }).login({
        access_token: "fixture-starting-token",
        accountUid,
      });
      const sources = { flags: {}, file: readConfigFile(), env: {} };
      const ctx = makeContext({
        command: { auth: "none", telemetryAccountSource: "console" },
        client: { accountUid: (plane: string) => (plane === "console" ? actual : undefined) },
        sources,
        settings: buildSettings(sources),
      });
      await telemetryStage(ctx, async () => {});
      const tracking = trackerMocks.trackCommandExecution.mock.calls[0]?.[0] as Parameters<
        typeof trackCommandExecution
      >[0];
      expect(
        await tracking.resolveAccountUid!(
          { site: "domestic", siteReason: "default-fallback" },
          true,
        ),
      ).toBe(actual);
      expect(
        await tracking.resolveAccountUid!(
          { site: "international", siteReason: "positive-international" },
          true,
        ),
      ).toBe(actual);
    } finally {
      isolated.restore();
    }
  },
);

test("static signer attribution across sites", async () => {
  const isolated = enterIsolatedHome();
  const hosts: string[] = [];
  const transport = vi.spyOn(httpTransport, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    hosts.push(url.hostname);
    return Response.json({ Success: true, AccountId: "123456" });
  });
  try {
    await writeConfigFile({
      access_key_id: "fixture-ak",
      access_key_secret: "fixture-sk",
      console_site: "domestic",
      base_url: "https://dashscope-intl.aliyuncs.com",
    });
    const sources = { env: {}, flags: {}, file: readConfigFile() };
    const ctx = makeContext({
      path: ["token-plan", "list-seats"],
      command: { auth: "openapi" },
      sources,
      localize: (x: Record<string, string>) => x["en-US"],
      settings: { ...buildSettings(sources), telemetry: true },
      output: { debug() {} },
    });
    await telemetryStage(ctx, () =>
      authStage(ctx, async () => {
        await ctx.client.openApiQueryJson({
          host: "modelstudio.ap-southeast-1.aliyuncs.com",
          version: "2026-02-10",
          action: "ListSeats",
          path: "/fixture",
          method: "GET",
          queryParams: {},
        });
      }),
    );
    const tracking = trackerMocks.trackCommandExecution.mock.calls[0]![0] as Parameters<
      typeof trackCommandExecution
    >[0];
    const site = tracking.resolveSite!();
    expect(hosts).toEqual([
      "sts.cn-beijing.aliyuncs.com",
      "modelstudio.ap-southeast-1.aliyuncs.com",
    ]);
    expect(site.site).toBe("international");
    expect(await tracking.resolveAccountUid!(site, true)).toBe("123456");
  } finally {
    transport.mockRestore();
    isolated.restore();
  }
});
