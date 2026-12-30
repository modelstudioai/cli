import { safeMessage } from "../privacy.ts";
import { fields, translator } from "../presentation.ts";
import { queryPreview } from "../query-preview.ts";
import { contract, check, failureCheck } from "../diagnostics.ts";
import {
  BailianError,
  defineCommand,
  httpTransport,
  type Client,
  type LocalizedText,
} from "bailian-cli-core";
import {
  callTokenPlanApi,
  prepareTokenPlanRequest,
  TOKEN_PLAN_OPENAPI_AUTH_NOTES,
} from "../utils.ts";

const action = "GetOrganization";
const path = "/tokenplan/organization";
interface Organization {
  OrgId: string;
  Name?: string;
  NamespaceId?: string;
  Status?: string;
  OwnerId?: string;
}
function optionsUrl(endpoint: string, pre: boolean) {
  const site = new URL(endpoint).hostname.includes("ap-southeast-1") ? "modelstudio" : "bailian";
  return `https://${pre ? "pre-" : ""}account-enterprise.${site}.aliyunportal.com/api/v1/auth/login-options`;
}
async function loginOptions(endpoint: string, orgId: string, timeout: number) {
  const url = new URL(endpoint);
  url.searchParams.set("orgId", orgId);
  // This public endpoint needs only the organization ID, never the OpenAPI signature.
  const response = await httpTransport.fetch(url.href, {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(timeout * 1000),
  });
  const body = (await response.json().catch(() => null)) as {
    success?: boolean;
    message?: string;
    code?: string;
    data?: { ssoTypes?: unknown };
  } | null;
  if (!response.ok || body?.success !== true)
    throw new BailianError(body?.message || body?.code || `login-options HTTP ${response.status}`);
  const types = body.data?.ssoTypes;
  if (!Array.isArray(types) || !types.every((t) => typeof t === "string" && t.length))
    throw new BailianError("Invalid login options. / 登录方式数据无效。");
  return types as string[];
}
async function orgReport(data: Organization | undefined, endpoint: string, timeout: number) {
  if (!data?.OrgId)
    throw new BailianError("Missing Token Plan organization ID. / 未返回 Token Plan 组织 ID。");
  const errors: { source: string; message: string }[] = [];
  const ssoTypes = await loginOptions(endpoint, data.OrgId, timeout).catch((error: unknown) => {
    errors.push({
      source: "loginOptions",
      message: safeMessage(error),
    });
    return null;
  });
  // Match the Token Plan console while keeping the service values in JSON.
  const international = new URL(endpoint).hostname.includes(".modelstudio.");
  const displayedSsoTypes =
    ssoTypes?.filter((type) => type !== "FEISHU" && !(international && type === "DINGTALK")) ??
    null;
  return {
    schemaVersion: 1,
    edition: "team",
    scope: "organization",
    queriedAt: new Date().toISOString(),
    orgId: data.OrgId,
    name: data.Name ?? null,
    namespaceId: data.NamespaceId ?? null,
    status: data.Status ?? null,
    ownerId: data.OwnerId ?? null,
    ssoTypes,
    displayedSsoTypes,
    partial: errors.length > 0,
    errors,
  };
}
export function renderOrg(
  report: Awaited<ReturnType<typeof orgReport>>,
  localize: (t: LocalizedText) => string,
) {
  const translate = translator({ localize });
  const methods = report.displayedSsoTypes?.map((method) => {
    if (method === "DINGTALK") return translate("DingTalk", "钉钉");
    if (method === "SAML") return translate("SAML SSO", "SAML 单点登录");
    return method;
  });
  const lines = [
    translate("Token Plan organization", "Token Plan 组织"),
    fields([
      [translate("Organization name", "组织名称"), report.name],
      [translate("Organization ID", "组织 ID"), report.orgId],
      [
        translate("Status", "组织状态"),
        report.status === "NORMAL" || report.status === "ACTIVE"
          ? translate("Active", "正常")
          : report.status,
      ],
      [translate("Namespace", "命名空间"), report.namespaceId],
      [translate("Owner account ID", "所有者账号 ID"), report.ownerId],
      [
        translate("SSO options", "单点登录方式"),
        methods
          ? methods.join(" / ") || translate("None displayed", "暂无可展示的方式")
          : translate("Unknown", "未知"),
      ],
    ]),
  ];
  for (const error of report.errors)
    lines.push(
      "  " + translate("SSO lookup failed", "查询单点登录方式失败") + " · " + error.message,
    );
  return lines.join("\n");
}
function orgEndpoints(client: Client, pre: boolean) {
  const endpoint = prepareTokenPlanRequest(client, path, {}).endpoint;
  return { endpoint, loginEndpoint: optionsUrl(endpoint, pre) };
}
export function orgPreview(client: Client, pre: boolean) {
  const { endpoint, loginEndpoint } = orgEndpoints(client, pre);
  return {
    requests: [
      { action, method: "GET", endpoint },
      {
        method: "GET",
        endpoint: loginEndpoint,
        query: { orgId: "<GetOrganization.Data.OrgId>" },
        dependsOn: action,
      },
    ] as const,
  };
}
export async function loadOrg(client: Client, timeout: number, pre: boolean) {
  const result = await callTokenPlanApi<{ Success?: boolean; Data?: Organization }>({
    client,
    action,
    path,
    method: "GET",
    queryParams: {},
  });
  const data = await orgReport(result.Data, orgEndpoints(client, pre).loginEndpoint, timeout);
  return {
    ...contract(
      "team",
      "organization",
      orgEndpoints(client, pre).endpoint.includes("ap-southeast-1")
        ? "ap-southeast-1"
        : "cn-beijing",
      [
        check(action, "ok", "REPORTED", { orgId: data.orgId }, ""),
        ...data.errors.map((error) =>
          failureCheck(error, (message) =>
            typeof message === "string" ? message : message["en-US"],
          ),
        ),
      ],
    ),
    ...data,
  };
}
export default defineCommand({
  auth: "openapi",
  description: {
    "en-US": "Show the current Token Plan organization and its SSO options",
    "zh-CN": "查看当前 Token Plan 组织及单点登录方式",
  },
  usageArgs: "",
  flags: {},
  exampleArgs: ["", "--output json", "--dry-run"],
  notes: TOKEN_PLAN_OPENAPI_AUTH_NOTES,
  async run(ctx) {
    if (ctx.settings.dryRun) {
      const translate = translator(ctx);
      queryPreview(
        ctx,
        orgPreview(ctx.client, Boolean(ctx.settings.preControlPlane)),
        translate("Organization · Preview", "组织 · 查询预览"),
        [
          translate("Organization details, status and owner", "组织信息、状态和所有者"),
          translate("Single sign-on options", "单点登录方式"),
        ],
      );
      return;
    }
    const report = await loadOrg(
      ctx.client,
      ctx.settings.timeout,
      Boolean(ctx.settings.preControlPlane),
    );
    ctx.output.result(
      report,
      ctx.settings.output === "text" ? { text: renderOrg(report, ctx.localize) } : undefined,
    );
  },
});
