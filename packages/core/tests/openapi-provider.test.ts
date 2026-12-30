import { spawn, type ChildProcess } from "node:child_process";
import files, { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
  type MockInstance,
} from "vite-plus/test";
import type { AliyunOAuthDeps } from "../src/auth/aliyun-oauth.ts";
import type {
  AliyunOAuthProfile,
  AliyunOAuthSession,
  OpenApiCredentialProvider,
} from "../src/auth/aliyun-types.ts";
import type { OpenApiCredential } from "../src/auth/types.ts";
import {
  bindOpenApiConsoleCredentials,
  consoleCredentialKey,
  createOpenApiCredentialProvider,
  oauthConfigurationFingerprint,
  oauthSessionLockPath,
} from "../src/auth/openapi-provider.ts";
import type { OAuthSecretStore } from "../src/auth/secure-store.ts";
import { makeAuthStore } from "../src/auth/store.ts";
import type { ConsoleCredential } from "../src/auth/types.ts";
import { Client } from "../src/client/client.ts";
import { ConsoleSession } from "../src/client/console-session.ts";
import { httpTransport } from "../src/client/transport.ts";
import { anonymousConsoleCall } from "../src/console/gateway.ts";
import {
  PRE_ALIYUN_AUTHORIZATION_URL,
  PRE_ALIYUN_OAUTH_BASE_URL,
  PRE_BAILIAN_CONTROL_HOST,
  PRE_INTL_ALIYUN_AUTHORIZATION_URL,
  PRE_INTL_ALIYUN_OAUTH_BASE_URL,
  PRE_INTL_BAILIAN_CONTROL_HOST,
  PRE_INTL_MODEL_STUDIO_HOST,
  PRE_MODEL_STUDIO_HOST,
  resolvePreControlPlane,
} from "../src/config/control-plane.ts";
import { getConfigPath } from "../src/config/paths.ts";
import {
  activateConfigProfile,
  buildSettings,
  buildSources,
  deleteConfigProfile,
  mutateConfigFile,
  readConfigFile,
  readConfigProfiles,
  writeConfigFile,
  type ResolutionSources,
} from "../src/config/loader.ts";
import type { ConfigFile } from "../src/config/schema.ts";
import { UsageError } from "../src/errors/base.ts";
import { CredentialError } from "../src/errors/credential.ts";
import { withFileLock } from "../src/utils/file-lock.ts";
import { enterIsolatedHome, type IsolatedHomeHandle } from "./helpers/isolation.ts";

const NOW = Date.UTC(2026, 0, 1);
const REFERENCE = "11111111-1111-4111-8111-111111111111";
const OTHER_REFERENCE = "22222222-2222-4222-8222-222222222222";
const ACCESS = "fixture-oauth-access";
const REFRESH = "fixture-oauth-refresh";
const ROTATED_ACCESS = "fixture-rotated-access";
const ROTATED_REFRESH = "fixture-rotated-refresh";
const MODEL_KEY = "fixture-model-api-key";
const TARGET: Omit<ConsoleCredential, "token" | "source"> = {
  region: "cn-beijing",
  site: "domestic",
};

function profile(patch: Partial<AliyunOAuthProfile> = {}): AliyunOAuthProfile {
  return {
    client_id: "fixture-native-client",
    scope: "openid /internal/bailian/cli",
    authorization_url: "https://authorize.example.test/authorize",
    oauth_base_url: "https://oauth.example.test",
    modelstudio_host: "modelstudio.example.test",
    bailiancontrol_host: "bailiancontrol.example.test",
    console_gateway: "https://console.example.test",
    console_region: "cn-beijing",
    session_ref: REFERENCE,
    console_enabled: true,
    openapi_enabled: true,
    ...patch,
  };
}

function session(patch: Partial<AliyunOAuthSession> = {}): AliyunOAuthSession {
  return {
    accessToken: ACCESS,
    refreshToken: REFRESH,
    accessTokenExpiresAt: NOW + 3600_000,
    configurationFingerprint: oauthConfigurationFingerprint(profile()),
    ...patch,
  };
}

function sts(expiresAt = NOW + 3600_000): NonNullable<AliyunOAuthSession["sts"]> {
  return {
    accessKeyId: "fixture-sts-id",
    accessKeySecret: "fixture-sts-secret",
    securityToken: "fixture-sts-token",
    expiresAt,
  };
}

function memoryStore() {
  const values = new Map<string, string>();
  const store = {
    read: vi.fn(async (reference: string) => values.get(reference)),
    write: vi.fn(async (reference: string, raw: string) => {
      values.set(reference, raw);
    }),
    remove: vi.fn(async (reference: string) => {
      values.delete(reference);
    }),
  } satisfies OAuthSecretStore;
  const saved = (reference = REFERENCE): AliyunOAuthSession =>
    JSON.parse(values.get(reference)!) as AliyunOAuthSession;
  return { store, values, saved };
}

function deferred<Value>() {
  let resolve!: (value: Value | PromiseLike<Value>) => void;
  const promise = new Promise<Value>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status });
}

function endpointUrl(input: Parameters<typeof httpTransport.fetch>[0]): string {
  expect(typeof input).toBe("string");
  if (typeof input !== "string") throw new Error("OAuth endpoint must be a string");
  return input;
}

function formBody(init?: RequestInit): URLSearchParams {
  expect(typeof init?.body).toBe("string");
  if (typeof init?.body !== "string") throw new Error("OAuth form body must be a string");
  return new URLSearchParams(init.body);
}

function tokenResponse() {
  return json({
    access_token: ROTATED_ACCESS,
    refresh_token: ROTATED_REFRESH,
    expires_in: 3600,
    token_type: "Bearer",
  });
}

function stsResponse() {
  const credential = sts();
  return json({
    accessKeyId: credential.accessKeyId,
    accessKeySecret: credential.accessKeySecret,
    securityToken: credential.securityToken,
    expiration: new Date(credential.expiresAt).toISOString(),
  });
}

let isolation: IsolatedHomeHandle;
let clock: number;
let deps: AliyunOAuthDeps;
let transport: MockInstance<typeof httpTransport.fetch>;
beforeEach(() => {
  isolation = enterIsolatedHome();
  clock = NOW;
  deps = {
    identity: {
      binName: "fixture-cli",
      version: "0.0.0-test",
      npmPackage: "fixture-package",
      clientName: "fixture-client",
    },
    timeout: 5,
    now: () => clock,
  };
  transport = vi
    .spyOn(httpTransport, "fetch")
    .mockRejectedValue(new Error("Unexpected OAuth/API request"));
});
afterEach(() => {
  vi.restoreAllMocks();
  isolation.restore();
});

async function setup(
  options: {
    file?: ConfigFile;
    flags?: ResolutionSources["flags"];
    env?: NodeJS.ProcessEnv;
    configName?: string;
    oauthSession?: AliyunOAuthSession;
  } = {},
) {
  const file = options.file ?? { aliyun_oauth: profile() };
  await writeConfigFile({ language: "en-US", ...file }, options.configName);
  const sources: ResolutionSources = {
    flags: options.flags ?? {},
    env: options.env ?? {},
    file: readConfigFile(options.configName),
    configName: options.configName,
    configPath: join(isolation.configDir, "config.json"),
  };
  const fake = memoryStore();
  if (file.aliyun_oauth)
    fake.values.set(
      file.aliyun_oauth.session_ref,
      JSON.stringify({
        ...(options.oauthSession ?? session()),
        configurationFingerprint: oauthConfigurationFingerprint(file.aliyun_oauth),
      }),
    );
  const storage = { store: fake.store, directory: isolation.configDir };
  return {
    ...fake,
    sources,
    provider: createOpenApiCredentialProvider(sources, deps, storage),
    auth: makeAuthStore(sources, deps, storage),
  };
}

async function configText() {
  return readFile(join(isolation.configDir, "config.json"), "utf8");
}

function expectNoPlaintextConfig(raw: string) {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  expect(parsed.access_token).toBeUndefined();
  expect(parsed.access_key_id).toBeUndefined();
  expect(parsed.access_key_secret).toBeUndefined();
  expect(parsed.security_token).toBeUndefined();
  for (const forbidden of [
    ACCESS,
    REFRESH,
    ROTATED_ACCESS,
    ROTATED_REFRESH,
    sts().accessKeyId,
    sts().accessKeySecret,
    sts().securityToken,
    "fixture-console-token",
  ]) {
    expect(raw).not.toContain(forbidden);
  }
}

describe("pre-release control-plane isolation", () => {
  test("uses an independent same-name Profile; ignores inherited credentials and validates the file marker", async () => {
    const flags = { config: "team" };
    const pre = resolvePreControlPlane({ BAILIAN_PRE: "true" })!;
    const onlinePath = getConfigPath();
    await writeConfigFile({ access_key_id: "online-ak", access_key_secret: "online-sk" }, "team");
    process.env.BAILIAN_ACCESS_KEY_ID = "fixture-inherited-ak";
    process.env.BAILIAN_ACCESS_KEY_SECRET = "fixture-inherited-sk";
    process.env.BAILIAN_WORKSPACE_ID = "fixture-online-workspace";
    const sources = buildSources(flags, undefined, pre);
    expect(sources.configPath).not.toBe(onlinePath);
    expect(sources.file).toEqual({});
    expect(buildSettings(sources).workspaceId).toBeUndefined();
    expect(() => createOpenApiCredentialProvider(sources, deps).assertAvailable()).toThrow(
      CredentialError,
    );
    const auth = makeAuthStore(sources, deps);
    await auth.login({
      access_key_id: "pre-ak",
      access_key_secret: "pre-sk",
      api_key: MODEL_KEY,
      base_url: "https://model.example.test",
    });
    const preFile = JSON.parse(await readFile(auth.path, "utf8"));
    expect(preFile).toMatchObject({ control_environment: "pre", active_config: "team" });
    const markerCopy = join(isolation.configDir, "copied-online.json");
    await writeFile(markerCopy, JSON.stringify(preFile));
    expect(() => readConfigFile("team", markerCopy)).toThrow(/environment/i);
    const selected = buildSources({}, undefined, pre);
    expect(selected.configName).toBe("team");
    expect(selected.file).toMatchObject({
      access_key_id: "pre-ak",
      api_key: MODEL_KEY,
      base_url: "https://model.example.test",
    });
    expect(buildSources({ config: "default" }, undefined, pre).file.access_key_id).toBeUndefined();
    expect(await auth.logout("all")).toBe(true);
    const remaining = readConfigFile("team", auth.path);
    expect(remaining.api_key).toBeUndefined();
    expect(remaining.base_url).toBeUndefined();
    expect(remaining.access_key_id).toBeUndefined();
    expect(readConfigFile("team", onlinePath).access_key_id).toBe("online-ak");
    expect(transport).not.toHaveBeenCalled();
  });

  test("routes a static OpenAPI pair to pre-release and refuses unverified services before transport", async () => {
    const sources = buildSources(
      { accessKeyId: "fixture-pre-ak", accessKeySecret: "fixture-pre-sk" },
      undefined,
      {},
    );
    const client = new Client({
      identity: deps.identity,
      baseUrl: "https://dashscope.aliyuncs.com",
      settings: buildSettings(sources),
      openApiProvider: createOpenApiCredentialProvider(sources, deps),
    });
    const request = {
      host: "modelstudio.cn-beijing.aliyuncs.com",
      path: "/readonly",
      action: "ListFixture",
      version: "2026-01-01",
      method: "GET" as const,
    };
    await expect(
      client.openApiJson({ ...request, host: "other.cn-beijing.aliyuncs.com" }),
    ).rejects.toThrow(/pre-release/);
    await expect(
      anonymousConsoleCall(buildSettings(sources))("fixture.catalog", {}),
    ).rejects.toThrow("BAILIAN_PRE_CONSOLE_GATEWAY");
    expect(transport).not.toHaveBeenCalled();
    transport.mockResolvedValueOnce(json({ Success: true }));
    await expect(client.openApiJson(request)).resolves.toEqual({ Success: true });
    const [endpoint, init] = transport.mock.calls[0]!;
    expect(endpoint).toBe(`https://${PRE_MODEL_STUDIO_HOST}/readonly`);
    expect(new Headers(init?.headers).get("authorization")).toContain("Credential=fixture-pre-ak");
    expect(init?.redirect).toBe("error");
  });
});

test("UI login callbacks keep the initiating Profile without reactivating it", async () => {
  const instance = await setup({ file: {}, configName: "start", flags: { config: "start" } });
  const originalDefault = readConfigFile();
  await writeConfigFile({ console_site: "international" }, "team", { activate: true });
  const pendingOAuth = instance.auth.bindProfile("start");
  const pendingConsole = instance.auth.bindProfile("team");
  expect(pendingConsole.settings).toMatchObject({
    configName: "team",
    consoleSite: "international",
  });
  await activateConfigProfile("default");
  await pendingOAuth.authStore.loginAliyun(profile(), session());
  await pendingConsole.authStore.login({ access_token: "fixture-console" });
  expect(readConfigFile("start").aliyun_oauth?.session_ref).toBeDefined();
  expect(readConfigFile("team").access_token).toBe("fixture-console");
  expect(readConfigProfiles().active).toBe("default");
  expect(readConfigFile()).toEqual(originalDefault);
});

test("delayed UI login cannot recreate a deleted Profile or leave orphaned OAuth secrets", async () => {
  const instance = await setup({ file: {}, configName: "team" });
  const pending = instance.auth.bindProfile("team").authStore;
  await deleteConfigProfile("team");
  await expect(pending.loginAliyun(profile(), session())).rejects.toThrow("does not exist");
  await expect(pending.login({ access_token: "fixture-console" })).rejects.toThrow(
    "does not exist",
  );
  expect(instance.values.size).toBe(0);
  expect(readConfigProfiles().named).not.toHaveProperty("team");
});

test.each(["replace", "recreate"])(
  "UI callbacks reject a changed Profile (%s) without touching the replacement",
  async (change) => {
    const instance = await setup({ file: {}, configName: "team" });
    const pending = instance.auth.bindProfile("team").authStore;
    const replacement =
      change === "replace"
        ? { api_key: "sk-other", base_url: "https://other.example.com" }
        : readConfigFile("team");
    if (change === "recreate") await deleteConfigProfile("team");
    await writeConfigFile({ ...replacement }, "team");
    await expect(pending.login({ access_token: "old-console" })).rejects.toThrow(/Profile changed/);
    await expect(pending.loginAliyun(profile(), session())).rejects.toThrow(/Profile changed/);
    expect(readConfigFile("team")).toEqual(replacement);
    expect(instance.values.size).toBe(0);
  },
);

test.each(["default", "team"])(
  "UI saves keep fresh OAuth and STS expiry after a background exchange (%s)",
  async (name) => {
    const configName = name === "default" ? undefined : name;
    const instance = await setup({ configName });
    const { revision } = instance.auth.bindProfile(name);
    // A rewrite through the config parser also changes the order of OAuth fields.
    await mutateConfigFile((file) => file, configName);
    expect.soft(readConfigProfiles().revisions[name]).toBe(revision);
    transport.mockResolvedValue(stsResponse());
    await instance.provider.getCredential();
    expect(readConfigProfiles().revisions[name]).toBe(revision);
    await mutateConfigFile((file) => ({ ...file, timeout: 71 }), configName, {
      expectedRevision: revision,
    });
    expect(readConfigFile(configName)).toMatchObject({
      timeout: 71,
      aliyun_oauth: {
        access_token_expires_at: NOW + 3600_000,
        sts_expires_at: sts().expiresAt,
      },
    });
    expect(readConfigProfiles().revisions[name]).not.toBe(revision);
  },
);

test.each([
  { session_ref: OTHER_REFERENCE },
  { console_enabled: false },
  { openapi_enabled: false },
  { console_region: "ap-southeast-1" },
  { client_id: "other-client" },
])("UI still rejects OAuth identity and authorization changes %j", async (change) => {
  const instance = await setup();
  const { revision } = instance.auth.bindProfile("default");
  await writeConfigFile({ ...readConfigFile(), aliyun_oauth: profile(change) });
  expect(() => instance.auth.bindProfile("default", revision)).toThrow(/Profile changed/);
});

test("stale UI logout leaves both the OAuth session and its replacement Key intact", async () => {
  const instance = await setup();
  const pending = instance.auth.bindProfile("default").authStore;
  const next = { ...readConfigFile(), api_key: "sk-new" };
  await writeConfigFile(next);
  await expect(pending.logout("all")).rejects.toThrow(/Profile changed/);
  expect(readConfigFile()).toEqual(next);
  expect(instance.store.remove).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

describe("pre-release site-aware OpenAPI routing", () => {
  const intlProfile = () =>
    profile({
      authorization_url: PRE_INTL_ALIYUN_AUTHORIZATION_URL!,
      oauth_base_url: PRE_INTL_ALIYUN_OAUTH_BASE_URL!,
      modelstudio_host: PRE_INTL_MODEL_STUDIO_HOST!,
      bailiancontrol_host: PRE_INTL_BAILIAN_CONTROL_HOST!,
      console_gateway: "https://pre-bailian-singapore-cs.alibabacloud.com",
      console_region: "ap-southeast-1",
      console_site: "international",
    });
  const domesticProfile = () =>
    profile({
      authorization_url: PRE_ALIYUN_AUTHORIZATION_URL,
      oauth_base_url: PRE_ALIYUN_OAUTH_BASE_URL,
      modelstudio_host: PRE_MODEL_STUDIO_HOST,
      bailiancontrol_host: PRE_BAILIAN_CONTROL_HOST,
      console_gateway: "https://pre-bailian-cs.console.aliyun.com",
      console_region: "cn-beijing",
    });

  async function setupPreOAuth(profileValue: AliyunOAuthProfile) {
    const sources = buildSources({}, undefined, resolvePreControlPlane({ BAILIAN_PRE: "1" })!);
    const fake = memoryStore();
    const storage = { store: fake.store, directory: dirname(sources.configPath!) };
    const auth = makeAuthStore(sources, deps, storage);
    await auth.loginAliyun(profileValue, session({ sts: sts() }));
    const liveSources: ResolutionSources = {
      ...sources,
      file: readConfigFile(sources.configName, sources.configPath),
    };
    return {
      ...fake,
      sources: liveSources,
      auth,
      provider: createOpenApiCredentialProvider(liveSources, deps, storage),
    };
  }

  test("intl OAuth profile maps default-site guesses to the intl pre hosts", async () => {
    const instance = await setupPreOAuth(intlProfile());
    expect(instance.provider.resolveHost("modelstudio.cn-beijing.aliyuncs.com")).toBe(
      PRE_INTL_MODEL_STUDIO_HOST,
    );
    expect(instance.provider.resolveHost("modelstudio.aliyuncs.com")).toBe(
      PRE_INTL_MODEL_STUDIO_HOST,
    );
    expect(instance.provider.resolveHost(PRE_MODEL_STUDIO_HOST)).toBe(PRE_INTL_MODEL_STUDIO_HOST);
    expect(instance.provider.resolveHost("bailiancontrol.cn-beijing.aliyuncs.com")).toBe(
      PRE_INTL_BAILIAN_CONTROL_HOST,
    );
    expect(transport).not.toHaveBeenCalled();
  });

  test("signs intl pre OpenAPI requests against the intl host end to end", async () => {
    const instance = await setupPreOAuth(intlProfile());
    const client = new Client({
      identity: deps.identity,
      baseUrl: `https://${PRE_INTL_MODEL_STUDIO_HOST}`,
      settings: buildSettings(instance.sources),
      openApiProvider: instance.provider,
    });
    transport.mockResolvedValueOnce(json({ Success: true }));
    await expect(
      client.openApiJson({
        host: "modelstudio.cn-beijing.aliyuncs.com",
        path: "/readonly",
        action: "ListFixture",
        version: "2026-01-01",
        method: "GET",
      }),
    ).resolves.toEqual({ Success: true });
    const [endpoint, init] = transport.mock.calls[0]!;
    expect(endpoint).toBe(`https://${PRE_INTL_MODEL_STUDIO_HOST}/readonly`);
    expect(new Headers(init?.headers).get("authorization")).toContain("Credential=fixture-sts-id");
  });

  test("domestic OAuth profile keeps domestic pre hosts even for intl guesses", async () => {
    const instance = await setupPreOAuth(domesticProfile());
    expect(instance.provider.resolveHost("modelstudio.ap-southeast-1.aliyuncs.com")).toBe(
      PRE_MODEL_STUDIO_HOST,
    );
    expect(instance.provider.resolveHost("bailiancontrol.ap-southeast-1.aliyuncs.com")).toBe(
      PRE_BAILIAN_CONTROL_HOST,
    );
    expect(transport).not.toHaveBeenCalled();
  });
});

describe("OpenAPI credential source selection and pure preflight", () => {
  const env = {
    BAILIAN_ACCESS_KEY_ID: " fixture-bailian-id ",
    BAILIAN_ACCESS_KEY_SECRET: " fixture-bailian-secret ",
    BAILIAN_SECURITY_TOKEN: " fixture-bailian-token ",
    ALIBABA_CLOUD_ACCESS_KEY_ID: "fixture-aliyun-id",
    ALIBABA_CLOUD_ACCESS_KEY_SECRET: "fixture-aliyun-secret",
    ALIBABA_CLOUD_SECURITY_TOKEN: "fixture-aliyun-token",
  };
  test.each([
    {
      label: "flag over Bailian env and OAuth",
      flags: {
        accessKeyId: "fixture-flag-id",
        accessKeySecret: "fixture-flag-secret",
        securityToken: "fixture-flag-token",
      },
      env,
      file: { aliyun_oauth: profile() },
      expected: {
        accessKeyId: "fixture-flag-id",
        accessKeySecret: "fixture-flag-secret",
        securityToken: "fixture-flag-token",
        source: "flag",
      },
    },
    {
      label: "Bailian env over OAuth",
      env,
      file: { aliyun_oauth: profile() },
      expected: {
        accessKeyId: "fixture-bailian-id",
        accessKeySecret: "fixture-bailian-secret",
        securityToken: "fixture-bailian-token",
        source: "env",
      },
    },
    {
      label: "selected static config over Aliyun env",
      env: {
        ALIBABA_CLOUD_ACCESS_KEY_ID: "fixture-aliyun-id",
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: "fixture-aliyun-secret",
        ALIBABA_CLOUD_SECURITY_TOKEN: "fixture-aliyun-token",
      },
      file: { access_key_id: "fixture-file-id", access_key_secret: "fixture-file-secret" },
      expected: {
        accessKeyId: "fixture-file-id",
        accessKeySecret: "fixture-file-secret",
        securityToken: undefined,
        source: "config",
      },
    },
    {
      label: "Aliyun env when selected file has no credentials",
      env: {
        ALIBABA_CLOUD_ACCESS_KEY_ID: " fixture-aliyun-id ",
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: " fixture-aliyun-secret ",
        ALIBABA_CLOUD_SECURITY_TOKEN: "fixture-aliyun-token",
      },
      file: {},
      expected: {
        accessKeyId: "fixture-aliyun-id",
        accessKeySecret: "fixture-aliyun-secret",
        securityToken: "fixture-aliyun-token",
        source: "env",
      },
    },
  ])("$label uses one complete source without secret storage or network", async (fixture) => {
    const instance = await setup(fixture);
    const before = await configText();
    instance.provider.assertAvailable();
    expect(await instance.provider.getCredential()).toEqual(fixture.expected);
    expect(instance.store.read).not.toHaveBeenCalled();
    expect(instance.store.write).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    expect(await configText()).toBe(before);
  });

  test("selected named OAuth profile wins over Aliyun env and stale file AK/SK", async () => {
    await writeConfigFile({
      access_key_id: "fixture-default-id",
      access_key_secret: "fixture-default-secret",
    });
    const instance = await setup({
      configName: "work",
      env: {
        ALIBABA_CLOUD_ACCESS_KEY_ID: "fixture-env-id",
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: "fixture-env-secret",
      },
      file: {
        aliyun_oauth: profile(),
        access_key_id: "fixture-old-id",
        access_key_secret: "fixture-old-secret",
      },
      oauthSession: session({ sts: sts() }),
    });
    expect(await instance.provider.getCredential()).toMatchObject({
      ...sts(),
      method: "aliyun-oauth",
      sessionRef: REFERENCE,
      source: "config",
    });
    expect(readConfigFile().access_key_id).toBe("fixture-default-id");
    expect(transport).not.toHaveBeenCalled();
  });

  test.each([
    {
      label: "partial ID flag",
      flags: { accessKeyId: "fixture-partial-id" },
      env,
      file: { aliyun_oauth: profile() },
    },
    {
      label: "partial secret flag",
      flags: { accessKeySecret: "fixture-partial-secret" },
      env,
      file: { aliyun_oauth: profile() },
    },
    {
      label: "explicit blank flag",
      flags: { accessKeyId: " " },
      env,
      file: { aliyun_oauth: profile() },
    },
    {
      label: "partial Bailian ID env",
      env: {
        BAILIAN_ACCESS_KEY_ID: "fixture-partial-id",
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: "fixture-other-secret",
      },
      file: { aliyun_oauth: profile() },
    },
    {
      label: "partial Bailian secret env",
      env: { BAILIAN_ACCESS_KEY_SECRET: "fixture-partial-secret" },
      file: { access_key_id: "fixture-file-id", access_key_secret: "fixture-file-secret" },
    },
    {
      label: "partial file pair",
      env: {
        ALIBABA_CLOUD_ACCESS_KEY_ID: "fixture-env-id",
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: "fixture-env-secret",
      },
      file: { access_key_id: "fixture-file-id" },
    },
    {
      label: "partial Aliyun env",
      env: { ALIBABA_CLOUD_ACCESS_KEY_ID: "fixture-partial-id" },
      file: {},
    },
  ])("$label never borrows the missing half from another source", async (fixture) => {
    const instance = await setup(fixture);
    expect(() => instance.provider.assertAvailable()).toThrow(CredentialError);
    await expect(instance.provider.getCredential()).rejects.toBeInstanceOf(CredentialError);
    expect(instance.store.read).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  test("security token alone does not select a source or leak into a lower-priority pair", async () => {
    const instance = await setup({
      file: {},
      flags: { securityToken: "fixture-unpaired-flag-token" },
      env: {
        BAILIAN_SECURITY_TOKEN: "fixture-unpaired-bailian-token",
        ALIBABA_CLOUD_ACCESS_KEY_ID: "fixture-aliyun-id",
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: "fixture-aliyun-secret",
      },
    });
    expect(await instance.provider.getCredential()).toEqual({
      accessKeyId: "fixture-aliyun-id",
      accessKeySecret: "fixture-aliyun-secret",
      securityToken: undefined,
      source: "env",
    });
  });

  test("assert/describe/stored/static dry-run inspect metadata only, even with a missing secret", async () => {
    const instance = await setup({
      file: { aliyun_oauth: profile(), api_key: MODEL_KEY },
      flags: { dryRun: true },
    });
    instance.values.clear();
    const before = await configText();
    instance.provider.assertAvailable();
    instance.provider.assertAvailable("console");
    expect(instance.auth.describe()).toMatchObject({
      aliyunOAuth: profile(),
      apiKey: { token: MODEL_KEY },
    });
    expect(instance.auth.stored()).toMatchObject({
      aliyunOAuth: true,
      console: true,
      openapi: true,
      apiKey: true,
    });
    expect(buildSettings(instance.sources).dryRun).toBe(true);
    expect(instance.provider.resolveConsoleTarget(TARGET)).toEqual({
      ...TARGET,
      gateway: profile().console_gateway,
    });
    expect(instance.store.read).not.toHaveBeenCalled();
    expect(instance.store.write).not.toHaveBeenCalled();
    expect(instance.store.remove).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    expect(await configText()).toBe(before);
  });

  test("absent named profile never falls back to the default profile's secrets", async () => {
    await writeConfigFile({ aliyun_oauth: profile(), api_key: MODEL_KEY });
    const instance = await setup({ configName: "empty", file: {} });
    expect(() => instance.provider.assertAvailable()).toThrow(CredentialError);
    await expect(instance.provider.getCredential()).rejects.toBeInstanceOf(CredentialError);
    expect(instance.store.read).not.toHaveBeenCalled();
  });
});

describe("OAuth STS lifecycle, durable rotation and single-flight", () => {
  test("valid STS is reused across calls and provider recreation without refreshing expired AT", async () => {
    const instance = await setup({
      oauthSession: session({ accessTokenExpiresAt: NOW - 1, sts: sts() }),
    });
    const before = await configText();
    const first = await instance.provider.getCredential();
    expect(await instance.provider.getCredential("console")).toEqual(first);
    const recreated = createOpenApiCredentialProvider(instance.sources, deps, {
      store: instance.store,
      directory: isolation.configDir,
    });
    expect(await recreated.getCredential()).toEqual(first);
    expect(instance.store.read).toHaveBeenCalledTimes(2);
    expect(instance.store.write).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    expect(await configText()).toBe(before);
  });

  describe("signing state probes", () => {
    test("static credentials are ready without storage or transport", async () => {
      const instance = await setup({
        file: {},
        flags: {
          accessKeyId: "fixture-static-id",
          accessKeySecret: "fixture-static-secret",
        },
      });
      await expect(instance.provider.probeSigningState()).resolves.toBe("ready");
      await expect(instance.provider.probeSigningSnapshot()).resolves.toMatchObject({
        state: "ready",
        credential: { source: "flag", accessKeyId: "fixture-static-id" },
      });
      expect(instance.store.read).not.toHaveBeenCalled();
      expect(instance.store.write).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    });

    test("a client with only static credentials reports them as ready", async () => {
      const instance = await setup();
      const credential: OpenApiCredential = {
        accessKeyId: "fixture-static-id",
        accessKeySecret: "fixture-static-secret",
        source: "flag",
      };
      const client = new Client({
        identity: deps.identity,
        baseUrl: "https://model.example.test",
        settings: buildSettings(instance.sources),
        openApiCred: credential,
      });
      await expect(client.probeSigningSnapshot()).resolves.toEqual({
        state: "ready",
        credential,
      });
      await expect(client.peekCachedOpenApiCredential()).resolves.toEqual(credential);
      expect(instance.store.read).not.toHaveBeenCalled();
      expect(instance.store.write).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    });

    test("a client without OpenAPI sources reports absence", async () => {
      const instance = await setup();
      const client = new Client({
        identity: deps.identity,
        baseUrl: "https://model.example.test",
        settings: buildSettings(instance.sources),
      });
      await expect(client.probeSigningSnapshot()).resolves.toEqual({ state: "absent" });
      await expect(client.peekCachedOpenApiCredential()).resolves.toBeUndefined();
    });

    test("a provider takes precedence over conflicting static credentials for probes and peeks", async () => {
      const instance = await setup();
      const probeSigningSnapshot = vi.fn(async () => ({ state: "indeterminate" as const }));
      const peekCachedOpenApiCredential = vi.fn(async () => undefined);
      const getCredential = vi.fn(async () => {
        throw new Error("must not mint credentials");
      });
      const provider: OpenApiCredentialProvider = {
        ...instance.provider,
        getCredential,
        probeSigningSnapshot,
        peekCachedOpenApiCredential,
      };
      const client = new Client({
        identity: deps.identity,
        baseUrl: "https://model.example.test",
        settings: buildSettings(instance.sources),
        openApiProvider: provider,
        openApiCred: {
          accessKeyId: "fixture-static-id",
          accessKeySecret: "fixture-static-secret",
          source: "flag",
        },
      });
      await expect(client.probeSigningSnapshot()).resolves.toEqual({ state: "indeterminate" });
      await expect(client.probeSigningState()).resolves.toBe("indeterminate");
      await expect(client.peekCachedOpenApiCredential()).resolves.toBeUndefined();
      expect(probeSigningSnapshot).toHaveBeenCalledTimes(2);
      expect(peekCachedOpenApiCredential).toHaveBeenCalledOnce();
      expect(getCredential).not.toHaveBeenCalled();
      expect(instance.store.read).not.toHaveBeenCalled();
      expect(instance.store.write).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    });

    test("a warm reusable STS is ready without refresh or persistence", async () => {
      const instance = await setup({ oauthSession: session({ sts: sts() }) });
      await instance.provider.getCredential();
      instance.store.read.mockClear();
      await expect(instance.provider.probeSigningState()).resolves.toBe("ready");
      expect(instance.store.read).not.toHaveBeenCalled();
      expect(instance.store.write).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    });

    test.each([
      ["expired STS", "absent"],
      ["empty cache", "absent"],
      ["pending refresh", "indeterminate"],
      ["fingerprint mismatch", "indeterminate"],
      ["corrupt cache", "indeterminate"],
    ] as const)("%s is classified as %s", async (scenario, expected) => {
      const instance = await setup({ oauthSession: session({ sts: sts() }) });
      if (scenario === "expired STS") {
        instance.values.set(REFERENCE, JSON.stringify(session({ sts: sts(NOW - 1) })));
      } else if (scenario === "empty cache") {
        instance.values.clear();
      } else if (scenario === "pending refresh") {
        instance.values.set(
          REFERENCE,
          JSON.stringify(session({ sts: sts(), refreshPending: true })),
        );
      } else if (scenario === "fingerprint mismatch") {
        instance.values.set(
          REFERENCE,
          JSON.stringify(session({ sts: sts(), configurationFingerprint: "wrong" })),
        );
      } else {
        instance.values.set(REFERENCE, "not json");
      }
      const before = await configText();
      await expect(instance.provider.probeSigningState()).resolves.toBe(expected);
      expect(instance.store.write).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
      expect(await configText()).toBe(before);
    });

    test.each([
      ["missing pair", {}, "absent"],
      ["only AK ID", { accessKeyId: "fixture-static-id" }, "indeterminate"],
      ["only AK secret", { accessKeySecret: "fixture-static-secret" }, "indeterminate"],
    ] as const)("static %s is %s", async (_label, flags, expected) => {
      const instance = await setup({ file: {}, flags });
      await expect(instance.provider.probeSigningState()).resolves.toBe(expected);
      await expect(instance.provider.probeSigningSnapshot()).resolves.toMatchObject({
        state: expected,
      });
      expect(instance.store.write).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    });

    test.each([
      ["state only", "state", "ready", { state: "ready" }],
      ["snapshot only", "snapshot", "indeterminate", { state: "indeterminate" }],
      [
        "peek only",
        "peek",
        "ready",
        {
          state: "ready",
          credential: {
            accessKeyId: "fixture-static-id",
            accessKeySecret: "fixture-static-secret",
            source: "flag",
          },
        },
      ],
      ["none", "none", "indeterminate", { state: "indeterminate" }],
      ["throws", "throws", "indeterminate", { state: "indeterminate" }],
    ] as const)(
      "%s providers are read once without recursion",
      async (_label, mode, _state, expected) => {
        const instance = await setup({
          file: {},
          flags: {
            accessKeyId: "fixture-static-id",
            accessKeySecret: "fixture-static-secret",
          },
        });
        const getCredential = vi.fn(async () => {
          throw new Error("must not mint credentials");
        });
        const probeSigningState = vi.fn(async () => "ready" as const);
        const probeSigningSnapshot = vi.fn(async () => ({
          state: "indeterminate" as const,
        }));
        const peekCachedOpenApiCredential = vi.fn(async (): Promise<OpenApiCredential> => ({
          accessKeyId: "fixture-static-id",
          accessKeySecret: "fixture-static-secret",
          source: "flag",
        }));
        const provider: OpenApiCredentialProvider = {
          ...instance.provider,
          getCredential,
          probeSigningState: mode === "state" || mode === "throws" ? probeSigningState : undefined,
          probeSigningSnapshot:
            mode === "snapshot" || mode === "throws" ? probeSigningSnapshot : undefined,
          peekCachedOpenApiCredential:
            mode === "peek" || mode === "throws" ? peekCachedOpenApiCredential : undefined,
        };
        if (mode === "throws") {
          probeSigningSnapshot.mockRejectedValueOnce(new Error("probe failed"));
          probeSigningState.mockRejectedValueOnce(new Error("probe failed"));
          peekCachedOpenApiCredential.mockRejectedValueOnce(new Error("probe failed"));
        }
        for (const surface of [provider, bindOpenApiConsoleCredentials(provider)]) {
          const client = new Client({
            identity: deps.identity,
            baseUrl: "https://model.example.test",
            settings: buildSettings(instance.sources),
            openApiProvider: surface,
          });
          await expect(client.probeSigningSnapshot()).resolves.toEqual(expected);
          await expect(client.probeSigningState()).resolves.toBe(expected.state);
        }
        expect(getCredential).not.toHaveBeenCalled();
        expect(instance.store.read).not.toHaveBeenCalled();
        expect(instance.store.write).not.toHaveBeenCalled();
        expect(transport).not.toHaveBeenCalled();
        if (mode === "state") {
          expect(probeSigningState).toHaveBeenCalledTimes(4);
          expect(probeSigningSnapshot).not.toHaveBeenCalled();
        } else if (mode === "snapshot") {
          expect(probeSigningSnapshot).toHaveBeenCalledTimes(4);
          expect(probeSigningState).not.toHaveBeenCalled();
        } else if (mode === "peek") {
          expect(peekCachedOpenApiCredential).toHaveBeenCalledTimes(4);
        } else if (mode === "throws") {
          expect(probeSigningSnapshot).toHaveBeenCalledTimes(4);
          expect(probeSigningState).not.toHaveBeenCalled();
        }
      },
    );

    test("a storage read failure is indeterminate rather than absent", async () => {
      const instance = await setup();
      instance.store.read.mockRejectedValueOnce(new Error("permission denied"));
      await expect(instance.provider.probeSigningState()).resolves.toBe("indeterminate");
      expect(instance.store.write).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    });

    test("a selected OAuth profile without a cached session is absent", async () => {
      const instance = await setup();
      instance.values.clear();
      await expect(instance.provider.probeSigningState()).resolves.toBe("absent");
      expect(instance.store.write).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    });
  });

  describe("cachedOnly (read-only diagnostics such as bl doctor)", () => {
    test("an expired access token is never refreshed, while a stored STS is signed from cache", async () => {
      // The provider's in-memory map is empty on the first call of a run, so the
      // cache must be read from the store. Reading a session file is not an
      // exchange: a probe may use it, and may not touch the network or persist.
      const instance = await setup({
        oauthSession: session({ accessTokenExpiresAt: NOW - 1, sts: sts() }),
      });
      const provider = createOpenApiCredentialProvider(instance.sources, deps, {
        store: instance.store,
        directory: isolation.configDir,
        cachedOnly: true,
      });
      const before = await configText();
      expect(await provider.getCredential()).toMatchObject({ ...sts(), method: "aliyun-oauth" });
      expect(transport).not.toHaveBeenCalled();
      expect(instance.store.write).not.toHaveBeenCalled();
      expect(await configText()).toBe(before);
    });

    test("cached signer peeks never refresh, exchange, or persist", async () => {
      const instance = await setup({
        oauthSession: session({ accessTokenExpiresAt: NOW - 1, sts: sts() }),
      });
      const provider = createOpenApiCredentialProvider(instance.sources, deps, {
        store: instance.store,
        directory: isolation.configDir,
      });
      const before = await configText();
      expect(await provider.peekCachedOpenApiCredential?.()).toMatchObject({
        ...sts(),
        method: "aliyun-oauth",
      });
      expect(await provider.peekCachedOpenApiCredential?.()).toMatchObject({
        ...sts(),
        method: "aliyun-oauth",
      });
      expect(transport).not.toHaveBeenCalled();
      expect(instance.store.write).not.toHaveBeenCalled();
      expect(await configText()).toBe(before);
    });

    test.each([
      ["expired STS", session({ sts: sts(NOW + 30_000) })],
      ["missing STS", session({ sts: undefined })],
      ["pending refresh", session({ refreshPending: true, sts: sts() })],
    ] as const)("cached signer peek returns unavailable for %s", async (_label, cached) => {
      const instance = await setup({ oauthSession: cached });
      const provider = createOpenApiCredentialProvider(instance.sources, deps, {
        store: instance.store,
        directory: isolation.configDir,
      });
      expect(await provider.peekCachedOpenApiCredential?.()).toBeUndefined();
      expect(transport).not.toHaveBeenCalled();
      expect(instance.store.write).not.toHaveBeenCalled();
    });

    test("cached signer peek accepts static AK/SK without persistence", async () => {
      const instance = await setup({
        file: { access_key_id: "fixture-static-id", access_key_secret: "fixture-static-secret" },
      });
      const provider = createOpenApiCredentialProvider(instance.sources, deps, {
        store: instance.store,
        directory: isolation.configDir,
      });
      expect(await provider.peekCachedOpenApiCredential?.()).toMatchObject({
        accessKeyId: "fixture-static-id",
      });
      expect(transport).not.toHaveBeenCalled();
      expect(instance.store.write).not.toHaveBeenCalled();
    });

    test("a session without usable STS reports a missing session instead of exchanging one", async () => {
      const instance = await setup({ oauthSession: session({ sts: undefined }) });
      const provider = createOpenApiCredentialProvider(instance.sources, deps, {
        store: instance.store,
        directory: isolation.configDir,
        cachedOnly: true,
      });
      await expect(provider.getCredential()).rejects.toThrow(CredentialError);
      expect(transport).not.toHaveBeenCalled();
      expect(instance.store.write).not.toHaveBeenCalled();
    });

    test("static AK/SK still signs, because no exchange is involved", async () => {
      const instance = await setup({
        file: { access_key_id: "fixture-static-id", access_key_secret: "fixture-static-secret" },
      });
      const provider = createOpenApiCredentialProvider(instance.sources, deps, {
        store: instance.store,
        directory: isolation.configDir,
        cachedOnly: true,
      });
      expect(await provider.getCredential()).toMatchObject({ accessKeyId: "fixture-static-id" });
      expect(transport).not.toHaveBeenCalled();
    });
  });

  test.each([30_001, 30_000, 29_999])(
    "STS expiry margin %i ms has a strict 30-second boundary",
    async (remaining) => {
      const instance = await setup({ oauthSession: session({ sts: sts(NOW + remaining) }) });
      transport.mockImplementation(async () => stsResponse());
      await instance.provider.getCredential();
      expect(transport).toHaveBeenCalledTimes(remaining > 30_000 ? 0 : 1);
      if (remaining <= 30_000)
        expect(endpointUrl(transport.mock.calls[0]![0])).toMatch(/\/v1\/exchange$/);
    },
  );

  test("valid AT exchanges STS only and writes expiry metadata, never plaintext credentials", async () => {
    const instance = await setup();
    transport.mockResolvedValue(stsResponse());
    expect(await instance.provider.getCredential()).toMatchObject({
      ...sts(),
      method: "aliyun-oauth",
    });
    expect(transport).toHaveBeenCalledTimes(1);
    const [endpoint, init] = transport.mock.calls[0]!;
    expect(endpointUrl(endpoint)).toBe(`${profile().oauth_base_url}/v1/exchange`);
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${ACCESS}`);
    expect(instance.saved()).toMatchObject({ refreshToken: REFRESH, sts: sts() });
    expect(readConfigFile().aliyun_oauth).toMatchObject({
      access_token_expires_at: NOW + 3600_000,
      sts_expires_at: sts().expiresAt,
    });
    expectNoPlaintextConfig(await configText());
  });

  test.each([30_001, 30_000, 0, -1])(
    "AT expiry margin %i ms refreshes only when needed before STS",
    async (remaining) => {
      const instance = await setup({
        oauthSession: session({ accessTokenExpiresAt: NOW + remaining }),
      });
      transport.mockImplementation(async (endpoint) =>
        endpointUrl(endpoint).endsWith("/v1/token") ? tokenResponse() : stsResponse(),
      );
      await instance.provider.getCredential();
      expect(
        transport.mock.calls.map(([endpoint]) => new URL(endpointUrl(endpoint)).pathname),
      ).toEqual(remaining > 30_000 ? ["/v1/exchange"] : ["/v1/token", "/v1/exchange"]);
      expect(instance.saved().refreshToken).toBe(remaining > 30_000 ? REFRESH : ROTATED_REFRESH);
      expect(instance.saved().refreshPending).not.toBe(true);
      expectNoPlaintextConfig(await configText());
    },
  );

  test("in-memory cache expires against injected now and refreshes STS without sleeping", async () => {
    const instance = await setup({
      oauthSession: session({ accessTokenExpiresAt: NOW + 7200_000, sts: sts() }),
    });
    await instance.provider.getCredential();
    clock = NOW + 3600_000 - 30_000;
    transport.mockResolvedValue(
      json({
        accessKeyId: sts().accessKeyId,
        accessKeySecret: sts().accessKeySecret,
        securityToken: sts().securityToken,
        expiration: new Date(clock + 3600_000).toISOString(),
      }),
    );
    await instance.provider.getCredential();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(instance.saved().sts?.expiresAt).toBe(clock + 3600_000);
  });

  test("parallel callers share one refresh/exchange and keep a rotated RT durable before STS", async () => {
    const instance = await setup({ oauthSession: session({ accessTokenExpiresAt: NOW }) });
    const refreshEntered = deferred<void>();
    const allowRefresh = deferred<void>();
    transport.mockImplementation(async (endpoint, init) => {
      if (endpointUrl(endpoint).endsWith("/v1/token")) {
        expect(instance.saved().refreshPending).toBe(true);
        expect(formBody(init).get("refresh_token")).toBe(REFRESH);
        refreshEntered.resolve();
        await allowRefresh.promise;
        return tokenResponse();
      }
      expect(instance.saved()).toMatchObject({
        refreshToken: ROTATED_REFRESH,
        refreshPending: false,
        accessToken: ROTATED_ACCESS,
      });
      return stsResponse();
    });
    const calls = [
      instance.provider.getCredential(),
      instance.provider.getCredential("console"),
      instance.provider.getCredential(),
    ];
    try {
      await refreshEntered.promise;
    } finally {
      allowRefresh.resolve();
    }
    const credentials = await Promise.all(calls);
    expect(credentials).toEqual([credentials[0], credentials[0], credentials[0]]);
    expect(
      transport.mock.calls.map(([endpoint]) => new URL(endpointUrl(endpoint)).pathname),
    ).toEqual(["/v1/token", "/v1/exchange"]);
    expect(instance.store.read).toHaveBeenCalledTimes(1);
    expect(instance.store.write).toHaveBeenCalledTimes(3);
  });

  test.each([429, 503])(
    "rotated RT survives an STS failure with HTTP %d and is never replayed",
    async (status) => {
      const instance = await setup({ oauthSession: session({ accessTokenExpiresAt: NOW }) });
      transport.mockImplementation(async (endpoint) => {
        if (endpointUrl(endpoint).endsWith("/v1/token")) return tokenResponse();
        expect(instance.saved().refreshToken).toBe(ROTATED_REFRESH);
        return json(
          {
            error: "fixture_business_error",
            error_description: "STS unavailable verbatim",
            requestId: "fixture-sts-request",
          },
          status,
        );
      });
      await expect(instance.provider.getCredential()).rejects.toMatchObject({
        message: "STS unavailable verbatim",
        api: {
          httpStatus: status,
          apiCode: "fixture_business_error",
          requestId: "fixture-sts-request",
        },
      });
      expect(instance.saved()).toMatchObject({
        refreshToken: ROTATED_REFRESH,
        refreshPending: false,
      });
      const recreated = createOpenApiCredentialProvider(instance.sources, deps, {
        store: instance.store,
        directory: isolation.configDir,
      });
      expect(
        transport.mock.calls.map(([endpoint]) => new URL(endpointUrl(endpoint)).pathname),
      ).toEqual(["/v1/token", "/v1/exchange", ...(status === 429 ? ["/v1/exchange"] : [])]);
      transport.mockClear().mockResolvedValue(stsResponse());
      if (status === 429) {
        await expect(recreated.getCredential()).rejects.toThrow("Retry in");
        expect(transport).not.toHaveBeenCalled();

        const now = Date.now();
        const clock = vi.spyOn(Date, "now").mockReturnValue(now + 5 * 60 * 1000);
        try {
          await recreated.getCredential();
        } finally {
          clock.mockRestore();
        }
      } else {
        await recreated.getCredential();
      }
      expect(transport).toHaveBeenCalledTimes(1);
      expect(endpointUrl(transport.mock.calls[0]![0])).toMatch(/\/v1\/exchange$/);
      expect(new Headers(transport.mock.calls[0]![1]?.headers).get("authorization")).toBe(
        `Bearer ${ROTATED_ACCESS}`,
      );
    },
  );

  test.each(["dns", "timeout", "unavailable"] as const)(
    "only a later invocation may retry a failed refresh (%s)",
    async (failure) => {
      const instance = await setup({ oauthSession: session({ accessTokenExpiresAt: NOW }) });
      const create = () =>
        createOpenApiCredentialProvider(
          instance.sources,
          { ...deps, recoveryHint: "sign in" },
          {
            store: instance.store,
            directory: isolation.configDir,
          },
        );
      if (failure === "unavailable")
        transport.mockResolvedValueOnce(json({ error: "temporarily_unavailable" }, 503));
      else
        transport.mockRejectedValueOnce(
          failure === "timeout"
            ? new DOMException("Timeout", "TimeoutError")
            : new TypeError("fetch failed", {
                cause: Object.assign(new Error(), { code: "ENOTFOUND" }),
              }),
        );
      const first = create();
      const error = await first.getCredential().catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toHaveProperty("hint", "sign in");
      await expect(first.getCredential()).rejects.toBe(error);
      expect(transport).toHaveBeenCalledTimes(1);
      transport.mockResolvedValueOnce(tokenResponse()).mockResolvedValueOnce(stsResponse());
      await expect(create().getCredential()).resolves.toMatchObject(sts());
      expect(transport).toHaveBeenCalledTimes(3);
      expect(formBody(transport.mock.calls[1]![1]).get("refresh_token")).toBe(REFRESH);
      expect(instance.saved()).toMatchObject({
        refreshToken: ROTATED_REFRESH,
        refreshPending: false,
      });
    },
  );

  test("a pending refresh from an older CLI recovers under the session lock", async () => {
    const instance = await setup({
      oauthSession: session({ accessTokenExpiresAt: NOW, refreshPending: true }),
    });
    transport.mockResolvedValueOnce(tokenResponse()).mockResolvedValueOnce(stsResponse());
    await expect(instance.provider.getCredential()).resolves.toMatchObject(sts());
    expect(transport).toHaveBeenCalledTimes(2);
  });

  test("a failed invocation adopts another writer's persisted token instead of replaying its own", async () => {
    const instance = await setup({ oauthSession: session({ accessTokenExpiresAt: NOW }) });
    transport.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(instance.provider.getCredential()).rejects.toThrow("fetch failed");
    instance.values.set(
      REFERENCE,
      JSON.stringify(session({ refreshToken: ROTATED_REFRESH, accessToken: ROTATED_ACCESS })),
    );
    transport.mockResolvedValueOnce(stsResponse());
    await expect(instance.provider.getCredential()).resolves.toMatchObject(sts());
    expect(transport).toHaveBeenCalledTimes(2);
    expect(endpointUrl(transport.mock.calls[1]![0])).toMatch(/\/v1\/exchange$/);
  });

  test("invalid_grant preserves service details and prevents another refresh of the rejected token", async () => {
    const instance = await setup({ oauthSession: session({ accessTokenExpiresAt: NOW }) });
    const recoveryDeps = { ...deps, recoveryHint: "fixture-recovery-hint" };
    const provider = createOpenApiCredentialProvider(instance.sources, recoveryDeps, {
      store: instance.store,
      directory: isolation.configDir,
    });
    transport.mockResolvedValue(
      json(
        {
          error: "invalid_grant",
          error_description: "Refresh rejected verbatim",
          requestId: "fixture-refresh-request",
        },
        400,
      ),
    );
    await expect(provider.getCredential()).rejects.toMatchObject({
      message: "Refresh rejected verbatim",
      hint: "fixture-recovery-hint",
      api: { httpStatus: 400, apiCode: "invalid_grant", requestId: "fixture-refresh-request" },
    });
    expect(instance.saved()).toMatchObject({ refreshToken: "", refreshPending: false });
    await expect(provider.getCredential()).rejects.toBeInstanceOf(CredentialError);
    const recreated = createOpenApiCredentialProvider(instance.sources, deps, {
      store: instance.store,
      directory: isolation.configDir,
    });
    await expect(recreated.getCredential()).rejects.toBeInstanceOf(CredentialError);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  test("failure to save rotated RT blocks business requests and leaves old RT marked unsafe", async () => {
    const instance = await setup({ oauthSession: session({ accessTokenExpiresAt: NOW }) });
    const write = instance.store.write.getMockImplementation()!;
    instance.store.write.mockImplementation(async (reference, raw) => {
      if ((JSON.parse(raw) as AliyunOAuthSession).refreshToken === ROTATED_REFRESH)
        throw new Error("fixture-storage-failed");
      await write(reference, raw);
    });
    transport.mockResolvedValue(tokenResponse());
    await expect(instance.provider.getCredential()).rejects.toThrow("fixture-storage-failed");
    expect(instance.saved()).toMatchObject({ refreshToken: "", refreshPending: true });
    await expect(instance.provider.getCredential()).rejects.toBeInstanceOf(CredentialError);
    const recreated = createOpenApiCredentialProvider(instance.sources, deps, {
      store: instance.store,
      directory: isolation.configDir,
    });
    await expect(recreated.getCredential()).rejects.toBeInstanceOf(CredentialError);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(endpointUrl(transport.mock.calls[0]![0])).toMatch(/\/v1\/token$/);
  });

  test("a failed durability check after rename never replaces the persisted successor", async () => {
    const instance = await setup({ oauthSession: session({ accessTokenExpiresAt: NOW }) });
    const write = instance.store.write.getMockImplementation()!;
    instance.store.write.mockImplementation(async (reference, raw) => {
      await write(reference, raw);
      if ((JSON.parse(raw) as AliyunOAuthSession).refreshToken === ROTATED_REFRESH)
        throw new Error("fixture-fsync-failed");
    });
    transport.mockResolvedValueOnce(tokenResponse());
    await expect(instance.provider.getCredential()).rejects.toThrow("fixture-fsync-failed");
    expect(instance.saved()).toMatchObject({
      refreshToken: ROTATED_REFRESH,
      refreshPending: false,
    });
    expect(transport).toHaveBeenCalledTimes(1);
    instance.store.write.mockImplementation(write);
    const next = createOpenApiCredentialProvider(instance.sources, deps, {
      store: instance.store,
      directory: isolation.configDir,
    });
    transport.mockResolvedValueOnce(stsResponse());
    await expect(next.getCredential()).resolves.toMatchObject(sts());
    expect(transport).toHaveBeenCalledTimes(2);
    expect(endpointUrl(transport.mock.calls[1]![0])).toMatch(/\/v1\/exchange$/);
  });

  test("a transient commit failure writes the same rotated RT again before exchanging STS", async () => {
    const instance = await setup({ oauthSession: session({ accessTokenExpiresAt: NOW }) });
    const write = instance.store.write.getMockImplementation()!;
    instance.store.write.mockImplementationOnce(write).mockRejectedValueOnce(new Error("busy"));
    transport.mockImplementation(async (endpoint) => {
      if (endpointUrl(endpoint).endsWith("/v1/token")) return tokenResponse();
      expect(instance.saved()).toMatchObject({
        refreshToken: ROTATED_REFRESH,
        refreshPending: false,
      });
      return stsResponse();
    });

    await instance.provider.getCredential();
    expect(
      transport.mock.calls.map(([endpoint]) => new URL(endpointUrl(endpoint)).pathname),
    ).toEqual(["/v1/token", "/v1/exchange"]);
    expect(instance.store.write.mock.calls[2]).toEqual(instance.store.write.mock.calls[1]);
  });

  test("cancellation before sending OAuth refresh clears the unused pending marker", async () => {
    const instance = await setup({ oauthSession: session({ accessTokenExpiresAt: NOW }) });
    const controller = new AbortController();
    const provider = createOpenApiCredentialProvider(
      instance.sources,
      { ...deps, signal: controller.signal },
      { store: instance.store, directory: isolation.configDir },
    );
    const write = instance.store.write.getMockImplementation()!;
    instance.store.write.mockImplementationOnce(async (reference, raw) => {
      await write(reference, raw);
      expect(instance.saved().refreshPending).toBe(true);
      controller.abort();
    });

    await expect(provider.getCredential()).rejects.toMatchObject({ name: "AbortError" });
    expect(transport).not.toHaveBeenCalled();
    expect(instance.saved()).toMatchObject({ refreshToken: REFRESH });
    expect(instance.saved().refreshPending).toBeUndefined();
    transport.mockResolvedValueOnce(tokenResponse()).mockResolvedValueOnce(stsResponse());
    await instance.provider.getCredential();
    expect(transport).toHaveBeenCalledTimes(2);
  });

  test("failure to save pending marker sends no refresh or business request", async () => {
    const instance = await setup({ oauthSession: session({ accessTokenExpiresAt: NOW }) });
    instance.store.write.mockRejectedValue(new Error("fixture-pending-save-failed"));
    await expect(instance.provider.getCredential()).rejects.toThrow("fixture-pending-save-failed");
    expect(instance.saved().refreshPending).toBeUndefined();
    expect(transport).not.toHaveBeenCalled();
  });

  test("preexisting pending state rejects even otherwise-valid STS", async () => {
    const instance = await setup({ oauthSession: session({ refreshPending: true, sts: sts() }) });
    await expect(instance.provider.getCredential()).rejects.toBeInstanceOf(CredentialError);
    expect(instance.store.write).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  test.each(
    [
      undefined,
      "not-json",
      "null",
      "[]",
      "{}",
      JSON.stringify(session({ accessTokenExpiresAt: Infinity })),
      JSON.stringify(session({ sts: { ...sts(), securityToken: "" } })),
    ].map((raw) => ({ raw })),
  )("missing or corrupt opaque session $raw fails before requests", async ({ raw }) => {
    const instance = await setup();
    if (raw === undefined) instance.values.clear();
    else instance.values.set(REFERENCE, raw);
    await expect(instance.provider.getCredential()).rejects.toBeInstanceOf(CredentialError);
    expect(transport).not.toHaveBeenCalled();
    expect(instance.store.write).not.toHaveBeenCalled();
  });
});

describe("Console cache and endpoint isolation", () => {
  test("OAuth shares a Console token across workspaces without sharing the request switchAgent", async () => {
    const instance = await setup();
    const target = instance.provider.resolveConsoleTarget(TARGET);
    const credential: ConsoleCredential = {
      ...target,
      token: "fixture-console-token",
      method: "aliyun-oauth",
      sessionRef: REFERENCE,
      configurationFingerprint: oauthConfigurationFingerprint(profile()),
      expiresAt: NOW + 3600_000,
      source: "config",
    };
    await instance.provider.saveConsoleCredential(credential);
    await instance.provider.saveConsoleCredential({
      ...credential,
      token: "fixture-agent-console-token",
      switchAgent: 7,
    });
    const latest = { ...credential, token: "fixture-agent-console-token" };
    expect(await instance.provider.getConsoleCredential(TARGET)).toEqual(latest);
    for (const switchAgent of [0, 7, 8]) {
      expect(await instance.provider.getConsoleCredential({ ...TARGET, switchAgent })).toEqual({
        ...latest,
        switchAgent,
      });
    }
    const recreated = createOpenApiCredentialProvider(instance.sources, deps, {
      store: instance.store,
      directory: isolation.configDir,
    });
    expect(await recreated.getConsoleCredential(TARGET)).toEqual(latest);
    expect(Object.keys(instance.saved().consoleTokens!)).toHaveLength(1);
    expect(transport).not.toHaveBeenCalled();
    expectNoPlaintextConfig(await configText());
  });

  test.each([
    { ...TARGET, region: "cn-shanghai" },
    { ...TARGET, site: "international" as const },
    { ...TARGET, gateway: "https://different-console.example.test" },
  ])("rejects mismatched Console target %j without reading secrets", async (target) => {
    const instance = await setup();
    expect(() => instance.provider.resolveConsoleTarget(target)).toThrow(UsageError);
    await expect(instance.provider.getConsoleCredential(target)).rejects.toBeInstanceOf(UsageError);
    await expect(
      instance.provider.saveConsoleCredential({
        ...target,
        token: "fixture-console-token",
        method: "aliyun-oauth",
        sessionRef: REFERENCE,
        configurationFingerprint: oauthConfigurationFingerprint(profile()),
        source: "config",
      }),
    ).rejects.toBeInstanceOf(UsageError);
    expect(instance.store.read).not.toHaveBeenCalled();
    expect(instance.store.write).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  test("international Profile 匹配国际 Console 目标，站点进入配置指纹", async () => {
    const intlProfile = profile({
      console_site: "international",
      console_region: "ap-southeast-1",
    });
    const instance = await setup({ file: { aliyun_oauth: intlProfile } });
    const target = { region: "ap-southeast-1", site: "international" as const };
    expect(instance.provider.resolveConsoleTarget(target)).toEqual({
      ...target,
      gateway: intlProfile.console_gateway,
    });
    expect(() => instance.provider.resolveConsoleTarget(TARGET)).toThrow(UsageError);
    expect(oauthConfigurationFingerprint(intlProfile)).not.toBe(
      oauthConfigurationFingerprint(profile()),
    );
  });

  test("console_site 变更后旧指纹会话失效，需要重新登录", async () => {
    const instance = await setup();
    await instance.provider.saveConsoleCredential({
      ...TARGET,
      token: "fixture-console-token",
      method: "aliyun-oauth",
      sessionRef: REFERENCE,
      configurationFingerprint: oauthConfigurationFingerprint(profile()),
      source: "config",
    });
    await writeConfigFile({
      aliyun_oauth: profile({
        console_site: "international",
        console_region: "ap-southeast-1",
      }),
    });
    await expect(
      instance.provider.getConsoleCredential({
        region: "ap-southeast-1",
        site: "international",
      }),
    ).rejects.toBeInstanceOf(CredentialError);
  });

  test("reuses the legacy default cache across workspaces and replaces conflicting legacy tokens on exchange", async () => {
    const oldKey = (agent: number | null) =>
      JSON.stringify([TARGET.region, TARGET.site, agent, profile().console_gateway]);
    const legacy = { [oldKey(null)]: { token: "default-token" } };
    const single = await setup({ oauthSession: session({ consoleTokens: legacy }) });
    await expect(
      single.provider.getConsoleCredential({ ...TARGET, switchAgent: 77 }),
    ).resolves.toMatchObject({
      token: "default-token",
      switchAgent: 77,
    });
    const mixed = await setup({
      oauthSession: session({
        consoleTokens: {
          ...legacy,
          [oldKey(77)]: { token: "legacy-agent-token" },
        },
      }),
    });
    expect(await mixed.provider.getConsoleCredential(TARGET)).toBeUndefined();
    await mixed.provider.saveConsoleCredential({
      ...TARGET,
      switchAgent: 77,
      token: "new-token",
      method: "aliyun-oauth",
      sessionRef: REFERENCE,
      configurationFingerprint: oauthConfigurationFingerprint(profile()),
      source: "config",
    });
    expect(mixed.saved().consoleTokens).toEqual({ [oldKey(null)]: { token: "new-token" } });
  });

  test("cache keys distinguish gateway, region and site but ignore workspace selection", () => {
    const targets = [
      TARGET,
      { ...TARGET, gateway: profile().console_gateway },
      { ...TARGET, region: "cn-shanghai" },
      { ...TARGET, site: "international" as const },
    ];
    expect(new Set(targets.map(consoleCredentialKey)).size).toBe(targets.length);
    for (const switchAgent of [0, 1])
      expect(consoleCredentialKey({ ...TARGET, switchAgent })).toBe(consoleCredentialKey(TARGET));
  });

  test("changing explicit gateway on the same session cannot reuse tokens from the old gateway", async () => {
    const instance = await setup();
    await instance.provider.saveConsoleCredential({
      ...TARGET,
      token: "fixture-console-token",
      method: "aliyun-oauth",
      sessionRef: REFERENCE,
      configurationFingerprint: oauthConfigurationFingerprint(profile()),
      source: "config",
    });
    await writeConfigFile({
      aliyun_oauth: profile({ console_gateway: "https://other-console.example.test" }),
    });
    await expect(instance.provider.getConsoleCredential(TARGET)).rejects.toBeInstanceOf(
      CredentialError,
    );
    expect(instance.provider.resolveConsoleTarget(TARGET).gateway).toBe(
      "https://other-console.example.test",
    );
  });

  test.each([30_001, 30_000, 0])(
    "Console cached expiry %i ms returns only a valid token and never writes plaintext",
    async (remaining) => {
      const instance = await setup();
      await instance.provider.saveConsoleCredential({
        ...TARGET,
        token: "fixture-console-token",
        expiresAt: NOW + remaining,
        method: "aliyun-oauth",
        sessionRef: REFERENCE,
        configurationFingerprint: oauthConfigurationFingerprint(profile()),
        source: "config",
      });
      const before = await configText();
      const credential = await instance.provider.getConsoleCredential(TARGET);
      expect(credential?.token).toBe(remaining > 30_000 ? "fixture-console-token" : undefined);
      expect(await configText()).toBe(before);
      expectNoPlaintextConfig(before);
      expect(transport).not.toHaveBeenCalled();
    },
  );

  test("unexpired Console token becomes unavailable when injected time enters safety margin", async () => {
    const instance = await setup();
    await instance.provider.saveConsoleCredential({
      ...TARGET,
      token: "fixture-console-token",
      expiresAt: NOW + 60_000,
      method: "aliyun-oauth",
      sessionRef: REFERENCE,
      configurationFingerprint: oauthConfigurationFingerprint(profile()),
      source: "config",
    });
    expect(await instance.provider.getConsoleCredential(TARGET)).toBeDefined();
    clock += 30_000;
    expect(await instance.provider.getConsoleCredential(TARGET)).toBeUndefined();
    expectNoPlaintextConfig(await configText());
  });

  test("doctor peek returns an expired Console token without making it requestable", async () => {
    const instance = await setup();
    await instance.provider.saveConsoleCredential({
      ...TARGET,
      token: "fixture-expired-console-token",
      expiresAt: NOW - 1,
      method: "aliyun-oauth",
      sessionRef: REFERENCE,
      configurationFingerprint: oauthConfigurationFingerprint(profile()),
      source: "config",
    });
    await expect(instance.provider.peekConsoleCredential?.(TARGET)).resolves.toMatchObject({
      token: "fixture-expired-console-token",
      expiresAt: NOW - 1,
    });
    expect(await instance.provider.getConsoleCredential(TARGET)).toBeUndefined();
  });

  test.each(["{broken", "{}", undefined])(
    "Console session %s preserves ordinary fallback and reports diagnostic state",
    async (stored) => {
      const instance = await setup();
      if (stored === undefined) instance.values.delete(REFERENCE);
      else instance.values.set(REFERENCE, stored);
      const settings = buildSettings(instance.sources);
      const client = new Client({
        identity: deps.identity,
        settings,
        baseUrl: "https://dashscope.aliyuncs.com",
        openApiProvider: instance.provider,
      });
      const peek = await client.peekConsoleCredential();
      expect(peek.state).toBe(stored === undefined ? "absent" : "indeterminate");

      await expect(instance.provider.getConsoleCredential(TARGET)).rejects.toMatchObject({
        reason: "missing-aliyun-session",
      });

      const fallback = new Error("fallback renewal reached");
      const renew = vi.fn(async () => {
        throw fallback;
      });
      const ordinary = new ConsoleSession({
        identity: deps.identity,
        settings,
        openApiProvider: instance.provider,
        resolveConsoleOpenApiCredential: renew,
      });
      await expect(ordinary.prepare()).rejects.toBe(fallback);
      expect(renew).toHaveBeenCalledTimes(1);
      expect(transport).not.toHaveBeenCalled();
    },
  );

  test("separate providers write a single Console token under the real session lock", async () => {
    const instance = await setup();
    const second = createOpenApiCredentialProvider(instance.sources, deps, {
      store: instance.store,
      directory: isolation.configDir,
    });
    await Promise.all([
      instance.provider.saveConsoleCredential({
        ...TARGET,
        token: "fixture-console-token",
        method: "aliyun-oauth",
        sessionRef: REFERENCE,
        configurationFingerprint: oauthConfigurationFingerprint(profile()),
        source: "config",
      }),
      second.saveConsoleCredential({
        ...TARGET,
        switchAgent: 7,
        token: "fixture-agent-token",
        method: "aliyun-oauth",
        sessionRef: REFERENCE,
        configurationFingerprint: oauthConfigurationFingerprint(profile()),
        source: "config",
      }),
    ]);
    expect(Object.keys(instance.saved().consoleTokens!)).toHaveLength(1);
  });

  test("temporary static credentials and their derived Console token never persist into OAuth storage", async () => {
    const instance = await setup({
      file: {},
      env: {
        BAILIAN_ACCESS_KEY_ID: "fixture-temp-id",
        BAILIAN_ACCESS_KEY_SECRET: "fixture-temp-secret",
        BAILIAN_SECURITY_TOKEN: "fixture-temp-token",
      },
    });
    const before = await configText();
    await instance.provider.getCredential("console");
    await instance.provider.saveConsoleCredential({
      ...TARGET,
      token: "fixture-console-token",
      source: "env",
    });
    expect(await instance.provider.getConsoleCredential(TARGET)).toBeUndefined();
    expect(instance.store.read).not.toHaveBeenCalled();
    expect(instance.store.write).not.toHaveBeenCalled();
    expect(await configText()).toBe(before);
  });

  test("routes ModelStudio/BailianControl only to explicit profile hosts, leaving unknown hosts alone", async () => {
    const instance = await setup({ oauthSession: session({ sts: sts() }) });
    const credential = await instance.provider.getCredential();
    expect(instance.provider.resolveHost("modelstudio.aliyuncs.com", credential)).toBe(
      profile().modelstudio_host,
    );
    expect(
      instance.provider.resolveHost("modelstudio.cn-beijing.aliyuncs.com", credential, "console"),
    ).toBe(profile().modelstudio_host);
    expect(instance.provider.resolveHost("bailiancontrol.aliyuncs.com", credential)).toBe(
      profile().bailiancontrol_host,
    );
    expect(
      instance.provider.resolveHost("bailiancontrol.cn-beijing.aliyuncs.com", credential),
    ).toBe(profile().bailiancontrol_host);
    expect(instance.provider.resolveHost("unknown.example.test", credential)).toBe(
      "unknown.example.test",
    );
  });

  test("BailianControl without an explicit host fails locally instead of guessing endpoints", async () => {
    const instance = await setup({
      file: { aliyun_oauth: profile({ bailiancontrol_host: undefined }) },
    });
    expect(() => instance.provider.resolveHost("bailiancontrol.aliyuncs.com")).toThrow(UsageError);
    expect(transport).not.toHaveBeenCalled();
  });

  test.each([
    { flags: { accessKeyId: "fixture-override-id", accessKeySecret: "fixture-override-secret" } },
    {
      env: {
        BAILIAN_ACCESS_KEY_ID: "fixture-override-id",
        BAILIAN_ACCESS_KEY_SECRET: "fixture-override-secret",
      },
    },
  ])(
    "static overrides use ordinary OpenAPI and Console routes for an OAuth Profile (%#)",
    async (overrides) => {
      const instance = await setup({
        ...overrides,
        file: { aliyun_oauth: profile({ bailiancontrol_host: undefined }) },
      });
      const provider = bindOpenApiConsoleCredentials(instance.provider);
      const host = "bailiancontrol.cn-beijing.aliyuncs.com";
      const client = new Client({
        identity: deps.identity,
        settings: buildSettings(instance.sources),
        baseUrl: "https://dashscope.aliyuncs.com",
        openApiProvider: provider,
      });
      expect(client.resolveOpenApiHost(host)).toBe(host);
      expect(provider.resolveConsoleTarget(TARGET)).toEqual(TARGET);
      expect(provider.resolveHost("modelstudio.aliyuncs.com")).toBe("modelstudio.aliyuncs.com");
      expect(transport).not.toHaveBeenCalled();
      transport.mockResolvedValueOnce(json({ Success: true }));
      await client.openApiJson({
        host,
        path: "/readonly",
        action: "ListFixture",
        version: "2026-01-01",
        method: "GET",
      });
      const [endpoint, options] = transport.mock.calls[0]!;
      expect(endpoint).toBe(`https://${host}/readonly`);
      expect(new Headers(options?.headers).get("authorization")).toContain(
        "Credential=fixture-override-id",
      );
      expect(instance.store.read).not.toHaveBeenCalled();
    },
  );
});

function openApiConsoleClient(instance: Awaited<ReturnType<typeof setup>>) {
  const provider = bindOpenApiConsoleCredentials(instance.provider);
  return new Client({
    identity: deps.identity,
    settings: buildSettings(instance.sources),
    baseUrl: "https://dashscope.aliyuncs.com",
    openApiProvider: provider,
    resolveConsoleOpenApiCredential: () => provider.getCredential(),
  });
}

test("OpenAPI exchange restores a missing Console login for the next command", async () => {
  const instance = await setup({
    file: { aliyun_oauth: profile({ console_enabled: false }) },
    oauthSession: session({ sts: sts() }),
  });
  transport.mockResolvedValueOnce(json({ cliAccessToken: "restored-console" }));
  const client = openApiConsoleClient(instance);
  expect((await client.prepareConsoleCredential()).token).toBe("restored-console");
  const file = readConfigFile();
  expect(file.aliyun_oauth).toMatchObject({ console_enabled: true, openapi_enabled: true });
  expect(await configText()).not.toContain("restored-console");
  const next = createOpenApiCredentialProvider({ ...instance.sources, file }, deps, {
    store: instance.store,
    directory: isolation.configDir,
  });
  expect((await next.getConsoleCredential(TARGET))?.token).toBe("restored-console");
  expect(transport).toHaveBeenCalledTimes(1);
});

test("restoring Console never switches sites to match an OpenAPI login", async () => {
  const instance = await setup({
    file: {
      console_site: "domestic",
      console_region: "cn-beijing",
      aliyun_oauth: profile({
        console_site: "international",
        console_region: "ap-southeast-1",
        console_enabled: false,
      }),
    },
    oauthSession: session({ sts: sts() }),
  });
  await expect(openApiConsoleClient(instance).prepareConsoleCredential()).rejects.toThrow(
    "separate profile",
  );
  expect(transport).not.toHaveBeenCalled();
  expect(instance.store.write).not.toHaveBeenCalled();
  expect(readConfigFile().aliyun_oauth?.console_enabled).toBe(false);
});

test("failed OAuth storage leaves Console signed out", async () => {
  const instance = await setup({
    file: { aliyun_oauth: profile({ console_enabled: false }) },
    oauthSession: session({ sts: sts() }),
  });
  instance.store.write.mockRejectedValueOnce(new Error("storage unavailable"));
  transport.mockResolvedValueOnce(json({ cliAccessToken: "not-saved" }));
  await expect(openApiConsoleClient(instance).prepareConsoleCredential()).rejects.toThrow(
    "storage unavailable",
  );
  expect(readConfigFile().aliyun_oauth?.console_enabled).toBe(false);
});

test.each([true, false])(
  "OpenAPI-bound OAuth keeps a separate Console login (Console enabled: %s)",
  async (enabled) => {
    const instance = await setup({
      file: { aliyun_oauth: profile({ console_enabled: enabled }), access_token: "separate-login" },
      oauthSession: session({ sts: sts() }),
    });
    transport.mockResolvedValueOnce(json({ cliAccessToken: "oauth-console" }));
    const client = openApiConsoleClient(instance);
    expect((await client.prepareConsoleCredential()).token).toBe("oauth-console");
    expect((await client.prepareConsoleCredential()).token).toBe("oauth-console");
    expect(transport).toHaveBeenCalledTimes(1);
    expect(readConfigFile().access_token).toBe("separate-login");
    expect(readConfigFile().aliyun_oauth?.console_enabled).toBe(enabled);
    expect(Object.values(instance.saved().consoleTokens ?? {})).toEqual(
      enabled ? [{ token: "oauth-console" }] : [],
    );
  },
);

describe("Console retry identity pinning", () => {
  const expired = () =>
    json({ data: { success: false, errorCode: "BailianGateway.Login.NotLogined" } });
  const success = { data: { success: true } };

  async function setupConsoleRetry() {
    const current = profile();
    const key = consoleCredentialKey({ ...TARGET, gateway: current.console_gateway });
    const instance = await setup({
      oauthSession: session({
        sts: sts(),
        consoleTokens: { [key]: { token: "fixture-console-token" } },
      }),
    });
    const createClient = () =>
      new Client({
        identity: deps.identity,
        settings: buildSettings(instance.sources),
        baseUrl: "https://dashscope.aliyuncs.com",
        openApiProvider: instance.provider,
        resolveConsoleOpenApiCredential: () => instance.provider.getCredential("console"),
      });
    return { ...instance, client: createClient(), createClient, key };
  }

  test.each([true, false])(
    "a read-only OAuth call retries exactly once, success: %s",
    async (valid) => {
      const instance = await setupConsoleRetry();
      transport
        .mockResolvedValueOnce(expired())
        .mockResolvedValueOnce(json({ cliAccessToken: "renewed" }))
        .mockResolvedValueOnce(valid ? json(success) : expired());

      const request = instance.client
        .withConsoleSwitchAgent(77)
        .console("fixture.read", {}, { readOnly: true });
      if (valid) await expect(request).resolves.toEqual(success);
      else await expect(request).rejects.toMatchObject({ reason: "expired-console-session" });
      expect(transport).toHaveBeenCalledTimes(3);
      expect(instance.saved().consoleTokens?.[instance.key]?.token).toBe("renewed");
      const [original, retried] = [transport.mock.calls[0]!, transport.mock.calls[2]!];
      expect(
        [original, retried].map(([, init]) => new Headers(init?.headers).get("authorization")),
      ).toEqual(["Bearer fixture-console-token", "Bearer renewed"]);
      expect(formBody(original[1]).toString()).toEqual(formBody(retried[1]).toString());
    },
  );

  test("a read-only call renews a token already rejected by the same client without resending it", async () => {
    const instance = await setupConsoleRetry();
    transport
      .mockResolvedValueOnce(expired())
      .mockResolvedValueOnce(json({ cliAccessToken: "renewed" }))
      .mockResolvedValueOnce(json(success));

    await expect(instance.client.console("fixture.write", {})).rejects.toMatchObject({
      reason: "expired-console-session",
    });
    await expect(instance.client.console("fixture.read", {}, { readOnly: true })).resolves.toEqual(
      success,
    );
    expect(transport).toHaveBeenCalledTimes(3);
    expect(new Headers(transport.mock.calls[2]![1]?.headers).get("authorization")).toBe(
      "Bearer renewed",
    );
  });

  test("a read-only retry cannot fall back to a static signer when the OAuth session is unusable", async () => {
    const instance = await setupConsoleRetry();
    await writeConfigFile({
      ...readConfigFile(),
      access_key_id: "other",
      access_key_secret: "other",
    });
    instance.values.set(REFERENCE, JSON.stringify({ ...instance.saved(), refreshPending: true }));
    transport.mockResolvedValueOnce(expired());

    await expect(
      instance.client.console("fixture.read", {}, { readOnly: true }),
    ).rejects.toMatchObject({
      reason: "aliyun-refresh-uncertain",
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  test("OAuth shares rejection and renewal across workspaces without replaying the failed command", async () => {
    const instance = await setupConsoleRetry();
    await instance.client.prepareConsoleCredential();
    transport
      .mockResolvedValueOnce(json(success))
      .mockResolvedValueOnce(expired())
      .mockResolvedValueOnce(json({ cliAccessToken: "renewed" }))
      .mockResolvedValueOnce(json(success))
      .mockResolvedValueOnce(json(success))
      .mockResolvedValueOnce(json(success));
    await instance.client.console("fixture.read", {});
    await expect(
      instance.client.withConsoleSwitchAgent(77).console("fixture.read", {}),
    ).rejects.toMatchObject({
      reason: "expired-console-session",
    });
    await expect(instance.client.console("fixture.read", {})).rejects.toMatchObject({
      reason: "expired-console-session",
    });
    await instance.createClient().withConsoleSwitchAgent(88).console("fixture.read", {});
    await instance.createClient().withConsoleSwitchAgent(77).console("fixture.read", {});
    await instance.client.console("fixture.read", {});
    expect(transport).toHaveBeenCalledTimes(6);
    const gateway = transport.mock.calls.filter(([input]) =>
      endpointUrl(input).includes("/cli/api.json"),
    );
    expect(gateway.map(([, init]) => new Headers(init?.headers).get("authorization"))).toEqual([
      "Bearer fixture-console-token",
      "Bearer fixture-console-token",
      "Bearer renewed",
      "Bearer renewed",
      "Bearer renewed",
    ]);
    expect(
      gateway.map(
        ([, init]) => JSON.parse(formBody(init).get("params")!).Data.cornerstoneParam.switchAgent,
      ),
    ).toEqual([undefined, 77, 88, 77, undefined]);
    expect(Object.keys(instance.saved().consoleTokens!)).toHaveLength(1);
  });

  test("changing workspace does not bypass an OAuth Console exchange cooldown", async () => {
    const instance = await setup({ oauthSession: session({ sts: sts() }) });
    const createClient = () =>
      new Client({
        identity: deps.identity,
        settings: buildSettings(instance.sources),
        baseUrl: "https://dashscope.aliyuncs.com",
        openApiProvider: instance.provider,
        resolveConsoleOpenApiCredential: () => instance.provider.getCredential("console"),
      });
    transport.mockResolvedValue(
      new Response("limited", { status: 429, headers: { "Retry-After": "3600" } }),
    );
    await expect(
      createClient().withConsoleSwitchAgent(77).prepareConsoleCredential(),
    ).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(1);
    await expect(createClient().prepareConsoleCredential()).rejects.toThrow(/Retry in/);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  test("concurrent OAuth providers in different workspaces issue a single token", async () => {
    const instance = await setup({ oauthSession: session({ sts: sts() }) });
    const clients = [
      instance.provider,
      createOpenApiCredentialProvider(instance.sources, deps, {
        store: instance.store,
        directory: isolation.configDir,
      }),
    ].map(
      (provider) =>
        new Client({
          identity: deps.identity,
          settings: buildSettings(instance.sources),
          baseUrl: "https://dashscope.aliyuncs.com",
          openApiProvider: provider,
          resolveConsoleOpenApiCredential: () => provider.getCredential("console"),
        }),
    );
    transport.mockImplementation(async () => json({ cliAccessToken: "shared" }));
    const credentials = await Promise.all([
      clients[0]!.prepareConsoleCredential(),
      clients[1]!.withConsoleSwitchAgent(77).prepareConsoleCredential(),
    ]);
    expect(credentials.map(({ switchAgent }) => switchAgent)).toEqual([undefined, 77]);
    expect(credentials.map(({ token }) => token)).toEqual(["shared", "shared"]);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  test.each(["new OAuth session", "static credentials"] as const)(
    "does not exchange or replay under %s after the original token expires",
    async (replacement) => {
      const instance = await setupConsoleRetry();
      transport.mockImplementationOnce(async () => {
        if (replacement === "new OAuth session")
          await instance.auth.loginAliyun(profile(), session({ sts: sts() }));
        else
          await instance.auth.login({
            access_token: "fixture-static-console",
            access_key_id: "fixture-static-id",
            access_key_secret: "fixture-static-secret",
          });
        return expired();
      });
      // Relogin best-effort revokes the previous RT as a second transport call.
      const revokeCalls = replacement === "new OAuth session" ? 1 : 0;
      if (revokeCalls) transport.mockResolvedValueOnce(new Response(null, { status: 204 }));
      await expect(instance.client.console("fixture.readOnly", {})).rejects.toBeInstanceOf(
        CredentialError,
      );
      expect(transport).toHaveBeenCalledTimes(1 + revokeCalls);
      expect(instance.store.read.mock.calls).toEqual(
        Array.from({ length: 1 + revokeCalls }, () => [REFERENCE]),
      );
    },
  );

  test("checks the fingerprint before the next business call when OAuth endpoints change during issuance", async () => {
    const instance = await setupConsoleRetry();
    transport.mockResolvedValueOnce(expired()).mockImplementationOnce(async () => {
      await writeConfigFile({
        aliyun_oauth: profile({ modelstudio_host: "changed-modelstudio.example.test" }),
      });
      return json({ cliAccessToken: "fixture-unused-token" });
    });
    await expect(instance.client.console("fixture.readOnly", {})).rejects.toBeInstanceOf(
      CredentialError,
    );
    await expect(instance.createClient().console("fixture.nextRead", {})).rejects.toBeInstanceOf(
      CredentialError,
    );
    expect(transport).toHaveBeenCalledTimes(2);
    expect(instance.store.write).not.toHaveBeenCalled();
  });

  test("a late expiry cannot replay through a replacement token loaded by another request", async () => {
    const instance = await setupConsoleRetry();
    const firstStarted = deferred<void>();
    const firstResponse = deferred<Response>();
    transport
      .mockImplementationOnce(() => {
        firstStarted.resolve();
        return firstResponse.promise;
      })
      .mockImplementationOnce(async (input) =>
        endpointUrl(input).endsWith("/v1/revoke")
          ? new Response(null, { status: 204 })
          : json(success),
      )
      .mockResolvedValueOnce(json(success));
    const pending = expect(instance.client.console("fixture.firstRead", {})).rejects.toMatchObject({
      reason: "expired-console-session",
    });
    await firstStarted.promise;
    try {
      await instance.auth.loginAliyun(
        profile(),
        session({
          sts: sts(),
          consoleTokens: { [instance.key]: { token: "fixture-replacement-console" } },
        }),
      );
      await expect(instance.client.console("fixture.nextRead", {})).rejects.toMatchObject({
        reason: "changed-openapi-identity",
      });
    } finally {
      firstResponse.resolve(expired());
      await pending;
    }
    expect(transport).toHaveBeenCalledTimes(2);
  });

  test("the next call exchanges before sending under the same OAuth session", async () => {
    const instance = await setupConsoleRetry();
    transport
      .mockResolvedValueOnce(expired())
      .mockResolvedValueOnce(json({ cliAccessToken: "fixture-refreshed-console" }))
      .mockResolvedValueOnce(json(success));
    await expect(instance.client.console("fixture.readOnly", {})).rejects.toMatchObject({
      reason: "expired-console-session",
    });
    await expect(instance.client.console("fixture.sameCommand", {})).rejects.toMatchObject({
      reason: "expired-console-session",
    });
    expect(transport).toHaveBeenCalledTimes(1);
    await expect(instance.createClient().console("fixture.readOnly", {})).resolves.toEqual(success);
    expect(transport).toHaveBeenCalledTimes(3);
    expect(transport.mock.calls[2]?.[0]).toBe(transport.mock.calls[0]?.[0]);
    expect(instance.saved().consoleTokens?.[instance.key]?.token).toBe("fixture-refreshed-console");
  });
});

describe("credential and configuration lock recovery", () => {
  test.each(["", '{"pid":', JSON.stringify({ pid: process.pid, id: REFERENCE })])(
    "does not remove or bypass a legacy lock file %j",
    async (record) => {
      const path = join(isolation.configDir, "config.json.lock");
      await writeFile(path, record);
      await writeFile(`${path}.recovery`, "");
      const operation = vi.fn(async () => true);
      const entries = (await readdir(isolation.configDir)).sort();
      await expect(withFileLock(path, operation, 500)).rejects.toMatchObject({
        message: expect.stringContaining(path),
        hint: expect.stringContaining("Stop older CLI processes"),
      });
      expect(operation).not.toHaveBeenCalled();
      expect(await readFile(path, "utf8")).toBe(record);
      expect((await readdir(isolation.configDir)).sort()).toEqual(entries);
    },
  );

  test.each(["empty", "dead owner"] as const)(
    "recovers a lock directory left with %s",
    async (state) => {
      const path = join(isolation.configDir, "config.json.lock");
      await mkdir(path);
      if (state === "dead owner") {
        const pid = 987654;
        await writeFile(join(path, `owner-${pid}-${REFERENCE}`), "");
        const kill = process.kill.bind(process);
        vi.spyOn(process, "kill").mockImplementation((target, signal) => {
          if (target === pid && signal === 0)
            throw Object.assign(new Error("No such process"), { code: "ESRCH" });
          return kill(target, signal);
        });
      }
      await expect(withFileLock(path, async () => true, 500)).resolves.toBe(true);
      await expect(readdir(path)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  test("a refresh waiter outlasts a slow lock holder when the operation timeout is large", async () => {
    vi.useFakeTimers();
    try {
      deps.timeout = 300;
      const instance = await setup({ oauthSession: session() });
      transport.mockResolvedValue(stsResponse());
      const entered = deferred<void>();
      const release = deferred<void>();
      const holder = withFileLock(
        oauthSessionLockPath(isolation.configDir, REFERENCE),
        async () => {
          entered.resolve();
          await release.promise;
        },
      );
      await entered.promise;
      let settled = false;
      const outcome = instance.provider.getCredential().then(
        (credential) => {
          settled = true;
          return credential;
        },
        (error: unknown) => {
          settled = true;
          throw error;
        },
      );
      await vi.advanceTimersByTimeAsync(31_000);
      expect(settled).toBe(false);
      release.resolve();
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await outcome).accessKeyId).toBe(sts().accessKeyId);
      await holder;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Profile references, login and domain-specific logout", () => {
  test("the default file store survives new providers, persists rotated tokens and removes only the session on logout", async () => {
    const configPath = join(isolation.configDir, "config.json");
    const sources: ResolutionSources = { flags: {}, env: {}, file: {}, configPath };
    const auth = makeAuthStore(sources, deps);
    await writeConfigFile({ api_key: MODEL_KEY });
    await auth.loginAliyun(profile(), session({ accessTokenExpiresAt: NOW, sts: sts(NOW) }));

    const file = readConfigFile(undefined, configPath);
    const metadata = file.aliyun_oauth!;
    const sessionPath = join(isolation.configDir, "oauth", `${metadata.session_ref}.json`);
    expect(JSON.parse(await readFile(sessionPath, "utf8"))).toMatchObject({
      reference: metadata.session_ref,
      session: { accessToken: ACCESS, refreshToken: REFRESH },
    });
    expectNoPlaintextConfig(await configText());
    const provider = createOpenApiCredentialProvider({ ...sources, file }, deps);
    transport
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(stsResponse())
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await provider.getCredential()).toMatchObject({
      method: "aliyun-oauth",
      expiresAt: NOW + 3600_000,
    });
    expect(JSON.parse(await readFile(sessionPath, "utf8"))).toMatchObject({
      session: { refreshToken: ROTATED_REFRESH, refreshPending: false },
    });
    expectNoPlaintextConfig(await configText());
    expect(await makeAuthStore(sources, deps).logout("aliyun")).toBe(true);
    expect(transport.mock.calls.map(([input]) => new URL(endpointUrl(input)).pathname)).toEqual([
      "/v1/token",
      "/v1/exchange",
      "/v1/revoke",
    ]);
    expect(formBody(transport.mock.calls[2]?.[1]).get("token")).toBe(ROTATED_REFRESH);
    await expect(readFile(sessionPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(readConfigFile()).toEqual({
      api_key: MODEL_KEY,
      console_region: "cn-beijing",
      console_site: "domestic",
    });
  });

  test("named login stores only metadata, activates selected profile and preserves model key and other profiles", async () => {
    await writeConfigFile({ api_key: MODEL_KEY });
    const instance = await setup({ file: {}, configName: "work", flags: { config: "work" } });
    await instance.auth.loginAliyun(profile(), session({ sts: sts() }));
    const named = readConfigFile("work").aliyun_oauth!;
    expect(named.session_ref).toMatch(
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    );
    expect(named.session_ref).not.toBe(REFERENCE);
    expect(instance.values.get(named.session_ref)).toBe(JSON.stringify(session({ sts: sts() })));
    expect(readConfigProfiles().active).toBe("work");
    expect(readConfigFile().api_key).toBe(MODEL_KEY);
    expect(readConfigFile("work")).toMatchObject({
      console_region: "cn-beijing",
      console_site: "domestic",
    });
    expectNoPlaintextConfig(await configText());
  });

  test("secure login write failure leaves previous metadata and session untouched", async () => {
    const instance = await setup();
    const before = await configText();
    instance.store.write.mockRejectedValue(new Error("fixture-login-storage-failed"));
    await expect(instance.auth.loginAliyun(profile(), session())).rejects.toThrow(
      "fixture-login-storage-failed",
    );
    expect(await configText()).toBe(before);
    expect(instance.saved()).toEqual(session());
    expect(instance.store.remove).not.toHaveBeenCalled();
  });

  test("a config lock cleanup failure after login does not delete the committed session", async () => {
    const instance = await setup();
    const lockPath = `${instance.sources.configPath!}.lock`;
    const removeDirectory = files.rmdir;
    const cleanup = vi.spyOn(files, "rmdir").mockImplementation(async (...args) => {
      if (args[0] === lockPath)
        throw Object.assign(new Error("Cannot remove lock directory"), { code: "EACCES" });
      return removeDirectory(...args);
    });
    syncBuiltinESMExports();
    try {
      await instance.auth.loginAliyun(profile(), session());
      expect(cleanup).toHaveBeenCalledWith(lockPath);
      const reference = readConfigFile().aliyun_oauth!.session_ref;
      expect(reference).not.toBe(REFERENCE);
      expect(instance.values.has(reference)).toBe(true);
    } finally {
      cleanup.mockRestore();
      syncBuiltinESMExports();
    }
    expect(await instance.auth.logout("openapi")).toBe(true);
  });

  test("relogin revokes the previous refresh token, uses a new reference and invalidates old credentials", async () => {
    const instance = await setup({ oauthSession: session({ sts: sts() }) });
    const previous = await instance.provider.getCredential();
    transport.mockResolvedValue(new Response(null, { status: 204 }));
    await instance.auth.loginAliyun(
      profile(),
      session({
        accessToken: ROTATED_ACCESS,
        refreshToken: ROTATED_REFRESH,
        sts: { ...sts(), accessKeyId: "fixture-new-sts-id" },
      }),
    );
    expect(transport).toHaveBeenCalledTimes(1);
    expect(new URL(endpointUrl(transport.mock.calls[0]![0])).pathname).toBe("/v1/revoke");
    expect(formBody(transport.mock.calls[0]![1]).get("token")).toBe(REFRESH);
    const nextReference = readConfigFile().aliyun_oauth!.session_ref;
    expect(nextReference).not.toBe(REFERENCE);
    expect(instance.values.has(REFERENCE)).toBe(false);
    expect(() => instance.provider.resolveHost("modelstudio.aliyuncs.com", previous)).toThrow(
      CredentialError,
    );
    const next = await instance.provider.getCredential();
    expect(next.sessionRef).toBe(nextReference);
    expect(next.accessKeyId).toBe("fixture-new-sts-id");
    expect(transport).toHaveBeenCalledTimes(1);
  });

  test("relogin warns when the previous refresh token cannot be revoked and still removes the old session", async () => {
    const warning = vi.fn();
    deps.warning = warning;
    const instance = await setup({ oauthSession: session({ sts: sts() }) });
    transport.mockResolvedValue(
      json({ error: "temporarily_unavailable", error_description: "fixture-revoke-error" }, 503),
    );
    await instance.auth.loginAliyun(
      profile(),
      session({
        accessToken: ROTATED_ACCESS,
        refreshToken: ROTATED_REFRESH,
        sts: { ...sts(), accessKeyId: "fixture-new-sts-id" },
      }),
    );
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning.mock.calls[0]![0].message["en-US"]).toContain("could not be revoked");
    expect(warning.mock.calls[0]![0].message["zh-CN"]).toContain("未能撤销之前的刷新令牌");
    expect(transport).toHaveBeenCalledTimes(1);
    expect(new URL(endpointUrl(transport.mock.calls[0]![0])).pathname).toBe("/v1/revoke");
    expect(instance.values.has(REFERENCE)).toBe(false);
    const nextReference = readConfigFile().aliyun_oauth!.session_ref;
    expect(nextReference).not.toBe(REFERENCE);
    expect(instance.values.has(nextReference)).toBe(true);
    expect((await instance.provider.getCredential()).accessKeyId).toBe("fixture-new-sts-id");
  });

  test("provider is pinned to its selected profile even when active profile changes", async () => {
    const instance = await setup({ configName: "first", oauthSession: session({ sts: sts() }) });
    await writeConfigFile({ aliyun_oauth: profile({ session_ref: OTHER_REFERENCE }) }, "second");
    instance.values.set(
      OTHER_REFERENCE,
      JSON.stringify(session({ sts: { ...sts(), accessKeyId: "fixture-other-profile-id" } })),
    );
    await activateConfigProfile("second");
    expect((await instance.provider.getCredential()).sessionRef).toBe(REFERENCE);
    await expect(deleteConfigProfile("first")).rejects.toThrow(/OAuth/);
    transport.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await instance.auth.logout("aliyun");
    await deleteConfigProfile("first");
    await expect(instance.provider.getCredential()).rejects.toBeInstanceOf(CredentialError);
    expect(readConfigFile("first").aliyun_oauth).toBeUndefined();
  });

  test("reference removal during an exchange never restores old metadata or returns old credentials", async () => {
    const instance = await setup();
    const exchangeEntered = deferred<void>();
    const allowExchange = deferred<void>();
    transport.mockImplementation(async () => {
      exchangeEntered.resolve();
      await allowExchange.promise;
      return stsResponse();
    });
    const outcome = instance.provider.getCredential().then(
      () => undefined,
      (error: unknown) => error,
    );
    try {
      await exchangeEntered.promise;
      await writeConfigFile({ api_key: MODEL_KEY });
    } finally {
      allowExchange.resolve();
    }
    expect(await outcome).toBeInstanceOf(CredentialError);
    expect(readConfigFile().aliyun_oauth).toBeUndefined();
    await expect(instance.provider.getCredential()).rejects.toBeInstanceOf(CredentialError);
    expect(readConfigFile().api_key).toBe(MODEL_KEY);
  });

  test("failed revoke still signs out locally with a warning; OAuth logout preserves model API key", async () => {
    const warning = vi.fn();
    deps.warning = warning;
    const instance = await setup({
      file: { aliyun_oauth: profile(), api_key: MODEL_KEY, base_url: "https://model.example.test" },
      oauthSession: session({ sts: sts() }),
    });
    const credential = await instance.provider.getCredential();
    transport.mockResolvedValue(
      json({ error: "temporarily_unavailable", error_description: "fixture-revoke-error" }, 503),
    );
    expect(await instance.auth.logout("aliyun")).toBe(true);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning.mock.calls[0]![0].message["en-US"]).toContain("could not be revoked");
    expect(warning.mock.calls[0]![0].message["zh-CN"]).toContain("已在本地退出");
    expect(readConfigFile()).toMatchObject({
      api_key: MODEL_KEY,
      base_url: "https://model.example.test",
    });
    expect(readConfigFile().aliyun_oauth).toBeUndefined();
    expect(instance.values.has(REFERENCE)).toBe(false);
    expect(() => instance.provider.resolveHost("modelstudio.aliyuncs.com", credential)).toThrow(
      CredentialError,
    );
    await expect(instance.provider.getCredential()).rejects.toBeInstanceOf(CredentialError);
    expect(await instance.auth.logout("aliyun")).toBe(false);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  test.each(["console", "openapi"] as const)(
    "%s logout disables only its own OAuth domain and does not revoke shared RT",
    async (scope) => {
      const cacheKey = consoleCredentialKey({ ...TARGET, gateway: profile().console_gateway });
      const instance = await setup({
        file: {
          aliyun_oauth: profile(),
          api_key: MODEL_KEY,
          access_token: "fixture-static-console",
          access_key_id: "fixture-static-id",
          access_key_secret: "fixture-static-secret",
          security_token: "fixture-static-token",
        },
        oauthSession: session({
          sts: sts(),
          consoleTokens: {
            [cacheKey]: { token: "fixture-console-token", expiresAt: NOW + 3600_000 },
          },
        }),
      });
      await instance.provider.getCredential();
      expect(await instance.auth.logout(scope)).toBe(true);
      expect(readConfigFile().aliyun_oauth).toMatchObject({
        session_ref: REFERENCE,
        console_enabled: scope !== "console",
        openapi_enabled: scope !== "openapi",
      });
      expect(readConfigFile().api_key).toBe(MODEL_KEY);
      expect(instance.saved().refreshToken).toBe(REFRESH);
      expect(instance.store.remove).not.toHaveBeenCalled();
      if (scope === "console") {
        expect(readConfigFile().access_token).toBeUndefined();
        expect(instance.saved().consoleTokens).toEqual({});
        expect(await instance.provider.getConsoleCredential(TARGET)).toBeUndefined();
        expect((await instance.provider.getCredential()).method).toBe("aliyun-oauth");
      } else {
        expect(readConfigFile().access_key_id).toBeUndefined();
        expect(readConfigFile().access_key_secret).toBeUndefined();
        expect(readConfigFile().security_token).toBeUndefined();
        expect((await instance.provider.getCredential("console")).method).toBe("aliyun-oauth");
        expect((await instance.provider.getConsoleCredential(TARGET))?.token).toBe(
          "fixture-console-token",
        );
        await expect(instance.provider.getCredential()).rejects.toBeInstanceOf(CredentialError);
      }
      expect(transport).not.toHaveBeenCalled();
    },
  );

  test.each(["console", "oauth"] as const)(
    "independent credentials survive %s login first",
    async (first) => {
      const instance = await setup({ file: { api_key: MODEL_KEY } });
      const consoleLogin = () =>
        instance.auth.login({
          access_token: "fixture-independent",
          console_switch_agent: 123,
          accountUid: "11111",
        });
      const oauthLogin = () =>
        instance.auth.loginAliyun(profile(), session({ sts: sts() }), "22222");
      if (first === "console") {
        await consoleLogin();
        await oauthLogin();
        expect(instance.auth.lastLogin).toMatchObject({ kind: "console", uid: "22222" });
      } else {
        await oauthLogin();
        await consoleLogin();
      }
      expect(readConfigFile()).toMatchObject({
        access_token: "fixture-independent",
        console_switch_agent: 123,
        _telemetry_account: { uid: "11111" },
        api_key: MODEL_KEY,
      });
      expect(instance.auth.describe()).toMatchObject({
        console: { token: "fixture-independent" },
        aliyunOAuth: { console_enabled: true, openapi_enabled: true },
      });
      expect((await instance.provider.getCredential()).method).toBe("aliyun-oauth");
    },
  );

  test.each(["console", "openapi"] as const)(
    "static %s login preserves OAuth as a Console fallback",
    async (domain) => {
      const instance = await setup({ oauthSession: session({ sts: sts() }) });
      await instance.auth.login(
        domain === "console"
          ? { access_token: "fixture-static-console" }
          : { access_key_id: "fixture-static-id", access_key_secret: "fixture-static-secret" },
      );
      expect(readConfigFile().aliyun_oauth).toMatchObject({
        console_enabled: true,
        openapi_enabled: domain !== "openapi",
        session_ref: REFERENCE,
      });
      expect(instance.values.has(REFERENCE)).toBe(true);
      expect(instance.store.remove).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    },
  );

  test("OpenAPI logout clears static keys and disables only OpenAPI without reading a damaged OAuth file", async () => {
    const instance = await setup({
      file: {
        aliyun_oauth: profile(),
        access_key_id: "fixture-static-id",
        access_key_secret: "fixture-static-secret",
      },
    });
    instance.store.read.mockRejectedValue(new Error("OAuth file is unreadable"));
    expect(await instance.auth.logout("openapi")).toBe(true);
    const file = readConfigFile();
    expect(file.access_key_id).toBeUndefined();
    expect(file.access_key_secret).toBeUndefined();
    expect(file.aliyun_oauth).toMatchObject({
      session_ref: REFERENCE,
      openapi_enabled: false,
      console_enabled: true,
    });
    expect(instance.store.read).not.toHaveBeenCalled();
    expect(instance.store.remove).not.toHaveBeenCalled();
  });

  test("full logout rejects a concurrently created OAuth session instead of deleting its reference", async () => {
    const instance = await setup({ file: { access_token: "fixture-static-console" } });
    const configPath = instance.sources.configPath!;
    const ready = deferred<void>();
    const publish = deferred<void>();
    const writing = withFileLock(`${configPath}.lock`, async () => {
      ready.resolve();
      await publish.promise;
      instance.values.set(REFERENCE, JSON.stringify(session()));
      await writeFile(configPath, JSON.stringify({ aliyun_oauth: profile() }));
    });
    await ready.promise;
    const logout = expect(instance.auth.logout("all")).rejects.toMatchObject({
      reason: "changed-openapi-identity",
    });
    publish.resolve();
    await writing;
    await logout;
    expect(readConfigFile().aliyun_oauth?.session_ref).toBe(REFERENCE);
    expect(instance.values.has(REFERENCE)).toBe(true);
    expect(instance.store.remove).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  test("all logout clears every credential, while preserving unrelated settings and other profiles", async () => {
    const instance = await setup({
      file: {
        aliyun_oauth: profile(),
        api_key: MODEL_KEY,
        base_url: "https://model.example.test",
        access_token: "fixture-static-console",
        access_key_id: "fixture-static-id",
        access_key_secret: "fixture-static-secret",
        security_token: "fixture-static-token",
        workspace_id: "fixture-workspace",
        output: "json",
      },
    });
    await writeConfigFile({ api_key: "fixture-other-model-key" }, "other");
    transport.mockResolvedValue(new Response(null, { status: 204 }));
    expect(await instance.auth.logout("all")).toBe(true);
    const file = readConfigFile();
    for (const field of [
      "api_key",
      "base_url",
      "aliyun_oauth",
      "access_token",
      "access_key_id",
      "access_key_secret",
      "security_token",
    ] as const)
      expect(file[field]).toBeUndefined();
    expect(file).toMatchObject({ workspace_id: "fixture-workspace", output: "json" });
    expect(readConfigFile("other").api_key).toBe("fixture-other-model-key");
    expect(instance.values.size).toBe(0);
    expect(await instance.auth.logout("all")).toBe(false);
    expect(transport).toHaveBeenCalledTimes(1);
  });
});

interface FixtureChild {
  process: ChildProcess;
  completion: Promise<{ code: number | null; stdout: string; stderr: string }>;
  contended: Promise<void>;
}

function startLockContender(sources: ResolutionSources, fakeFile: string): FixtureChild {
  const providerUrl = new URL("../src/auth/openapi-provider.ts", import.meta.url).href;
  const transportUrl = new URL("../src/client/transport.ts", import.meta.url).href;
  const loaderUrl = new URL("../src/config/loader.ts", import.meta.url).href;
  const script = `
    import files from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import { createOpenApiCredentialProvider, oauthSessionLockPath } from ${JSON.stringify(providerUrl)};
    import { httpTransport } from ${JSON.stringify(transportUrl)};
    import { readConfigFile } from ${JSON.stringify(loaderUrl)};
    const sources = ${JSON.stringify(sources)};
    sources.file = readConfigFile(sources.configName);
    const directory = ${JSON.stringify(isolation.configDir)};
    const fakeFile = ${JSON.stringify(fakeFile)};
    const lockPath = oauthSessionLockPath(directory, sources.file.aliyun_oauth.session_ref);
    const actualReadDir = files.readdir;
    files.readdir = async (...args) => {
      const entries = await actualReadDir(...args);
      if (String(args[0]) === lockPath && entries.length) process.send({ type: 'contended' });
      return entries;
    };
    syncBuiltinESMExports();
    httpTransport.fetch = async () => { throw new Error('A second process must reuse durable STS, not replay RT'); };
    const store = {
      read: async () => files.readFile(fakeFile, 'utf8'),
      write: async () => { throw new Error('A second process must not overwrite this fixture session'); },
      remove: async () => { throw new Error('Unexpected removal'); },
    };
    const provider = createOpenApiCredentialProvider(sources, {
      identity: ${JSON.stringify(deps.identity)}, timeout: 5, now: () => ${NOW},
    }, { store, directory });
    const credential = await provider.getCredential();
    process.stdout.write(JSON.stringify({ accessKeyId: credential.accessKeyId, sessionRef: credential.sessionRef }));
    process.disconnect();
  `;
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", script],
    {
      cwd: fileURLToPath(new URL("../../../", import.meta.url)),
      // Explicit environment: never inherit HOME credentials, proxy or NODE_OPTIONS/preload.
      env: {
        PATH: process.env.PATH,
        HOME: isolation.home,
        USERPROFILE: isolation.home,
        XDG_CONFIG_HOME: join(isolation.home, ".config"),
        BAILIAN_CONFIG_DIR: isolation.configDir,
        BL_SKIP_HOST_AGENTS: "1",
        DO_NOT_TRACK: "1",
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  const deadline = setTimeout(() => child.kill(), 10_000);
  child.once("close", () => clearTimeout(deadline));
  child.once("error", () => clearTimeout(deadline));
  let stdout = "";
  let stderr = "";
  child.stdout!.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr!.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const completion = new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (resolveCompletion, rejectCompletion) => {
      child.once("error", rejectCompletion);
      child.once("close", (code) => resolveCompletion({ code, stdout, stderr }));
    },
  );
  const contended = new Promise<void>((resolveContention, rejectContention) => {
    child.on("message", (message: unknown) => {
      if ((message as { type?: string }).type === "contended") resolveContention();
    });
    child.once("error", rejectContention);
    child.once("close", () =>
      rejectContention(new Error(`Child closed before lock contention: ${stderr}`)),
    );
  });
  return { process: child, completion, contended };
}

describe("OAuth credential binding regressions", () => {
  test("a late Console token cannot overwrite a newly signed-in session", async () => {
    const instance = await setup({ oauthSession: session({ sts: sts() }) });
    const oldCredential: ConsoleCredential = {
      ...TARGET,
      gateway: profile().console_gateway,
      token: "old-console",
      source: "config",
      method: "aliyun-oauth",
      sessionRef: REFERENCE,
      configurationFingerprint: oauthConfigurationFingerprint(profile()),
    };
    transport.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await instance.auth.loginAliyun(
      profile(),
      session({
        sts: sts(),
        consoleTokens: {
          [consoleCredentialKey({ ...TARGET, gateway: profile().console_gateway })]: {
            token: "new-console",
          },
        },
      }),
    );
    const nextReference = readConfigFile().aliyun_oauth!.session_ref;
    const before = instance.values.get(nextReference);
    await expect(instance.provider.saveConsoleCredential(oldCredential)).rejects.toMatchObject({
      reason: "changed-openapi-identity",
    });
    expect(instance.values.get(nextReference)).toBe(before);
    expect((await instance.provider.getConsoleCredential(TARGET))?.token).toBe("new-console");
    expect(transport).toHaveBeenCalledTimes(1);
    expect(new URL(endpointUrl(transport.mock.calls[0]![0])).pathname).toBe("/v1/revoke");
  });

  test("endpoint changes during STS exchange stop the caller and preserve new metadata", async () => {
    const instance = await setup();
    const entered = deferred<void>();
    const release = deferred<void>();
    transport.mockImplementation(async () => {
      entered.resolve();
      await release.promise;
      return stsResponse();
    });
    const result = instance.provider.getCredential();
    await entered.promise;
    await writeConfigFile({ aliyun_oauth: profile({ modelstudio_host: "changed.example.test" }) });
    const before = await configText();
    release.resolve();
    await expect(result).rejects.toBeInstanceOf(CredentialError);
    expect(await configText()).toBe(before);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  test("credential endpoint fingerprint is checked again before signing", async () => {
    const instance = await setup({ oauthSession: session({ sts: sts() }) });
    const credential = await instance.provider.getCredential();
    await writeConfigFile({ aliyun_oauth: profile({ modelstudio_host: "changed.example.test" }) });
    expect(() =>
      instance.provider.resolveHost("modelstudio.cn-beijing.aliyuncs.com", credential),
    ).toThrow(CredentialError);
    expect(transport).not.toHaveBeenCalled();
  });

  test("provider and auth store stay in their original configuration directory", async () => {
    const instance = await setup({ configName: "first", oauthSession: session({ sts: sts() }) });
    const another = enterIsolatedHome();
    try {
      await writeConfigFile({ aliyun_oauth: profile({ session_ref: OTHER_REFERENCE }) });
      const before = readConfigFile();
      expect((await instance.provider.getCredential()).sessionRef).toBe(REFERENCE);
      await instance.auth.login({ workspace_id: "first-workspace" });
      expect(readConfigFile()).toEqual(before);
      expect(readConfigFile("first", instance.sources.configPath).workspace_id).toBe(
        "first-workspace",
      );
      expect(instance.auth.describe().aliyunOAuth?.session_ref).toBe(REFERENCE);
    } finally {
      another.restore();
    }
    expect(transport).not.toHaveBeenCalled();
  });

  test("environment credential inputs are snapshotted for the invocation", async () => {
    const instance = await setup({
      file: {},
      env: { BAILIAN_ACCESS_KEY_ID: "first-id", BAILIAN_ACCESS_KEY_SECRET: "first-secret" },
    });
    instance.sources.env.BAILIAN_ACCESS_KEY_ID = "second-id";
    instance.sources.env.BAILIAN_ACCESS_KEY_SECRET = "second-secret";
    expect((await instance.provider.getCredential()).accessKeyId).toBe("first-id");
    expect(transport).not.toHaveBeenCalled();
  });
});

describe("cross-process OAuth session serialization", () => {
  test("a real child waits on the shared session lock and reuses the parent's rotated session without RT replay", async () => {
    // Necessary process boundary: a per-provider single-flight Map cannot protect a second CLI process.
    // One parent/child pair exercises the real lock contention and reuse of durable refresh results;
    // the on-disk store contains only synthetic fixture JSON, never an OS key or real credentials.
    const instance = await setup({ oauthSession: session({ accessTokenExpiresAt: NOW }) });
    const fakeFile = join(isolation.configDir, "fixture-session.json");
    await writeFile(fakeFile, JSON.stringify(session({ accessTokenExpiresAt: NOW })), {
      mode: 0o600,
    });
    const store: OAuthSecretStore = {
      read: async () => readFile(fakeFile, "utf8"),
      write: async (_reference, raw) => {
        await writeFile(fakeFile, raw, { mode: 0o600 });
      },
      remove: async () => {
        throw new Error("Unexpected fixture removal");
      },
    };
    const provider = createOpenApiCredentialProvider(instance.sources, deps, {
      store,
      directory: isolation.configDir,
    });
    const refreshEntered = deferred<void>();
    const allowRefresh = deferred<void>();
    transport.mockImplementation(async (endpoint) => {
      if (endpointUrl(endpoint).endsWith("/v1/token")) {
        refreshEntered.resolve();
        await allowRefresh.promise;
        return tokenResponse();
      }
      expect(JSON.parse(await readFile(fakeFile, "utf8"))).toMatchObject({
        refreshToken: ROTATED_REFRESH,
        refreshPending: false,
      });
      return stsResponse();
    });
    const parentResult = provider.getCredential();
    let child: FixtureChild | undefined;
    try {
      await refreshEntered.promise;
      child = startLockContender(instance.sources, fakeFile);
      await child.contended;
      expect(JSON.parse(await readFile(fakeFile, "utf8"))).toMatchObject({
        refreshPending: true,
        refreshToken: REFRESH,
      });
      allowRefresh.resolve();
      const [parent, result] = await Promise.all([parentResult, child.completion]);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toEqual({
        accessKeyId: parent.accessKeyId,
        sessionRef: parent.sessionRef,
      });
      expect(
        transport.mock.calls.map(([endpoint]) => new URL(endpointUrl(endpoint)).pathname),
      ).toEqual(["/v1/token", "/v1/exchange"]);
      expect(JSON.parse(await readFile(fakeFile, "utf8"))).toMatchObject({
        refreshToken: ROTATED_REFRESH,
        refreshPending: false,
        sts: sts(),
      });
      expect(await readdir(join(isolation.configDir, "oauth"))).toEqual([]);
      expectNoPlaintextConfig(await configText());
    } finally {
      allowRefresh.resolve();
      await parentResult.catch(() => {});
      if (child) {
        if (child.process.exitCode === null) child.process.kill();
        await child.completion.catch(() => {});
      }
    }
  });
});

test.each(["before", "after"])(
  "logout %s OAuth token persistence aborts the command without a success notice",
  async (when) => {
    const instance = await setup({ oauthSession: session({ sts: sts() }) });
    const notices = vi.fn();
    const client = new Client({
      identity: deps.identity,
      settings: { ...buildSettings(instance.sources), telemetry: false },
      baseUrl: "https://dashscope.aliyuncs.com",
      openApiProvider: instance.provider,
      consoleAccountSources: instance.sources,
      onAuthExchange: notices,
      resolveConsoleOpenApiCredential: () => instance.provider.getCredential("console"),
    });
    const orig = instance.provider.saveConsoleCredential.bind(instance.provider);
    const hook = vi
      .spyOn(instance.provider, "saveConsoleCredential")
      .mockImplementation(async (cred) => {
        if (when === "after") await orig(cred);
        await instance.auth.logout("console");
        if (when === "before") await orig(cred);
      });
    transport
      .mockResolvedValueOnce(json({ cliAccessToken: "fixture-new" }))
      .mockResolvedValueOnce(json({ data: { success: true } }));
    await expect(client.console("fixture.read", {})).rejects.toMatchObject({
      reason: "changed-openapi-identity",
    });
    expect(hook).toHaveBeenCalledOnce();
    expect(readConfigFile().aliyun_oauth?.console_enabled).toBe(false);
    expect(instance.saved().consoleTokens).toEqual({});
    expect(notices).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(1);
  },
);

test("only the current command shares an OpenAPI credential preparation failure", async () => {
  const { provider } = await setup({ oauthSession: session({ sts: sts() }) });
  const denial = new Error("exchange denied");
  const issue = vi.spyOn(provider, "getCredential").mockRejectedValueOnce(denial);
  const bound = bindOpenApiConsoleCredentials(provider);
  await expect(bound.getCredential()).rejects.toBe(denial);
  await expect(bound.getCredential()).rejects.toBe(denial);
  expect(issue).toHaveBeenCalledTimes(1);
  await expect(bindOpenApiConsoleCredentials(provider).getCredential()).resolves.toMatchObject({
    method: "aliyun-oauth",
  });
  expect(issue).toHaveBeenCalledTimes(2);
});
