/**
 * Rate-limit reads shared by `monitor quota check` and the monitor summary drill-down.
 * `monitor quota check` scans the whole catalog; the summary only needs the models it
 * drilled into, so the catalog walk can stop as soon as those are found.
 */
import {
  BailianError,
  ExitCode,
  MODEL_LIST_API,
  unwrapResponse,
  type Client,
} from "bailian-cli-core";

export const QUOTA_MONITOR_API = "zeldaEasy.bailian-telemetry.monitor.getMonitorData";

export interface QpmInfoItem {
  count_limit: number;
  count_limit_period: number;
  usage_limit: number;
  usage_limit_period: number;
  usage_limit_field: string;
  type: string;
}

export interface ModelWithQpm {
  model: string;
  qpmInfo?: Record<string, QpmInfoItem>;
}

interface MonitorPoint {
  value: number;
  timestamp: number;
}

interface MonitorMetric {
  aggMethod: string;
  metricName: string;
  points: MonitorPoint[];
}

export function calculateRPM(item: QpmInfoItem | undefined, fallbackPeriod?: number): number {
  if (!item) return 0;
  const period = item.count_limit_period || fallbackPeriod;
  if (!period) return 0;
  return Math.floor((item.count_limit * 60) / period);
}

export function calculateTPM(item: QpmInfoItem | undefined, fallbackPeriod?: number): number {
  if (!item) return 0;
  const period = item.usage_limit_period || fallbackPeriod;
  if (!period) return 0;
  return Math.floor((item.usage_limit * 60) / period);
}

export interface QpmCatalogOptions {
  /** Stop paging once every wanted model has been seen. */
  wantedModels?: ReadonlySet<string>;
  /** Hard page cap for bounded callers (default: unlimited). */
  maxPages?: number;
}

export async function fetchAllModelsWithQpm(
  client: Client,
  options: QpmCatalogOptions = {},
): Promise<ModelWithQpm[]> {
  const allModels: ModelWithQpm[] = [];
  const seen = new Set<string>();
  let pageNo = 1;

  while (true) {
    const raw = await client.console(MODEL_LIST_API, {
      input: {
        pageNo,
        pageSize: 50,
        group: false,
        queryQpmInfo: true,
        ignoreWorkspaceServiceSite: true,
        supports: { selfServiceLimitIncrease: true },
      },
    });

    const resp = unwrapResponse(raw as Record<string, unknown>);
    const list = (resp.list as ModelWithQpm[]) ?? [];
    const total = (resp.total as number) ?? 0;

    allModels.push(...list);
    for (const entry of list) seen.add(entry.model);
    if (allModels.length >= total || list.length === 0) break;
    if (options.maxPages != null && pageNo >= options.maxPages) break;
    if (options.wantedModels && [...options.wantedModels].every((model) => seen.has(model))) break;
    pageNo++;
  }

  return allModels;
}

/**
 * Instantaneous RPM/TPM usage for one model over the last `windowMinutes`.
 * `-1` means "no data"; AUTH errors are re-thrown unchanged.
 */
export async function fetchMonitorData(
  client: Client,
  modelName: string,
  windowMinutes: number,
  workspaceId?: string,
): Promise<{ rpm: number; tpm: number }> {
  const now = Date.now();
  const startTime = now - windowMinutes * 60 * 1000;

  try {
    const raw = await client.console(QUOTA_MONITOR_API, {
      reqDTO: {
        monitorType: "Advanced",
        metricFilters: [
          { aggMethod: "sum_pm", metricName: "model_total_amount" },
          { aggMethod: "sum_pm", metricName: "model_call_count" },
        ],
        labelFilters: {
          resourceId: modelName,
          resourceType: "model",
        },
        startTime,
        endTime: now,
        ...(workspaceId ? { workspaceId, filterWorkspaceId: workspaceId } : {}),
      },
    });

    const resp = unwrapResponse(raw as Record<string, unknown>);
    const metrics = (resp.data ?? resp) as MonitorMetric[] | Record<string, unknown>;
    if (!Array.isArray(metrics)) return { rpm: 0, tpm: 0 };

    let rpm = 0;
    let tpm = 0;

    for (const metric of metrics) {
      if (metric.aggMethod !== "sum_pm" || !metric.points?.length) continue;
      const lastValue = metric.points[metric.points.length - 1].value ?? 0;
      if (metric.metricName === "model_call_count") rpm = Math.round(lastValue);
      if (metric.metricName === "model_total_amount") tpm = Math.round(lastValue);
    }

    return { rpm, tpm };
  } catch (error) {
    // Re-throw authentication errors (BailianError with ExitCode.AUTH);
    // other errors are treated as "no data" and show "-" in the table.
    if (error instanceof BailianError && error.exitCode === ExitCode.AUTH) {
      throw error;
    }
    return { rpm: -1, tpm: -1 };
  }
}
