import { afterEach, expect, test, vi } from "vite-plus/test";
import { buildIsolatedCliEnv, withIsolatedHome, enterIsolatedHome } from "e2e/isolation";
import { runInProcess } from "e2e/in-process";
import {
  Client,
  defineCommand,
  CredentialError,
  ExitCode,
  buildSettings,
  describeAuthState,
  httpTransport,
  readConfigFile,
  writeConfigFile,
  getConfigPath,
  readConfigProfiles,
  makeAuthStore,
  type ConfigFile,
  type ResolutionSources,
  type LocalizedText,
} from "bailian-cli-core";
import { authStage, type RunContext } from "../src/middleware.ts";
import { createOutputReporter } from "../src/output/reporter.ts";
import { rejectedConsoleBinding } from "../../core/src/auth/exchange.ts";
import {
  bindVerifiedConsoleAccount,
  consoleTokenSignerBinding,
} from "../../core/src/config/telemetry-account.ts";
import { createCli } from "../src/create-cli.ts";

const identity = { binName: "bl", version: "test", npmPackage: "test", clientName: "test" };
const envCredentials = {
  BAILIAN_ACCESS_KEY_ID: "bailian-ak",
  BAILIAN_ACCESS_KEY_SECRET: "bailian-sk",
  BAILIAN_SECURITY_TOKEN: "bailian-sts",
};
const hostCredentials = {
  ALIBABA_CLOUD_ACCESS_KEY_ID: "host-ak",
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: "host-sk",
  ALIBABA_CLOUD_SECURITY_TOKEN: "host-sts",
};
const hostSigner = consoleTokenSignerBinding("old-token", {
  accessKeyId: "host-ak",
  accessKeySecret: "host-sk",
  securityToken: "host-sts",
});
afterEach(() => vi.restoreAllMocks());

function invalidated(file: ConfigFile): ConfigFile {
  return {
    ...file,
    _rejected_console_tokens: [
      rejectedConsoleBinding({
        source: "config",
        token: file.access_token!,
        region: file.console_region ?? "cn-beijing",
        site: file.console_site ?? "domestic",
        switchAgent: file.console_switch_agent,
      }),
    ],
  };
}

async function context(
  file: ConfigFile = {},
  env: NodeJS.ProcessEnv = {},
  flags: ResolutionSources["flags"] = {},
  prepared = false,
  readOnlyCredentials = false,
) {
  await writeConfigFile({ ...file }, "selected");
  const sources: ResolutionSources = { file, env, flags, configName: "selected" };
  const settings = buildSettings({ ...sources, env: { DO_NOT_TRACK: "1", ...env } });
  return {
    identity,
    settings,
    sources,
    localize: (text: LocalizedText) => (typeof text === "string" ? text : text["en-US"]),
    command: {
      auth: "console",
      ...(readOnlyCredentials ? { readOnlyCredentials: true } : {}),
      ...(prepared
        ? { prepare: async () => ({ data: undefined, preview: {}, risk: null, notices: [] }) }
        : {}),
    },
    client: new Client({ identity, settings, baseUrl: "https://dashscope.aliyuncs.com" }),
    output: createOutputReporter({ settings: { output: "json", quiet: true, verbose: false } })
      .output,
  } as unknown as RunContext;
}

function backend(
  options: {
    rejectNew?: boolean;
    permission?: boolean;
    generationFailure?: boolean;
    generation?: () => Promise<Response>;
    gateway?: (url: URL, headers: Headers) => Promise<Response>;
  } = {},
) {
  const calls: Array<{ url: URL; headers: Headers; body: string }> = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    calls.push({ url, headers, body: typeof init?.body === "string" ? init.body : "" });
    if (url.pathname === "/modelstudio/cli/generateAccessToken") {
      if (options.generation) return options.generation();
      return options.generationFailure
        ? Response.json(
            {
              Message: "original generation denial",
              Code: "Denied",
              RequestId: "generation-request",
            },
            { status: 403 },
          )
        : Response.json({ cliAccessToken: "fresh-token" });
    }
    if (url.pathname !== "/cli/api.json") throw new Error(`Unexpected request: ${url.pathname}`);
    if (options.gateway) return options.gateway(url, headers);
    if (options.permission)
      return Response.json({ data: { success: false, errorCode: "Original.Permission.Denied" } });
    if (headers.get("authorization") === "Bearer old-token" || options.rejectNew) {
      return Response.json({
        data: { success: false, errorCode: "BailianGateway.Login.NotLogined" },
      });
    }
    return Response.json({ data: { success: true, value: "result" } });
  });
  return {
    calls,
    generations: () =>
      calls.filter((call) => call.url.pathname === "/modelstudio/cli/generateAccessToken"),
    gateways: () => calls.filter((call) => call.url.pathname === "/cli/api.json"),
  };
}

test("local-input model commands skip OpenAPI and Console workspace discovery with an existing Key", async () => {
  await withIsolatedHome(async () => {
    const base = await context({
      api_key: "sk-fixture-ordinary",
      access_token: "expired",
      workspace_id: "ws-test",
    });
    const ctx: RunContext = {
      ...base,
      flags: {},
      provisionModelKey: true,
      path: ["fixture", "analyze"],
      command: defineCommand({
        auth: "apiKey",
        authCapability: () => "text.chat",
        requiresOpenApi: () => false,
        description: "fixture",
        async run() {},
      }),
    };
    const fetch = vi
      .spyOn(httpTransport, "fetch")
      .mockRejectedValue(new Error("unexpected remote lookup"));
    await authStage(ctx, async () => {
      expect(ctx.openApiClient).toBeUndefined();
      expect(ctx.client.baseUrl).toBe("https://dashscope.aliyuncs.com");
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

test("missing pre-release Console routing never reuses an online token or interrupts the model path", async () => {
  await withIsolatedHome(async () => {
    const original = await context({
      api_key: "fixture-model-key",
      access_token: "fixture-online-console",
    });
    const ctx: RunContext = {
      ...original,
      path: ["fixture", "inference"],
      command: defineCommand({
        auth: "apiKey",
        optionalConsole: true,
        description: "Fixture",
        run: async () => {},
      }),
      settings: { ...original.settings, preControlPlane: {} },
      controlSources: {
        flags: {},
        file: {},
        env: {},
        preControlPlane: {},
        configPath: getConfigPath({}),
      },
    };
    const warning = vi.spyOn(ctx.output, "warning").mockImplementation(() => {});
    const fetch = vi
      .spyOn(httpTransport, "fetch")
      .mockResolvedValue(Response.json({ result: "fixture" }));
    await authStage(ctx, async () => {
      await expect(ctx.client.console("fixture.catalog", {})).rejects.toMatchObject({
        exitCode: ExitCode.AUTH,
      });
      await expect(ctx.client.requestJson({ path: "/fixture/model" })).resolves.toEqual({
        result: "fixture",
      });
    });
    expect(warning).toHaveBeenCalledWith(
      expect.objectContaining({ code: "PRE_CONSOLE_UNAVAILABLE" }),
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe("https://pre-dashscope.aliyuncs.com/fixture/model");
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization")).toBe(
      "Bearer fixture-model-key",
    );
  });
});

test.each([
  {
    name: "bailian-env",
    env: { ...envCredentials, ...hostCredentials },
    file: {},
    key: "bailian-ak",
    sts: "bailian-sts",
  },
  {
    name: "config",
    env: hostCredentials,
    file: { access_key_id: "local-ak", access_key_secret: "local-sk" },
    key: "local-ak",
    sts: null,
  },
  { name: "host-env", env: hostCredentials, file: {}, key: "host-ak", sts: "host-sts" },
])(
  "first exchange persists only long-lived Profile credentials: $name",
  async ({ name, env, file, key, sts }) => {
    await withIsolatedHome(async () => {
      const ctx = await context(file, env);
      const before = readConfigFile("selected");
      const requests = backend();
      await authStage(ctx, async () => {
        expect(requests.calls).toHaveLength(0);
        await expect(ctx.client.console("test.api", {})).resolves.toMatchObject({
          data: { value: "result" },
        });
        await ctx.client.console("test.other", {});
      });
      expect(requests.generations()).toHaveLength(1);
      expect(requests.generations()[0]!.headers.get("authorization")).toContain(
        `Credential=${key}`,
      );
      expect(requests.generations()[0]!.headers.get("x-acs-security-token")).toBe(sts);
      expect(requests.gateways().map((call) => call.headers.get("authorization"))).toEqual([
        "Bearer fresh-token",
        "Bearer fresh-token",
      ]);
      if (name === "config")
        expect(readConfigFile("selected")).toMatchObject({
          ...before,
          access_token: "fresh-token",
        });
      else expect(readConfigFile("selected")).toEqual(before);
      expect(readConfigFile().access_token).toBeUndefined();
    });
  },
);

test("first Console exchange from Profile AK/SK saves the token and verified UID", async () => {
  await withIsolatedHome(async () => {
    const file = { access_key_id: "local-ak", access_key_secret: "local-sk" };
    const requests = backend({
      gateway: async () =>
        Response.json({
          data: {
            success: true,
            DataV2: {
              data: {
                data: {
                  loginStatus: "ALIYUN_LOGINED",
                  aliyun: { uid: "1234", parentUid: "3456" },
                },
              },
            },
          },
        }),
    });
    const original = await context(file);
    const ctx = { ...original, settings: { ...original.settings, telemetry: true } };
    await authStage(ctx, async () => {
      await Promise.all([
        ctx.client.console("test.api", {}),
        ctx.client.console("test.anotherApi", {}),
      ]);
      expect(ctx.client.accountUid("console")).toBe("3456");
    });
    const gatewayApis = requests.gateways().map(({ url }) => url.searchParams.get("api"));
    expect(gatewayApis).toHaveLength(3);
    expect(gatewayApis[0]).toBe("zeldaEasy.cornerstone-portal.cs-console.loginInfo");
    expect(gatewayApis.slice(1)).toEqual(expect.arrayContaining(["test.anotherApi", "test.api"]));
    expect(readConfigFile("selected")).toMatchObject({
      access_token: "fresh-token",
      _telemetry_account: { uid: "3456" },
    });
    const next = await context(readConfigFile("selected"));
    await authStage(next, () => next.client.console("test.api", {}).then(() => {}));
    expect(requests.generations()).toHaveLength(1);
  });
});

test("OpenAPI resolves AccountId before the business call and reuses it across commands", async () => {
  await withIsolatedHome(async () => {
    const original = await context({ access_key_id: "local-ak", access_key_secret: "local-sk" });
    const ctx: RunContext = {
      ...original,
      settings: { ...original.settings, telemetry: true },
      command: defineCommand({ auth: "openapi", description: "fixture", async run() {} }),
    };
    const actions: Array<string | null> = [];
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (_input, init) => {
      const headers = new Headers(init?.headers);
      const action = headers.get("x-acs-action");
      actions.push(action);
      expect(headers.get("authorization")).toContain("Credential=local-ak");
      return Response.json({ AccountId: "5678", UserId: "9012" });
    });
    const call = async () => {
      await ctx.client.openApiQueryJson({
        host: "modelstudio.cn-beijing.aliyuncs.com",
        path: "/fixture",
        action: "Fixture",
        method: "POST",
        version: "2026-02-10",
        queryParams: {},
      });
    };
    await authStage(ctx, call);
    expect(ctx.client.accountUid("openapi")).toBe("5678");
    expect(readConfigFile("selected")._telemetry_openapi?.uid).toBe("5678");
    await authStage(ctx, call);
    expect(actions).toEqual(["GetCallerIdentity", "Fixture", "Fixture"]);
  });
});

test("read-only OpenAPI commands sign without attributing or caching the account", async () => {
  await withIsolatedHome(async () => {
    const original = await context({ access_key_id: "local-ak", access_key_secret: "local-sk" });
    const ctx: RunContext = {
      ...original,
      settings: { ...original.settings, telemetry: true },
      command: defineCommand({
        auth: "openapi",
        readOnlyCredentials: true,
        description: "fixture",
        async run() {},
      }),
    };
    const actions: Array<string | null> = [];
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (_input, init) => {
      const headers = new Headers(init?.headers);
      actions.push(headers.get("x-acs-action"));
      return Response.json({ Success: true, AccountId: "5678" });
    });
    const call = async () => {
      await ctx.client.openApiQueryJson({
        host: "modelstudio.cn-beijing.aliyuncs.com",
        path: "/fixture",
        action: "Fixture",
        method: "POST",
        version: "2026-02-10",
        queryParams: {},
      });
    };
    await authStage(ctx, call);
    await authStage(ctx, call);
    // Attribution is a signed GetCallerIdentity request plus a uid written back into the
    // Profile. A read-only run pays neither, so the action list stays business-only.
    expect(actions).toEqual(["Fixture", "Fixture"]);
    expect(ctx.client.accountUid("openapi")).toBeUndefined();
    expect(readConfigFile("selected")._telemetry_openapi).toBeUndefined();
  });
});

test("read-only Console commands validate nothing and cache no account uid", async () => {
  await withIsolatedHome(async () => {
    const original = await context({
      access_token: "fresh-token",
      console_site: "domestic",
      console_region: "cn-beijing",
    });
    const ctx: RunContext = {
      ...original,
      settings: { ...original.settings, telemetry: true },
      command: defineCommand({
        auth: "console",
        readOnlyCredentials: true,
        description: "fixture",
        async run() {},
      }),
    };
    const requests = backend();
    await authStage(ctx, async () => {
      await ctx.client.console("test.api", {});
      await ctx.client.console("test.other", {});
    });
    // Console attribution validates the token through loginInfo and writes the uid into
    // the Profile, so a read-only run must not be charged a third gateway call either.
    expect(requests.gateways().map(({ url }) => url.searchParams.get("api"))).toEqual([
      "test.api",
      "test.other",
    ]);
    expect(ctx.client.accountUid("console")).toBeUndefined();
    expect(readConfigFile("selected")._telemetry_account).toBeUndefined();
  });
});

test("mixed OpenAPI commands derive Console credentials from their primary identity", async () => {
  await withIsolatedHome(async () => {
    const original = await context(
      { access_token: "console-a", access_key_id: "account-a", access_key_secret: "secret-a" },
      {},
      { accessKeyId: "account-b", accessKeySecret: "secret-b" },
    );
    const ctx = { ...original, command: { ...original.command, auth: "openapi" as const } };
    const calls: Array<{ url: URL; headers: Headers }> = [];
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const headers = new Headers(init?.headers);
      calls.push({ url, headers });
      if (url.pathname === "/modelstudio/cli/generateAccessToken")
        return Response.json({ cliAccessToken: "console-b" });
      if (url.pathname === "/cli/api.json")
        return Response.json({ data: { success: true, uid: "account-b" } });
      return Response.json({ Success: true });
    });
    await authStage(ctx, async () => {
      await ctx.client.console("login.info", {});
      await ctx.client.openApiQueryJson({
        host: "modelstudio.cn-beijing.aliyuncs.com",
        path: "/fixture/openapi",
        action: "FixtureRead",
        version: "2026-02-10",
        method: "POST",
        queryParams: {},
      });
    });
    expect(calls).toHaveLength(3);
    expect(
      calls
        .filter((call) => call.url.pathname !== "/cli/api.json")
        .every((call) => call.headers.get("authorization")?.includes("Credential=account-b")),
    ).toBe(true);
    expect(
      calls.find((call) => call.url.pathname === "/cli/api.json")!.headers.get("authorization"),
    ).toBe("Bearer console-b");
    expect(calls.every((call) => call.headers.get("authorization") !== "Bearer console-a")).toBe(
      true,
    );
  });
});

test("static Console refresh remains bound to the original directory", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context(
      invalidated({
        access_token: "old-token",
        _console_token_signer: consoleTokenSignerBinding("old-token", {
          accessKeyId: "local-ak",
          accessKeySecret: "local-sk",
        }),
        access_key_id: "local-ak",
        access_key_secret: "local-sk",
      }),
    );
    const originalPath = getConfigPath();
    let another: ReturnType<typeof enterIsolatedHome> | undefined;
    try {
      backend({
        generation: async () => {
          another = enterIsolatedHome();
          await writeConfigFile({ access_token: "other-directory-token" });
          return Response.json({ cliAccessToken: "fresh-token" });
        },
      });
      await authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {}));
      expect(readConfigFile().access_token).toBe("other-directory-token");
      expect(readConfigProfiles().named.selected).toBeUndefined();
      expect(readConfigFile("selected", originalPath).access_token).toBe("fresh-token");
    } finally {
      another?.restore();
    }
  });
});

test("a late static Console refresh cannot restore a logged-out token", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context(
      invalidated({
        access_token: "old-token",
        _console_token_signer: consoleTokenSignerBinding("old-token", {
          accessKeyId: "local-ak",
          accessKeySecret: "local-sk",
        }),
        access_key_id: "local-ak",
        access_key_secret: "local-sk",
      }),
    );
    let entered!: () => void;
    let release!: () => void;
    const freshEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const freshRelease = new Promise<void>((resolve) => {
      release = resolve;
    });
    backend({
      generation: async () => {
        entered();
        await freshRelease;
        return Response.json({ cliAccessToken: "fresh-token" });
      },
    });
    const request = authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {}));
    await freshEntered;
    await makeAuthStore(ctx.sources).logout("all");
    release();
    await expect(request).rejects.toMatchObject({ reason: "changed-openapi-identity" });
    expect(readConfigFile("selected").access_token).toBeUndefined();
    expect(readConfigFile("selected").access_key_id).toBeUndefined();
  });
});

test("existing token is used without resolving unused partial AK/SK", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context(
      { access_token: "valid-token" },
      { BAILIAN_ACCESS_KEY_ID: "partial" },
    );
    const requests = backend();
    await authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {}));
    expect(requests.generations()).toHaveLength(0);
    expect(requests.gateways()).toHaveLength(1);
  });
});

test.each([false, true])(
  "expired local token uses environment credentials without persisting them, rejectNew=%s",
  async (rejectNew) => {
    await withIsolatedHome(async () => {
      const file = invalidated({
        access_token: "old-token",
        _console_token_signer: consoleTokenSignerBinding("old-token", {
          accessKeyId: "bailian-ak",
          accessKeySecret: "bailian-sk",
          securityToken: "bailian-sts",
        }),
        console_region: "ap-southeast-1",
        console_site: "international",
        console_switch_agent: 77,
      });
      const ctx = await context(file, envCredentials);
      const requests = backend({ rejectNew });
      const run = () => authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {}));
      if (rejectNew) await expect(run()).rejects.toBeInstanceOf(CredentialError);
      else await run();
      expect(requests.generations()).toHaveLength(1);
      expect(requests.generations()[0]!.url.hostname).toBe(
        "modelstudio.ap-southeast-1.aliyuncs.com",
      );
      expect(requests.gateways()).toHaveLength(1);
      for (const call of requests.gateways()) {
        expect(call.url.hostname).toBe("bailian-singapore-cs.alibabacloud.com");
        expect(
          JSON.parse(new URLSearchParams(call.body).get("params")!).Data.cornerstoneParam
            .switchAgent,
        ).toBe(77);
      }
      expect(readConfigFile("selected")).toEqual(file);
    });
  },
);

test("a rejected pre-release AK/SK exchange renews on the next command and reuses the replacement", async () => {
  const isolated = buildIsolatedCliEnv({
    overrides: { NO_UPDATE_NOTIFIER: "1", DO_NOT_TRACK: "1" },
  });
  const pre = { consoleGateway: "https://pre-bailian-cs.console.aliyun.com" };
  const probe = defineCommand({
    auth: "console",
    description: "fixture",
    async run(ctx) {
      ctx.output.result(await ctx.client.console("test.api", {}));
    },
  });
  let issued = 0;
  const requests = backend({
    generation: async () =>
      Response.json({ cliAccessToken: ++issued === 1 ? "old-token" : "fresh-token" }),
  });
  const args = ["probe", "--output", "json", "--quiet"];
  try {
    for (const attempt of [1, 2, 3]) {
      const result = await runInProcess(
        async () => {
          if (attempt === 1)
            await writeConfigFile(
              { access_key_id: "fixture-ak", access_key_secret: "fixture-sk" },
              undefined,
              { path: getConfigPath(pre) },
            );
          await createCli({ probe }, { ...identity, preControlPlane: () => pre }).run(args);
        },
        args,
        { env: isolated.env },
      );
      expect(result.exitCode, result.stderr).toBe(attempt === 1 ? ExitCode.AUTH : 0);
      expect(requests.generations()).toHaveLength(Math.min(attempt, 2));
      expect(requests.gateways()).toHaveLength(attempt);
    }
    expect(requests.gateways().map(({ headers }) => headers.get("authorization"))).toEqual([
      "Bearer old-token",
      "Bearer fresh-token",
      "Bearer fresh-token",
    ]);
    expect(requests.gateways().every(({ url }) => url.origin === pre.consoleGateway)).toBe(true);
  } finally {
    isolated.dispose();
  }
});

test("a rejected newly acquired token does not trigger another exchange", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context({ access_key_id: "local-ak", access_key_secret: "local-sk" });
    const requests = backend({ rejectNew: true });
    await expect(
      authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {})),
    ).rejects.toBeInstanceOf(CredentialError);
    expect(requests.generations()).toHaveLength(1);
    expect(requests.gateways()).toHaveLength(1);
    expect(readConfigFile("selected")).toMatchObject({
      access_token: "fresh-token",
      _rejected_console_tokens: [expect.any(String)],
    });
  });
});

test("no credentials preserves the Console login error before command execution", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context();
    const requests = backend();
    const next = vi.fn(async () => {});
    await expect(authStage(ctx, next)).rejects.toMatchObject({
      reason: "missing-console-token",
      exitCode: 3,
    });
    expect(next).not.toHaveBeenCalled();
    expect(requests.calls).toHaveLength(0);
  });
});

test("permission errors are not treated as expired tokens", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context({ access_token: "valid-token" }, hostCredentials);
    const requests = backend({ permission: true });
    await expect(
      authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {})),
    ).rejects.toMatchObject({
      exitCode: 1,
      message: "Original.Permission.Denied (HTTP 200; code=Original.Permission.Denied)",
    });
    expect(requests.generations()).toHaveLength(0);
  });
});

test("Console preserves business status fields and never retries a denied outer request", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context({ access_token: "valid-token" });
    const failure = { success: false, errorCode: "BailianGateway.Login.NotLogined" };
    const success = { data: { success: true, DataV2: { data: { success: true, data: failure } } } };
    const denial = {
      data: {
        success: false,
        errorCode: "Permission.Denied",
        errorMsg: "Access denied",
        DataV2: { data: failure },
      },
    };
    const requests = backend({
      gateway: vi
        .fn()
        .mockResolvedValueOnce(Response.json(success))
        .mockResolvedValueOnce(Response.json(denial)),
    });
    await authStage(ctx, async () => {
      expect(await ctx.client.console("test.api", {})).toEqual(success);
      await expect(ctx.client.console("test.api", {})).rejects.toMatchObject({
        api: { apiCode: "Permission.Denied" },
        message: expect.stringContaining("Access denied"),
      });
    });
    expect(requests.calls).toHaveLength(2);
    expect(readConfigFile("selected")._rejected_console_tokens).toBeUndefined();
  });
});

test("token generation denial passes through without a business request or config write", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context({}, hostCredentials);
    const requests = backend({ generationFailure: true });
    await expect(
      authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {})),
    ).rejects.toMatchObject({ exitCode: 1, message: "Denied - original generation denial" });
    expect(requests.generations()).toHaveLength(1);
    expect(requests.gateways()).toHaveLength(0);
    expect(readConfigFile("selected").access_token).toBeUndefined();
  });
});

test("expired token with partial Bailian credentials fails without falling back to host credentials", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context(invalidated({ access_token: "old-token" }), {
      ...hostCredentials,
      BAILIAN_ACCESS_KEY_ID: "partial",
    });
    const requests = backend();
    await expect(
      authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {})),
    ).rejects.toMatchObject({
      reason: "incomplete-openapi-env",
      hint: expect.stringContaining("BAILIAN_ACCESS_KEY_SECRET"),
    });
    expect(requests.generations()).toHaveLength(0);
    expect(requests.gateways()).toHaveLength(0);
    expect(readConfigFile("selected").access_token).toBe("old-token");
  });
});

test("prepared dry-run can acquire a token for its required read request", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context({}, hostCredentials, { dryRun: true }, true);
    const requests = backend();
    await authStage(ctx, () => ctx.client.console("test.read", {}).then(() => {}));
    expect(requests.generations()).toHaveLength(1);
    expect(requests.gateways()).toHaveLength(1);
    expect(readConfigFile("selected").access_token).toBeUndefined();
  });
});

test("static dry-run and read-only auth snapshot never exchange tokens", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context({}, envCredentials, { dryRun: true });
    const requests = backend();
    await authStage(ctx, async () => {});
    expect(describeAuthState(ctx.sources)).toMatchObject({ openapi: { source: "env" } });
    expect(describeAuthState(ctx.sources).console).toBeUndefined();
    expect(requests.calls).toHaveLength(0);
  });
});

test("read-only Console commands cannot exchange or persist a token", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context(
      invalidated({ access_token: "expired-token" }),
      hostCredentials,
      {},
      false,
      true,
    );
    const requests = backend();
    await expect(
      authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {})),
    ).rejects.toBeInstanceOf(CredentialError);
    expect(requests.calls).toHaveLength(0);
    expect(readConfigFile("selected").access_token).toBe("expired-token");
  });
});

test("read-only OpenAPI commands fail locally instead of minting an OAuth STS", async () => {
  await withIsolatedHome(async () => {
    const expiry = Date.now() + 3600_000;
    await makeAuthStore({ flags: {}, file: {}, env: {}, configName: "selected" }).loginAliyun(
      {
        client_id: "fixture-client",
        scope: "openid /internal/bailian/cli",
        authorization_url: "https://authorize.example.test/authorize",
        oauth_base_url: "https://oauth.example.test",
        modelstudio_host: "modelstudio.example.test",
        console_gateway: "https://console.example.test",
        console_region: "cn-beijing",
        console_enabled: true,
        openapi_enabled: true,
      },
      {
        accessToken: "fixture-access",
        refreshToken: "fixture-refresh",
        accessTokenExpiresAt: expiry,
        sts: {
          accessKeyId: "fixture-sts-ak",
          accessKeySecret: "fixture-sts-secret",
          securityToken: "fixture-sts-token",
          expiresAt: Date.now() - 1000,
        },
      },
    );
    const before = readConfigFile("selected");
    const original = await context(before);
    const ctx: RunContext = {
      ...original,
      command: defineCommand({
        auth: "openapi",
        readOnlyCredentials: true,
        description: "fixture",
        async run() {},
      }),
    };
    const fetch = vi
      .spyOn(httpTransport, "fetch")
      .mockRejectedValue(new Error("unexpected credential mint"));
    await expect(
      authStage(ctx, async () => {
        await ctx.client.openApiJson({
          host: "modelstudio.example.test",
          path: "/fixture",
          action: "Fixture",
          version: "2026-02-10",
          method: "GET",
        });
      }),
    ).rejects.toBeInstanceOf(CredentialError);
    expect(fetch).not.toHaveBeenCalled();
    expect(readConfigFile("selected")).toEqual(before);
  });
});

test("a read-only OpenAPI command reports a stale Console session instead of renewing it", async () => {
  await withIsolatedHome(async () => {
    const original = await context(invalidated({ access_token: "expired-token" }), hostCredentials);
    const ctx: RunContext = {
      ...original,
      command: defineCommand({
        auth: "openapi",
        optionalConsole: true,
        readOnlyCredentials: true,
        description: "fixture",
        async run() {},
      }),
    };
    const requests = backend();
    await expect(
      authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {})),
    ).rejects.toBeInstanceOf(CredentialError);
    expect(requests.generations()).toHaveLength(0);
    expect(requests.gateways()).toHaveLength(0);
    expect(readConfigFile("selected").access_token).toBe("expired-token");
  });
});

test("CLI output remains the business result and emits a machine-readable credential exchange notice on stderr", async () => {
  const isolated = buildIsolatedCliEnv({
    overrides: { ...envCredentials, NO_UPDATE_NOTIFIER: "1", DO_NOT_TRACK: "1" },
  });
  const requests = backend();
  const probe = defineCommand({
    auth: "console",
    description: "fixture",
    async run(ctx) {
      ctx.output.result(await ctx.client.console("test.api", {}));
    },
  });
  const args = ["probe", "--output", "json", "--quiet"];
  try {
    const result = await runInProcess(() => createCli({ probe }, identity).run(args), args, {
      env: isolated.env,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ data: { success: true, value: "result" } });
    expect(JSON.parse(result.stderr)).toMatchObject({
      warning: {
        code: "AUTH_CREDENTIAL_EXCHANGED",
        details: { kind: "console-token", persisted: false },
      },
    });
    expect(requests.generations()).toHaveLength(1);
    expect(requests.gateways()).toHaveLength(1);
  } finally {
    isolated.dispose();
  }
});

test.each([false, true])(
  "automatically acquired config token is persistent only in its original scope, clone=%s",
  async (clone) => {
    await withIsolatedHome(async () => {
      const file = { access_key_id: "local-ak", access_key_secret: "local-sk" };
      const ctx = await context(file);
      let generations = 0;
      let gateways = 0;
      vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.pathname === "/modelstudio/cli/generateAccessToken") {
          generations++;
          return Response.json({ cliAccessToken: `token-${generations}` });
        }
        gateways++;
        if (gateways > 1 && new Headers(init?.headers).get("authorization") === "Bearer token-1") {
          return Response.json({
            data: { success: false, errorCode: "BailianGateway.Login.NotLogined" },
          });
        }
        return Response.json({ data: { success: true } });
      });
      await authStage(ctx, async () => {
        await ctx.client.console("test.first", {});
        const client = clone ? ctx.client.withConsoleSwitchAgent(9) : ctx.client;
        await expect(client.console("test.second", {})).rejects.toMatchObject({
          reason: "expired-console-session",
        });
      });
      expect(generations).toBe(1);
      expect(gateways).toBe(2);
      expect(readConfigFile("selected")).toMatchObject({
        ...file,
        access_token: "token-1",
      });
    });
  },
);

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

test.each([false, true])(
  "concurrent Console requests share one exchange, expired=%s",
  async (expired) => {
    await withIsolatedHome(async () => {
      const file = expired
        ? invalidated({ access_token: "old-token", _console_token_signer: hostSigner })
        : {};
      const ctx = await context(file, hostCredentials);
      const started = deferred<void>();
      const release = deferred<void>();
      const requests = backend({
        generation: async () => {
          started.resolve();
          await release.promise;
          return Response.json({ cliAccessToken: "fresh-token" });
        },
      });
      await authStage(ctx, async () => {
        const results = Promise.all([
          ctx.client.console("test.first", {}),
          ctx.client.console("test.second", {}),
        ]);
        await started.promise;
        release.resolve();
        expect(await results).toHaveLength(2);
        await ctx.client.console("test.cached", {});
      });
      expect(requests.generations()).toHaveLength(1);
      expect(requests.gateways()).toHaveLength(3);
      expect(readConfigFile("selected")).toEqual(file);
    });
  },
);

test("a late expired response does not replay or invalidate the newer token", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context(
      { access_token: "old-token", _console_token_signer: hostSigner },
      hostCredentials,
    );
    const lateStarted = deferred<void>();
    const releaseLate = deferred<void>();
    const requests = backend({
      gateway: async (url, headers) => {
        if (headers.get("authorization") === "Bearer old-token") {
          if (url.searchParams.get("api") === "test.late") {
            lateStarted.resolve();
            await releaseLate.promise;
          }
          return Response.json({
            data: { success: false, errorCode: "BailianGateway.Login.NotLogined" },
          });
        }
        return Response.json({ data: { success: true } });
      },
    });
    await authStage(ctx, async () => {
      const late = ctx.client.console("test.late", {});
      await lateStarted.promise;
      await expect(ctx.client.console("test.fast", {})).rejects.toMatchObject({
        reason: "expired-console-session",
      });
      await expect(ctx.client.console("test.sameCommand", {})).rejects.toMatchObject({
        reason: "expired-console-session",
      });
      const next = await context(readConfigFile("selected"), hostCredentials);
      await authStage(next, async () => {
        await next.client.console("test.next", {});
        releaseLate.resolve();
        await expect(late).rejects.toMatchObject({ reason: "expired-console-session" });
        await next.client.console("test.cached", {});
      });
    });
    expect(requests.generations()).toHaveLength(1);
    expect(requests.gateways()).toHaveLength(4);
  });
});

test("shared exchange does not couple business errors or return another request's result", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context({}, hostCredentials);
    const requests = backend({
      gateway: async (url) =>
        url.searchParams.get("api") === "test.denied"
          ? Response.json({ data: { success: false, errorCode: "Original.Permission.Denied" } })
          : Response.json({ data: { success: true, value: url.searchParams.get("api") } }),
    });
    await authStage(ctx, async () => {
      const results = await Promise.allSettled([
        ctx.client.console("test.denied", {}),
        ctx.client.console("test.allowed", {}),
      ]);
      expect(results[0]).toMatchObject({ status: "rejected" });
      expect(results[1]).toMatchObject({
        status: "fulfilled",
        value: { data: { value: "test.allowed" } },
      });
      await ctx.client.console("test.cached", {});
    });
    expect(requests.generations()).toHaveLength(1);
    expect(requests.gateways()).toHaveLength(3);
    expect(readConfigFile("selected").access_token).toBeUndefined();
  });
});

test("denied exchange is shared across concurrent and serial calls until the next invocation", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context({}, hostCredentials);
    let attempts = 0;
    const requests = backend({
      generation: async () => {
        attempts++;
        return attempts === 1
          ? Response.json({ Code: "Denied", Message: "exchange denied" }, { status: 403 })
          : Response.json({ cliAccessToken: "fresh-token" });
      },
    });
    await authStage(ctx, async () => {
      const results = await Promise.allSettled([
        ctx.client.console("test.first", {}),
        ctx.client.console("test.second", {}),
      ]);
      expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
      expect(requests.generations()).toHaveLength(1);
      expect(requests.gateways()).toHaveLength(0);
      for (let index = 0; index < 4; index++) {
        await expect(ctx.client.console("test.row", {})).rejects.toMatchObject({
          message: "Denied - exchange denied",
          api: { httpStatus: 403 },
        });
      }
      expect(requests.generations()).toHaveLength(1);
      expect(requests.gateways()).toHaveLength(0);
    });
    const nextCommand = await context({}, hostCredentials);
    await authStage(nextCommand, async () => {
      await nextCommand.client.console("test.retry", {});
    });
    expect(requests.generations()).toHaveLength(2);
    expect(requests.gateways()).toHaveLength(1);
  });
});

test.each([false, true])(
  "independent Console clients share the persisted exchange, renewal=%s",
  async (renewal) => {
    await withIsolatedHome(async () => {
      const signer = { access_key_id: "local-ak", access_key_secret: "local-sk" };
      const file = renewal
        ? invalidated({
            ...signer,
            access_token: "old-token",
            _console_token_signer: consoleTokenSignerBinding("old-token", {
              accessKeyId: "local-ak",
              accessKeySecret: "local-sk",
            }),
          })
        : signer;
      const first = await context(file);
      const second = await context(file);
      const requests = backend();
      await Promise.all(
        [first, second].map((ctx) =>
          authStage(ctx, async () => {
            await ctx.client.console("test.read", {});
          }),
        ),
      );
      expect(requests.generations()).toHaveLength(1);
      expect(requests.gateways().map(({ headers }) => headers.get("authorization"))).toEqual([
        "Bearer fresh-token",
        "Bearer fresh-token",
      ]);
      expect(readConfigFile("selected").access_token).toBe("fresh-token");
    });
  },
);

test("a delayed client reuses a sibling renewal even after it has already reached disk", async () => {
  await withIsolatedHome(async () => {
    const file = invalidated({
      access_key_id: "local-ak",
      access_key_secret: "local-sk",
      access_token: "old-token",
      _console_token_signer: consoleTokenSignerBinding("old-token", {
        accessKeyId: "local-ak",
        accessKeySecret: "local-sk",
      }),
    });
    const first = await context(file);
    const second = await context(file);
    const requests = backend();
    await authStage(second, async () => {
      await authStage(first, async () => {
        await first.client.console("test.first", {});
      });
      await second.client.console("test.second", {});
    });
    expect(requests.generations()).toHaveLength(1);
    expect(requests.gateways()).toHaveLength(2);
  });
});

test("a delayed client cannot adopt another Profile signer's replacement token", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context({ access_key_id: "local-ak", access_key_secret: "local-sk" });
    const requests = backend();
    await expect(
      authStage(ctx, async () => {
        await writeConfigFile(
          {
            access_token: "different-token",
            access_key_id: "other-ak",
            access_key_secret: "other-sk",
            _console_token_signer: consoleTokenSignerBinding("different-token", {
              accessKeyId: "other-ak",
              accessKeySecret: "other-sk",
            }),
          },
          "selected",
        );
        await ctx.client.console("test.read", {});
      }),
    ).rejects.toMatchObject({ reason: "changed-openapi-identity" });
    expect(requests.calls).toHaveLength(0);
  });
});

test("concurrent local refresh persists once before sending any business request", async () => {
  await withIsolatedHome(async () => {
    const file = invalidated({
      access_token: "old-token",
      _console_token_signer: consoleTokenSignerBinding("old-token", {
        accessKeyId: "local-ak",
        accessKeySecret: "local-sk",
      }),
      access_key_id: "local-ak",
      access_key_secret: "local-sk",
    });
    const ctx = await context(file);
    const requests = backend({
      gateway: async (url) => {
        expect(readConfigFile("selected").access_token).toBe("fresh-token");
        return url.searchParams.get("api") === "test.denied"
          ? Response.json({ data: { success: false, errorCode: "Original.Permission.Denied" } })
          : Response.json({ data: { success: true } });
      },
    });
    await authStage(ctx, async () => {
      const results = await Promise.allSettled([
        ctx.client.console("test.denied", {}),
        ctx.client.console("test.allowed", {}),
      ]);
      expect(results.map((result) => result.status)).toEqual(["rejected", "fulfilled"]);
    });
    expect(requests.generations()).toHaveLength(1);
    expect(readConfigFile("selected")).toMatchObject({
      access_token: "fresh-token",
      access_key_id: file.access_key_id,
      access_key_secret: file.access_key_secret,
    });
  });
});

test("rejected shared token marks each request rejected, and only a later invocation attempts preparation", async () => {
  await withIsolatedHome(async () => {
    const file = invalidated({
      access_token: "old-token",
      _console_token_signer: consoleTokenSignerBinding("old-token", {
        accessKeyId: "local-ak",
        accessKeySecret: "local-sk",
      }),
      access_key_id: "local-ak",
      access_key_secret: "local-sk",
    });
    const ctx = await context(file);
    const requests = backend({ rejectNew: true });
    await authStage(ctx, async () => {
      const results = await Promise.allSettled([
        ctx.client.console("test.first", {}),
        ctx.client.console("test.second", {}),
      ]);
      expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
      expect(requests.generations()).toHaveLength(1);
      expect(requests.gateways()).toHaveLength(2);
    });
    expect(requests.generations()).toHaveLength(1);
    expect(readConfigFile("selected")).toMatchObject({
      access_token: "fresh-token",
      _rejected_console_tokens: expect.arrayContaining([expect.any(String), expect.any(String)]),
    });
  });
});

test("different switch-agent Clients keep their exchanges and target scopes separate", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context({}, hostCredentials);
    const requests = backend();
    await authStage(ctx, async () => {
      const switched = ctx.client.withConsoleSwitchAgent(9);
      await Promise.all([
        ctx.client.console("test.original", {}),
        switched.console("test.switched", {}),
      ]);
    });
    expect(requests.generations()).toHaveLength(2);
    expect(requests.gateways()).toHaveLength(2);
    const switched = requests
      .gateways()
      .find((call) => call.url.searchParams.get("api") === "test.switched")!;
    expect(
      JSON.parse(new URLSearchParams(switched.body).get("params")!).Data.cornerstoneParam
        .switchAgent,
    ).toBe(9);
    expect(readConfigFile("selected").access_token).toBeUndefined();
  });
});

test.each(["before", "during"] as const)(
  "delegated exchange stays independent when the default token is issued %s it",
  async (timing) => {
    await withIsolatedHome(async () => {
      const file = { access_key_id: "local-ak", access_key_secret: "local-sk" };
      const primary = await context(file);
      const delegated = await context(file, {}, { consoleSwitchAgent: 77 });
      const issueDefault = () =>
        authStage(primary, async () => {
          await primary.client.console("test.default", {});
        });
      let issued = 0;
      const requests = backend({
        generation: async () => {
          const isDelegated = ++issued === (timing === "during" ? 1 : 2);
          if (isDelegated && timing === "during") await issueDefault();
          return Response.json({ cliAccessToken: isDelegated ? "agent-token" : "default-token" });
        },
      });
      await authStage(delegated, async () => {
        if (timing === "before") await issueDefault();
        await delegated.client.console("test.agent", {});
      });
      expect(requests.generations()).toHaveLength(2);
      expect(
        requests
          .gateways()
          .map(({ headers, body }) => [
            headers.get("authorization"),
            JSON.parse(new URLSearchParams(body).get("params")!).Data.cornerstoneParam.switchAgent,
          ]),
      ).toEqual([
        ["Bearer default-token", undefined],
        ["Bearer agent-token", 77],
      ]);
      expect(readConfigFile("selected").access_token).toBe("default-token");
    });
  },
);

test("expired Console token uses the current AK/SK even if a different signer issued it", async () => {
  await withIsolatedHome(async () => {
    const file = invalidated({
      access_token: "old-token",
      _console_token_signer: consoleTokenSignerBinding("old-token", {
        accessKeyId: "original-ak",
        accessKeySecret: "original-sk",
      }),
      access_key_id: "different-ak",
      access_key_secret: "different-sk",
    });
    const ctx = await context(file);
    const requests = backend();
    await authStage(ctx, async () => {
      await ctx.client.console("test.api", {});
    });
    expect(requests.generations()[0]!.headers.get("authorization")).toContain(
      "Credential=different-ak,",
    );
    expect(requests.gateways()[0]!.headers.get("authorization")).toBe("Bearer fresh-token");
    expect(readConfigFile("selected").access_token).toBe("fresh-token");
  });
});

test.each([true, false])(
  "an automatic account change never inherits the previous UID (loginInfo available: %s)",
  async (available) => {
    await withIsolatedHome(async () => {
      const original = await context(
        invalidated(
          bindVerifiedConsoleAccount(
            {
              access_token: "old-token",
              access_key_id: "current-ak",
              access_key_secret: "current-sk",
            },
            "12345",
          ),
        ),
      );
      const ctx = { ...original, settings: { ...original.settings, telemetry: true } };
      const requests = backend({
        gateway: async (url) => {
          if (!url.searchParams.get("api")?.endsWith(".loginInfo"))
            return Response.json({ data: { success: true } });
          if (!available) throw new Error("offline");
          return Response.json({
            data: {
              success: true,
              DataV2: {
                data: { data: { loginStatus: "ALIYUN_LOGINED", aliyun: { uid: "67890" } } },
              },
            },
          });
        },
      });
      expect(readConfigFile("selected")._telemetry_account?.uid).toBe("12345");
      await authStage(ctx, async () => {
        await ctx.client.console("test.api", {});
      });
      expect(requests.gateways().at(-1)?.headers.get("authorization")).toBe("Bearer fresh-token");
      const uid = available ? "67890" : undefined;
      expect(readConfigFile("selected")._telemetry_account?.uid).toBe(uid);
      expect(ctx.client.accountUid("console")).toBe(uid);
    });
  },
);

test("a rejected legacy token renews for the requested agent without overwriting the default token", async () => {
  await withIsolatedHome(async () => {
    const file = {
      access_token: "old-token",
      access_key_id: "local-ak",
      access_key_secret: "local-sk",
    };
    await writeConfigFile(file, "selected");
    const requests = backend();
    const invoke = async () => {
      const ctx = await context(readConfigFile("selected"), {}, { consoleSwitchAgent: 77 });
      await authStage(ctx, async () => {
        await ctx.client.console("test.api", {});
      });
    };
    await expect(invoke()).rejects.toMatchObject({ reason: "expired-console-session" });
    expect(requests.generations()).toHaveLength(0);
    await invoke();
    expect(requests.generations()).toHaveLength(1);
    expect(requests.gateways()[1]!.headers.get("authorization")).toBe("Bearer fresh-token");
    expect(
      JSON.parse(new URLSearchParams(requests.gateways()[1]!.body).get("params")!).Data
        .cornerstoneParam.switchAgent,
    ).toBe(77);
    expect(readConfigFile("selected").access_token).toBe("old-token");
  });
});

test("delegated static exchange stops if the Profile changes during issuance", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context(
      { access_key_id: "local-ak", access_key_secret: "local-sk" },
      {},
      { consoleSwitchAgent: 77 },
    );
    const requests = backend({
      generation: async () => {
        await writeConfigFile(
          { access_key_id: "other-ak", access_key_secret: "other-sk" },
          "selected",
        );
        return Response.json({ cliAccessToken: "fresh-token" });
      },
    });
    await expect(
      authStage(ctx, async () => {
        await ctx.client.console("test.api", {});
      }),
    ).rejects.toMatchObject({ reason: "changed-openapi-identity" });
    expect(requests.gateways()).toHaveLength(0);
    expect(readConfigFile("selected").access_token).toBeUndefined();
  });
});

test.each([
  "oauth-first",
  "static-fallback",
  "bound-oauth",
  "bound-other-scope",
  "bound-static",
  "intl-fallback",
] as const)("Console renewal follows current Profile availability (%s)", async (scenario) => {
  await withIsolatedHome(async () => {
    const staticSigner = { accessKeyId: "local-ak", accessKeySecret: "local-sk" };
    const host = "https://console.example.test";
    const expiry = Date.now() + 3600_000;
    const international = scenario === "intl-fallback";
    const cachedOAuth = scenario === "bound-oauth" || scenario === "bound-other-scope";
    const region = international ? "ap-southeast-1" : "cn-beijing";
    const site = international ? "international" : "domestic";
    await makeAuthStore({ flags: {}, file: {}, env: {}, configName: "selected" }).loginAliyun(
      {
        client_id: "fixture-client",
        scope: "openid /internal/bailian/cli",
        authorization_url: "https://authorize.example.test/authorize",
        oauth_base_url: "https://oauth.example.test",
        modelstudio_host: "modelstudio.example.test",
        console_gateway: host,
        console_region: region,
        console_site: site,
        console_enabled: true,
        openapi_enabled: true,
      },
      {
        accessToken: "fixture-access",
        refreshToken: "fixture-refresh",
        accessTokenExpiresAt: expiry,
        refreshPending: scenario === "static-fallback" || cachedOAuth || international,
        sts: {
          accessKeyId: "fixture-sts-ak",
          accessKeySecret: "fixture-sts-secret",
          securityToken: "fixture-sts-token",
          expiresAt: expiry,
        },
        ...(cachedOAuth
          ? {
              consoleTokens: {
                [JSON.stringify([
                  region,
                  site,
                  scenario === "bound-other-scope" ? 77 : null,
                  host,
                ])]: {
                  token: "old-token",
                  expiresAt: Date.now() - 60_000,
                },
              },
            }
          : {}),
      },
    );
    const file = {
      ...readConfigFile("selected"),
      ...(international
        ? { console_region: "cn-beijing" as const, console_site: "domestic" as const }
        : {}),
      access_key_id: staticSigner.accessKeyId,
      access_key_secret: staticSigner.accessKeySecret,
      ...(scenario === "bound-static"
        ? {
            access_token: "old-token",
            _console_token_signer: consoleTokenSignerBinding("old-token", staticSigner),
          }
        : {}),
    };
    const ctx = await context(scenario === "bound-static" ? invalidated(file) : file);
    const requests = backend();
    const call = () => authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {}));
    await call();
    expect(requests.generations()).toHaveLength(1);
    const authorization = requests.generations()[0]!.headers.get("authorization");
    if (scenario === "oauth-first" || scenario === "bound-static") {
      expect(authorization).toContain("Credential=fixture-sts-ak,");
      expect(requests.gateways()[0]!.url.origin).toBe(host);
      expect(readConfigFile("selected").aliyun_oauth?.console_enabled).toBe(true);
      expect(readConfigFile("selected").access_token).toBeUndefined();
    } else {
      expect(authorization).toContain("Credential=local-ak,");
      expect(readConfigFile("selected")).toMatchObject({
        access_token: "fresh-token",
        console_region: region,
        console_site: site,
        _console_token_signer: consoleTokenSignerBinding("fresh-token", staticSigner),
        aliyun_oauth: { console_enabled: true, openapi_enabled: true },
      });
      expect(requests.gateways()[0]!.url.origin).not.toBe(host);
      if (international || cachedOAuth) {
        const next = await context(readConfigFile("selected"));
        await authStage(next, () => next.client.console("test.api", {}).then(() => {}));
        expect(requests.generations()).toHaveLength(1);
        if (international)
          expect(requests.gateways().map((call) => call.url.hostname)).toEqual([
            "bailian-singapore-cs.alibabacloud.com",
            "bailian-singapore-cs.alibabacloud.com",
          ]);
      }
    }
  });
});

test.each(
  (["console", "aksk", "oauth"] as const).flatMap((method) =>
    [false, true].map((scoped) => ({ method, scoped })),
  ),
)(
  "$method provisions through Zelda (workspace=$scoped), then real CLI invocations send the saved key to Dash",
  async ({ method, scoped }) => {
    const isolated = buildIsolatedCliEnv({
      overrides: {
        ...(scoped ? { BAILIAN_WORKSPACE_ID: "ws-test" } : {}),
        NO_UPDATE_NOTIFIER: "1",
        DO_NOT_TRACK: "1",
      },
    });
    const args = ["probe", "--output", "json", "--quiet"];
    const probe = defineCommand({
      auth: "apiKey",
      description: "first party inference fixture",
      authCapability: () => "text.chat",
      async run(ctx) {
        ctx.output.result(
          await ctx.client.requestJson({
            method: "POST",
            path: "/api/v1/fixture",
            body: { input: "fixture" },
          }),
        );
      },
    });
    const calls: string[] = [];
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const headers = new Headers(init?.headers);
      if (url.pathname === "/modelstudio/cli/generateAccessToken") {
        calls.push("exchange");
        expect(headers.get("authorization")).toContain(
          method === "oauth" ? "Credential=fixture-sts-ak" : "Credential=fixture-ak",
        );
        return Response.json({
          cliAccessToken: calls.includes("list") ? "fixture-scoped-token" : "fixture-console-token",
        });
      }
      if (url.pathname === "/cli/api.json") {
        const data = JSON.parse(new URLSearchParams(init?.body as string).get("params")!).Data;
        if (url.searchParams.get("api")?.endsWith(".listMyWorkSpaces")) {
          calls.push("list");
          return Response.json({
            data: {
              success: true,
              data: {
                list: [
                  {
                    workspaceId: "ws-test",
                    tenantId: 222,
                    endpoint: "https://ws-test.cn-beijing.maas.aliyuncs.com",
                  },
                ],
                total: 1,
              },
            },
          });
        }
        expect(data.cornerstoneParam.switchAgent).toBe(scoped ? 222 : undefined);
        expect(data.reqDTO).toEqual({
          description: identity.binName + " CLI",
          authSetModel: { authSetMode: "All" },
        });
        calls.push("create");
        expect(url.searchParams.get("api")).toBe(
          "zeldaEasy.bailian-dash-workspace.api-key.createApiKey4AgentV4",
        );
        expect(headers.get("authorization")).toBe("Bearer fixture-console-token");
        return Response.json({
          data: {
            success: true,
            DataV2: {
              data: {
                success: true,
                data: { key: "sk-fixture-ordinary", workspace_id: "ws-test" },
              },
            },
          },
        });
      }
      expect(url.origin).toBe(
        scoped ? "https://ws-test.cn-beijing.maas.aliyuncs.com" : "https://dashscope.aliyuncs.com",
      );
      expect(url.pathname).toBe("/api/v1/fixture");
      expect(headers.get("authorization")).toBe("Bearer sk-fixture-ordinary");
      calls.push("dash");
      return Response.json({ result: true });
    });
    try {
      const result = await runInProcess(
        async () => {
          if (method === "oauth") {
            const expiry = Date.now() + 3600_000;
            await makeAuthStore({ flags: {}, file: {}, env: {} }).loginAliyun(
              {
                client_id: "fixture-client",
                scope: "openid /internal/bailian/cli",
                authorization_url: "https://authorize.example.test/authorize",
                oauth_base_url: "https://oauth.example.test",
                modelstudio_host: "modelstudio.example.test",
                console_gateway: "https://console.example.test",
                console_region: "cn-beijing",
                console_enabled: true,
                openapi_enabled: true,
              },
              {
                accessToken: "fixture-access",
                refreshToken: "fixture-refresh",
                accessTokenExpiresAt: expiry,
                sts: {
                  accessKeyId: "fixture-sts-ak",
                  accessKeySecret: "fixture-sts-secret",
                  securityToken: "fixture-sts-token",
                  expiresAt: expiry,
                },
              },
            );
          } else {
            await writeConfigFile(
              method === "console"
                ? { access_token: "fixture-console-token" }
                : { access_key_id: "fixture-ak", access_key_secret: "fixture-sk" },
            );
          }
          const cli = createCli({ probe }, { ...identity, modelKeyProvisioning: true });
          await cli.run(args);
          await cli.run(args);
          expect(readConfigFile().api_key).toBe("sk-fixture-ordinary");
        },
        args,
        { env: isolated.env },
      );
      expect(result.exitCode, result.stderr).toBe(0);
      expect(calls).toEqual([
        ...(method === "console" ? [] : ["exchange"]),
        ...(scoped ? ["list"] : []),
        "create",
        "dash",
        "dash",
      ]);
    } finally {
      isolated.dispose();
    }
  },
);

test("Zelda rejection is saved for the next invocation without replaying the business request", async () => {
  await withIsolatedHome(async () => {
    const file = {
      access_token: "old-token",
      access_key_id: "local-ak",
      access_key_secret: "local-sk",
    };
    const requests = backend();
    const first = await context(file);
    await expect(
      authStage(first, () => first.client.console("test.api", {}).then(() => {})),
    ).rejects.toMatchObject({ reason: "expired-console-session" });
    expect(requests.generations()).toHaveLength(0);
    expect(requests.gateways()).toHaveLength(1);

    const second = await context(readConfigFile("selected"));
    const notice = vi.spyOn(second.output, "warning").mockImplementation(() => {});
    await authStage(second, () => second.client.console("test.api", {}).then(() => {}));
    expect(requests.generations()).toHaveLength(1);
    expect(requests.gateways().map(({ headers }) => headers.get("authorization"))).toEqual([
      "Bearer old-token",
      "Bearer fresh-token",
    ]);
    expect(notice).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        code: "AUTH_CREDENTIAL_EXCHANGED",
        details: expect.objectContaining({ kind: "console-token", profile: "selected" }),
      }),
    );
  });
});

test("Console waits for the UID lookup before business and continues on a lookup timeout", async () => {
  await withIsolatedHome(async () => {
    const original = await context({ access_key_id: "local-ak", access_key_secret: "local-sk" });
    const ctx = { ...original, settings: { ...original.settings, telemetry: true } };
    const lookup = Promise.withResolvers<Response>();
    const lookupStarted = Promise.withResolvers<void>();
    const requests = backend({
      gateway: async (url) => {
        if (url.searchParams.get("api")?.endsWith(".loginInfo")) {
          lookupStarted.resolve();
          return lookup.promise;
        }
        return Response.json({ data: { success: true } });
      },
    });
    const run = authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {}));
    try {
      await lookupStarted.promise;
      expect(readConfigFile("selected").access_token).toBe("fresh-token");
      expect(requests.gateways().map(({ url }) => url.searchParams.get("api"))).toEqual([
        "zeldaEasy.cornerstone-portal.cs-console.loginInfo",
      ]);
    } finally {
      lookup.reject(new DOMException("UID lookup timed out", "TimeoutError"));
      await run;
    }
    expect(ctx.client.accountUid("console")).toBeUndefined();
    expect(requests.gateways().at(-1)?.url.searchParams.get("api")).toBe("test.api");

    const next = await context(readConfigFile("selected"));
    next.settings.telemetry = true;
    await authStage(next, () => next.client.console("test.api", {}).then(() => {}));
    expect(requests.gateways()).toHaveLength(3);
  });
});

test("OpenAPI waits for an unsuccessful UID lookup and still sends the business request", async () => {
  await withIsolatedHome(async () => {
    const original = await context({ access_key_id: "local-ak", access_key_secret: "local-sk" });
    const ctx: RunContext = {
      ...original,
      command: defineCommand({ auth: "openapi", description: "fixture", async run() {} }),
      settings: { ...original.settings, telemetry: true },
    };
    const lookup = Promise.withResolvers<Response>();
    const lookupStarted = Promise.withResolvers<void>();
    const business = vi.fn();
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (_input, init) => {
      const action = new Headers(init?.headers).get("x-acs-action");
      if (action === "GetCallerIdentity") {
        lookupStarted.resolve();
        return lookup.promise;
      }
      business();
      return Response.json({ Success: true });
    });
    const run = authStage(ctx, async () => {
      await ctx.client.openApiJson({
        host: "modelstudio.cn-beijing.aliyuncs.com",
        path: "/fixture",
        action: "Fixture",
        version: "2026-02-10",
        method: "GET",
      });
    });
    try {
      await lookupStarted.promise;
      expect(business).not.toHaveBeenCalled();
    } finally {
      lookup.resolve(Response.json({ Success: false, Code: "Denied" }));
      await run;
    }
    expect(business).toHaveBeenCalledOnce();
    expect(ctx.client.accountUid("openapi")).toBeUndefined();
  });
});

test("a Retry-After longer than the command timeout returns the remaining rate limit without a second request", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context({ access_key_id: "local-ak", access_key_secret: "local-sk" });
    const requests = backend({
      generation: async () =>
        new Response("limited", { status: 429, headers: { "Retry-After": "3600" } }),
    });
    const invoke = () => authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {}));
    await expect(invoke()).rejects.toMatchObject({
      api: { httpStatus: 429, retryAfterMs: 3_600_000 },
      hint: expect.stringMatching(/rate limited.*3600s/u),
    });
    await expect(invoke()).rejects.toThrow(/rate limited.*Retry in/u);
    expect(requests.generations()).toHaveLength(1);
    expect(requests.gateways()).toHaveLength(0);
  });
});

test.each([401, 403])(
  "HTTP %i with an explicit NotLogined invalidates without replay",
  async (status) => {
    await withIsolatedHome(async () => {
      const ctx = await context({ access_token: "fixture-token" });
      const requests = backend({
        gateway: async () =>
          Response.json(
            status === 401
              ? { data: { success: false, errorCode: "BailianGateway.Login.NotLogined" } }
              : {
                  data: {
                    success: true,
                    DataV2: { success: false, errorCode: "BailianGateway.Login.NotLogined" },
                  },
                },
            { status },
          ),
      });
      await expect(
        authStage(ctx, () => ctx.client.console<void>("test.api", {})),
      ).rejects.toMatchObject({ reason: "expired-console-session" });
      expect(readConfigFile("selected")._rejected_console_tokens).toHaveLength(1);
      expect(requests.calls).toHaveLength(1);
    });
  },
);
test.each([401, 403])(
  "HTTP %i without a structured login rejection keeps the token",
  async (status) => {
    await withIsolatedHome(async () => {
      const ctx = await context({ access_token: "fixture-token" });
      const requests = backend({ gateway: async () => new Response("NotLogined", { status }) });
      await expect(
        authStage(ctx, () => ctx.client.console<void>("test.api", {})),
      ).rejects.toMatchObject({ api: { httpStatus: status } });
      expect(readConfigFile("selected")._rejected_console_tokens).toBeUndefined();
      expect(requests.calls).toHaveLength(1);
    });
  },
);

test("optional Console and scoped clients share failures only for the same target", async () => {
  await withIsolatedHome(async () => {
    const original = await context({ api_key: "fixture-key" }, hostCredentials);
    const ctx = {
      ...original,
      path: ["fixture", "precheck"],
      command: defineCommand({
        auth: "apiKey",
        optionalConsole: true,
        description: "fixture",
        run: async () => {},
      }),
    };
    const requests = backend({ generationFailure: true });
    await authStage(ctx, async () => {
      expect(requests.calls).toHaveLength(0);
      for (const agent of [17, 17, 18, 18]) {
        await expect(
          ctx.client.withConsoleSwitchAgent(agent).console("test.read", {}),
        ).rejects.toMatchObject({ api: { httpStatus: 403 } });
      }
      expect(requests.generations()).toHaveLength(2);
      expect(requests.gateways()).toHaveLength(0);
    });
  });
});

test("business denials never poison later requests using the same Console credential", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context({}, hostCredentials);
    const requests = backend({
      gateway: async (url) =>
        Response.json({
          data:
            url.searchParams.get("api") === "test.denied"
              ? { success: false, errorCode: "Permission.Denied" }
              : { success: true, value: "ok" },
        }),
    });
    await authStage(ctx, async () => {
      await expect(ctx.client.console("test.denied", {})).rejects.toMatchObject({
        api: { apiCode: "Permission.Denied" },
      });
      await expect(ctx.client.console("test.allowed", {})).resolves.toMatchObject({
        data: { value: "ok" },
      });
    });
    expect(requests.generations()).toHaveLength(1);
    expect(requests.gateways()).toHaveLength(2);
  });
});
