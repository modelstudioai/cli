import { safeMessage } from "./privacy.ts";
import { failureCode } from "./diagnostics.ts";
import { BailianError, type Client, unwrapConsoleResponse } from "bailian-cli-core";
import { readNumber } from "../usage/quota-box.ts";
import { statusRequests } from "./personal-status.ts";

const telemetry = "zeldaEasy.bailian-telemetry.platform-model.";
export function activityRequests(international: boolean, endTime = Date.now()) {
  const range = { productMode: "TokenPlanPersonal", startTime: endTime - 86400000, endTime };
  const metrics = [{ aggMethod: "sum", metricName: "model_usage" }];
  return {
    addonList: {
      api: "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/addon/list",
      data: { ...statusRequests(international).addons.data, pageNum: 1, pageSize: 50 },
    },
    office: {
      api: "zeldaHttp.apikeyMgr./qwenwork/tokenplan/personal/api/v1/qwenwork_details",
      data: {},
    },
    units: { api: telemetry + "getModelUsageConfig", data: { reqDTO: {} } },
    statistic: {
      api: telemetry + "getModelStatistic",
      data: { reqDTO: { ...range, usageMetricFilters: metrics, statisticFields: ["none"] } },
    },
    monitor: {
      api: telemetry + "getModelMonitorDataWithOss",
      data: { reqDTO: { ...range, step: 3600, metricFilters: metrics } },
    },
  };
}
type Row = Record<string, unknown>;
function rows(value: unknown): Row[] {
  if (!Array.isArray(value) || value.some((item) => !item || typeof item !== "object"))
    throw new BailianError("Invalid detail list. / 明细列表无效。");
  return value;
}
function name(value: unknown) {
  return typeof value === "string" ? value : null;
}
export async function loadActivity(client: Client, international: boolean) {
  const requests = activityRequests(international);
  const errors: { source: string; message: string; reasonCode: string }[] = [];
  async function attempt<T>(source: string, fn: () => Promise<T>) {
    try {
      return await fn();
    } catch (error) {
      errors.push({
        source,
        reasonCode: failureCode(error),
        message: safeMessage(error),
      });
      return null;
    }
  }
  async function read(request: { api: string; data: object }) {
    const result = unwrapConsoleResponse(
      await client.console(request.api, { ...request.data }),
    ) as Row;
    if (!result || typeof result !== "object")
      throw new BailianError("Missing result. / 未返回数据。");
    return result;
  }
  const addonItems: {
    tier: string | null;
    status: string | null;
    startTime?: number;
    endTime?: number;
    remainingCredits: number | null;
    totalCredits: number | null;
  }[] = [];
  const seen = new Set<string>();
  async function addons() {
    let expected: number | undefined;
    for (let pageNum = 1; ; pageNum++) {
      const page = await read({
        ...requests.addonList,
        data: { ...requests.addonList.data, pageNum },
      });
      const total = readNumber(page.total);
      const items = rows(page.items);
      const invalid = () => new BailianError("Incomplete add-on page. / 用量包分页不完整。");
      if (
        total === undefined ||
        !Number.isSafeInteger(total) ||
        total < 0 ||
        readNumber(page.pageNum) !== pageNum ||
        (expected !== undefined && expected !== total) ||
        seen.size + items.length > total
      )
        throw invalid();
      expected = total;
      for (const item of items) {
        const id = name(item.orderId);
        if (!id || seen.has(id)) throw invalid();
        seen.add(id);
        addonItems.push({
          tier: name(item.addonTier),
          status: name(item.status),
          startTime: readNumber(item.startTime),
          endTime: readNumber(item.endTime),
          remainingCredits: readNumber(item.remainingCredits) ?? null,
          totalCredits: readNumber(item.totalCredits) ?? null,
        });
      }
      if (seen.size === total) return { pages: pageNum, total };
      if (!items.length) throw invalid();
    }
  }
  const [pagination, officeCredits, config, summary, series] = await Promise.all([
    attempt("addonList", addons),
    attempt("qwenwork", async () => readNumber((await read(requests.office)).credits) ?? null),
    attempt("usageConfig", async () => {
      const config = await read(requests.units);
      const mapping = config.usageUnitMapping as Record<string, string[]>;
      const units = new Map<string, string>();
      for (const [unit, keys] of Object.entries(mapping))
        for (const key of keys) units.set(key, unit);
      return { units, tools: new Set((config.tool_count ?? mapping.tool_count ?? []) as string[]) };
    }),
    attempt("statistic", async () => rows((await read(requests.statistic)).usages)),
    attempt("monitor", async () => rows((await read(requests.monitor)).originData).length),
  ]);
  function metrics(items: Row[]) {
    return items.map((item) => {
      const key = name(item.key) ?? "";
      return {
        key,
        unit: name(item.unit) || config?.units.get(key) || null,
        value: readNumber(item.value) ?? null,
        kind: config?.tools.has(key) ? "tool" : config ? "model" : "unknown",
      };
    });
  }
  const { startTime, endTime } = requests.statistic.data.reqDTO;
  const models: { modelId: string; metrics: ReturnType<typeof metrics> }[] = [];
  // The telemetry endpoint accepts a models filter but cannot group by model.
  if (summary?.length || series) {
    const ids = await attempt("activityModels", async () => {
      const result = new Set<string>();
      for (let pageNo = 1; ; pageNo++) {
        const page = await read({
          api: "zeldaHttp.dashscopeModel./zelda/api/v1/modelCenter/listTokenPlanModels",
          data: { input: { edition: "PERSONAL", pageNo, pageSize: 100 } },
        });
        const before = result.size;
        for (const item of rows(page.list))
          if (typeof item.modelId === "string") result.add(item.modelId);
        if (result.size === page.total) return [...result];
        if (result.size === before || typeof page.total !== "number" || result.size > page.total)
          throw new BailianError("Incomplete model list. / 模型列表不完整。");
      }
    });
    for (let index = 0; ids && index < ids.length; index += 4) {
      const batch = await Promise.all(
        ids.slice(index, index + 4).map((modelId) =>
          attempt("statistic/" + modelId, async () => {
            const result = await read({
              ...requests.statistic,
              data: { reqDTO: { ...requests.statistic.data.reqDTO, models: [modelId] } },
            });
            return { modelId, metrics: metrics(rows(result.usages)) };
          }),
        ),
      );
      for (const row of batch) if (row?.metrics.length) models.push(row);
    }
  }
  return {
    addonList: { pagination, items: addonItems },
    activity: {
      startTime,
      endTime,
      officeCredits,
      series,
      metrics: summary ? metrics(summary) : null,
      models,
    },
    errors,
  };
}
