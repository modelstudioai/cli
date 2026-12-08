import { existsSync, readFileSync } from "node:fs";
import { getConfigPath, readConfigFile } from "bailian-cli-core";
import { ContextError, maskSecret, type PctxConfig } from "../../shared/index.ts";

export interface BailianHttpRequest {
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

export class FetchBailianTransport implements BailianTransport {
  private readonly getApiKey: () => string | undefined;

  constructor(apiKeyOrGetter: string | (() => string | undefined)) {
    this.getApiKey = typeof apiKeyOrGetter === "function" ? apiKeyOrGetter : () => apiKeyOrGetter;
  }

  async requestJson<T>(req: BailianHttpRequest): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...req.headers,
    };

    if (!req.noAuth) {
      const key = this.getApiKey();
      if (!key) {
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

    const resp = await fetch(req.url, {
      method: req.method,
      headers,
      body: payload,
      signal: AbortSignal.timeout(req.timeoutMs ?? 30_000),
    });

    const text = await resp.text();
    if (!resp.ok) {
      throw new ContextError(
        "BAILIAN_ERROR",
        `Bailian API ${req.method} ${req.url} failed (${resp.status}): ${text.slice(0, 300)}`,
        resp.status,
      );
    }

    if (!text.trim()) return {} as T;
    return JSON.parse(text) as T;
  }

  async putRaw(url: string, data: Uint8Array, headers: Record<string, string> = {}): Promise<void> {
    const resp = await fetch(url, {
      method: "PUT",
      headers,
      body: Buffer.from(data),
      signal: AbortSignal.timeout(60_000),
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new ContextError(
        "BAILIAN_ERROR",
        `OSS PUT failed (${resp.status}): ${text.slice(0, 200)}`,
        resp.status,
      );
    }
  }
}
