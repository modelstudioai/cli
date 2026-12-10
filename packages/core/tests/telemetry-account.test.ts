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
  expect(fetch.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: "Bearer work-token" });
  expect(await resolveTelemetryAccountUid(sources("work"), lookup)).toBe(parentUid);
  expect(
    await resolveTelemetryAccountUid(sources("work"), { ...lookup, site: "international" }),
  ).toBeUndefined();
  expect(readConfigFile()._telemetry_account).toBeUndefined();
  expect(fetch).toHaveBeenCalledOnce();
  await makeConfigStore("work").write({ api_key: "replacement-key" });
  expect(readConfigFile("work")._telemetry_account).toBeUndefined();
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

test("an independently imported model key does not inherit the Console account", async () => {
  const store = makeAuthStore(sources("work"));
  await store.login({ api_key: "sk-independent" });
  await store.login({ access_token: "session", accountUid });
  expect(await resolveTelemetryAccountUid(sources("work"), lookup)).toBe(accountUid);
  expect(
    await resolveTelemetryAccountUid(sources("work"), {
      ...lookup,
      requireVerifiedModelKey: true,
    }),
  ).toBeUndefined();
});

test("a console-issued model key can still resolve account ownership after a missing UID", async () => {
  const fetch = vi.spyOn(httpTransport, "fetch").mockResolvedValueOnce(loginInfo());
  await makeAuthStore(sources("work")).login({
    access_token: "session",
    api_key: "sk-console-key",
  });
  const modelLookup = { ...lookup, requireVerifiedModelKey: true };
  expect(await resolveTelemetryAccountUid(sources("work"), modelLookup)).toBe(parentUid);
  expect(await resolveTelemetryAccountUid(sources("work"), modelLookup)).toBe(parentUid);
  expect(fetch).toHaveBeenCalledOnce();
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
