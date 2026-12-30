import { beforeEach, afterEach, test, expect, vi } from "vite-plus/test";
import { enterIsolatedHome, type IsolatedHomeHandle } from "e2e/isolation";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { parse as parseToml } from "smol-toml";
import { join } from "node:path";
import { homedir } from "node:os";
import {
  Client,
  BailianError,
  ExitCode,
  REGIONS,
  buildSettings,
  httpTransport,
  type AnyCommand,
  type LocalizedText,
  type AcsQueryParams,
} from "bailian-cli-core";
import * as commands from "bailian-cli-commands";
import { stageConnection } from "../src/commands/token-plan/connect.ts";
import { comparePersonalKey } from "../src/commands/token-plan/key.ts";
import { VALID_AGENT_NAMES } from "../src/commands/config/agent/writers.ts";
let home: IsolatedHomeHandle;
let secretFile: string;
beforeEach(() => {
  home = enterIsolatedHome();
  expect(homedir()).toBe(home.home);
  secretFile = join(home.home, "delivery");
  vi.stubEnv("HERMES_HOME", join(home.home, ".hermes"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(home.home, ".claude"));
  vi.stubEnv("PI_CODING_AGENT_DIR", join(home.home, ".pi", "agent"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  home.restore();
});
type Request = {
  action: string;
  method: string;
  queryParams: AcsQueryParams;
  version: string;
  path: string;
};
function setup(
  flags: Record<string, unknown>,
  pop: (req: Request) => unknown = () => {
    throw new Error("Unexpected OpenAPI call");
  },
  gateway: (api: string, data: object) => unknown = () => {
    throw new Error("Unexpected Console call");
  },
) {
  const result = vi.fn();
  const openApiQueryJson = vi.fn(async (req: Request) => pop(req));
  const call = vi.fn(async (api: string, data: object) => gateway(api, data));
  const client = {
    baseUrl: REGIONS.cn,
    resolveOpenApiHost: (host: string) => host,
    openApiQueryJson,
    console: call,
    prepareConsoleCredential: async () => ({ site: "domestic", region: "cn-beijing" }),
  };
  const ctx = {
    identity: { binName: "bl", version: "test", clientName: "fixture", npmPackage: "fixture" },
    client,
    flags,
    settings: { output: "json", timeout: 5 },
    localize: (value: LocalizedText) => (typeof value === "string" ? value : value["en-US"]),
    output: { result },
  };
  async function prepare(command: AnyCommand) {
    return command.prepare?.(ctx as never);
  }
  async function execute(command: AnyCommand) {
    const prepared = await prepare(command);
    await command.run({ ...ctx, confirmed: true, prepared: prepared?.data } as never);
    return result.mock.calls[0]?.[0];
  }
  return { ctx, result, openApiQueryJson, call, execute, prepare };
}
const secret = "sk-sp-fixture-private";
const derivedSecret = "sk-spd-fixture-private";
const derivedPath = "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/api-keys/42/derived-keys";
const derivedKey = {
  parentKeyId: "42",
  childKeyId: "9007199254740993",
  maskApikey: "sk-sp-****vate",
};
const keyRoot = "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/api-keys/";
const loginInfo = "zeldaEasy.cornerstone-portal.cs-console.loginInfo";
const resetReads = [
  [loginInfo, {}],
  [keyRoot + "getKeyByUid", {}],
];
function login(uid = "101", parentUid = "100") {
  const data = { loginStatus: "ALIYUN_LOGINED", aliyun: { uid, parentUid } };
  return { data: { success: true, DataV2: { data: { success: true, data } } } };
}
async function reviewReset(fixture: ReturnType<typeof setup>) {
  const review = await fixture.prepare(commands.tokenPlanKeyReset);
  expect(review?.confirmation?.matched).toBe(false);
  expect(review?.preview).toMatchObject({
    accountId: "100",
    userId: "101",
    site: "domestic",
    keyId: fixture.ctx.flags.childKeyId ?? "42",
    affectedApplications: "unknown",
  });
  expect(JSON.stringify(review)).not.toMatch(/sk-sp-|masked-value/);
  expect(existsSync(secretFile)).toBe(false);
  fixture.ctx.flags.confirmTarget = review?.data.confirmTarget;
  fixture.call.mockClear();
}
test("personal key IDs preserve large child IDs and connect accepts a child mask", async () => {
  const fixture = setup({ includeDerived: true }, undefined, (api) => {
    if (api.endsWith("getKeyByUid")) return { keyId: 42, maskApikey: "sk-sp-****else" };
    expect(api).toBe(derivedPath + "/list");
    return { items: [{ ...derivedKey, apikey: secret, name: "private-name" }] };
  });
  const result = await fixture.execute(commands.tokenPlanKeyGet);
  expect(result).toMatchObject({ keyId: 42, childKeyIds: [derivedKey.childKeyId] });
  expect(JSON.stringify(result)).not.toMatch(/sk-sp-|private-name/);
  expect(await comparePersonalKey(fixture.ctx.client as unknown as Client, secret)).toBe(
    "mask_consistent",
  );
});
test.each(["create", "reset"])(
  "child %s checks the child list and protects the secret",
  async (operation) => {
    const create = operation === "create";
    const fixture = setup(
      {
        secretFile,
        parentKeyId: "42",
        ...(create
          ? { name: " Dev ", description: " local " }
          : { childKeyId: derivedKey.childKeyId }),
      },
      undefined,
      (api) => {
        if (api === loginInfo) return login();
        if (api.endsWith("getKeyByUid")) return { keyId: 42 };
        return api.endsWith("/list")
          ? { items: [derivedKey] }
          : { ...derivedKey, apikey: derivedSecret };
      },
    );
    if (!create) await reviewReset(fixture);
    const result = await fixture.execute(
      create ? commands.tokenPlanKeyCreate : commands.tokenPlanKeyReset,
    );
    const checks = [...resetReads, [derivedPath + "/list", {}]];
    expect(fixture.call.mock.calls).toEqual([
      ...(create ? [] : [...checks, ...checks]),
      [
        create ? derivedPath : derivedPath + "/" + derivedKey.childKeyId + "/reset",
        create ? { name: "Dev", description: "local" } : {},
      ],
      [derivedPath + "/list", {}],
    ]);
    expect(result).toMatchObject({ keyId: derivedKey.childKeyId, state: "ok" });
    const text = fixture.result.mock.calls[0][1].text;
    expect(text).toContain(derivedKey.childKeyId);
    expect(text).toContain("/apps/anthropic");
    expect(text).not.toContain(secret);
    expect(text).not.toContain(derivedSecret);
    if (!create) expect(text).toContain("old key is invalid");
    expect(JSON.stringify(result)).not.toContain("sk-sp-");
    expect(JSON.stringify(result)).not.toContain(derivedSecret);
    expect(readFileSync(secretFile, "utf8").trim()).toBe(derivedSecret);
  },
);
test.each(["account", "user", "site", "key", "file", "lookup failure"])(
  "a change at final reset verification stops before file reservation or submission: %s",
  async (change) => {
    let changed = false;
    const fixture = setup({ secretFile }, undefined, (api) => {
      if (api === loginInfo)
        return login(
          changed && change === "user" ? "102" : "101",
          changed && change === "account" ? "200" : "100",
        );
      if (changed && change === "lookup failure") throw new Error("Cannot verify " + secret);
      return { keyId: changed && change === "key" ? 43 : 42, apikey: secret };
    });
    await reviewReset(fixture);
    const command = commands.tokenPlanKeyReset;
    const prepared = await fixture.prepare(command);
    expect(prepared?.confirmation?.matched).toBe(true);
    changed = true;
    const alternate = secretFile + "-other";
    if (change === "file") fixture.ctx.flags.secretFile = alternate;
    if (change === "site")
      fixture.ctx.client.prepareConsoleCredential = async () => ({
        site: "international",
        region: "cn-beijing",
      });
    await expect(
      command.run({ ...fixture.ctx, confirmed: true, prepared: prepared?.data } as never),
    ).rejects.toThrow(
      change === "lookup failure" ? "Cannot verify [REDACTED]" : "Reset target changed",
    );
    expect(fixture.call.mock.calls).toEqual([...resetReads, ...resetReads]);
    expect(fixture.result).not.toHaveBeenCalled();
    expect(existsSync(secretFile) || existsSync(alternate)).toBe(false);
  },
);
test.each([
  "no account",
  "no key",
  "other parent",
  "missing child",
  "wrong owner",
  "duplicate child",
])("reset refuses unverifiable ownership: %s", async (problem) => {
  const fixture = setup(
    { secretFile, parentKeyId: "42", childKeyId: derivedKey.childKeyId },
    undefined,
    (api) => {
      if (api === loginInfo) return problem === "no account" ? login("invalid") : login();
      if (api.endsWith("getKeyByUid"))
        return problem === "no key" ? null : { key_id: problem === "other parent" ? 99 : 42 };
      if (problem === "wrong owner") return { items: [{ ...derivedKey, parentKeyId: 77 }] };
      return { items: problem === "duplicate child" ? [derivedKey, derivedKey] : [] };
    },
  );
  await expect(fixture.prepare(commands.tokenPlanKeyReset)).rejects.toThrow(/account|key/i);
  const calls = fixture.call.mock.calls.map(([api]) => api);
  expect(calls).toEqual([
    loginInfo,
    ...(problem === "no account" ? [] : [keyRoot + "getKeyByUid"]),
    ...(["missing child", "wrong owner", "duplicate child"].includes(problem)
      ? [derivedPath + "/list"]
      : []),
  ]);
  expect(existsSync(secretFile)).toBe(false);
});
test("unrelated child list cannot confirm delivery or authorize connect", async () => {
  const fixture = setup({ secretFile, parentKeyId: "42" }, undefined, (api) => {
    if (api.endsWith("getKeyByUid")) return { keyId: 42, maskApikey: "sk-sp-****else" };
    if (api.endsWith("/list")) return { items: [{ ...derivedKey, parentKeyId: "43" }] };
    return { ...derivedKey, apikey: derivedSecret };
  });
  await expect(fixture.execute(commands.tokenPlanKeyCreate)).rejects.toThrow("Keep");
  expect(readFileSync(secretFile, "utf8").trim()).toBe(derivedSecret);
  expect(await comparePersonalKey(fixture.ctx.client as unknown as Client, secret)).toBe(
    "unverified",
  );
});
test.each(["sk-sp-****abcd", "sk-sp-", "sk-sp-has space", "not-a-key", "sk-sp-value\n"])(
  "personal create and reset reject incomplete secrets without retry: %j",
  async (invalidKey) => {
    for (const command of [commands.tokenPlanKeyCreate, commands.tokenPlanKeyReset]) {
      const fixture = setup({ secretFile }, undefined, (api) => {
        if (api === loginInfo) return login();
        if (api.endsWith("getKeyByUid")) return { key_id: 42 };
        return { key_id: 42, apikey: invalidKey };
      });
      const reset = command === commands.tokenPlanKeyReset;
      if (reset) await reviewReset(fixture);
      await expect(fixture.execute(command)).rejects.toThrow("Full Token Plan key unavailable");
      expect(existsSync(secretFile)).toBe(false);
      expect(fixture.call.mock.calls).toEqual([
        ...(reset ? [...resetReads, ...resetReads] : []),
        reset ? [keyRoot + "resetByUid", {}] : [keyRoot + "create", { name: "CLI" }],
      ]);
      expect(fixture.result.mock.calls[0][0]).toMatchObject({
        state: "pending",
        automaticRetry: false,
      });
      expect(JSON.stringify(fixture.result.mock.calls)).not.toContain(invalidKey);
    }
  },
);
test.each([commands.tokenPlanKeyCreate, commands.tokenPlanKeyReset])(
  "personal write reserves a private file, verifies ID and hides both representations",
  async (command) => {
    const fixture = setup({ secretFile }, undefined, (api) => {
      if (api === loginInfo) return login();
      return api.endsWith("getKeyByUid")
        ? { key_id: 42, mask_apikey: "masked-value" }
        : { key_id: 42, apikey: secret, mask_apikey: "masked-value" };
    });
    const reset = command === commands.tokenPlanKeyReset;
    if (reset) await reviewReset(fixture);
    expect((await fixture.execute(command)).state).toBe("ok");
    expect(fixture.call.mock.calls).toEqual([
      ...(reset ? [...resetReads, ...resetReads] : []),
      reset ? [keyRoot + "resetByUid", {}] : [keyRoot + "create", { name: "CLI" }],
      [keyRoot + "getKeyByUid", {}],
    ]);
    expect(readFileSync(secretFile, "utf8").trim()).toBe(secret);
    expect(statSync(secretFile).mode & 0o077).toBe(0);
    expect(JSON.stringify(fixture.result.mock.calls)).not.toMatch(/sk-sp-fixture|masked-value/);
    await expect(fixture.execute(command)).rejects.toThrow(/EEXIST/);
    expect(fixture.call).toHaveBeenCalledTimes(reset ? 6 : 2);
  },
);
test("personal key get emits only ID even on unexpected cleartext", async () => {
  const fixture = setup({}, undefined, () => ({
    key_id: 2,
    apikey: secret,
    mask_apikey: "masked-value",
  }));
  expect(await fixture.execute(commands.tokenPlanKeyGet)).toMatchObject({ keyId: 2, exists: true });
  expect(JSON.stringify(fixture.result.mock.calls)).not.toMatch(/sk-sp-fixture|masked-value/);
});
test("readback mismatch keeps delivered key and exits pending", async () => {
  let written = false;
  const fixture = setup({ secretFile }, undefined, (api) => {
    if (api === loginInfo) return login();
    if (api.endsWith("getKeyByUid")) return { key_id: written ? 41 : 42 };
    written = true;
    return { key_id: 42, key: secret };
  });
  await reviewReset(fixture);
  await expect(fixture.execute(commands.tokenPlanKeyReset)).rejects.toThrow(/Keep/);
  expect(fixture.result.mock.calls[0][0]).toMatchObject({
    state: "pending",
    completed: [],
    partial: true,
  });
  expect(readFileSync(secretFile, "utf8").trim()).toBe(secret);
});
test("symlink destination stops before mutation and failed creation leaves no empty file", async () => {
  const fixture = setup({ secretFile }, undefined, () => {
    throw new Error("rejected");
  });
  await expect(fixture.execute(commands.tokenPlanKeyCreate)).rejects.toThrow("rejected");
  expect(existsSync(secretFile)).toBe(false);
  symlinkSync(secretFile + ".target", secretFile);
  await expect(fixture.execute(commands.tokenPlanKeyCreate)).rejects.toThrow(/EEXIST/);
  expect(fixture.call).toHaveBeenCalledTimes(1);
});
test("invite create, get and revoke verify organization, encode secrets and never accept", async () => {
  let active = false;
  const request = vi.fn(({ action, queryParams, path }: Request) => {
    if (action === "GetOrganization") return { Data: { OrgId: "org" } };
    expect(path).toMatch(/^\/tokenplan\/invite\/link\/(get|create|revoke)$/);
    if (action === "CreateTokenPlanInviteLink") {
      expect(queryParams).toEqual({ SsoSource: "SAML", ExpireType: "DAYS_7" });
      active = true;
    }
    if (action === "RevokeTokenPlanInviteLink") active = false;
    return {
      Success: true,
      Data: active ? { Token: "invite-secret/?&token", ExpireTime: 1900000000000 } : null,
    };
  });
  const fixture = setup(
    { orgId: "org", secretFile, ssoSource: "SAML", expireType: "DAYS_7" },
    request,
  );
  expect(await fixture.execute(commands.tokenPlanInviteLinkCreate)).toMatchObject({
    delivered: true,
    state: "ok",
  });
  const url = new URL(readFileSync(secretFile, "utf8").trim());
  expect(url.searchParams.get("token")).toBe("invite-secret/?&token");
  expect(url.searchParams.get("orgId")).toBe("org");
  expect(url.hostname).toBe("tokenplan-enterprise.bailian.aliyunportal.com");
  expect(fixture.result.mock.calls[0][1].text).toContain(secretFile);
  expect(JSON.stringify(fixture.result.mock.calls)).not.toMatch(/invite-secret|accept-invite/);
  await expect(fixture.execute(commands.tokenPlanInviteLinkCreate)).rejects.toThrow("Revoke");
  expect(
    await setup({ orgId: "org" }, request).execute(commands.tokenPlanInviteLinkGet),
  ).toMatchObject({ exists: true });
  const revoke = setup({ orgId: "org" }, request);
  expect(await revoke.execute(commands.tokenPlanInviteLinkRevoke)).toMatchObject({ revoked: true });
  expect(revoke.result.mock.calls[0][1].text).toContain("link revoked");
  expect(
    await setup({ orgId: "org" }, request).execute(commands.tokenPlanInviteLinkRevoke),
  ).toMatchObject({ state: "unchanged" });
  expect(
    request.mock.calls.filter(([row]) => row.action === "RevokeTokenPlanInviteLink"),
  ).toHaveLength(1);
  await expect(
    setup({ orgId: "other" }, request).execute(commands.tokenPlanInviteLinkRevoke),
  ).rejects.toThrow("organization");
});
test.each([
  [commands.tokenPlanInviteLinkGet, "GetTokenPlanInviteLink"],
  [commands.tokenPlanInviteLinkCreate, "GetTokenPlanInviteLink"],
  [commands.tokenPlanInviteLinkRevoke, "GetTokenPlanInviteLink"],
  [commands.tokenPlanInviteLinkCreate, "CreateTokenPlanInviteLink"],
  [commands.tokenPlanInviteLinkRevoke, "RevokeTokenPlanInviteLink"],
] as const)("malformed invite response remains private for %s at %s", async (command, action) => {
  const fixture = setup(
    { orgId: "org", secretFile, ssoSource: "SAML", expireType: "DAYS_7" },
    (request) => {
      if (request.action === "GetOrganization") return { Data: { OrgId: "org" } };
      if (request.action === action)
        return { Message: "Invalid token=fixture-private-invite", Data: { Token: 123 } };
      return {
        Success: true,
        Data: command === commands.tokenPlanInviteLinkCreate ? null : { Token: "existing-invite" },
      };
    },
  );
  let failure: unknown;
  try {
    await fixture.execute(command);
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(BailianError);
  expect((failure as Error).message).toContain("Invalid");
  expect((failure as Error).message).not.toContain("fixture-private-invite");
  expect(JSON.stringify(fixture.result.mock.calls)).not.toMatch(
    /fixture-private-invite|existing-invite/,
  );
  expect(existsSync(secretFile)).toBe(false);
  expect(
    fixture.openApiQueryJson.mock.calls.filter(([request]) => request.action === action),
  ).toHaveLength(1);
});
test.each([undefined, false])(
  "invite failures (%j) redact a known token without a token label",
  async (success) => {
    const fixture = setup({ orgId: "org" }, ({ action }) =>
      action === "GetOrganization"
        ? { Data: { OrgId: "org" } }
        : {
            Success: success,
            Message: "Invalid invitation fixture-private-invite",
            Data: { Token: "fixture-private-invite" },
          },
    );
    await expect(fixture.execute(commands.tokenPlanInviteLinkGet)).rejects.toThrow(
      "Invalid invitation [REDACTED]",
    );
  },
);
test("invite schema errors preserve non-sensitive service diagnostics", async () => {
  const fixture = setup({ orgId: "org" }, ({ action }) =>
    action === "GetOrganization"
      ? { Data: { OrgId: "org" } }
      : { Message: "Fixture configuration is unavailable", Data: { Token: 123 } },
  );
  await expect(fixture.execute(commands.tokenPlanInviteLinkGet)).rejects.toThrow(
    "Fixture configuration is unavailable",
  );
});
const personal = () => ({ instanceCode: "example-instance", status: "VALID" });
test.each(["personal", "team"])(
  "payment %s accepts V3 envelopes and verifies unbind",
  async (edition) => {
    let bound = true;
    const request = vi.fn(({ action, queryParams, version }: Request) => {
      expect(version).toBe("2023-09-30");
      if (action === "GetBindPaymentMethod") {
        expect(queryParams.PaymentMethodBindKey).toBe(
          edition === "team" ? "sfm_tokenplanteams_dp_cn" : "example-instance",
        );
        const data = { PId: 123, PaymentMethodName: "a***", AgreementType: "ALIPAY" };
        return bound
          ? edition === "team"
            ? data
            : { Data: data }
          : { RequestId: "request", Data: null };
      }
      expect(action).toBe("DeletePaymentMethod");
      expect(queryParams).toEqual({ PId: "123" });
      bound = false;
      return { Data: true };
    });
    expect(
      await setup({ edition }, request, personal).execute(commands.tokenPlanPaymentGet),
    ).toMatchObject({ account: "a***", bound: true });
    const fixture = setup({ edition }, request, personal);
    expect((await fixture.prepare(commands.tokenPlanPaymentUnbind))?.risk?.reason).toBe("billing");
    expect(bound).toBe(true);
    expect(await fixture.execute(commands.tokenPlanPaymentUnbind)).toMatchObject({
      bound: false,
      state: "ok",
    });
    expect(
      await setup({ edition }, request, personal).execute(commands.tokenPlanPaymentUnbind),
    ).toMatchObject({ state: "unchanged" });
    expect(request.mock.calls.filter(([row]) => row.action === "DeletePaymentMethod")).toHaveLength(
      1,
    );
  },
);
test.each([
  {},
  { Data: { PId: Number.MAX_SAFE_INTEGER + 1 } },
  { Data: { AgreementType: "ALIPAY" } },
])("invalid payment state refuses a write", async (data) => {
  const fixture = setup({ edition: "team" }, () => data);
  await expect(fixture.execute(commands.tokenPlanPaymentUnbind)).rejects.toThrow("Unverified");
  expect(fixture.openApiQueryJson).toHaveBeenCalledTimes(1);
});
test("an agreement still visible after unbind is pending", async () => {
  const fixture = setup({ edition: "team" }, ({ action }) =>
    action === "DeletePaymentMethod" ? { Data: true } : { PId: "p1" },
  );
  await expect(fixture.execute(commands.tokenPlanPaymentUnbind)).rejects.toThrow("Check payment");
  expect(fixture.result.mock.calls[0][0].state).toBe("pending");
});
test.each(["personal", "team"])(
  "renewal %s reads before writing, validates period, checks both directions",
  async (edition) => {
    let enabled = false;
    const request = vi.fn(({ action, version, queryParams }: Request) => {
      if (action === "QueryRenewPeriod") {
        expect(version).toBe("2023-09-30");
        return {
          Data: {
            Data: [
              { Period: "1", PeriodUnit: "Year" },
              { Period: 3, PeriodUnit: "Month" },
            ],
          },
        };
      }
      expect(version).toBe("2017-12-14");
      if (action === "QueryAvailableInstances")
        return {
          Data: {
            InstanceList: [
              {
                InstanceID: "example-instance",
                ProductCode: "solo",
                RenewStatus: enabled ? "AutoRenewal" : "ManualRenewal",
                RenewalDuration: 1,
                RenewalDurationUnit: "Y",
              },
            ],
          },
        };
      if (action === "CheckTokenPlanAutoRenewal")
        return { Data: { AutoRenewal: enabled ? 1 : 0, RenewalPeriod: 1, RenewalPeriodUnit: "Y" } };
      expect(action).toBe(edition === "team" ? "TokenPlanSetRenewal" : "SetRenewal");
      if (edition === "team") expect(queryParams.AutoRenewal).toBe(enabled ? 0 : 1);
      else {
        expect(queryParams).toMatchObject({
          InstanceIDs: "example-instance",
          ProductCode: "solo",
          RenewalStatus: enabled ? "ManualRenewal" : "AutoRenewal",
        });
        if (enabled) expect(queryParams).not.toHaveProperty("RenewalPeriod");
      }
      if (!enabled) expect(queryParams).toMatchObject({ RenewalPeriodUnit: "Y", RenewalPeriod: 1 });
      enabled = !enabled;
      return { Success: true };
    });
    const read = setup({ edition }, request, personal);
    expect(await read.execute(commands.tokenPlanAutorenewPeriods)).toMatchObject({
      periods: ["1Y", "3M"],
    });
    await expect(
      setup({ edition, mode: "on", period: "1M" }, request, personal).execute(
        commands.tokenPlanAutorenewSet,
      ),
    ).rejects.toThrow("Unsupported");
    const on = () => setup({ edition, mode: "on", period: "1Y" }, request, personal);
    expect((await on().prepare(commands.tokenPlanAutorenewSet))?.risk?.reason).toBe("billing");
    expect(enabled).toBe(false);
    expect(await on().execute(commands.tokenPlanAutorenewSet)).toMatchObject({
      state: "ok",
      after: { enabled: true },
    });
    expect(await on().execute(commands.tokenPlanAutorenewSet)).toMatchObject({
      state: "unchanged",
    });
    expect(
      await setup({ edition, mode: "off" }, request, personal).execute(
        commands.tokenPlanAutorenewSet,
      ),
    ).toMatchObject({ after: { enabled: false } });
  },
);
test("payment request uses ACS signature, product key and V3 endpoint without a body", async () => {
  const transport = vi
    .spyOn(httpTransport, "fetch")
    .mockResolvedValue(Response.json({ RequestId: "id", Data: null }));
  const settings = buildSettings({ flags: {}, env: {}, file: {}, configPath: "/tmp/unused" });
  const client = new Client({
    baseUrl: REGIONS.cn,
    settings,
    identity: { binName: "bl", clientName: "fixture", version: "test", npmPackage: "fixture" },
    openApiCred: { source: "env", accessKeyId: "fixture", accessKeySecret: "fixture-secret" },
  });
  const fixture = setup({ edition: "team" });
  await commands.tokenPlanPaymentGet.run({ ...fixture.ctx, client } as never);
  const [url, options] = transport.mock.calls[0];
  expect(url).toBe("https://business.aliyuncs.com/?PaymentMethodBindKey=sfm_tokenplanteams_dp_cn");
  expect(options?.method).toBe("POST");
  expect(options?.body).toBeUndefined();
  const headers = new Headers(options?.headers);
  expect(headers.get("x-acs-version")).toBe("2023-09-30");
  expect(headers.get("x-acs-action")).toBe("GetBindPaymentMethod");
  expect(headers.get("authorization")).toContain("ACS3-HMAC-SHA256");
});
test.each(VALID_AGENT_NAMES)(
  "stage and verify %s in isolated home without leaking a key",
  (agent) => {
    writeFileSync(secretFile, secret, { mode: 0o600 });
    const staged = stageConnection(agent, "model-example", "cn-beijing", secretFile);
    expect(staged.changes.length).toBeGreaterThan(0);
    expect(JSON.stringify(staged)).not.toContain(secret);
    for (const row of staged.changes) {
      expect(row.path.startsWith(home.home + "/")).toBe(true);
      expect(existsSync(row.path)).toBe(false);
    }
    const written = staged.apply();
    expect(written.success).toBe(true);
    expect(
      written.saved.every((row) => row.verified && (statSync(row.path).mode & 0o077) === 0),
    ).toBe(true);
    expect(written.saved.some((row) => readFileSync(row.path, "utf8").includes(secret))).toBe(true);
    expect(
      stageConnection(agent, "model-example", "cn-beijing", secretFile).apply().saved,
    ).toHaveLength(0);
    const updated = stageConnection(agent, "model-2", "cn-beijing", secretFile).apply();
    expect(updated.success).toBe(true);
    expect(updated.saved.some((row) => row.backup && existsSync(row.backup))).toBe(true);
  },
);
test("agent plan detects concurrent edits and refuses corrupt files", () => {
  writeFileSync(secretFile, secret, { mode: 0o600 });
  stageConnection("codex", "one", "cn-beijing", secretFile).apply();
  const staged = stageConnection("codex", "two", "cn-beijing", secretFile);
  writeFileSync(join(home.home, ".codex", "config.toml"), "[broken");
  expect(staged.apply().success).toBe(false);
  expect(() => stageConnection("codex", "two", "cn-beijing", secretFile)).toThrow(
    "Cannot read Codex config",
  );
});
test("Codex checks provider compatibility when applying a connection", () => {
  const bin = join(home.home, "bin");
  mkdirSync(bin);
  if (process.platform === "win32") {
    const pkg = join(bin, "node_modules", "@openai", "codex");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(bin, "codex.cmd"), '"%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js"');
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({ name: "@openai/codex", version: "0.117.0" }),
    );
  } else {
    writeFileSync(join(bin, "codex"), "#!/bin/sh\nprintf 'codex 0.117.0\\n'\n", { mode: 0o700 });
  }
  vi.stubEnv("PATH", bin);
  writeFileSync(secretFile, secret, { mode: 0o600 });
  const plan = stageConnection("codex", "model", "cn-beijing", secretFile);
  expect(existsSync(join(home.home, ".codex"))).toBe(false);
  expect(plan.apply()).toEqual({ saved: [], success: false });
  expect(existsSync(join(home.home, ".codex", "config.toml"))).toBe(false);
});
test("Codex activates a new private provider credential only after the connection is applied", () => {
  const directory = join(home.home, ".codex");
  mkdirSync(directory);
  const globalLogin = join(directory, "auth.json");
  writeFileSync(globalLogin, JSON.stringify({ auth_mode: "chatgpt" }));
  writeFileSync(secretFile, secret, { mode: 0o600 });
  const first = stageConnection("codex", "model", "cn-beijing", secretFile);
  expect(readdirSync(directory)).toEqual(["auth.json"]);
  expect(first.apply().success).toBe(true);
  const configPath = join(directory, "config.toml");
  const credentialPath = () => {
    const config = parseToml(readFileSync(configPath, "utf8")) as {
      model_providers: Record<string, { auth: { args: string[] } }>;
    };
    return config.model_providers["bailian-cli"]!.auth.args[1]!;
  };
  const old = credentialPath();
  writeFileSync(secretFile, "sk-sp-rotated");
  const next = stageConnection("codex", "model", "cn-beijing", secretFile);
  const replacement = next.changes.find((change) => change.change === "create")!;
  expect(existsSync(replacement.path)).toBe(false);
  expect(credentialPath()).toBe(old);
  expect(next.apply().success).toBe(true);
  expect(credentialPath()).toBe(replacement.path);
  expect(JSON.parse(readFileSync(old, "utf8"))).toEqual({ api_key: secret });
  expect(JSON.parse(readFileSync(replacement.path, "utf8"))).toEqual({ api_key: "sk-sp-rotated" });
  expect(statSync(replacement.path).mode & 0o077).toBe(0);
  expect(JSON.parse(readFileSync(globalLogin, "utf8"))).toEqual({ auth_mode: "chatgpt" });
});
function seatClient(
  initial: (string | null)[],
  options: {
    partial?: boolean;
    invisible?: boolean;
    workspaces?: string[];
    wrongTier?: boolean;
  } = {},
) {
  let holders = [...initial];
  let writes = 0;
  const request = vi.fn(({ action, queryParams, path }: Request) => {
    switch (action) {
      case "GetOrganization":
        return { Data: { OrgId: "org" } };
      case "GetTokenPlanAccountDetail":
        return {
          Data: {
            AccountId: "owner",
            OrgMemberships: [
              {
                OrgId: "org",
                RoleCode: "ORG_OWNER",
                Workspaces: (options.workspaces ?? ["workspace"]).map((WorkspaceId) => ({
                  WorkspaceId,
                })),
              },
            ],
          },
        };
      case "GetSeatSubscriptionSummary":
        return {
          Data: {
            ProductCode: queryParams.ProductCode,
            SubscriptionGroupList: [
              {
                SpecType: "pro",
                SubscriptionTotalNumber: holders.length,
                SubscriptionAssignedNumber: holders.filter(Boolean).length,
                EquityList: [{ EquityType: "CREDITS", TotalValue: 10, SurplusValue: 5 }],
              },
            ],
          },
        };
      case "GetSubscriptionSeatDetails": {
        const visible = writes && options.invisible ? [] : holders;
        return {
          Data: {
            Total: visible.length,
            Items: visible.map((account, index) => ({
              SeatId: "seat" + index,
              SpecType: options.wrongTier ? "max" : "pro",
              AccountId: account,
              AccountName: account,
              Status: "NORMAL",
              AssignedStatus: account ? "ASSIGNED" : "UNASSIGNED",
            })),
          },
        };
      }
      case "BatchRevokeSeats": {
        expect(path).toBe("/tokenplan/subscription/seat-revocations");
        expect(JSON.parse(queryParams.Items as string)).toEqual([
          { AccountId: "one", WorkspaceId: "workspace" },
        ]);
        writes++;
        holders = holders.map((id) => (id === "one" ? null : id));
        return { Success: true };
      }
      case "BatchAssignSeats": {
        writes++;
        const ids = queryParams.AccountIds as string[];
        for (const id of options.partial ? ids.slice(0, 1) : ids)
          holders[holders.indexOf(null)] = id;
        return { Success: true };
      }
      case "AddOrganizationMember":
        writes++;
        return { Success: true, Data: { AccountId: "new", SeatAssigned: false } };
      default:
        throw new Error(action);
    }
  });
  return { request, count: () => writes };
}
test.each([commands.tokenPlanAssignSeats, commands.tokenPlanRevokeSeats])(
  "seat write preserves original failure diagnostics after readback",
  async (command) => {
    const revoke = command === commands.tokenPlanRevokeSeats;
    const server = seatClient(revoke ? ["one"] : [null]);
    const failure = new BailianError("fixture service failure", ExitCode.NETWORK, "original hint", {
      api: { httpStatus: 503, apiCode: "FixtureFailure", requestId: "fixture-request-id" },
    });
    const fixture = setup({ accountId: ["one"], seatType: "pro" }, (request) => {
      if (request.action === (revoke ? "BatchRevokeSeats" : "BatchAssignSeats")) throw failure;
      return server.request(request);
    });
    await expect(fixture.execute(command)).rejects.toBe(failure);
    expect(failure.toJSON().error).toMatchObject({
      code: ExitCode.NETWORK,
      http_status: 503,
      api_code: "FixtureFailure",
      request_id: "fixture-request-id",
      hint: "original hint",
    });
    expect(fixture.result.mock.calls[0][0]).toMatchObject({
      state: "pending",
      verified: [],
      unresolved: ["one"],
      automaticRetry: false,
    });
    expect(
      fixture.openApiQueryJson.mock.calls.filter(([request]) => request.action.startsWith("Batch")),
    ).toHaveLength(1);
  },
);
test.each(["sk-sp-****abcd", "sk-sp-", "sk-sp-has space", "not-a-key", undefined])(
  "team key rejects incomplete cleartext without retry: %j",
  async (invalidKey) => {
    const server = seatClient(["owner"]);
    const fixture = setup(
      { accountId: "owner", workspaceId: "workspace", secretFile },
      (request) =>
        request.action === "CreateTokenPlanKey"
          ? { Success: true, Data: { ApiKeyId: "key-fixture", PlainApiKey: invalidKey } }
          : server.request(request),
    );
    await expect(fixture.execute(commands.tokenPlanCreateKey)).rejects.toThrow(
      "Full Token Plan key unavailable",
    );
    expect(existsSync(secretFile)).toBe(false);
    expect(fixture.result.mock.calls[0][0]).toMatchObject({
      state: "pending",
      automaticRetry: false,
    });
    const writes = fixture.openApiQueryJson.mock.calls.filter(
      ([request]) => request.action === "CreateTokenPlanKey",
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]?.[0].queryParams).toMatchObject({ Name: "CLI", Description: "" });
  },
);
test("team key sends trimmed metadata and delivers valid cleartext privately", async () => {
  const server = seatClient(["owner"]);
  const fixture = setup(
    {
      accountId: "owner",
      workspaceId: "workspace",
      secretFile,
      name: " dev ",
      description: " Dev key ",
    },
    (request) =>
      request.action === "CreateTokenPlanKey"
        ? { Success: true, Data: { ApiKeyId: "key-fixture", PlainApiKey: secret } }
        : server.request(request),
  );
  expect(await fixture.execute(commands.tokenPlanCreateKey)).toMatchObject({
    state: "ok",
    delivered: true,
    keyId: "key-fixture",
  });
  expect(fixture.openApiQueryJson).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "CreateTokenPlanKey",
      queryParams: expect.objectContaining({ Name: "dev", Description: "Dev key" }),
    }),
  );
  expect(readFileSync(secretFile, "utf8").trim()).toBe(secret);
  expect(statSync(secretFile).mode & 0o077).toBe(0);
  expect(JSON.stringify(fixture.result.mock.calls)).not.toContain(secret);
});
test("seat assignment rejects the entire batch and lists all unresolved IDs", async () => {
  const server = seatClient([null]);
  const fixture = setup({ accountId: ["one", "two"], seatType: "pro" }, server.request);
  await expect(fixture.execute(commands.tokenPlanAssignSeats)).rejects.toThrow("one, two");
  expect(server.count()).toBe(0);
});
test("preflight skips current holders and deduplicates, then rechecks", async () => {
  const server = seatClient(["one", null]);
  const fixture = setup({ accountId: ["one", "two", "two"], seatType: "pro" }, server.request);
  const planned = await fixture.prepare(commands.tokenPlanAssignSeats);
  expect(planned?.preview).toMatchObject({ submit: ["two"], unchanged: ["one"] });
  expect(server.count()).toBe(0);
  expect(await fixture.execute(commands.tokenPlanAssignSeats)).toMatchObject({ verified: ["two"] });
  await fixture.execute(commands.tokenPlanAssignSeats);
  expect(server.count()).toBe(1);
});
test("partial seat assignment identifies each unresolved target", async () => {
  const server = seatClient([null, null], { partial: true });
  const fixture = setup({ accountId: ["one", "two"], seatType: "pro" }, server.request);
  await expect(fixture.execute(commands.tokenPlanAssignSeats)).rejects.toThrow("list-seats");
  expect(fixture.result.mock.calls[0][0]).toMatchObject({
    state: "pending",
    verified: ["one"],
    unresolved: ["two"],
  });
});
test("revocation is idempotent and does not remove a member", async () => {
  const server = seatClient(["one", "two"]);
  const fixture = setup({ accountId: ["one", "none"] }, server.request);
  expect(await fixture.execute(commands.tokenPlanRevokeSeats)).toMatchObject({
    verified: ["one"],
    unchanged: ["none"],
  });
  expect(fixture.result.mock.calls[0][1].text).toMatch(/one.*Revoked/);
  expect(fixture.result.mock.calls[0][1].text).toMatch(/none.*No seat/);
  await fixture.execute(commands.tokenPlanRevokeSeats);
  expect(fixture.result.mock.calls[1][1].text).toContain("No seats to revoke");
  expect(server.count()).toBe(1);
});
test("loss of seat visibility cannot prove revocation", async () => {
  const server = seatClient(["one"], { invisible: true });
  const fixture = setup({ accountId: ["one"] }, server.request);
  await expect(fixture.execute(commands.tokenPlanRevokeSeats)).rejects.toThrow("list-seats");
  expect(fixture.result.mock.calls[0][0].unresolved).toEqual(["one"]);
  expect(fixture.result.mock.calls[0][1].text).toMatch(/one.*Unverified/);
});
test("seat dry-run keeps the structured plan and only customizes revocation text", async () => {
  for (const command of [commands.tokenPlanRevokeSeats, commands.tokenPlanAssignSeats]) {
    const server = seatClient(["one", null]);
    const revoke = command === commands.tokenPlanRevokeSeats;
    const fixture = setup({ accountId: [revoke ? "one" : "two"], seatType: "pro" }, server.request);
    expect((await fixture.prepare(command))?.renderDryRun).toBeUndefined();
    fixture.ctx.settings.output = "text";
    const prepared = await fixture.prepare(command);
    if (revoke) {
      prepared?.renderDryRun?.();
      expect(fixture.result.mock.calls[0][0]).toEqual({
        plan: prepared?.preview,
        risk: prepared?.risk,
        notices: [],
      });
      expect(fixture.result.mock.calls[0][1].text).toMatch(/one.*To revoke/);
    } else expect(prepared?.renderDryRun).toBeUndefined();
    expect(server.count()).toBe(0);
  }
});
test.each([{ workspaces: ["left", "right"] }, { wrongTier: true }])(
  "ambiguous targets never write",
  async (options) => {
    const server = seatClient(["one"], options);
    await expect(
      setup({ accountId: ["one"], seatType: "pro" }, server.request).execute(
        commands.tokenPlanAssignSeats,
      ),
    ).rejects.toThrow();
    expect(server.count()).toBe(0);
  },
);
test("adding a member cannot imply seat assignment", async () => {
  const server = seatClient([null]);
  const fixture = setup({ orgId: "org", accountName: "new", specType: "pro" }, server.request);
  await expect(fixture.execute(commands.tokenPlanAddMember)).rejects.toThrow("membership");
  expect(fixture.result.mock.calls[0][0]).toMatchObject({
    memberAdded: true,
    seatAssigned: false,
    state: "pending",
  });
});
test("known duplicate account name stops before submission", async () => {
  const server = seatClient(["one"]);
  await expect(
    setup({ orgId: "org", accountName: "one" }, server.request).execute(
      commands.tokenPlanAddMember,
    ),
  ).rejects.toThrow("Name already present");
  expect(server.count()).toBe(0);
});
const adminResponse = {
  Data: { AccountId: "admin", OrgMemberships: [{ OrgId: "org", RoleCode: "ORG_ADMIN" }] },
};
test("default listing follows pages including retired seats without seat IDs", async () => {
  const fixture = setup({}, ({ action, queryParams }) =>
    action === "GetTokenPlanAccountDetail"
      ? adminResponse
      : {
          Data: {
            Items: [{ InstanceCode: "i" + Number(queryParams.PageNo), Status: "REFUNDED" }],
            Total: 2,
            PageNo: Number(queryParams.PageNo),
          },
        },
  );
  expect(await fixture.execute(commands.tokenPlanListSeats)).toMatchObject({
    pages: 2,
    completeness: "complete",
    Data: { Total: 2 },
  });
  expect(fixture.openApiQueryJson).toHaveBeenCalledTimes(3);
});
test("listing rejects repeated pages", async () => {
  const fixture = setup({}, ({ action }) =>
    action === "GetTokenPlanAccountDetail"
      ? adminResponse
      : {
          Data: { Items: [{ InstanceCode: "duplicated", Status: "REFUNDED" }], Total: 2 },
        },
  );
  await expect(fixture.execute(commands.tokenPlanListSeats)).rejects.toThrow(/Inconsistent/);
});
test("personal agent preview is read-only, checks model membership and selected tools", async () => {
  const flags = {
    edition: "personal",
    model: "supported",
    agent: "codex",
    preview: true,
    withTools: ["search"],
  };
  const gateway = (api: string) => {
    if (api.endsWith("/subscription"))
      return { status: "VALID", specCode: "pro", endTime: Date.now() + 600000 };
    if (api.endsWith("/usage"))
      return { per1MonthPercentage: 0.5, promoTotalCredits: 100, promoUsedCredits: 25 };
    if (api.endsWith("listTokenPlanModels")) return { total: 1, list: [{ modelId: "supported" }] };
    if (api.endsWith("token-plan.detail"))
      return {
        items: [{ title: "Search", hasResourcePack: true, planCodes: ["search", "extra"] }],
      };
    if (api.endsWith("getKeyByUid")) return { key_id: 42, mask_apikey: "sk-****vate" };
    if (api.endsWith("aiNativeGuide")) return "https://help.aliyun.com/guide";
    if (api.endsWith("queryTokenPlanEquityInfo")) return { tokenPlanEquityInfos: [] };
    if (api.endsWith("addon/summary")) return { activeCount: 0 };
    throw new Error(api);
  };
  const fixture = setup(flags, undefined, gateway);
  const data = await fixture.execute(commands.tokenPlanConnect);
  expect(data.warningCount).toBeGreaterThan(0);
  const text = fixture.result.mock.calls[0][1].text;
  expect(text).toContain("No model call made");
  expect(text).toContain("search");
  expect(text).toContain("50%");
  expect(text).toContain("Promotional Credits  Remaining 75 / 100");
  expect(data.quota.promoRemainingCredits).toBe(75);
  expect(fixture.call.mock.calls.some(([api]) => api.includes("reset-card"))).toBe(false);
  expect(text).not.toMatch(/not_checked|not_run|\[\{/);
  const dry = setup(flags, undefined, gateway);
  dry.ctx.settings.output = "text";
  (await dry.prepare(commands.tokenPlanConnect))?.renderDryRun?.();
  expect(dry.result.mock.calls[0][1].text).toEqual(text);
  expect(fixture.call).toHaveBeenCalledWith(expect.stringMatching(/aiNativeGuide$/), {
    planCodes: ["search"],
  });
  expect(data).toMatchObject({
    state: "preview",
    subscription: "verified",
    included: true,
    invocation: "not_run",
    tools: [{ code: "search", status: "guidance_only" }],
  });
  expect(existsSync(join(home.home, ".codex"))).toBe(false);
  writeFileSync(secretFile, secret, { mode: 0o600 });
  const invalid = setup(
    { ...flags, preview: false, model: "wrong", keyFile: secretFile },
    undefined,
    gateway,
  );
  await expect(invalid.execute(commands.tokenPlanConnect)).rejects.toThrow("Check subscription");
  expect(existsSync(join(home.home, ".codex"))).toBe(false);
  const mismatch = setup({ ...flags, preview: false, keyFile: secretFile }, undefined, (api) =>
    api.endsWith("getKeyByUid") ? { key_id: 42, mask_apikey: "sk-****else" } : gateway(api),
  );
  await expect(mismatch.execute(commands.tokenPlanConnect)).rejects.toThrow("key get");
  expect(existsSync(join(home.home, ".codex"))).toBe(false);
  let keyReads = 0;
  const rotated = setup({ ...flags, preview: false, keyFile: secretFile }, undefined, (api) =>
    api.endsWith("getKeyByUid") && ++keyReads === 2
      ? { key_id: 43, mask_apikey: "sk-sp-****else" }
      : gateway(api),
  );
  await expect(rotated.execute(commands.tokenPlanConnect)).rejects.toThrow("changed after preview");
  expect(existsSync(join(home.home, ".codex"))).toBe(false);
  const apply = setup({ ...flags, preview: false, keyFile: secretFile }, undefined, gateway);
  expect((await apply.prepare(commands.tokenPlanConnect))?.risk?.level).toBe("high");
  expect(await apply.execute(commands.tokenPlanConnect)).toMatchObject({
    local: "verified",
    credential: "mask_consistent",
    invocation: "not_run",
  });
  expect(JSON.stringify(apply.result.mock.calls)).not.toContain(secret);
  expect(JSON.stringify(apply.result.mock.calls)).not.toContain("****vate");
  expect(apply.result.mock.calls[0][1].text).toContain("Local configuration verified");
});
test("ineligible personal plans skip tool requests and never show zero quota", async () => {
  const fixture = setup({}, undefined, () => ({ status: "VALID", specCode: "lite" }));
  expect(await fixture.execute(commands.tokenPlanHarnessQuota)).toMatchObject({
    applicability: "not_applicable",
    items: [],
  });
  expect(fixture.call).toHaveBeenCalledTimes(1);
});
test("credential-bearing service errors cannot leak into diagnostics", async () => {
  const fixture = setup({}, undefined, () => {
    throw new Error("Rejected sk-private-fixture and https://example.org/accept?token=hidden");
  });
  await expect(fixture.execute(commands.tokenPlanKeyGet)).rejects.toThrow(
    "Rejected [REDACTED] and [REDACTED]",
  );
});
test.each(["ORG_MEMBER", "UNKNOWN", "FAILED"])(
  "seat listing isolates multiple memberships when current role is %s",
  async (role) => {
    const fixture = setup({}, ({ action }) => {
      if (action === "GetTokenPlanAccountDetail")
        return {
          Data: {
            AccountId: "self",
            OrgMemberships: [
              { OrgId: "other", RoleCode: "ORG_OWNER" },
              { OrgId: "org", RoleCode: role },
            ],
          },
        };
      if (action === "GetOrganization") {
        if (role === "FAILED") throw new Error("Unavailable");
        return { Data: { OrgId: "org" } };
      }
      return {
        Data: {
          Items: ["self", "hidden"].map((AccountId) => ({
            AccountId,
            SeatId: AccountId,
            AssignedStatus: "ASSIGNED",
          })),
          Total: 2,
        },
      };
    });
    const result = await fixture.execute(commands.tokenPlanListSeats);
    expect(result).toMatchObject({
      scope: "self",
      Data: { Total: 1, Items: [{ SeatId: "self" }] },
    });
    expect(JSON.stringify(fixture.result.mock.calls)).not.toContain("hidden");
  },
);
test("lost response during key reset never repeats a write", async () => {
  const fixture = setup({ secretFile }, undefined, (api) => {
    if (api === loginInfo) return login();
    if (api.endsWith("getKeyByUid")) return { keyId: 42 };
    throw new Error("timeout");
  });
  await reviewReset(fixture);
  await expect(fixture.execute(commands.tokenPlanKeyReset)).rejects.toThrow("timeout");
  expect(fixture.call.mock.calls).toEqual([
    ...resetReads,
    ...resetReads,
    [keyRoot + "resetByUid", {}],
  ]);
  expect(existsSync(secretFile)).toBe(false);
  expect(fixture.result.mock.calls[0][0]).toMatchObject({
    state: "pending",
    automaticRetry: false,
    completed: [],
  });
});
test("a changed agreement blocks deletion after confirmation", async () => {
  let count = 0;
  const fixture = setup({ edition: "team" }, () => ({ PId: String(++count) }));
  await expect(fixture.execute(commands.tokenPlanPaymentUnbind)).rejects.toThrow(
    "Agreement changed",
  );
  expect(fixture.openApiQueryJson.mock.calls.map(([request]) => request.action)).toEqual([
    "GetBindPaymentMethod",
    "GetBindPaymentMethod",
  ]);
});
test("a lost payment response is uncertain without retrying the unbind", async () => {
  const fixture = setup({ edition: "team" }, ({ action }) => {
    if (action === "DeletePaymentMethod") throw new Error("timeout");
    return { PId: "one" };
  });
  await expect(fixture.execute(commands.tokenPlanPaymentUnbind)).rejects.toThrow("timeout");
  expect(fixture.result.mock.calls[0][0]).toMatchObject({
    state: "pending",
    automaticRetry: false,
  });
  expect(
    fixture.openApiQueryJson.mock.calls.filter(
      ([request]) => request.action === "DeletePaymentMethod",
    ),
  ).toHaveLength(1);
});
test("agent avoids all writes when a later file changed since preview", () => {
  writeFileSync(secretFile, secret, { mode: 0o600 });
  stageConnection("codex", "one", "cn-beijing", secretFile).apply();
  const staged = stageConnection("codex", "two", "cn-beijing", secretFile);
  expect(staged.changes.length).toBeGreaterThan(1);
  const first = staged.changes[0].path,
    second = staged.changes[1].path;
  const original = readFileSync(first, "utf8");
  writeFileSync(second, "changed by user");
  expect(staged.apply()).toMatchObject({ success: false, saved: [] });
  expect(readFileSync(first, "utf8")).toBe(original);
  expect(readFileSync(second, "utf8")).toBe("changed by user");
});
test("seat identity changes between plan and submit abort the write", async () => {
  const server = seatClient(["one"]);
  let reads = 0;
  const fixture = setup({ accountId: ["one"] }, (request) => {
    if (request.action === "GetSubscriptionSeatDetails" && ++reads === 2)
      return { Data: { Total: 0, Items: [] } };
    return server.request(request);
  });
  await expect(fixture.execute(commands.tokenPlanRevokeSeats)).rejects.toThrow("ownership changed");
  expect(server.count()).toBe(0);
});
test("unrecognized fields in seat and equity responses are not forwarded", async () => {
  const fixture = setup({}, ({ action }) =>
    action === "GetTokenPlanAccountDetail"
      ? adminResponse
      : {
          Data: {
            Items: [
              {
                SeatId: "seat",
                PlainApiKey: secret,
                EquityList: [{ EquityType: "CREDITS", Token: secret }],
              },
            ],
            Total: 1,
            Token: secret,
          },
          Token: secret,
        },
  );
  expect(await fixture.execute(commands.tokenPlanListSeats)).toMatchObject({
    Data: { Items: [{ SeatId: "seat", EquityList: [{ EquityType: "CREDITS" }] }] },
  });
  expect(JSON.stringify(fixture.result.mock.calls)).not.toContain(secret);
});
test("personal key rotated since preview cannot be copied to the agent", () => {
  writeFileSync(secretFile, secret, { mode: 0o600 });
  const staged = stageConnection("codex", "example", "cn-beijing", secretFile);
  writeFileSync(secretFile, "sk-sp-replaced");
  expect(staged.apply()).toMatchObject({ success: false, saved: [] });
  expect(staged.changes.every((item) => !existsSync(item.path))).toBe(true);
});
test("masked payment name is returned instead of unmasked address", async () => {
  const fixture = setup({ edition: "team" }, () => ({
    PId: "one",
    PaymentMethodName: "person@example.org",
  }));
  expect(await fixture.execute(commands.tokenPlanPaymentGet)).toMatchObject({
    bound: true,
    account: "***rg",
  });
  expect(JSON.stringify(fixture.result.mock.calls)).not.toContain("person@");
});
test("non-administrator cannot view another account through a seat write preview", async () => {
  const fixture = setup({ accountId: ["elsewhere"] }, ({ action }) =>
    action === "GetOrganization"
      ? { Data: { OrgId: "org" } }
      : {
          Data: {
            AccountId: "self",
            OrgMemberships: [
              { OrgId: "org", RoleCode: "ORG_MEMBER", Workspaces: [{ WorkspaceId: "ws" }] },
            ],
          },
        },
  );
  await expect(fixture.prepare(commands.tokenPlanRevokeSeats)).rejects.toThrow("administrator");
  expect(fixture.openApiQueryJson.mock.calls.map(([request]) => request.action)).toEqual([
    "GetOrganization",
    "GetTokenPlanAccountDetail",
  ]);
});
test("team key creation refuses an unverified seat before the secret request", async () => {
  const fixture = setup(
    { accountId: "owner", workspaceId: "workspace", secretFile },
    seatClient([null]).request,
  );
  await expect(fixture.execute(commands.tokenPlanCreateKey)).rejects.toThrow("active seat");
  expect(existsSync(secretFile)).toBe(false);
  expect(
    fixture.openApiQueryJson.mock.calls.some(
      ([request]) => request.action === "CreateTokenPlanKey",
    ),
  ).toBe(false);
});
test("agent setup rejects a pay-as-you-go key before writing configuration", () => {
  writeFileSync(secretFile, "sk-example-payg", { mode: 0o600 });
  expect(() => stageConnection("codex", "example", "cn-beijing", secretFile)).toThrow("sk-sp-");
  expect(existsSync(join(home.home, ".codex", "auth.json"))).toBe(false);
});
