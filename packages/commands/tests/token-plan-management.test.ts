import { beforeEach, afterEach, test, expect, vi } from "vite-plus/test";
import { enterIsolatedHome, type IsolatedHomeHandle } from "e2e/isolation";
import { existsSync, readFileSync, writeFileSync, statSync, symlinkSync } from "node:fs";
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
import { VALID_AGENT_NAMES } from "../src/commands/config/agent/writers.ts";
import { cardRef } from "../src/commands/token-plan/card-ref.ts";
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
    prepareConsoleCredential: async () => ({ site: "domestic" }),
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
test.each(["sk-sp-****abcd", "sk-sp-", "sk-sp-has space", "not-a-key", "sk-sp-value\n"])(
  "personal create and reset reject incomplete secrets without retry: %j",
  async (invalidKey) => {
    for (const command of [commands.tokenPlanKeyCreate, commands.tokenPlanKeyReset]) {
      const fixture = setup({ secretFile }, undefined, () => ({ key_id: 42, apikey: invalidKey }));
      await expect(fixture.execute(command)).rejects.toThrow("Full Token Plan key unavailable");
      expect(existsSync(secretFile)).toBe(false);
      expect(fixture.call).toHaveBeenCalledTimes(1);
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
    const fixture = setup({ secretFile }, undefined, (api) =>
      api.endsWith("getKeyByUid")
        ? { key_id: 42, mask_apikey: "masked-value" }
        : { key_id: 42, apikey: secret, mask_apikey: "masked-value" },
    );
    expect((await fixture.execute(command)).state).toBe("ok");
    expect(fixture.call).toHaveBeenCalledTimes(2);
    expect(readFileSync(secretFile, "utf8").trim()).toBe(secret);
    expect(statSync(secretFile).mode & 0o077).toBe(0);
    expect(JSON.stringify(fixture.result.mock.calls)).not.toMatch(/sk-sp-fixture|masked-value/);
    await expect(fixture.execute(command)).rejects.toThrow(/EEXIST/);
    expect(fixture.call).toHaveBeenCalledTimes(2);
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
  const fixture = setup({ secretFile }, undefined, (api) =>
    api.endsWith("getKeyByUid") ? { key_id: 41 } : { key_id: 42, key: secret },
  );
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
test("card use selects exactly one card and confirms disappearance", async () => {
  let used = false;
  const fixture = setup({ cardRef: cardRef("card-secret") }, undefined, (api, data) => {
    if (api.endsWith("/usage")) return { per5HourPercentage: used ? 0 : 1 };
    if (api.endsWith("/use")) {
      expect(data).toEqual({ cardNo: "card-secret" });
      used = true;
      return {};
    }
    return { result: used ? [] : [{ cardNo: "card-secret", expiresAt: Date.now() + 300000 }] };
  });
  expect(await fixture.execute(commands.tokenPlanResetCardUse)).toMatchObject({
    available: 0,
    improvedWindows: ["per5Hour"],
    state: "ok",
  });
  expect(JSON.stringify(fixture.result.mock.calls)).not.toContain("card-secret");
  await expect(fixture.execute(commands.tokenPlanResetCardUse)).rejects.toThrow("Card");
  expect(fixture.call.mock.calls.filter(([api]) => api.endsWith("/use"))).toHaveLength(1);
});
test("expired reset card never calls use", async () => {
  const fixture = setup({ cardRef: cardRef("card") }, undefined, () => [
    { cardNo: "card", expiresAt: 1 },
  ]);
  await expect(fixture.execute(commands.tokenPlanResetCardUse)).rejects.toThrow("Card");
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
      Data: active ? { Token: "private/?&token", ExpireTime: 1900000000000 } : null,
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
  expect(url.searchParams.get("token")).toBe("private/?&token");
  expect(url.searchParams.get("orgId")).toBe("org");
  expect(url.hostname).toBe("tokenplan-enterprise.bailian.aliyunportal.com");
  expect(JSON.stringify(fixture.result.mock.calls)).not.toContain("private/");
  await expect(fixture.execute(commands.tokenPlanInviteLinkCreate)).rejects.toThrow("Revoke");
  expect(
    await setup({ orgId: "org" }, request).execute(commands.tokenPlanInviteLinkGet),
  ).toMatchObject({ exists: true });
  expect(
    await setup({ orgId: "org" }, request).execute(commands.tokenPlanInviteLinkRevoke),
  ).toMatchObject({ revoked: true });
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
  writeFileSync(staged.changes[0].path, "[broken");
  expect(staged.apply().success).toBe(false);
  expect(() => stageConnection("codex", "two", "cn-beijing", secretFile)).toThrow("Invalid local");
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
    expect(
      fixture.openApiQueryJson.mock.calls.filter(
        ([request]) => request.action === "CreateTokenPlanKey",
      ),
    ).toHaveLength(1);
  },
);
test("team key still delivers valid cleartext privately", async () => {
  const server = seatClient(["owner"]);
  const fixture = setup({ accountId: "owner", workspaceId: "workspace", secretFile }, (request) =>
    request.action === "CreateTokenPlanKey"
      ? { Success: true, Data: { ApiKeyId: "key-fixture", PlainApiKey: secret } }
      : server.request(request),
  );
  expect(await fixture.execute(commands.tokenPlanCreateKey)).toMatchObject({
    state: "ok",
    delivered: true,
    keyId: "key-fixture",
  });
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
  await fixture.execute(commands.tokenPlanRevokeSeats);
  expect(server.count()).toBe(1);
});
test("loss of seat visibility cannot prove revocation", async () => {
  const server = seatClient(["one"], { invisible: true });
  const fixture = setup({ accountId: ["one"] }, server.request);
  await expect(fixture.execute(commands.tokenPlanRevokeSeats)).rejects.toThrow("list-seats");
  expect(fixture.result.mock.calls[0][0].unresolved).toEqual(["one"]);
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
    if (api.endsWith("/usage")) return { per1MonthPercentage: 0.5 };
    if (api.endsWith("listTokenPlanModels")) return { total: 1, list: [{ modelId: "supported" }] };
    if (api.endsWith("token-plan.detail"))
      return {
        items: [{ title: "Search", hasResourcePack: true, planCodes: ["search", "extra"] }],
      };
    if (api.endsWith("getKeyByUid")) return { key_id: 42, mask_apikey: "sk-****vate" };
    if (api.endsWith("aiNativeGuide")) return "https://help.aliyun.com/guide";
    if (api.endsWith("queryTokenPlanEquityInfo")) return { tokenPlanEquityInfos: [] };
    if (api.endsWith("addon/summary")) return { activeCount: 0 };
    if (api.endsWith("reset-card/list")) return { result: [] };
    throw new Error(api);
  };
  const fixture = setup(flags, undefined, gateway);
  const data = await fixture.execute(commands.tokenPlanConnect);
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
  expect(existsSync(join(home.home, ".codex", "auth.json"))).toBe(false);
  writeFileSync(secretFile, secret, { mode: 0o600 });
  const invalid = setup(
    { ...flags, preview: false, model: "wrong", keyFile: secretFile },
    undefined,
    gateway,
  );
  await expect(invalid.execute(commands.tokenPlanConnect)).rejects.toThrow("Check subscription");
  expect(existsSync(join(home.home, ".codex", "auth.json"))).toBe(false);
  const mismatch = setup({ ...flags, preview: false, keyFile: secretFile }, undefined, (api) =>
    api.endsWith("getKeyByUid") ? { key_id: 42, mask_apikey: "sk-****else" } : gateway(api),
  );
  await expect(mismatch.execute(commands.tokenPlanConnect)).rejects.toThrow("key get");
  expect(existsSync(join(home.home, ".codex", "auth.json"))).toBe(false);
  let keyReads = 0;
  const rotated = setup({ ...flags, preview: false, keyFile: secretFile }, undefined, (api) =>
    api.endsWith("getKeyByUid") && ++keyReads === 2
      ? { key_id: 43, mask_apikey: "sk-sp-****else" }
      : gateway(api),
  );
  await expect(rotated.execute(commands.tokenPlanConnect)).rejects.toThrow("changed after preview");
  expect(existsSync(join(home.home, ".codex", "auth.json"))).toBe(false);
  const apply = setup({ ...flags, preview: false, keyFile: secretFile }, undefined, gateway);
  expect((await apply.prepare(commands.tokenPlanConnect))?.risk?.level).toBe("high");
  expect(await apply.execute(commands.tokenPlanConnect)).toMatchObject({
    local: "verified",
    credential: "mask_consistent",
    invocation: "not_run",
  });
  expect(JSON.stringify(apply.result.mock.calls)).not.toContain(secret);
  expect(JSON.stringify(apply.result.mock.calls)).not.toContain("****vate");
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
test("a failed reset does not echo the card number", async () => {
  const fixture = setup({ cardRef: cardRef("private-card") }, undefined, (api) => {
    if (api.endsWith("/use")) throw new Error("Rejected private-card");
    return [{ cardNo: "private-card" }];
  });
  await expect(fixture.execute(commands.tokenPlanResetCardUse)).rejects.toThrow(
    "Rejected [REDACTED]",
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
test("card disappearance with unchanged quota remains pending", async () => {
  let used = false;
  const fixture = setup({ cardRef: cardRef("private-card") }, undefined, (api) => {
    if (api.endsWith("/usage")) return { per1WeekPercentage: 1 };
    if (api.endsWith("/use")) {
      used = true;
      return {};
    }
    return used ? [] : [{ cardNo: "private-card" }];
  });
  await expect(fixture.execute(commands.tokenPlanResetCardUse)).rejects.toThrow("Check status");
  expect(fixture.result.mock.calls[0][0]).toMatchObject({
    cardAbsent: true,
    improvedWindows: [],
    state: "pending",
  });
});
test("lost response during key reset never repeats a write", async () => {
  const fixture = setup({ secretFile }, undefined, () => {
    throw new Error("timeout");
  });
  await expect(fixture.execute(commands.tokenPlanKeyReset)).rejects.toThrow("timeout");
  expect(fixture.call).toHaveBeenCalledTimes(1);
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
