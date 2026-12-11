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
import { consoleTokenSignerBinding } from "../../core/src/config/telemetry-account.ts";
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

async function context(
  file: ConfigFile = {},
  env: NodeJS.ProcessEnv = {},
  flags: ResolutionSources["flags"] = {},
  prepared = false,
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
    await authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {}));
    expect(readConfigFile("selected")).toMatchObject({
      access_token: "fresh-token",
      _telemetry_account: { uid: "3456" },
    });
    const next = await context(readConfigFile("selected"));
    await authStage(next, () => next.client.console("test.api", {}).then(() => {}));
    expect(requests.generations()).toHaveLength(1);
  });
});

test("OpenAPI records AccountId from the effective signer before the business call", async () => {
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
    await authStage(ctx, call);
    expect(actions).toEqual(["GetCallerIdentity", "Fixture", "Fixture"]);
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
    const ctx = await context({
      access_token: "old-token",
      _console_token_signer: consoleTokenSignerBinding("old-token", {
        accessKeyId: "local-ak",
        accessKeySecret: "local-sk",
      }),
      access_key_id: "local-ak",
      access_key_secret: "local-sk",
    });
    const originalPath = getConfigPath();
    let another: ReturnType<typeof enterIsolatedHome> | undefined;
    try {
      backend({
        gateway: async (_url, headers) => {
          if (headers.get("authorization") === "Bearer old-token")
            return Response.json({
              data: { success: false, errorCode: "BailianGateway.Login.NotLogined" },
            });
          another = enterIsolatedHome();
          await writeConfigFile({ access_token: "other-directory-token" });
          return Response.json({ data: { success: true } });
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
    const ctx = await context({
      access_token: "old-token",
      _console_token_signer: consoleTokenSignerBinding("old-token", {
        accessKeyId: "local-ak",
        accessKeySecret: "local-sk",
      }),
      access_key_id: "local-ak",
      access_key_secret: "local-sk",
    });
    let entered!: () => void;
    let release!: () => void;
    const freshEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const freshRelease = new Promise<void>((resolve) => {
      release = resolve;
    });
    backend({
      gateway: async (_url, headers) => {
        if (headers.get("authorization") === "Bearer old-token")
          return Response.json({
            data: { success: false, errorCode: "BailianGateway.Login.NotLogined" },
          });
        entered();
        await freshRelease;
        return Response.json({ data: { success: true } });
      },
    });
    const request = authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {}));
    await freshEntered;
    await makeAuthStore(ctx.sources).logout("all");
    release();
    await request;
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
      const file = {
        access_token: "old-token",
        _console_token_signer: consoleTokenSignerBinding("old-token", {
          accessKeyId: "bailian-ak",
          accessKeySecret: "bailian-sk",
          securityToken: "bailian-sts",
        }),
        console_region: "ap-southeast-1",
        console_site: "international",
        console_switch_agent: 77,
      } as const;
      const ctx = await context(file, envCredentials);
      const requests = backend({ rejectNew });
      const run = () => authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {}));
      if (rejectNew) await expect(run()).rejects.toBeInstanceOf(CredentialError);
      else await run();
      expect(requests.generations()).toHaveLength(1);
      expect(requests.generations()[0]!.url.hostname).toBe(
        "modelstudio.ap-southeast-1.aliyuncs.com",
      );
      expect(requests.gateways()).toHaveLength(2);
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

test("a rejected newly acquired token does not trigger another exchange", async () => {
  await withIsolatedHome(async () => {
    const ctx = await context({}, hostCredentials);
    const requests = backend({ rejectNew: true });
    await expect(
      authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {})),
    ).rejects.toBeInstanceOf(CredentialError);
    expect(requests.generations()).toHaveLength(1);
    expect(requests.gateways()).toHaveLength(1);
    expect(readConfigFile("selected").access_token).toBeUndefined();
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
    const ctx = await context(
      { access_token: "old-token" },
      { ...hostCredentials, BAILIAN_ACCESS_KEY_ID: "partial" },
    );
    const requests = backend();
    await expect(
      authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {})),
    ).rejects.toMatchObject({
      reason: "incomplete-openapi-env",
      hint: expect.stringContaining("BAILIAN_ACCESS_KEY_SECRET"),
    });
    expect(requests.generations()).toHaveLength(0);
    expect(requests.gateways()).toHaveLength(1);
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

test("CLI output remains the business result with no extra auth diagnostics", async () => {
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
    expect(result.stderr).toBe("");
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
        await client.console("test.second", {});
      });
      expect(generations).toBe(2);
      expect(gateways).toBe(3);
      expect(readConfigFile("selected")).toMatchObject({
        ...file,
        access_token: clone ? "token-1" : "token-2",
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
      const file = expired ? { access_token: "old-token", _console_token_signer: hostSigner } : {};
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
      expect(requests.gateways()).toHaveLength(expired ? 5 : 3);
      expect(readConfigFile("selected")).toEqual(file);
    });
  },
);

test("a late expired response reuses the token refreshed by another request", async () => {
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
      await ctx.client.console("test.fast", {});
      releaseLate.resolve();
      await late;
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

test("failed shared exchange is released so a later call can retry", async () => {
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
      await ctx.client.console("test.retry", {});
    });
    expect(requests.generations()).toHaveLength(2);
    expect(requests.gateways()).toHaveLength(1);
  });
});

test("concurrent local refresh saves only after a successful business request", async () => {
  await withIsolatedHome(async () => {
    const file = {
      access_token: "old-token",
      _console_token_signer: consoleTokenSignerBinding("old-token", {
        accessKeyId: "local-ak",
        accessKeySecret: "local-sk",
      }),
      access_key_id: "local-ak",
      access_key_secret: "local-sk",
    };
    const ctx = await context(file);
    const requests = backend({
      gateway: async (url, headers) => {
        expect(readConfigFile("selected").access_token).toBe("old-token");
        if (headers.get("authorization") === "Bearer old-token")
          return Response.json({
            data: { success: false, errorCode: "BailianGateway.Login.NotLogined" },
          });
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

test("rejected shared token is not retried again and leaves no cached credential", async () => {
  await withIsolatedHome(async () => {
    const file = {
      access_token: "old-token",
      _console_token_signer: consoleTokenSignerBinding("old-token", {
        accessKeyId: "local-ak",
        accessKeySecret: "local-sk",
      }),
      access_key_id: "local-ak",
      access_key_secret: "local-sk",
    };
    const ctx = await context(file);
    const requests = backend({ rejectNew: true });
    await authStage(ctx, async () => {
      const results = await Promise.allSettled([
        ctx.client.console("test.first", {}),
        ctx.client.console("test.second", {}),
      ]);
      expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
      expect(requests.generations()).toHaveLength(1);
      expect(requests.gateways()).toHaveLength(4);
      await expect(ctx.client.console("test.retry", {})).rejects.toBeInstanceOf(CredentialError);
    });
    expect(requests.generations()).toHaveLength(2);
    expect(requests.gateways()).toHaveLength(6);
    expect(readConfigFile("selected")).toEqual(file);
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

test("an expired unbound browser token cannot be replayed with a different AK/SK even with telemetry off", async () => {
  await withIsolatedHome(async () => {
    const file = {
      access_token: "old-token",
      access_key_id: "other-ak",
      access_key_secret: "other-sk",
    };
    const ctx = await context(file);
    const requests = backend();
    await expect(
      authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {})),
    ).rejects.toMatchObject({ reason: "unverified-console-renewal" });
    expect(requests.generations()).toHaveLength(0);
    const gatewayBodies = requests.gateways().map((call) => call.body);
    expect(gatewayBodies).toHaveLength(2);
    expect(gatewayBodies[0]).toContain("test.api");
    expect(gatewayBodies[1]).toContain("cs-console.loginInfo");
    expect(readConfigFile("selected")).toEqual(file);
  });
});

test.each(["same", "different"] as const)(
  "unbound Console renewal checks the actual RAM user under the same main account (%s)",
  async (caller) => {
    await withIsolatedHome(async () => {
      const file = {
        access_token: "old-token",
        access_key_id: "local-ak",
        access_key_secret: "local-sk",
      };
      const ctx = await context(file);
      const backendCalls = backend();
      const reply = vi.mocked(httpTransport.fetch).getMockImplementation()!;
      vi.mocked(httpTransport.fetch).mockImplementation(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.hostname === "sts.cn-beijing.aliyuncs.com") {
          const headers = new Headers(init?.headers);
          expect(headers.get("authorization")).toContain("Credential=local-ak,");
          expect(headers.get("x-acs-action")).toBe("GetCallerIdentity");
          return Response.json({
            IdentityType: "RAMUser",
            AccountId: "700",
            UserId: caller === "same" ? "123" : "456",
          });
        }
        if (typeof init?.body === "string" && init.body.includes("cs-console.loginInfo"))
          return Response.json({
            data: {
              success: true,
              DataV2: {
                data: {
                  data: {
                    loginStatus: "ALIYUN_LOGINED",
                    aliyun: { uid: "123", parentUid: "700" },
                  },
                },
              },
            },
          });
        return reply(input, init);
      });
      const outcome = authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {}));
      if (caller === "different") {
        await expect(outcome).rejects.toMatchObject({ reason: "unverified-console-renewal" });
        expect(backendCalls.generations()).toHaveLength(0);
        expect(readConfigFile("selected")).toEqual(file);
      } else {
        await outcome;
        expect(backendCalls.generations()).toHaveLength(1);
        expect(readConfigFile("selected")).toMatchObject({
          access_token: "fresh-token",
          _console_token_signer: consoleTokenSignerBinding("fresh-token", {
            accessKeyId: "local-ak",
            accessKeySecret: "local-sk",
          }),
        });
      }
    });
  },
);

test.each([true, false])(
  "unknown legacy identity requires a single approval before exchange (accepted=%s)",
  async (accepted) => {
    await withIsolatedHome(async () => {
      const file = {
        access_token: "old-token",
        access_key_id: "local-ak",
        access_key_secret: "local-sk",
      };
      const requests = backend();
      const confirmConsoleMigration = vi.fn(async () => {
        expect(requests.generations()).toHaveLength(0);
        return accepted;
      });
      const ctx = await context(file);
      const createClient = (token: string) =>
        new Client({
          identity,
          settings: ctx.settings,
          baseUrl: "https://dashscope.aliyuncs.com",
          consoleCred: { token, region: "cn-beijing", site: "domestic", source: "config" },
          confirmConsoleMigration,
        });
      const outcome = createClient("old-token").console("test.api", {});
      if (!accepted) {
        await expect(outcome).rejects.toMatchObject({ reason: "unverified-console-renewal" });
        expect(requests.generations()).toHaveLength(0);
        expect(readConfigFile("selected")).toEqual(file);
      } else {
        await outcome;
        expect(readConfigFile("selected").access_token).toBe("fresh-token");
        vi.mocked(httpTransport.fetch).mockRestore();
        const secondRequests = backend({
          generation: async () => Response.json({ cliAccessToken: "later-token" }),
          gateway: async (_url, headers) =>
            headers.get("authorization") === "Bearer fresh-token"
              ? Response.json({
                  data: { success: false, errorCode: "BailianGateway.Login.NotLogined" },
                })
              : Response.json({ data: { success: true } }),
        });
        await createClient("fresh-token").console("test.api", {});
        expect(secondRequests.generations()).toHaveLength(1);
        expect(readConfigFile("selected").access_token).toBe("later-token");
      }
      expect(confirmConsoleMigration).toHaveBeenCalledExactlyOnceWith("aksk");
    });
  },
);

test.each([
  "oauth-first",
  "static-fallback",
  "bound-oauth",
  "bound-other-scope",
  "bound-static",
  "intl-fallback",
] as const)(
  "Console credential selection preserves the selected Profile identity (%s)",
  async (scenario) => {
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
      const ctx = await context(file);
      const requests = backend();
      const call = () => authStage(ctx, () => ctx.client.console("test.api", {}).then(() => {}));
      if (cachedOAuth) {
        await expect(call()).rejects.toMatchObject({ reason: "aliyun-refresh-uncertain" });
        expect(requests.calls).toHaveLength(0);
        expect(readConfigFile("selected")).toEqual(file);
        return;
      }
      await call();
      expect(requests.generations()).toHaveLength(1);
      const authorization = requests.generations()[0]!.headers.get("authorization");
      if (scenario === "oauth-first") {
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
          aliyun_oauth: { console_enabled: false, openapi_enabled: true },
        });
        if (international) {
          const next = await context(readConfigFile("selected"));
          await authStage(next, () => next.client.console("test.api", {}).then(() => {}));
          expect(requests.generations()).toHaveLength(1);
          expect(requests.gateways().map((call) => call.url.hostname)).toEqual([
            "bailian-singapore-cs.alibabacloud.com",
            "bailian-singapore-cs.alibabacloud.com",
          ]);
        }
      }
    });
  },
);

test("a Profile changed while the user is confirming is never used for a legacy renewal", async () => {
  await withIsolatedHome(async () => {
    const file = {
      access_token: "old-token",
      access_key_id: "local-ak",
      access_key_secret: "local-sk",
    };
    const ctx = await context(file);
    const requests = backend();
    const client = new Client({
      identity,
      settings: ctx.settings,
      baseUrl: "https://dashscope.aliyuncs.com",
      consoleCred: { token: "old-token", region: "cn-beijing", site: "domestic", source: "config" },
      async confirmConsoleMigration() {
        await writeConfigFile({ ...file, access_key_id: "different-ak" }, "selected");
        return true;
      },
    });
    await expect(client.console("test.api", {})).rejects.toMatchObject({
      reason: "changed-openapi-identity",
    });
    expect(requests.generations()).toHaveLength(0);
    expect(readConfigFile("selected").access_token).toBe("old-token");
  });
});

test.each(["console", "aksk", "oauth"] as const)(
  "%s provisions through Zelda, then real CLI invocations send the saved key to Dash",
  async (method) => {
    const isolated = buildIsolatedCliEnv({
      overrides: { NO_UPDATE_NOTIFIER: "1", DO_NOT_TRACK: "1" },
    });
    const args = ["probe", "--output", "json", "--quiet"];
    const probe = defineCommand({
      auth: "apiKey",
      description: "first party inference fixture",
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
        return Response.json({ cliAccessToken: "fixture-console-token" });
      }
      if (url.pathname === "/cli/api.json") {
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
                data: { key: "sk-fixture-ordinary" },
              },
            },
          },
        });
      }
      expect(url.origin).toBe("https://dashscope.aliyuncs.com");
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
          const cli = createCli({ probe }, { ...identity, modelKeyProvisioning: new Set([probe]) });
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
        "create",
        "dash",
        "dash",
      ]);
    } finally {
      isolated.dispose();
    }
  },
);
