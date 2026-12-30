import {
  localizedHeadline,
  DoctorReason,
  DoctorStatus,
  modelsLimitsPath,
  hostnameOf,
  unwrapResponse,
  type CommandContext,
  type DoctorCheckResult,
  type ResolvedWindow,
} from "bailian-cli-core";
import { TOKEN_PLAN_API_VERSION } from "../token-plan/utils.ts";
import { buildQuery } from "../shared/params.ts";
import { pollTelemetryApi } from "../shared/telemetry.ts";

type Surface = Pick<CommandContext, "client" | "settings" | "localize">;
type Finding = Omit<DoctorCheckResult, "id" | "section" | "scope">;
type RecordValue = Record<string, unknown>;

/** Attribute only known model hosts; an unknown host never implies a region. */
export function tryModelStudioHost(baseUrl: string): string | undefined {
  const hostname = hostnameOf(baseUrl);
  if (!hostname) return undefined;
  if (
    hostname === "modelstudio.ap-southeast-1.aliyuncs.com" ||
    /^[a-z0-9_-]+\.ap-southeast-1\.(?:pre-)?maas\.aliyuncs\.com$/i.test(hostname) ||
    hostname === "dashscope-intl.aliyuncs.com"
  )
    return "modelstudio.ap-southeast-1.aliyuncs.com";
  if (
    hostname === "modelstudio.cn-beijing.aliyuncs.com" ||
    /^[a-z0-9_-]+\.cn-beijing\.(?:pre-)?maas\.aliyuncs\.com$/i.test(hostname) ||
    hostname === "dashscope.aliyuncs.com"
  )
    return "modelstudio.cn-beijing.aliyuncs.com";
  return undefined;
}

function record(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as RecordValue) : {};
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function limitSpec(value: unknown) {
  const spec = record(value);
  const unit = spec.usageLimitField ?? spec.usage_limit_field;
  return {
    requests: finite(spec.requestLimit ?? spec.request_limit),
    request_period_seconds: finite(spec.requestLimitPeriod ?? spec.request_limit_period),
    usage: finite(spec.usageLimit ?? spec.usage_limit),
    usage_period_seconds: finite(spec.usageLimitPeriod ?? spec.usage_limit_period),
    usage_unit: typeof unit === "string" ? unit : null,
  };
}

/** A blank or whitespace-only id is a missing id, not a distinct workspace. */
function rowWorkspaceId(row: RecordValue): string | null {
  const value = row.workspaceId ?? row.workspace_id;
  if (typeof value !== "string") return null;
  return value.trim() || null;
}

/**
 * Origin view safe to store in a report: scheme, host and port only.
 *
 * A base URL is user-supplied (flag / env / config), so its userinfo, path and
 * query may carry a token. The evidence line needs enough of the URL to explain
 * why a host did not map to a site, and an origin is all the routing decision
 * ever used. An unparseable value is described, never echoed.
 */
/** Origin only: a base URL may carry userinfo or a query token, and this lands in a report. */
export function safeBaseUrlView(url: string): string {
  try {
    const parsed = new URL(url);
    if (!parsed.hostname) return "unparseable base URL";
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "unparseable base URL";
  }
}

export type LimitRoute = "openapi" | "apiKey" | "not_run" | "inconclusive";

export function limitRoute(
  state: "ready" | "absent" | "indeterminate",
  hasApiKey: boolean,
): LimitRoute {
  if (state === "ready") return "openapi";
  if (state === "indeterminate") return "inconclusive";
  return hasApiKey ? "apiKey" : "not_run";
}

/** Never join an account limit to usage for another workspace (or vice versa). */
export async function readModelLimits(
  { client, settings, localize }: Surface,
  model: string,
  route: LimitRoute,
): Promise<Finding> {
  if (route === "not_run" || route === "inconclusive") {
    return {
      status: DoctorStatus.Unknown,
      reason: route === "not_run" ? DoctorReason.NotRun : DoctorReason.Inconclusive,
      ...localizedHeadline(
        localize,
        route === "not_run"
          ? {
              "en-US": "No reusable signing credential or model API key is available",
              "zh-CN": "没有可复用的签名凭证或模型 API Key",
            }
          : {
              "en-US":
                "Signing credential state could not be determined; no fallback request was sent",
              "zh-CN": "无法确定签名凭证状态；未发送跨域回退请求",
            },
      ),
      structured: { model, planned_source: null, limits: [] },
    };
  }
  const workspace = settings.workspaceId;
  let result: unknown;
  if (route === "openapi") {
    const host = tryModelStudioHost(client.routingBaseUrl);
    if (!host) {
      return {
        status: DoctorStatus.Unknown,
        reason: DoctorReason.Inconclusive,
        ...localizedHeadline(localize, {
          "en-US": "ModelStudio site could not be determined from the base URL",
          "zh-CN": "无法从 Base URL 判定 ModelStudio 站点",
        }),
        evidence: [
          localize({
            "en-US": `base URL host did not map to cn/intl; no ListModelLimits request was sent (${safeBaseUrlView(client.baseUrl)})`,
            "zh-CN": `Base URL 未能映射到 cn/intl；未发送 ListModelLimits（${safeBaseUrlView(client.baseUrl)}）`,
          }),
        ],
        structured: { model, planned_source: "ListModelLimits", limits: [] },
      };
    }
    const response = await client.openApiQueryJson<{ success?: boolean; limits?: unknown[] }>({
      host,
      action: "ListModelLimits",
      version: TOKEN_PLAN_API_VERSION,
      method: "GET",
      path: "/modelstudio/models/limits",
      queryParams: { model, ...(workspace ? { workspaceId: workspace } : {}), maxResults: 100 },
    });
    result = response.limits;
  } else {
    const response = await client.requestJson<{ output?: { quotas?: unknown[] } }>({
      path: modelsLimitsPath() + buildQuery({ model, page_size: 100 }),
    });
    result = response.output?.quotas;
  }
  const expandedRows = (Array.isArray(result) ? result : [])
    .map(record)
    .filter((row) => row.model === model)
    .flatMap((row) => {
      const workspaceId = rowWorkspaceId(row);
      return (
        [
          ["account", row.modelLimit ?? row.model_limit],
          ["workspace", row.workspaceLimit ?? row.workspace_limit],
        ] as const
      ).flatMap(([scope, value]) => {
        const spec = limitSpec(value);
        if (spec.requests === null && spec.usage === null) return [];
        // Workspace-scoped limits must match the requested workspace when set.
        if (scope === "workspace" && workspace && workspaceId !== workspace) return [];
        return [{ scope, workspace: scope === "account" ? null : workspaceId, ...spec }];
      });
    });
  const unknownWorkspace = expandedRows.some(
    (row) => row.scope === "workspace" && row.workspace === null,
  );
  const rowsByKey = new Map<string, (typeof expandedRows)[number]>();
  for (const [index, row] of expandedRows.entries()) {
    const key = JSON.stringify([
      row.scope,
      // Account limits repeat on workspace rows; their identity is the limit itself.
      row.scope === "account" ? null : row.workspace,
      row.requests,
      row.request_period_seconds,
      row.usage,
      row.usage_period_seconds,
      row.usage_unit,
      ...(row.scope === "workspace" && row.workspace === null ? [index] : []),
    ]);
    if (!rowsByKey.has(key)) rowsByKey.set(key, row);
  }
  const rows = [...rowsByKey.values()];
  const verified =
    !unknownWorkspace &&
    rows.length > 0 &&
    rows.every(
      (row) =>
        (row.requests === null || Boolean(row.request_period_seconds)) &&
        (row.usage === null || (row.usage_unit && row.usage_period_seconds)),
    );
  return {
    status: verified ? DoctorStatus.Pass : DoctorStatus.Unknown,
    reason: verified
      ? null
      : unknownWorkspace
        ? DoctorReason.Inconclusive
        : rows.length
          ? DoctorReason.Inconclusive
          : DoctorReason.NoData,
    ...localizedHeadline(
      localize,
      unknownWorkspace
        ? {
            "en-US": `${model}: workspace identity missing; scoped rate limits are inconclusive`,
            "zh-CN": `${model}：缺少空间身份，分范围限额无法核验`,
          }
        : {
            "en-US": `${model}: ${rows.length} scoped rate limits on this page`,
            "zh-CN": `${model}：本页 ${rows.length} 项分范围限额`,
          },
    ),
    structured: {
      model,
      source: route === "openapi" ? "ListModelLimits" : "models/limits",
      limits: rows,
    },
    evidence: rows.map((row) =>
      localize({
        "en-US": `${row.scope} (${row.workspace ?? "—"}): requests ${row.requests ?? "?"}/${row.request_period_seconds ?? "?"}s; usage ${row.usage ?? "?"} ${row.usage_unit ?? "?"}/${row.usage_period_seconds ?? "?"}s`,
        "zh-CN": `${row.scope === "account" ? "账号" : "空间"}（${row.workspace ?? "—"}）：请求 ${row.requests ?? "?"}/${row.request_period_seconds ?? "?"} 秒；用量 ${row.usage ?? "?"} ${row.usage_unit ?? "?"}/${row.usage_period_seconds ?? "?"} 秒`,
      }),
    ),
  };
}

export async function readModelSamples(
  { client, localize, settings }: Surface,
  model: string,
  window: ResolvedWindow,
): Promise<Finding> {
  const { start, end } = window;
  const result = await pollTelemetryApi(
    client,
    "zeldaEasy.bailian-telemetry.monitor.getMonitorData",
    {
      monitorType: "Advanced",
      startTime: start,
      endTime: end,
      labelFilters: { resourceId: model, resourceType: "model" },
      metricFilters: [
        { metricName: "model_call_count", aggMethod: "sum_pm" },
        { metricName: "model_total_amount", aggMethod: "sum_pm" },
      ],
      ...(settings.workspaceId ? { filterWorkspaceId: settings.workspaceId } : {}),
    },
  );
  if (!result) {
    return {
      status: DoctorStatus.Unknown,
      reason: DoctorReason.Timeout,
      ...localizedHeadline(localize, {
        "en-US": `${model}: monitor samples timed out`,
        "zh-CN": `${model}：分钟采样超时`,
      }),
      structured: {
        model,
        window_start: start,
        window_end: end,
        pressure_percent: null,
        samples: [],
      },
    };
  }
  const payload = unwrapResponse(result as Record<string, unknown>) as unknown;
  const series = Array.isArray(payload) ? payload.map(record) : [];
  const callMetric = series.find(
    (row) => row.metricName === "model_call_count" && row.aggMethod === "sum_pm",
  );
  const points = Array.isArray(callMetric?.points) ? callMetric.points.map(record) : [];
  // `typeof === "number"` admits NaN and Infinity, and a NaN point is not a
  // measurement: the row used to read "1 minute sample(s)" off a payload whose only
  // value was unparseable. `finite` is the same guard the limit rows use.
  const readable = points
    .map((point) => ({
      timestamp: finite(point.timestamp),
      value: finite(point.value),
    }))
    .filter((point): point is { timestamp: number; value: number } =>
      Boolean(point.timestamp !== null && point.value !== null),
    );
  // The request asked for one specific five-minute window, so only points inside it
  // answer that question. A payload that parses but sits entirely outside the window
  // is a mismatch between what was asked and what came back, not a healthy sample.
  const samples = readable.filter((point) => point.timestamp >= start && point.timestamp < end);
  const outsideWindow = readable.length - samples.length;
  return {
    // Either shape of "no sample in the window" is unverified, not unhealthy: this
    // row answers "is the model being called", and an empty five-minute window is a
    // legitimate answer. Only the reason differs — data that landed elsewhere was
    // read, data that never arrived was not.
    status: samples.length ? DoctorStatus.Pass : DoctorStatus.Unknown,
    reason: samples.length
      ? null
      : readable.length
        ? DoctorReason.Inconclusive
        : DoctorReason.NoData,
    ...localizedHeadline(
      localize,
      samples.length
        ? {
            "en-US": `${model}: ${samples.length} minute sample(s) in the last 5 minutes`,
            "zh-CN": `${model}：近 5 分钟 ${samples.length} 个分钟采样点`,
          }
        : readable.length
          ? {
              "en-US": `${model}: ${readable.length} sample(s) returned, none inside the 5-minute window`,
              "zh-CN": `${model}：返回 ${readable.length} 个采样点，均不在 5 分钟窗口内`,
            }
          : {
              "en-US": `${model}: no readable minute sample in the last 5 minutes`,
              "zh-CN": `${model}：近 5 分钟无可读的分钟采样`,
            },
    ),
    structured: {
      model,
      window_start: start,
      window_end: end,
      pressure_percent: null,
      samples,
      points_returned: points.length,
      points_outside_window: outsideWindow,
    },
    evidence: [
      localize({
        "en-US": `window ${new Date(start).toISOString()} → ${new Date(end).toISOString()}`,
        "zh-CN": `窗口 ${new Date(start).toISOString()} → ${new Date(end).toISOString()}`,
      }),
    ],
  };
}
