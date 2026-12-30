import { authRetryAfter, isRateLimitCode } from "../auth/exchange.ts";
import { CredentialError } from "../errors/credential.ts";
import { normalizeOAuthUrl } from "../auth/aliyun-config.ts";
import { debugRequest, debugResponse } from "../client/diagnostics.ts";
import type { buildSourceConfig } from "../client/headers.ts";
import type { HttpDeps } from "../client/http.ts";
import { httpTransport } from "../client/transport.ts";
import type { Settings } from "../config/schema.ts";
import { requirePreConsoleGateway, type PreControlPlane } from "../config/control-plane.ts";
import { isSingaporeModelEndpoint } from "../config/model-endpoints.ts";
import { BailianError, UsageError } from "../errors/base.ts";
import { ExitCode } from "../errors/codes.ts";
import { nestedConsoleFailure } from "./response.ts";

const GATEWAY_PRODUCT = "sfm_bailian";

export type ConsoleSite = "domestic" | "international";

interface ConsoleGatewayInfo {
  csGateway: string;
  action: string;
}

const REGION_GATEWAYS: Record<string, Record<ConsoleSite, ConsoleGatewayInfo>> = {
  "cn-beijing": {
    domestic: {
      csGateway: "bailian-cs.console.aliyun.com",
      action: "BroadScopeAspnGateway",
    },
    international: {
      csGateway: "bailian-cs.console.alibabacloud.com",
      action: "BroadScopeAspnGateway",
    },
  },
  "ap-southeast-1": {
    domestic: {
      csGateway: "modelstudio-cs.console.aliyun.com",
      action: "IntlBroadScopeAspnGateway",
    },
    international: {
      csGateway: "bailian-singapore-cs.alibabacloud.com",
      action: "IntlBroadScopeAspnGateway",
    },
  },
};

function resolveGateway(region: string, site: ConsoleSite): ConsoleGatewayInfo {
  return REGION_GATEWAYS[region]?.[site] ?? REGION_GATEWAYS["cn-beijing"]![site];
}

/** Region default follows the site; an explicit --console-region may override it. */
export function defaultConsoleRegion(site: ConsoleSite): string {
  return site === "international" ? "ap-southeast-1" : "cn-beijing";
}

/**
 * Align a public catalog query (e.g. the trainable `listFoundationModels`
 * catalog) with the model connection's region. When the user has not explicitly
 * selected a console region/site and the model endpoint is Singapore, query the
 * ap-southeast-1 international catalog instead of the cn-beijing default, so the
 * models and training types reported match the endpoint that will run the job.
 *
 * Explicit console configuration always wins; non-Singapore hosts (including
 * other international regions and custom proxies) keep the caller's defaults.
 */
export function catalogConsoleSettings(settings: Settings, modelBaseUrl?: string): Settings {
  if (settings.consoleRegion !== undefined || settings.consoleSite !== undefined) return settings;
  if (!isSingaporeModelEndpoint(modelBaseUrl)) return settings;
  return { ...settings, consoleRegion: "ap-southeast-1", consoleSite: "international" };
}

export function resolveConsoleGatewayOrigin(
  region: string,
  site: ConsoleSite,
  pre?: PreControlPlane,
): string {
  return pre
    ? requirePreConsoleGateway(pre, { region, site })
    : `https://${resolveGateway(region, site).csGateway}`;
}

/**
 * Resolved console gateway settings (same defaults as {@link callConsoleGateway}).
 * 参数只需 settings 的 console 三元组;dry-run 展示分支直接传 settings。
 */
export function effectiveConsoleGatewayConfig(
  config: Pick<
    Settings,
    "consoleRegion" | "consoleSite" | "consoleSwitchAgent" | "preControlPlane"
  >,
): {
  consoleRegion: string;
  consoleSite: ConsoleSite;
  consoleSwitchAgent?: number;
  environment?: "pre";
  consoleGateway?: string | null;
} {
  const consoleRegion = config.consoleRegion ?? "cn-beijing";
  const consoleSite = config.consoleSite ?? "domestic";
  const consoleSwitchAgent = config.consoleSwitchAgent;
  return {
    consoleRegion,
    consoleSite,
    ...(consoleSwitchAgent != null ? { consoleSwitchAgent } : {}),
    ...(config.preControlPlane
      ? { environment: "pre", consoleGateway: config.preControlPlane.consoleGateway ?? null }
      : {}),
  };
}

export interface ConsoleGatewayRequest {
  /** Console API name, e.g. zeldaEasy.bailian-commerce.freeTrial.queryFreeTierQuotaAsynV2 */
  api: string;
  data: Record<string, unknown>;
}

/** Console-call signature shared by catalog helpers (`client.console` or an anonymous call). */
export type ConsoleCall = (api: string, data: Record<string, unknown>) => Promise<unknown>;

export interface ConsoleRequestOptions {
  /** SDK callers without a CLI identity can omit the product metadata. */
  cli?: ReturnType<typeof buildSourceConfig>;
  debug?: HttpDeps["debug"];
}

/**
 * Build an anonymous (token-less) gateway caller for public catalog APIs such
 * as `listFoundationModels` — no console login required.
 */
export function anonymousConsoleCall(
  config: Pick<
    Settings,
    "consoleRegion" | "consoleSite" | "consoleSwitchAgent" | "timeout" | "preControlPlane"
  >,
  options: ConsoleRequestOptions & { recoveryHint?: string } = {},
): ConsoleCall {
  const eff = effectiveConsoleGatewayConfig(config);
  return (api, data) =>
    callConsoleGateway(
      { region: eff.consoleRegion, site: eff.consoleSite, switchAgent: eff.consoleSwitchAgent },
      config.timeout,
      { api, data },
      { ...options, preControlPlane: config.preControlPlane },
    );
}

function buildCornerstoneParam(
  data: Record<string, unknown>,
  switchAgent?: number,
  cli?: ConsoleRequestOptions["cli"],
): Record<string, unknown> {
  return {
    protocol: "V2",
    console: "ONE_CONSOLE",
    productCode: "p_efm",
    switchUserType: 3,
    consoleSite: "BAILIAN_ALIYUN",
    ...(switchAgent != null ? { switchAgent } : {}),
    ...(typeof data.cornerstoneParam === "object" && data.cornerstoneParam !== null
      ? (data.cornerstoneParam as Record<string, unknown>)
      : {}),
    ...(cli ? { cli } : {}),
  };
}

function buildGatewayParams(
  api: string,
  data: Record<string, unknown>,
  switchAgent?: number,
  cli?: ConsoleRequestOptions["cli"],
): string {
  return JSON.stringify({
    Api: api,
    V: "1.0",
    Data: {
      ...data,
      cornerstoneParam: buildCornerstoneParam(data, switchAgent, cli),
    },
  });
}

/**
 * Invoke a Bailian **console** OpenAPI via the CLI gateway (`/cli/api.json`).
 * 目标(region/site/switchAgent)与 token 均由调用方解析后传入:Client.console 传
 * ConsoleCredential;公共目录类 API(如 advisor 的模型目录)可不带 token 匿名调用。
 */
export interface ConsoleGatewayTarget {
  gateway?: string;
  region: string;
  site: ConsoleSite;
  switchAgent?: number;
  token?: string;
}

export async function callConsoleGateway(
  target: ConsoleGatewayTarget,
  timeoutSec: number,
  { api, data }: ConsoleGatewayRequest,
  options: ConsoleRequestOptions & {
    recoveryHint?: string;
    preControlPlane?: PreControlPlane;
    signal?: AbortSignal;
  } = {},
): Promise<unknown> {
  const resolved = resolveGateway(target.region, target.site);
  const explicitGateway = target.gateway ? normalizeOAuthUrl(target.gateway, true) : undefined;
  const pre = options.preControlPlane;
  const gatewayBase = pre
    ? requirePreConsoleGateway(pre, target)
    : (explicitGateway ?? resolveConsoleGatewayOrigin(target.region, target.site));
  if (pre && explicitGateway && explicitGateway !== gatewayBase)
    throw new UsageError(
      "The Console gateway does not match the pre-release route. / 控制台网关与预发路由不匹配。",
    );
  const action = resolved.action;

  const params = buildGatewayParams(api, data, target.switchAgent, options.cli);
  const body = new URLSearchParams({ params, region: target.region });

  const headers: Record<string, string> = {
    Accept: "*/*",
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (target.token) headers.Authorization = `Bearer ${target.token}`;

  const endpoint = `${gatewayBase}/cli/api.json?action=${action}&product=${GATEWAY_PRODUCT}&api=${encodeURIComponent(api)}`;
  debugRequest(options, "POST", endpoint, { api, region: target.region });

  const timeout = AbortSignal.timeout(timeoutSec * 1000);
  const res = await httpTransport.fetch(endpoint, {
    method: "POST",
    headers,
    body: body.toString(),
    ...(pre || target.gateway ? { redirect: "error" as const } : {}),
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
  });

  debugResponse(options, res);
  return interpretGatewayResponse(res, options);
}

function isNotLogined(code: string): boolean {
  return code === "NotLogined" || code.endsWith(".NotLogined");
}

function gatewayFailure(json: Record<string, unknown>) {
  // Session invalidation and exchange retries must see protocol errors before
  // the command unwraps its payload. Leave other nested errors to the command.
  const outer = json.data as Record<string, unknown> | undefined;
  return outer?.success === false && outer.errorCode
    ? { layer: outer, code: outer.errorCode }
    : nestedConsoleFailure(json, (code) => isNotLogined(code) || isRateLimitCode(code));
}

/** Shared HTTP + business-error interpretation for the console gateway. */
async function interpretGatewayResponse(
  res: Response,
  options: Pick<HttpDeps, "debug"> & { recoveryHint?: string },
): Promise<unknown> {
  const text = await res.text().catch((error: unknown) => {
    if (res.ok) throw error;
    return "";
  });
  let json: Record<string, unknown> | undefined;
  try {
    json = JSON.parse(text);
  } catch (error) {
    if (res.ok) throw error;
  }
  const failure = json && gatewayFailure(json);
  if (failure && typeof failure.code === "string" && isNotLogined(failure.code)) {
    throw new CredentialError(
      "expired-console-session",
      "Console session is not logged in or has expired.",
      options.recoveryHint,
      { rawResponse: text, api: { httpStatus: res.status, apiCode: failure.code } },
    );
  }
  if (!res.ok) {
    throw new BailianError(
      `Console CLI gateway failed: HTTP ${res.status} ${res.statusText}`,
      ExitCode.GENERAL,
      text.slice(0, 500),
      { api: { httpStatus: res.status, retryAfterMs: authRetryAfter(res.headers) } },
    );
  }
  if (failure && json) {
    const outer = json.data as Record<string, unknown> | undefined;
    const { layer: innerData, code: rawErrorCode } = failure;
    const rawResponse = JSON.stringify(json);
    const errorCode =
      typeof rawErrorCode === "string" ? rawErrorCode : JSON.stringify(rawErrorCode);
    const serviceMessage =
      typeof innerData.errorMsg === "string" && innerData.errorMsg
        ? innerData.errorMsg
        : typeof innerData.message === "string" && innerData.message
          ? innerData.message
          : errorCode;
    const requestId = [
      json.requestId,
      json.request_id,
      outer?.requestId,
      outer?.request_id,
      innerData.requestId,
      innerData.request_id,
    ].find((value): value is string => typeof value === "string" && value.length > 0);
    throw new BailianError(
      `${serviceMessage} (HTTP ${res.status}; code=${errorCode})`,
      ExitCode.GENERAL,
      undefined,
      {
        api: {
          httpStatus: res.status,
          apiCode: errorCode,
          requestId,
          retryAfterMs: authRetryAfter(res.headers),
        },
        rawResponse,
      },
    );
  }

  return json;
}
