import {
  REGIONS,
  PRE_MODEL_STUDIO_HOST,
  PRE_INTL_MODEL_STUDIO_HOST,
  buildAcsCanonicalQuery,
  type AcsQueryParams,
  type Client,
  type Language,
  type Region,
  BailianError,
  ExitCode,
} from "bailian-cli-core";

export const MODELSTUDIO_API_VERSION = "2026-02-10";

/** OpenAPI region IDs used by ModelStudioRegional / ModelStudio endpoints. */
export type ModelStudioRegionId = "cn-beijing" | "ap-southeast-1" | "us-east-1";

const MODEL_STUDIO_HOSTS: Record<ModelStudioRegionId, string> = {
  "cn-beijing": "modelstudio.cn-beijing.aliyuncs.com",
  "ap-southeast-1": "modelstudio.ap-southeast-1.aliyuncs.com",
  "us-east-1": "modelstudio.us-east-1.aliyuncs.com",
};

export interface ModelStudioOpenApiResponse {
  success?: boolean;
  Success?: boolean;
  code?: string;
  Code?: string;
  message?: string;
  Message?: string;
  requestId?: string;
  RequestId?: string;
  data?: unknown;
  Data?: unknown;
}

function resolveDashScopeRegion(baseUrl: string): Region {
  for (const [region, url] of Object.entries(REGIONS) as Array<[Region, string]>) {
    if (baseUrl === url || baseUrl.startsWith(`${url}/`)) return region;
  }
  return "cn";
}

/**
 * Resolve ModelStudio OpenAPI region.
 * Priority: explicit override → BAILIAN_MODELSTUDIO_REGION → DashScope base URL preset.
 */
export function resolveModelStudioRegionId(opts: {
  baseUrl: string;
  regionOverride?: string;
}): ModelStudioRegionId {
  const override = opts.regionOverride?.trim() || process.env.BAILIAN_MODELSTUDIO_REGION?.trim();
  if (override) {
    if (override === "cn-hangzhou") {
      throw new BailianError(
        'ModelStudio region "cn-hangzhou" is not a public OpenAPI endpoint (console pre-routing only). For pre-release set BAILIAN_PRE=1 (modelstudio-pre.aliyuncs.com). Online domestic uses cn-beijing.',
        ExitCode.USAGE,
      );
    }
    if (Object.hasOwn(MODEL_STUDIO_HOSTS, override)) return override as ModelStudioRegionId;
    throw new BailianError(
      `Unsupported ModelStudio region "${override}". Use cn-beijing, ap-southeast-1, or us-east-1.`,
      ExitCode.USAGE,
    );
  }

  const dashScopeRegion = resolveDashScopeRegion(opts.baseUrl);
  if (dashScopeRegion === "intl") return "ap-southeast-1";
  if (dashScopeRegion === "us") return "us-east-1";
  return "cn-beijing";
}

type ModelStudioTarget = { regionId: ModelStudioRegionId; host: string };

// Resolve through the same OAuth / pre-release routing as Client.openApiJson.
// Keep the endpoint and the billing region together for every page and section.
export function resolveModelStudioTarget(
  client: Pick<Client, "baseUrl" | "resolveOpenApiHost">,
  regionOverride?: string,
): ModelStudioTarget {
  const requested = resolveModelStudioRegionId({ baseUrl: client.baseUrl, regionOverride });
  const host = client.resolveOpenApiHost(MODEL_STUDIO_HOSTS[requested]);
  const regionId =
    host === PRE_MODEL_STUDIO_HOST || host === "modelstudio.aliyuncs.com"
      ? "cn-beijing"
      : host === PRE_INTL_MODEL_STUDIO_HOST
        ? "ap-southeast-1"
        : (Object.keys(MODEL_STUDIO_HOSTS) as ModelStudioRegionId[]).find(
            (region) => MODEL_STUDIO_HOSTS[region] === host,
          );
  const explicit = regionOverride?.trim() || process.env.BAILIAN_MODELSTUDIO_REGION?.trim();
  if (explicit && regionId !== requested) {
    throw new BailianError(
      `Requested region ${requested} conflicts with the current ModelStudio endpoint (${host}). Select a matching profile or remove the region override. / 请求地域 ${requested} 与当前 ModelStudio 端点（${host}）不匹配。请选择对应地域的配置，或取消地域覆盖。`,
      ExitCode.USAGE,
    );
  }
  return { host, regionId: regionId ?? requested };
}

export function resolveModelStudioLocale(language?: Language): "zh-CN" | "en-US" {
  return language === "zh-CN" ? "zh-CN" : "en-US";
}

/** Flatten nested objects/arrays into ACS query params (style=json shrink). */
export function toModelStudioQueryParams(body: Record<string, unknown>): AcsQueryParams {
  const params: AcsQueryParams = {};
  for (const [key, value] of Object.entries(body)) {
    if (value === undefined || value === null || value === "") continue;
    if (typeof value === "string" || typeof value === "number") {
      params[key] = value;
      continue;
    }
    if (typeof value === "boolean") {
      params[key] = value ? "true" : "false";
      continue;
    }
    params[key] = JSON.stringify(value);
  }
  return params;
}

export function prepareModelStudioRequest(opts: {
  target: ModelStudioTarget;
  path: string;
  queryParams?: AcsQueryParams;
}): {
  regionId: ModelStudioRegionId;
  host: string;
  endpoint: string;
  queryString: string;
  queryParams: AcsQueryParams;
} {
  const { regionId, host } = opts.target;
  const queryParams = opts.queryParams ?? {};
  const queryString = buildAcsCanonicalQuery(queryParams);
  const endpoint = `https://${host}${opts.path}${queryString ? `?${queryString}` : ""}`;
  return { regionId, host, endpoint, queryString, queryParams };
}

function assertModelStudioSuccess(data: ModelStudioOpenApiResponse): void {
  const failed = data.Success === false || data.success === false;
  if (!failed) return;
  throw new BailianError(
    `${data.Code || data.code || "Error"} - ${data.Message || data.message || "request failed"}`,
    ExitCode.GENERAL,
  );
}

export function unwrapModelStudioData<T>(data: ModelStudioOpenApiResponse): T {
  assertModelStudioSuccess(data);
  if (data.data !== undefined) return data.data as T;
  if (data.Data !== undefined) return data.Data as T;
  return data as unknown as T;
}

export function dimensionItems<Row>(data: Row[] | { list?: Row[] }): Row[] {
  const rows = Array.isArray(data) ? data : data?.list;
  if (!Array.isArray(rows)) {
    throw new BailianError(
      "Missing or invalid dimension list. / 维度候选列表缺失或格式异常。",
      ExitCode.GENERAL,
    );
  }
  return rows;
}

export async function callModelStudioOpenApi<T>(opts: {
  client: Client;
  target: ModelStudioTarget;
  action: string;
  path: string;
  method: "GET" | "POST";
  signal?: AbortSignal;
  /** JSON body for POST; nested objects for GET are JSON-shrunk into query. */
  body?: Record<string, unknown>;
}): Promise<T> {
  const { client, target, action, path, method, body } = opts;
  const response = await client.openApiJson<ModelStudioOpenApiResponse>({
    host: target.host,
    path,
    action,
    version: MODELSTUDIO_API_VERSION,
    method,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(method === "GET"
      ? { queryParams: toModelStudioQueryParams(body ?? {}) }
      : { body: body ?? {} }),
  });
  return unwrapModelStudioData<T>(response);
}
