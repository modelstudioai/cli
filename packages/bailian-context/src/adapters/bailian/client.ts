import { getConfigPath, readConfigFile } from "bailian-cli-core";
import { ContextError, type PctxConfig } from "../../shared/index.ts";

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

export interface BailianResolvedAuth {
  apiKey?: string;
  workspaceId?: string;
  baseUrl: string;
}

export function resolveBailianAuth(config: PctxConfig): BailianResolvedAuth {
  let fileApiKey: string | undefined;
  let fileWorkspaceId: string | undefined;
  let fileBaseUrl: string | undefined;

  try {
    const cliCfg = readConfigFile(getConfigPath());
    if (cliCfg && typeof cliCfg === "object") {
      const rec = cliCfg as Record<string, unknown>;
      if (typeof rec["api_key"] === "string") fileApiKey = rec["api_key"];
      if (typeof rec["workspace_id"] === "string") fileWorkspaceId = rec["workspace_id"];
      if (typeof rec["base_url"] === "string") fileBaseUrl = rec["base_url"];
    }
  } catch {
    // ~/.bailian/config.json may not exist in local-only mode
  }

  const apiKey = process.env["DASHSCOPE_API_KEY"]?.trim() || fileApiKey;
  const workspaceId =
    config.bailian.workspaceId?.trim() ||
    process.env["BAILIAN_WORKSPACE_ID"]?.trim() ||
    fileWorkspaceId;
  const baseUrl = (
    config.bailian.llm.baseUrl?.trim() ||
    process.env["DASHSCOPE_BASE_URL"]?.trim() ||
    fileBaseUrl ||
    "https://dashscope.aliyuncs.com"
  ).replace(/\/+$/, "");

  return { apiKey, workspaceId, baseUrl };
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
          "Missing DashScope API Key. Set DASHSCOPE_API_KEY or run `bl auth`.",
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
