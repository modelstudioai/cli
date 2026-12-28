import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { makeAuthStore } from "../src/auth/store.ts";
import { httpTransport } from "../src/client/transport.ts";
import { readConfigFile, writeConfigFile, type ResolutionSources } from "../src/config/loader.ts";
import { makeConfigStore } from "../src/config/store.ts";
import { resolveOpenApiAccountUid, resolveTelemetryAccountUid } from "../src/telemetry/account.ts";
import { enterIsolatedHome, type IsolatedHomeHandle } from "./helpers/isolation.ts";

const accountUid = "193456789012345678";
const parentUid = "123456789012345678";
const lookup = {
  identity: {
    binName: "bl",
    version: "test",
    clientName: "bailian-cli",
    npmPackage: "bailian-cli",
  },
  site: "domestic",
  allowBackfill: true,
} as const;
let iso: IsolatedHomeHandle;

beforeEach(() => {
  iso = enterIsolatedHome();
});
afterEach(() => {
  vi.restoreAllMocks();
  iso.restore();
});

const sources = (configName?: string): ResolutionSources => ({
  flags: {},
  env: {},
  configName,
  file: readConfigFile(configName),
});

function loginInfo(authorized = true, parent: unknown = parentUid): Response {
  return Response.json({
    data: {
      success: true,
      DataV2: {
        data: {
          success: true,
          data: authorized
            ? { loginStatus: "ALIYUN_LOGINED", aliyun: { uid: accountUid, parentUid: parent } }
            : { loginStatus: "NOT_LOGINED" },
        },
      },
    },
  });
}

test("backfills the parent UID on the selected profile only and reuses it without a session check", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockResolvedValueOnce(loginInfo());
  await writeConfigFile({ access_token: "default-token", api_key: "default-key" });
  await writeConfigFile({ access_token: "work-token", api_key: "work-key" }, "work");

  expect(await resolveTelemetryAccountUid(sources("work"), lookup)).toBe(parentUid);
  const params = new URLSearchParams(fetch.mock.calls[0]?.[1]?.body as string).get("params");
  expect(JSON.parse(params!).Data.cornerstoneParam.cli).toEqual({
    channel: "bailian-cli",
    tags: { t1: "public", t2: "bl", t3: "test" },
  });
  expect(fetch.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: "Bearer work-token" });
  expect(await resolveTelemetryAccountUid(sources("work"), lookup)).toBe(parentUid);
  expect(
    await resolveTelemetryAccountUid(sources("work"), { ...lookup, site: "international" }),
  ).toBeUndefined();
  expect(readConfigFile()._telemetry_account).toBeUndefined();
  expect(fetch).toHaveBeenCalledOnce();
  await makeConfigStore("work").write({ api_key: "replacement-key" });
  expect(readConfigFile("work")._telemetry_account?.uid).toBe(parentUid);
});

test("workspace changes keep a verified Console UID without accepting another token", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockResolvedValueOnce(loginInfo());
  await writeConfigFile({ access_token: "session", console_switch_agent: 10 }, "work");
  const selected = { ...sources("work"), flags: { consoleSwitchAgent: 20 } };
  const credential = {
    source: "config",
    token: "session",
    site: "domestic",
    region: "cn-beijing",
    switchAgent: 20,
  } as const;
  expect(await resolveTelemetryAccountUid(selected, { ...lookup, credential })).toBe(parentUid);
  expect(readConfigFile("work").console_switch_agent).toBe(10);
  await makeConfigStore("work").write({ console_switch_agent: 30 });
  expect(
    await resolveTelemetryAccountUid(sources("work"), { ...lookup, allowBackfill: false }),
  ).toBe(parentUid);
  for (const override of [{ token: "other" }, { region: "cn-shanghai" }]) {
    expect(
      await resolveTelemetryAccountUid(selected, {
        ...lookup,
        credential: { ...credential, ...override },
      }),
    ).toBeUndefined();
  }
  expect(fetch).toHaveBeenCalledOnce();
});

test("a gateway success without an account is retried later without leaking another profile UID", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockResolvedValueOnce(loginInfo(false));
  await writeConfigFile({ access_token: "session" }, "work");
  await makeAuthStore(sources()).login({ access_token: "other-session", accountUid: accountUid });
  expect(await resolveTelemetryAccountUid(sources("work"), lookup)).toBeUndefined();
  expect(await resolveTelemetryAccountUid(sources("work"), lookup)).toBeUndefined();
  expect(readConfigFile("work")._telemetry_account?.uid).toBeUndefined();
  expect(readConfigFile()._telemetry_account?.uid).toBe(accountUid);
  expect(fetch).toHaveBeenCalledOnce();
});

test("a lookup finishing after sign-out cannot restore account attribution", async () => {
  let respond!: (response: Response) => void;
  let markRequested!: () => void;
  const requested = new Promise<void>((resolve) => {
    markRequested = resolve;
  });
  vi.spyOn(httpTransport, "fetch").mockImplementationOnce(async () => {
    markRequested();
    return new Promise<Response>((resolve) => {
      respond = resolve;
    });
  });
  await writeConfigFile({ access_token: "session" }, "work");
  const pending = resolveTelemetryAccountUid(sources("work"), lookup);
  await requested;
  await makeAuthStore(sources("work")).logout("console");
  respond(loginInfo());
  expect(await pending).toBeUndefined();
  expect(readConfigFile("work")._telemetry_account).toBeUndefined();
});

test("a new session without a verified UID replaces the old identity", async () => {
  const store = makeAuthStore(sources("work"));
  await store.login({ access_token: "session", accountUid });
  expect(readConfigFile("work")._telemetry_account?.uid).toBe(accountUid);
  await store.login({ access_token: "replacement-session" });
  expect(readConfigFile("work")._telemetry_account).toBeUndefined();
});

test("sign-out clears the legacy default-profile token before a command can backfill it", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockResolvedValueOnce(loginInfo());
  await writeConfigFile({ accessToken: "legacy-token" });
  expect(await makeAuthStore(sources()).logout("console")).toBe(true);
  expect(readConfigFile().access_token).toBeUndefined();
  expect(await resolveTelemetryAccountUid(sources(), lookup)).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

test("reads a legacy Console UID bound to a key and preserves it across model connection changes", async () => {
  const transport = vi.spyOn(httpTransport, "fetch");
  const file = {
    access_token: "session",
    api_key: "sk-legacy",
    base_url: "https://dashscope.aliyuncs.com",
  };
  const binding = createHash("sha256")
    .update(
      JSON.stringify([
        ["console", file.access_token],
        { region: "cn-beijing", site: "domestic" },
        file.api_key,
        file.base_url,
      ]),
    )
    .digest("hex");
  await writeConfigFile(
    {
      ...file,
      _telemetry_account: { binding, uid: accountUid, modelKeyVerified: true },
    },
    "work",
  );
  expect(await resolveTelemetryAccountUid(sources("work"), lookup)).toBe(accountUid);
  await makeConfigStore("work").write({
    api_key: "sk-other",
    base_url: "https://dashscope-intl.aliyuncs.com",
  });
  expect(await resolveTelemetryAccountUid(sources("work"), lookup)).toBe(accountUid);
  expect(transport).not.toHaveBeenCalled();
});

test("a legacy workspace binding migrates only for its original Console session", async () => {
  const file = { access_token: "legacy-session", console_switch_agent: 42 };
  const binding = createHash("sha256")
    .update(
      JSON.stringify([
        ["console", file.access_token],
        { region: "cn-beijing", site: "domestic", switchAgent: 42 },
      ]),
    )
    .digest("hex");
  const legacy = { ...file, _telemetry_account: { binding, uid: accountUid } };
  await writeConfigFile(legacy, "work");
  await writeConfigFile({ ...legacy, access_token: "different" }, "other");
  expect(readConfigFile("work")._telemetry_account?.uid).toBe(accountUid);
  expect(readConfigFile("work")._telemetry_account?.binding).not.toBe(binding);
  expect(readConfigFile("other")._telemetry_account).toBeUndefined();
});

test("a failed UID lookup for a replacement signer does not relabel a previously saved UID", async () => {
  const first = {
    source: "config",
    accessKeyId: "fixture-first",
    accessKeySecret: "fixture-secret-one",
  } as const;
  const second = {
    source: "config",
    accessKeyId: "fixture-second",
    accessKeySecret: "fixture-secret-two",
  } as const;
  const store = makeConfigStore("work");
  await store.write({ access_key_id: first.accessKeyId, access_key_secret: first.accessKeySecret });
  expect(await resolveOpenApiAccountUid(sources("work"), first, async () => accountUid)).toBe(
    accountUid,
  );
  await store.write({
    access_key_id: second.accessKeyId,
    access_key_secret: second.accessKeySecret,
  });
  expect(
    await resolveOpenApiAccountUid(sources("work"), second, async () => undefined),
  ).toBeUndefined();
  expect(
    await resolveOpenApiAccountUid(sources("work"), second, async () => parentUid),
  ).toBeUndefined();
  expect(readConfigFile("work")._telemetry_openapi?.uid).toBeUndefined();
  await makeAuthStore(sources("work")).logout("openapi");
  expect(readConfigFile("work")._telemetry_openapi).toBeUndefined();
});

const fixtureSigner = {
  source: "config",
  accessKeyId: "lookup-fixture-ak",
  accessKeySecret: "lookup-fixture-sk",
} as const;

test("Console and OpenAPI cache independent UIDs in the same Profile", async () => {
  await writeConfigFile(
    {
      access_token: "console-token",
      access_key_id: fixtureSigner.accessKeyId,
      access_key_secret: fixtureSigner.accessKeySecret,
    },
    "work",
  );
  const fetch = vi.spyOn(httpTransport, "fetch").mockResolvedValueOnce(loginInfo());
  const identify = vi.fn(async () => accountUid);
  expect(await resolveOpenApiAccountUid(sources("work"), fixtureSigner, identify)).toBe(accountUid);
  expect(await resolveTelemetryAccountUid(sources("work"), lookup)).toBe(parentUid);
  expect(await resolveTelemetryAccountUid(sources("work"), lookup)).toBe(parentUid);
  await makeAuthStore(sources("work")).logout("console");
  expect(readConfigFile("work")._telemetry_account).toBeUndefined();
  expect(await resolveOpenApiAccountUid(sources("work"), fixtureSigner, identify)).toBe(accountUid);
  expect(identify).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
});

test("the active Console Token has its own UID when OAuth is also configured", async () => {
  const sessionRef = "11111111-1111-4111-8111-111111111111";
  await writeConfigFile(
    {
      access_token: "legacy-token",
      aliyun_oauth: {
        session_ref: sessionRef,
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
    },
    "work",
  );
  const credential = {
    source: "config",
    region: "cn-beijing",
    site: "domestic",
    token: "legacy-token",
  } as const;
  const oauth = {
    ...credential,
    method: "aliyun-oauth",
    sessionRef,
    token: "oauth-token",
  } as const;
  const fetch = vi.spyOn(httpTransport, "fetch").mockResolvedValueOnce(loginInfo());
  for (let run = 0; run < 2; run++) {
    expect(await resolveTelemetryAccountUid(sources("work"), { ...lookup, credential })).toBe(
      parentUid,
    );
    expect(
      await resolveTelemetryAccountUid(sources("work"), { ...lookup, credential: oauth }),
    ).toBeUndefined();
  }
  expect(fetch).toHaveBeenCalledOnce();
});

test("an interrupted process leaves the same UID eligible for immediate lookup", async () => {
  await writeConfigFile({
    access_key_id: fixtureSigner.accessKeyId,
    access_key_secret: fixtureSigner.accessKeySecret,
  });
  const resolverUrl = new URL("../src/telemetry/account.ts", import.meta.url).href;
  const configUrl = new URL("../src/config/loader.ts", import.meta.url).href;
  // A subprocess is required because normal promise cleanup would release the lock.
  const child = `
    import { resolveOpenApiAccountUid } from ${JSON.stringify(resolverUrl)};
    import { readConfigFile } from ${JSON.stringify(configUrl)};
    await resolveOpenApiAccountUid({ flags: {}, env: {}, file: readConfigFile() },
      ${JSON.stringify(fixtureSigner)}, async () => process.exit(130));
    process.exit(98);
  `;
  await expect(
    promisify(execFile)(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), "--input-type=module", "--eval", child],
      { env: process.env, timeout: 5_000 },
    ),
  ).rejects.toMatchObject({ code: 130 });

  expect(await resolveOpenApiAccountUid(sources(), fixtureSigner, async () => accountUid)).toBe(
    accountUid,
  );
});

test("concurrent UID calls perform one lookup while the first call owns it", async () => {
  await writeConfigFile({
    access_key_id: fixtureSigner.accessKeyId,
    access_key_secret: fixtureSigner.accessKeySecret,
  });
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let respond!: (uid: string) => void;
  const result = new Promise<string>((resolve) => {
    respond = resolve;
  });
  const fetchUid = vi.fn(() => {
    markStarted();
    return result;
  });
  const first = resolveOpenApiAccountUid(sources(), fixtureSigner, fetchUid);
  await started;
  try {
    expect(readConfigFile()._telemetry_openapi?.retryAfter).toBeUndefined();
    expect(await resolveOpenApiAccountUid(sources(), fixtureSigner, fetchUid)).toBeUndefined();
    expect(fetchUid).toHaveBeenCalledOnce();
  } finally {
    respond(accountUid);
    await first;
  }
  expect(await resolveOpenApiAccountUid(sources(), fixtureSigner, fetchUid)).toBe(accountUid);
  expect(fetchUid).toHaveBeenCalledOnce();
});

test.each([
  ["cancellation", "AbortError", accountUid, 2],
  ["timeout", "TimeoutError", undefined, 1],
] as const)(
  "a UID lookup %s applies the appropriate retry policy",
  async (_kind, errorName, expected, attempts) => {
    await writeConfigFile({
      access_key_id: fixtureSigner.accessKeyId,
      access_key_secret: fixtureSigner.accessKeySecret,
    });
    const fetchUid = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new DOMException("Lookup stopped", errorName))
      .mockResolvedValue(accountUid);
    expect(await resolveOpenApiAccountUid(sources(), fixtureSigner, fetchUid)).toBeUndefined();
    expect(await resolveOpenApiAccountUid(sources(), fixtureSigner, fetchUid)).toBe(expected);
    expect(fetchUid).toHaveBeenCalledTimes(attempts);
  },
);
