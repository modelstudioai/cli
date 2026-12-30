import { httpTransport, type LocalizedText } from "bailian-cli-core";
import { afterEach, expect, test, vi } from "vite-plus/test";
import account from "../src/commands/token-plan/account/get.ts";
import org from "../src/commands/token-plan/org/get.ts";

afterEach(() => {
  vi.restoreAllMocks();
});
async function run(command: typeof account, data: unknown, international = false) {
  const result = vi.fn();
  const openApiQueryJson = vi.fn(async () => {
    if (data instanceof Error) throw data;
    return { Success: true, Data: data };
  });
  await command.run({
    flags: {},
    settings: { output: "text", timeout: 10 },
    output: { result },
    client: {
      baseUrl: "https://dashscope.aliyuncs.com",
      resolveOpenApiHost: (host: string) =>
        international ? "modelstudio.ap-southeast-1.aliyuncs.com" : host,
      openApiQueryJson,
    },
    localize: (t: LocalizedText) => (typeof t === "string" ? t : t["zh-CN"]),
  } as never);
  const [report, view] = result.mock.calls[0]!;
  return { report, text: view.text, openApiQueryJson };
}
test("account preserves organization and workspace roles and excludes unrelated fields", async () => {
  const { report, text, openApiQueryJson } = await run(account, {
    AccountId: "a",
    IsDeleted: false,
    Email: "secret",
    OrgMemberships: [
      {
        OrgId: "o",
        RoleCode: "ORG_OWNER",
        Workspaces: [{ WorkspaceId: "w", RoleCode: "WS_ADMIN", Token: "secret" }],
      },
      { OrgId: "other", RoleCode: "ORG_MEMBER", Workspaces: [] },
    ],
  });
  expect(openApiQueryJson).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "GetTokenPlanAccountDetail",
      queryParams: {},
      method: "GET",
    }),
  );
  expect(report.organizations).toMatchObject([
    { orgId: "o", workspaces: [{ workspaceId: "w", roleCode: "WS_ADMIN" }] },
    { orgId: "other", workspaces: [] },
  ]);
  expect(text).toContain("组织成员");
  expect(text).toContain("组织所有者");
  expect(text).toContain("工作空间管理员");
  expect(JSON.stringify(report)).not.toContain("secret");
  expect(report.partial).toBe(false);
});
test("distinguishes absent membership data from an empty list", async () => {
  expect((await run(account, { AccountId: "a" })).report.organizations).toBeNull();
  expect((await run(account, { AccountId: "a", OrgMemberships: [] })).report.partial).toBe(false);
  await expect(run(account, {})).rejects.toThrow("Missing Token Plan account");
});
test.each([true, false])(
  "SSO discovery uses a public site-specific URL with encoded org id (international=%s)",
  async (intl) => {
    const fetch = vi
      .spyOn(httpTransport, "fetch")
      .mockResolvedValue(
        Response.json({ success: true, data: { ssoTypes: ["SAML", "DINGTALK", "FEISHU"] } }),
      );
    const { report, text } = await run(org, { OrgId: "x&y", OwnerBizAccountId: "secret" }, intl);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(
      "https://account-enterprise." +
        (intl ? "modelstudio" : "bailian") +
        ".aliyunportal.com/api/v1/auth/login-options?orgId=x%26y",
    );
    expect(init?.headers).toBeUndefined();
    expect(init?.redirect).toBe("error");
    expect(report.ssoTypes).toEqual(["SAML", "DINGTALK", "FEISHU"]);
    expect(report.displayedSsoTypes).toEqual(intl ? ["SAML"] : ["SAML", "DINGTALK"]);
    expect(JSON.stringify(report)).not.toContain("secret");
    expect(text).not.toContain("FEISHU");
  },
);
test("failed SSO lookup preserves organization, failed primary lookup stops", async () => {
  const fetch = vi
    .spyOn(httpTransport, "fetch")
    .mockResolvedValue(Response.json({ success: false, message: "denied" }));
  await expect(run(org, new Error("NoPermission"))).rejects.toThrow("NoPermission");
  expect(fetch).not.toHaveBeenCalled();
  const { report } = await run(org, { OrgId: "o", Status: "ACTIVE" });
  expect(report).toMatchObject({
    orgId: "o",
    partial: true,
    ssoTypes: null,
    errors: [{ message: "denied" }],
  });
});
