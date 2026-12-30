import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { httpTransport } from "bailian-cli-core";
import { buildIsolatedCliEnv } from "e2e/isolation";
import { parseStdoutJson, runCommandInProcess } from "./helpers.ts";
import { TOKEN_PLAN_ROUTES } from "./topic-routes.ts";

// Exercise the real parser, authentication, preparation and output renderer.
// Every business request is intercepted; no host credentials or cloud writes are used.
const offlineEnvironment: NodeJS.ProcessEnv = {
  DASHSCOPE_API_KEY: undefined,
  DASHSCOPE_ACCESS_TOKEN: undefined,
  DASHSCOPE_BASE_URL: undefined,
  BAILIAN_ACCESS_KEY_ID: "fixture-access-key",
  BAILIAN_ACCESS_KEY_SECRET: "fixture-access-secret",
  BAILIAN_SECURITY_TOKEN: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_ID: undefined,
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: undefined,
  ALIBABA_CLOUD_SECURITY_TOKEN: undefined,
  BAILIAN_WORKSPACE_ID: undefined,
  DASHSCOPE_OUTPUT: undefined,
  DASHSCOPE_VERBOSE: "0",
  DASHSCOPE_QUIET: "0",
  HTTP_PROXY: undefined,
  HTTPS_PROXY: undefined,
  ALL_PROXY: undefined,
  NO_PROXY: undefined,
  http_proxy: undefined,
  https_proxy: undefined,
  all_proxy: undefined,
  no_proxy: undefined,
  NODE_USE_ENV_PROXY: "0",
  NODE_OPTIONS: undefined,
  NO_UPDATE_NOTIFIER: "1",
  DO_NOT_TRACK: "1",
  NO_COLOR: "1",
  FORCE_COLOR: undefined,
};

let isolated: ReturnType<typeof buildIsolatedCliEnv>;
beforeEach(() => {
  isolated = buildIsolatedCliEnv({ overrides: offlineEnvironment });
  writeFileSync(
    join(isolated.env.BAILIAN_CONFIG_DIR!, "config.json"),
    JSON.stringify({ language: "en-US", telemetry: false, access_token: "fixture-console" }),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  isolated.dispose();
});

function run(args: string[]) {
  return runCommandInProcess(TOKEN_PLAN_ROUTES, args, {
    ...isolated.env,
    ...offlineEnvironment,
  });
}
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const loginApi = "zeldaEasy.cornerstone-portal.cs-console.loginInfo";
const keyApi = "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/api-keys/";
const checkApis = [loginApi, keyApi + "getKeyByUid"];
function mockKeyReset() {
  const requests: string[] = [];
  const account = { uid: "102", parentUid: "101" };
  const main = { keyId: "42", maskApikey: "sk-sp-****mock", apikey: "sk-sp-private-fixture" };
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (typeof init?.body !== "string") throw new Error("Expected a console gateway form body");
    const body = new URLSearchParams(init.body);
    const request = JSON.parse(body.get("params") ?? "{}");
    requests.push(request.Api);
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-console");
    expect(url.pathname).toBe("/cli/api.json");
    expect(url.searchParams.get("api")).toBe(request.Api);
    expect(body.get("region")).toBe("cn-beijing");
    expect(Object.keys(request.Data)).toEqual(["cornerstoneParam"]);
    function reply(data: unknown) {
      return json({ data: { success: true, DataV2: { data: { success: true, data } } } });
    }
    if (request.Api === loginApi)
      return reply({
        loginStatus: "ALIYUN_LOGINED",
        aliyun: account,
        token: "private-login-fixture",
      });
    if (request.Api === keyApi + "getKeyByUid") return reply(main);
    if (request.Api === keyApi + "resetByUid")
      return reply({ keyId: main.keyId, apikey: "sk-sp-reset-fixture" });
    throw new Error("Unexpected Console request");
  });
  const destination = join(isolated.env.HOME!, "private-reset");
  const args = ["token-plan", "key", "reset", "--secret-file", destination];
  return { account, main, requests, destination, args };
}

test("reset shows only the verified target, requires its code and --yes, then writes once", async () => {
  const { requests, destination, args } = mockKeyReset();
  const jsonArgs = [...args, "--output", "json"];
  const preview = await run([...jsonArgs, "--dry-run", "--yes"]);
  expect(preview.exitCode, preview.stderr).toBe(0);
  expect(JSON.parse(preview.stdout).preflight.remote).toBe("not_checked");
  expect(requests).toEqual([]);
  const review = await run(jsonArgs);
  expect(review.exitCode, review.stderr).toBe(7);
  expect(review.stdout).toBe("");
  const { error } = JSON.parse(review.stderr);
  expect(error).toMatchObject({
    type: "requires_confirmation",
    plan: {
      accountId: "101",
      userId: "102",
      site: "domestic",
      region: "cn-beijing",
      keyId: "42",
      keyType: "main",
      affectedApplications: "unknown",
      invalidatesOldKeyOnExecution: true,
      confirmTarget: expect.stringMatching(/^[a-f0-9]{16}$/),
    },
  });
  expect(error.hint).toContain("--confirm-target " + error.plan.confirmTarget + " --yes");
  expect(review.stderr).not.toMatch(/sk-sp-|private-login-fixture|fixture-console/);
  expect(requests.splice(0)).toEqual(checkApis);
  const code = ["--confirm-target", error.plan.confirmTarget];
  for (const extra of [["--yes"], code]) {
    const stopped = await run([...args, "--output", "text", "--verbose", ...extra]);
    expect(stopped.exitCode, stopped.stderr).toBe(7);
    expect(stopped.stderr).toMatch(/Account +101/);
    expect(stopped.stderr).toContain("Domestic");
    expect(stopped.stderr).toMatch(/Main key ID +42/);
    expect(stopped.stderr).toContain("old key stops working immediately");
    expect(stopped.stderr).not.toMatch(/sk-sp-|private-login-fixture|fixture-console/);
    expect(requests.splice(0)).toEqual(checkApis);
    expect(existsSync(destination)).toBe(false);
  }
  const done = await run([...jsonArgs, ...code, "--yes", "--verbose"]);
  expect(done.exitCode, done.stderr).toBe(0);
  expect(JSON.parse(done.stdout)).toMatchObject({ state: "ok", keyId: "42", idMatched: true });
  expect(done.stdout + done.stderr).not.toMatch(/sk-sp-|private-login-fixture|fixture-console/);
  expect(requests).toEqual([
    ...checkApis,
    ...checkApis,
    keyApi + "resetByUid",
    keyApi + "getKeyByUid",
  ]);
  expect(existsSync(destination)).toBe(true);
});

test.each(["account", "key", "path"])(
  "reset confirmation cannot follow a changed %s across runs",
  async (change) => {
    const { requests, account, main, args, destination } = mockKeyReset();
    const review = await run([...args, "--output", "json"]);
    expect(review.exitCode, review.stderr).toBe(7);
    const code = JSON.parse(review.stderr).error.plan.confirmTarget;
    if (change === "account") account.parentUid = "202";
    if (change === "key") main.keyId = "43";
    if (change === "path") args[args.length - 1] = destination + "-other";
    const result = await run([...args, "--confirm-target", code, "--yes", "--output", "json"]);
    expect(result.exitCode, result.stderr).toBe(2);
    expect(JSON.parse(result.stderr).error.message).toContain("Reset target changed");
    expect(requests).toEqual([...checkApis, ...checkApis]);
    expect(existsSync(destination) || existsSync(destination + "-other")).toBe(false);
  },
);

test("Chinese preview distinguishes local checks from live identity verification", async () => {
  const { requests, args, destination } = mockKeyReset();
  writeFileSync(
    join(isolated.env.BAILIAN_CONFIG_DIR!, "config.json"),
    JSON.stringify({ language: "zh-CN", telemetry: false, access_token: "fixture-console" }),
  );
  const textArgs = [...args, "--output", "text"];
  const dry = await run([...textArgs, "--dry-run"]);
  expect(dry.stdout).toContain("仅完成本地文件检查，尚未核验远端密钥");
  expect(requests).toEqual([]);
  const review = await run(textArgs);
  expect(review.exitCode, review.stderr).toBe(7);
  expect(review.stderr).toMatch(/账号 +101/);
  expect(review.stderr).toContain("国内站");
  expect(review.stderr).toMatch(/主密钥 ID +42/);
  expect(review.stderr).toContain("旧密钥立即失效");
  expect(review.stderr).toContain("无法自动确定影响范围");
  expect(review.stderr).toContain("--confirm-target");
  expect(existsSync(destination)).toBe(false);
  expect(requests).toEqual(checkApis);
});

test("masked personal key fails through the CLI without leaving a delivered file or retrying", async () => {
  const destination = join(isolated.env.HOME!, "private-delivery");
  const requests: string[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (_url, init) => {
    if (typeof init?.body !== "string") throw new Error("Expected a console gateway form body");
    const body = new URLSearchParams(init.body);
    const request = JSON.parse(body.get("params") ?? "{}") as { Api: string };
    requests.push(request.Api);
    expect(request.Api).toMatch(/\/api-keys\/create$/);
    return json({
      data: { DataV2: { data: { data: { key_id: 42, apikey: "sk-sp-****abcd" } } } },
    });
  });
  const result = await run([
    "token-plan",
    "key",
    "create",
    "--secret-file",
    destination,
    "--yes",
    "--output",
    "json",
  ]);
  expect(result.exitCode, result.stderr).not.toBe(0);
  expect(parseStdoutJson<{ state: string }>(result.stdout).state).toBe("pending");
  expect(result.stdout + result.stderr).not.toContain("sk-sp-****abcd");
  expect(existsSync(destination)).toBe(false);
  expect(requests).toHaveLength(1);
});

test.each([
  ["text", true],
  ["json", true],
  ["text", false],
  ["json", false],
] as const)(
  "invite response secrets never reach CLI %s errors (success=%s)",
  async (format, success) => {
    const actions: string[] = [];
    vi.spyOn(httpTransport, "fetch").mockImplementation(async (_url, init) => {
      const action = new Headers(init?.headers).get("x-acs-action")!;
      actions.push(action);
      expect(init?.method).toBe("GET");
      if (action === "GetOrganization")
        return json({ Success: true, Data: { OrgId: "org-fixture" } });
      expect(action).toBe("GetTokenPlanInviteLink");
      return json({
        Success: success,
        Message: success
          ? "Invalid token=fixture-invite-secret"
          : "Invalid invitation fixture-invite-secret",
        Data: { Token: success ? 123 : "fixture-invite-secret" },
      });
    });
    const result = await run([
      "token-plan",
      "invite",
      "link",
      "get",
      "--org-id",
      "org-fixture",
      "--output",
      format,
    ]);
    expect(result.exitCode, result.stderr).not.toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toContain("fixture-invite-secret");
    expect(result.stderr).toContain("[REDACTED]");
    if (format === "json") expect(JSON.parse(result.stderr).error.message).toContain("Invalid");
    expect(actions).toEqual(["GetOrganization", "GetTokenPlanInviteLink"]);
  },
);

test("seat failure retains the server error and request ID after readback, with one write only", async () => {
  const actions: string[] = [];
  vi.spyOn(httpTransport, "fetch").mockImplementation(async (input, init) => {
    const action = new Headers(init?.headers).get("x-acs-action")!;
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    actions.push(action);
    switch (action) {
      case "GetOrganization":
        return json({ Data: { OrgId: "org-fixture" } });
      case "GetTokenPlanAccountDetail":
        return json({
          Data: {
            AccountId: "owner-fixture",
            OrgMemberships: [
              {
                OrgId: "org-fixture",
                RoleCode: "ORG_OWNER",
                Workspaces: [{ WorkspaceId: "workspace-fixture" }],
              },
            ],
          },
        });
      case "GetSeatSubscriptionSummary":
        return json({
          Data: {
            ProductCode: url.searchParams.get("ProductCode"),
            SubscriptionGroupList: [
              {
                SpecType: "pro",
                SubscriptionTotalNumber: 1,
                SubscriptionAssignedNumber: 0,
                EquityList: [{ EquityType: "CREDITS", TotalValue: 10, SurplusValue: 5 }],
              },
            ],
          },
        });
      case "GetSubscriptionSeatDetails":
        return json({
          Data: {
            Total: 1,
            Items: [
              {
                SeatId: "seat-fixture",
                SpecType: "pro",
                AssignedStatus: "UNASSIGNED",
                Status: "NORMAL",
              },
            ],
          },
        });
      case "BatchAssignSeats":
        expect(init?.method).toBe("POST");
        return json(
          {
            Code: "ServiceUnavailable",
            Message: "fixture seat error",
            RequestId: "request-fixture",
          },
          503,
        );
      default:
        throw new Error("Unexpected fixture request: " + action);
    }
  });
  const result = await run([
    "token-plan",
    "assign-seats",
    "--account-id",
    "member-fixture",
    "--seat-type",
    "pro",
    "--yes",
    "--output",
    "json",
  ]);
  expect(result.exitCode, result.stderr).toBe(1);
  const report = parseStdoutJson<{ state: string; unresolved: string[]; automaticRetry: boolean }>(
    result.stdout,
  );
  expect(report).toMatchObject({
    state: "pending",
    unresolved: ["member-fixture"],
    automaticRetry: false,
  });
  const failure = JSON.parse(result.stderr).error;
  expect(failure).toMatchObject({
    http_status: 503,
    api_code: "ServiceUnavailable",
    request_id: "request-fixture",
  });
  expect(failure.message).toContain("fixture seat error");
  expect(actions.filter((action) => action === "BatchAssignSeats")).toHaveLength(1);
  expect(actions.at(-1)).toBe("GetSubscriptionSeatDetails");
});
