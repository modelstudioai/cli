import {
  INTL_ALIYUN_CLI_CLIENT_ID,
  normalizeOAuthUrl,
  profileSite,
} from "../auth/aliyun-config.ts";
import type { AliyunOAuthProfile } from "../auth/aliyun-types.ts";
import { UsageError } from "../errors/base.ts";

export const PRE_ALIYUN_AUTHORIZATION_URL = "https://signin.aliyun.com/oauth2/v1/auth";
export const PRE_ALIYUN_OAUTH_BASE_URL = "https://pre-oauth-cn-shanghai.aliyun.com";
export const PRE_MODEL_STUDIO_HOST = "modelstudio-pre.aliyuncs.com";
export const PRE_BAILIAN_CONTROL_HOST = "bailiancontrol-pre.aliyuncs.com";

/** Public DashScope host under BAILIAN_PRE. */
export const PRE_DASHSCOPE_HOST = "pre-dashscope.aliyuncs.com";
/** Batch Chat host under BAILIAN_PRE (`pre-batch.dashscope…`). */
export const PRE_BATCH_DASHSCOPE_HOST = "pre-batch.dashscope.aliyuncs.com";
export const ONLINE_BATCH_DASHSCOPE_HOST = "batch.dashscope.aliyuncs.com";
export const ONLINE_BATCH_DASHSCOPE_ORIGIN = `https://${ONLINE_BATCH_DASHSCOPE_HOST}`;

const PRE_CONSOLE_ORIGIN = "https://pre-bailian.console.aliyun.com";
const PRE_CONSOLE_GATEWAY = "https://pre-bailian-cs.console.aliyun.com";

// signin/oauth come from the IMS open docs (系统应用申请 / EndPoint); console
// origin/gateway match inner-console-call's pre.singapore route; the two
// OpenAPI hosts were confirmed by the server side on 2026-11-30. OpenAPI
// hosts are region-templated and site-independent; only console routing
// distinguishes sites.
export const PRE_INTL_ALIYUN_AUTHORIZATION_URL: string | undefined =
  "https://signin.alibabacloud.com/oauth2/v1/auth";
export const PRE_INTL_ALIYUN_OAUTH_BASE_URL: string | undefined =
  "https://pre-ims-oauth-intl-share.aliyun-inc.com";
export const PRE_INTL_MODEL_STUDIO_HOST: string | undefined =
  "modelstudio-pre.ap-southeast-1.aliyuncs.com";
export const PRE_INTL_BAILIAN_CONTROL_HOST: string | undefined =
  "bailiancontrol-pre.ap-southeast-1.aliyuncs.com";
const PRE_INTL_CONSOLE_ORIGIN: string | undefined =
  "https://pre-modelstudio.console.alibabacloud.com";
const PRE_INTL_CONSOLE_GATEWAY: string | undefined =
  "https://pre-bailian-singapore-cs.alibabacloud.com";

export const PRE_INTL_ALIYUN_CLI_CLIENT_ID = INTL_ALIYUN_CLI_CLIENT_ID;

interface PreSiteGroup {
  region: string;
  authorizationUrl: string | undefined;
  oauthBaseUrl: string | undefined;
  modelStudioHost: string | undefined;
  bailiancontrolHost: string | undefined;
  consoleOrigin: string | undefined;
  consoleGateway: string | undefined;
}

const PRE_DOMESTIC_GROUP: PreSiteGroup = {
  region: "cn-beijing",
  authorizationUrl: PRE_ALIYUN_AUTHORIZATION_URL,
  oauthBaseUrl: PRE_ALIYUN_OAUTH_BASE_URL,
  modelStudioHost: PRE_MODEL_STUDIO_HOST,
  bailiancontrolHost: PRE_BAILIAN_CONTROL_HOST,
  consoleOrigin: PRE_CONSOLE_ORIGIN,
  consoleGateway: PRE_CONSOLE_GATEWAY,
};

const PRE_INTL_GROUP: PreSiteGroup = {
  region: "ap-southeast-1",
  authorizationUrl: PRE_INTL_ALIYUN_AUTHORIZATION_URL,
  oauthBaseUrl: PRE_INTL_ALIYUN_OAUTH_BASE_URL,
  modelStudioHost: PRE_INTL_MODEL_STUDIO_HOST,
  bailiancontrolHost: PRE_INTL_BAILIAN_CONTROL_HOST,
  consoleOrigin: PRE_INTL_CONSOLE_ORIGIN,
  consoleGateway: PRE_INTL_CONSOLE_GATEWAY,
};

export function intlPreEndpointsConfirmed(): boolean {
  return (
    PRE_INTL_GROUP.authorizationUrl !== undefined &&
    PRE_INTL_GROUP.oauthBaseUrl !== undefined &&
    PRE_INTL_GROUP.modelStudioHost !== undefined &&
    PRE_INTL_GROUP.bailiancontrolHost !== undefined &&
    PRE_INTL_GROUP.consoleOrigin !== undefined &&
    PRE_INTL_GROUP.consoleGateway !== undefined
  );
}

export function unconfirmedIntlPreError(): UsageError {
  return new UsageError(
    "International pre-release endpoints are not confirmed yet. / 国际站预发端点尚未确认，暂不可用。",
  );
}

export interface PreControlPlane {
  consoleOrigin?: string;
  consoleGateway?: string;
}

export function resolvePreControlPlane(env: NodeJS.ProcessEnv): PreControlPlane | undefined {
  const value = env.BAILIAN_PRE?.trim().toLowerCase();
  if (!value || value === "0" || value === "false") return undefined;
  if (value !== "1" && value !== "true") {
    throw new UsageError(
      "Use 1, true, 0 or false for BAILIAN_PRE. / BAILIAN_PRE 仅接受 1、true、0 或 false。",
    );
  }
  const consoleOrigin = env.BAILIAN_PRE_CONSOLE_ORIGIN?.trim();
  const consoleGateway = env.BAILIAN_PRE_CONSOLE_GATEWAY?.trim();
  const settings = {
    ...(consoleOrigin ? { consoleOrigin: normalizeOAuthUrl(consoleOrigin, true) } : {}),
    ...(consoleGateway ? { consoleGateway: normalizeOAuthUrl(consoleGateway, true) } : {}),
  };
  // The site is unknown at env-parse time; accept either confirmed group here
  // and let requirePreEndpoint enforce the site×value match per command.
  if (settings.consoleOrigin) requireConfirmedPreValue(settings.consoleOrigin, "consoleOrigin");
  if (settings.consoleGateway) requireConfirmedPreValue(settings.consoleGateway, "consoleGateway");
  return settings;
}

function requireConfirmedPreValue(
  configured: string,
  kind: "consoleOrigin" | "consoleGateway",
): void {
  if (configured === PRE_DOMESTIC_GROUP[kind] || configured === PRE_INTL_GROUP[kind]) return;
  const flag =
    kind === "consoleOrigin" ? "BAILIAN_PRE_CONSOLE_ORIGIN" : "BAILIAN_PRE_CONSOLE_GATEWAY";
  throw new UsageError(
    `${flag} must match a confirmed pre-release endpoint. / ${flag} 必须与已确认的预发端点一致。`,
  );
}

/** Site×region combination check only; does not require confirmed intl endpoints. */
export function validatePreConsoleRegion(target: { region?: string; site?: string }): void {
  const site = target.site ?? "domestic";
  const group =
    site === "international"
      ? PRE_INTL_GROUP
      : site === "domestic"
        ? PRE_DOMESTIC_GROUP
        : undefined;
  if (!group || (target.region !== undefined && target.region !== group.region)) {
    throw new UsageError(
      "The pre-release control plane supports domestic cn-beijing and international ap-southeast-1 only. / 预发控制面仅支持国内站 cn-beijing 与国际站 ap-southeast-1。",
    );
  }
}

export function validatePreConsoleScope(target: { region?: string; site?: string }): void {
  validatePreConsoleRegion(target);
  if ((target.site ?? "domestic") === "international" && !intlPreEndpointsConfirmed()) {
    throw unconfirmedIntlPreError();
  }
}

function requirePreEndpoint(
  pre: PreControlPlane,
  target: { region?: string; site?: string },
  kind: "consoleOrigin" | "consoleGateway",
): string {
  validatePreConsoleScope(target);
  const group = target.site === "international" ? PRE_INTL_GROUP : PRE_DOMESTIC_GROUP;
  const trusted = group[kind];
  const configured = pre[kind];
  if (trusted === undefined || configured !== trusted) {
    const flag =
      kind === "consoleOrigin" ? "BAILIAN_PRE_CONSOLE_ORIGIN" : "BAILIAN_PRE_CONSOLE_GATEWAY";
    const subject = kind === "consoleOrigin" ? "Console login origin" : "CLI gateway";
    const subjectZh = kind === "consoleOrigin" ? "控制台登录源站" : "CLI 网关";
    const siteLabel = target.site === "international" ? "international" : "domestic";
    const siteLabelZh = target.site === "international" ? "国际站" : "国内站";
    throw new UsageError(
      `Set ${flag} to the confirmed ${siteLabel} pre-release ${subject}. / 请将 ${flag} 设为已确认的${siteLabelZh}预发${subjectZh}。`,
    );
  }
  return configured;
}

export function requirePreConsoleOrigin(
  pre: PreControlPlane,
  target: { region?: string; site?: string },
): string {
  return requirePreEndpoint(pre, target, "consoleOrigin");
}

export function requirePreConsoleGateway(
  pre: PreControlPlane,
  target: { region?: string; site?: string },
): string {
  return requirePreEndpoint(pre, target, "consoleGateway");
}

/** Site-aware pre-release OpenAPI hosts for previews; undefined means unconfirmed. */
export function preOpenApiHostsForSite(site: string | undefined): {
  modelstudioHost: string | undefined;
  bailiancontrolHost: string | undefined;
} {
  const group = site === "international" ? PRE_INTL_GROUP : PRE_DOMESTIC_GROUP;
  return {
    modelstudioHost: group.modelStudioHost,
    bailiancontrolHost: group.bailiancontrolHost,
  };
}

export function resolvePreOpenApiHost(host: string): string {
  switch (host) {
    case "modelstudio.aliyuncs.com":
    case "modelstudio.cn-beijing.aliyuncs.com":
    case PRE_MODEL_STUDIO_HOST:
      return PRE_MODEL_STUDIO_HOST;
    case "bailiancontrol.aliyuncs.com":
    case "bailiancontrol.cn-beijing.aliyuncs.com":
    case PRE_BAILIAN_CONTROL_HOST:
      return PRE_BAILIAN_CONTROL_HOST;
    default:
      if (
        PRE_INTL_MODEL_STUDIO_HOST !== undefined &&
        (host === "modelstudio.ap-southeast-1.aliyuncs.com" || host === PRE_INTL_MODEL_STUDIO_HOST)
      ) {
        return PRE_INTL_MODEL_STUDIO_HOST;
      }
      if (
        PRE_INTL_BAILIAN_CONTROL_HOST !== undefined &&
        (host === "bailiancontrol.ap-southeast-1.aliyuncs.com" ||
          host === PRE_INTL_BAILIAN_CONTROL_HOST)
      ) {
        return PRE_INTL_BAILIAN_CONTROL_HOST;
      }
      throw new UsageError(
        "This OpenAPI endpoint is not available in the pre-release control plane. / 此 OpenAPI 端点在预发控制面不可用。",
      );
  }
}

export function validatePreAliyunProfile(profile: Omit<AliyunOAuthProfile, "session_ref">): void {
  const site = profileSite(profile);
  validatePreConsoleScope({ region: profile.console_region, site });
  const group = site === "international" ? PRE_INTL_GROUP : PRE_DOMESTIC_GROUP;
  if (
    profile.authorization_url !== group.authorizationUrl ||
    profile.oauth_base_url !== group.oauthBaseUrl ||
    profile.modelstudio_host !== group.modelStudioHost ||
    (profile.bailiancontrol_host !== undefined &&
      profile.bailiancontrol_host !== group.bailiancontrolHost) ||
    profile.console_gateway !== group.consoleGateway
  ) {
    throw new UsageError(
      "Aliyun OAuth profile endpoints do not match the pre-release control plane. / 阿里云 OAuth 配置端点与预发控制面不匹配。",
    );
  }
}

/** Online workspace MaaS origin; Client rewrites to `pre-maas` under BAILIAN_PRE. */
export function workspaceMaaSOrigin(workspaceId: string, region = "cn-beijing"): string {
  return `https://${workspaceId}.${region}.maas.aliyuncs.com`;
}

/**
 * Map online DashScope / MaaS hostnames onto the pre-release forms.
 * Idempotent for hosts that are already pre; unknown hosts are left unchanged.
 */
export function rewriteHostnameForPre(hostname: string): string {
  const host = hostname.toLowerCase();
  if (
    host === PRE_DASHSCOPE_HOST ||
    host === PRE_BATCH_DASHSCOPE_HOST ||
    host.endsWith(".pre-maas.aliyuncs.com")
  ) {
    return host;
  }
  if (host === ONLINE_BATCH_DASHSCOPE_HOST) return PRE_BATCH_DASHSCOPE_HOST;
  // TODO(pre-intl-dashscope): map intl/us/regional DashScope to a dedicated
  // international pre inference host when that endpoint exists; today they
  // share PRE_DASHSCOPE_HOST with domestic.
  if (
    host === "dashscope.aliyuncs.com" ||
    host === "dashscope-us.aliyuncs.com" ||
    host === "dashscope-intl.aliyuncs.com" ||
    /^[a-z0-9-]+\.dashscope\.aliyuncs\.com$/i.test(host)
  ) {
    return PRE_DASHSCOPE_HOST;
  }
  const maasMatch = /^(.*)\.maas\.aliyuncs\.com$/i.exec(host);
  if (maasMatch?.[1]) return `${maasMatch[1]}.pre-maas.aliyuncs.com`;
  return host;
}

/** Rewrite the hostname of a URL/origin for BAILIAN_PRE; path/query/hash preserved. */
export function rewriteUrlForPre(urlString: string): string {
  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch {
    return urlString;
  }
  const nextHost = rewriteHostnameForPre(parsed.hostname);
  if (nextHost === parsed.hostname.toLowerCase()) return urlString;
  parsed.hostname = nextHost;
  let result = parsed.toString();
  // URL.toString() may add a trailing slash for origin-only URLs.
  if (!urlString.endsWith("/") && result.endsWith("/") && parsed.pathname === "/") {
    result = result.slice(0, -1);
  }
  return result;
}
