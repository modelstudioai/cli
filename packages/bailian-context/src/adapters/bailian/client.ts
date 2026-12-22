import { existsSync, readFileSync } from "node:fs";
import type { Intent } from "../../v3/meter.ts";
import { credentialRisk } from "../../v3/privacy.ts";
import { getConfigPath, readConfigFile } from "bailian-cli-core";
import {
  ContextError,
  maskSecret,
  redactSensitiveUrl,
  type PctxConfig,
  type PctxLogger,
} from "../../shared/index.ts";

export interface BailianHttpRequest {
  /** Local metadata consumed by the owning pctx adapter, never serialized. */
  meter?: Intent;
  observe?: (work: () => Promise<Response>) => Promise<Response>;
  url: string;
  method: "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: Uint8Array;
  noAuth?: boolean;
  timeoutMs?: number;
}

export interface BailianTransport {
  requestJson<T>(req: BailianHttpRequest): Promise<T>;
  putRaw(url: string, data: Uint8Array, headers?: Record<string, string>): Promise<void>;
}

export type AuthValueSource = "pctx-config" | "env" | "bl-config" | "default" | "unset";

export interface BailianResolvedAuth {
  apiKey?: string;
  apiKeySource: AuthValueSource;
  workspaceId?: string;
  workspaceIdSource: AuthValueSource;
  baseUrl: string;
  baseUrlSource: AuthValueSource;
  blActiveProfile?: string;
}

export function readBlActiveProfileDefaults(blConfigPath: string = getConfigPath()): {
  apiKey?: string;
  workspaceId?: string;
  baseUrl?: string;
  profileName?: string;
} {
  try {
    if (!existsSync(blConfigPath)) return {};
    const rawJson = JSON.parse(readFileSync(blConfigPath, "utf-8")) as Record<string, unknown>;
    const rawActive = rawJson["active_config"];
    const profileName =
      typeof rawActive === "string" && rawActive.trim() && rawActive !== "default"
        ? rawActive.trim()
        : undefined;
    // Pass profileName as 1st arg and blConfigPath as 2nd arg per bailian-cli-core contract!
    const parsed = readConfigFile(profileName, blConfigPath, { tolerateInvalidOAuth: true });
    return {
      apiKey: typeof parsed.api_key === "string" ? parsed.api_key.trim() || undefined : undefined,
      workspaceId:
        typeof parsed.workspace_id === "string"
          ? parsed.workspace_id.trim() || undefined
          : undefined,
      baseUrl:
        typeof parsed.base_url === "string" ? parsed.base_url.trim() || undefined : undefined,
      profileName: profileName ?? "default",
    };
  } catch {
    return {};
  }
}

/**
 * Resolve Bailian credentials & connection defaults:
 * Priority: 1. ~/.bailian-context/config.json -> 2. env -> 3. ~/.bailian/config.json (active profile)
 * Completely independent from DSH (`~/.bailian/personal-memory/config.json`).
 */
export function resolveBailianAuth(config: PctxConfig, blConfigPath?: string): BailianResolvedAuth {
  const bl = readBlActiveProfileDefaults(blConfigPath);

  const pctxKey = config.bailian.apiKey?.trim() || undefined;
  const envKey = process.env["DASHSCOPE_API_KEY"]?.trim() || undefined;
  const apiKey = pctxKey ?? envKey ?? bl.apiKey;
  const apiKeySource: AuthValueSource = pctxKey
    ? "pctx-config"
    : envKey
      ? "env"
      : bl.apiKey
        ? "bl-config"
        : "unset";

  const pctxWs = config.bailian.workspaceId?.trim() || undefined;
  const envWs = process.env["BAILIAN_WORKSPACE_ID"]?.trim() || undefined;
  const workspaceId = pctxWs ?? envWs ?? bl.workspaceId;
  const workspaceIdSource: AuthValueSource = pctxWs
    ? "pctx-config"
    : envWs
      ? "env"
      : bl.workspaceId
        ? "bl-config"
        : "unset";

  const pctxBase = config.bailian.baseUrl?.trim() || undefined;
  const envBase = process.env["DASHSCOPE_BASE_URL"]?.trim() || undefined;
  const rawBase = pctxBase ?? envBase ?? bl.baseUrl ?? "https://dashscope.aliyuncs.com";
  const baseUrlSource: AuthValueSource = pctxBase
    ? "pctx-config"
    : envBase
      ? "env"
      : bl.baseUrl
        ? "bl-config"
        : "default";

  return {
    apiKey,
    apiKeySource,
    workspaceId,
    workspaceIdSource,
    baseUrl: rawBase.replace(/\/+$/, ""),
    baseUrlSource,
    blActiveProfile: bl.profileName,
  };
}

export function formatRedactedAuthSummary(auth: BailianResolvedAuth): Record<string, unknown> {
  return {
    apiKey: maskSecret(auth.apiKey) ?? null,
    apiKeySource: auth.apiKeySource,
    workspaceId: auth.workspaceId ?? null,
    workspaceIdSource: auth.workspaceIdSource,
    baseUrl: auth.baseUrl,
    baseUrlSource: auth.baseUrlSource,
    blActiveProfile: auth.blActiveProfile ?? null,
  };
}

function extractBailianIds(
  headers: Headers,
  parsedOrText: unknown,
): { requestId?: string; errorCode?: string } {
  const headerReqId =
    headers.get("x-dashscope-request-id") ??
    headers.get("x-acs-request-id") ??
    headers.get("x-request-id") ??
    undefined;

  let bodyObj: Record<string, unknown> | undefined;
  if (parsedOrText && typeof parsedOrText === "object") {
    bodyObj = parsedOrText as Record<string, unknown>;
  } else if (typeof parsedOrText === "string" && parsedOrText.trim().startsWith("{")) {
    try {
      bodyObj = JSON.parse(parsedOrText) as Record<string, unknown>;
    } catch {
      bodyObj = undefined;
    }
  }

  const bodyReqId =
    typeof bodyObj?.["request_id"] === "string"
      ? bodyObj["request_id"]
      : typeof bodyObj?.["requestId"] === "string"
        ? bodyObj["requestId"]
        : typeof bodyObj?.["RequestId"] === "string"
          ? bodyObj["RequestId"]
          : undefined;
  const errorCode =
    typeof bodyObj?.["code"] === "string"
      ? bodyObj["code"]
      : typeof bodyObj?.["Code"] === "string"
        ? bodyObj["Code"]
        : undefined;

  return {
    requestId: bodyReqId ?? headerReqId,
    errorCode,
  };
}

function safeEndpointPath(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`;
  } catch {
    return redactSensitiveUrl(rawUrl);
  }
}

function checkContent(payload: string | Buffer) {
  if (credentialRisk(payload.toString())) {
    throw new ContextError("BAILIAN_ERROR", "Credential risk / 内容疑似包含凭据", 400);
  }
}

export class FetchBailianTransport implements BailianTransport {
  private readonly redirect?: "error";
  private readonly send: (work: () => Promise<Response>) => Promise<Response>;
  private readonly getApiKey: () => string | undefined;
  private readonly logger?: PctxLogger;

  constructor(
    apiKeyOrGetter: string | (() => string | undefined),
    options: {
      logger?: PctxLogger;
      redirect?: "error";
      observe?: (work: () => Promise<Response>) => Promise<Response>;
    } = {},
  ) {
    this.getApiKey = typeof apiKeyOrGetter === "function" ? apiKeyOrGetter : () => apiKeyOrGetter;
    this.logger = options.logger;
    this.redirect = options.redirect;
    this.send = options.observe ?? ((work) => work());
  }

  async requestJson<T>(req: BailianHttpRequest): Promise<T> {
    for (const value of new URL(req.url).searchParams.values()) checkContent(value);
    const start = Date.now();
    const endpoint = safeEndpointPath(req.url);
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...req.headers,
    };

    if (!req.noAuth) {
      const key = this.getApiKey();
      if (!key) {
        this.logger?.warn({
          module: "bailian",
          event: "http.missing_api_key",
          message: `Skipped ${req.method} ${endpoint}: missing DashScope API Key`,
        });
        throw new ContextError(
          "BAILIAN_ERROR",
          "Missing DashScope API Key. Run `pctx setup --api-key <key>` or set DASHSCOPE_API_KEY.",
          401,
        );
      }
      headers["Authorization"] = `Bearer ${key}`;
    }

    let payload: string | Buffer | undefined;
    if (req.rawBody) {
      payload = Buffer.from(req.rawBody);
    } else if (req.body !== undefined) {
      headers["Content-Type"] = headers["Content-Type"] ?? "application/json";
      payload = JSON.stringify(req.body);
    }
    if (payload) checkContent(payload);

    this.logger?.debug({
      module: "bailian",
      event: "http.request",
      message: `${req.method} ${endpoint}`,
      meta: {
        payloadBytes:
          typeof payload === "string"
            ? Buffer.byteLength(payload)
            : payload
              ? payload.byteLength
              : 0,
      },
    });

    let resp: Response;
    try {
      resp = await (req.observe ?? this.send)(() =>
        fetch(req.url, {
          redirect: this.redirect,
          method: req.method,
          headers,
          body: payload,
          signal: AbortSignal.timeout(req.timeoutMs ?? 30_000),
        }),
      );
    } catch (err) {
      const durationMs = Date.now() - start;
      const errMsg = err instanceof Error ? err.message : String(err);
      this.logger?.error({
        module: "bailian",
        event: "http.network_error",
        message: `${req.method} ${endpoint} network failure: ${errMsg}`,
        durationMs,
      });
      throw err;
    }

    const durationMs = Date.now() - start;
    const text = await resp.text();
    if (!resp.ok) {
      const { requestId, errorCode } = extractBailianIds(resp.headers, text);
      this.logger?.warn({
        module: "bailian",
        event: "http.error_response",
        message: `${req.method} ${endpoint} -> HTTP ${resp.status}`,
        durationMs,
        requestId,
        meta: {
          status: resp.status,
          code: errorCode,
          detail: text.slice(0, 240),
        },
      });
      const retry = resp.headers.get("retry-after");
      const retryAt =
        retry && (/^\d+$/u.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry));
      throw new ContextError(
        "BAILIAN_ERROR",
        `Bailian API ${req.method} ${endpoint} failed (${resp.status}): ${text.slice(0, 300)}`,
        resp.status,
        typeof retryAt === "number" && Number.isSafeInteger(retryAt) ? { retryAt } : undefined,
      );
    }

    const parsed = text.trim() ? (JSON.parse(text) as T) : ({} as T);
    const { requestId, errorCode } = extractBailianIds(resp.headers, parsed);
    const bizSuccess =
      parsed && typeof parsed === "object" && "success" in (parsed as Record<string, unknown>)
        ? (parsed as Record<string, unknown>)["success"]
        : undefined;

    if (bizSuccess === false) {
      this.logger?.warn({
        module: "bailian",
        event: "http.biz_error",
        message: `${req.method} ${endpoint} returned success=false (${errorCode ?? "unknown"})`,
        durationMs,
        requestId,
        meta: { status: resp.status, code: errorCode },
      });
    } else {
      this.logger?.info({
        module: "bailian",
        event: "http.ok",
        message: `${req.method} ${endpoint} -> ${resp.status}`,
        durationMs,
        requestId,
        meta: { status: resp.status },
      });
    }

    return parsed;
  }

  async putRaw(url: string, data: Uint8Array, headers: Record<string, string> = {}): Promise<void> {
    const snapshot = Buffer.from(data);
    checkContent(snapshot);
    const start = Date.now();
    const safeUrl = safeEndpointPath(url);
    let resp: Response;
    try {
      resp = await this.send(() =>
        fetch(url, {
          redirect: this.redirect,
          method: "PUT",
          headers,
          body: snapshot,
          signal: AbortSignal.timeout(60_000),
        }),
      );
    } catch (err) {
      const durationMs = Date.now() - start;
      this.logger?.error({
        module: "bailian",
        event: "oss.put_network_error",
        message: `PUT ${safeUrl} failed: ${err instanceof Error ? err.message : String(err)}`,
        durationMs,
        meta: { bytes: data.byteLength },
      });
      throw err;
    }

    const durationMs = Date.now() - start;
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      this.logger?.warn({
        module: "bailian",
        event: "oss.put_error",
        message: `PUT ${safeUrl} -> HTTP ${resp.status}`,
        durationMs,
        meta: { status: resp.status, bytes: data.byteLength, detail: text.slice(0, 180) },
      });
      throw new ContextError(
        "BAILIAN_ERROR",
        `OSS PUT failed (${resp.status}): ${text.slice(0, 200)}`,
        resp.status,
      );
    }

    this.logger?.info({
      module: "bailian",
      event: "oss.put_ok",
      message: `PUT ${safeUrl} -> ${resp.status}`,
      durationMs,
      meta: { status: resp.status, bytes: data.byteLength },
    });
  }
}
