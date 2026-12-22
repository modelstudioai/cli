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
