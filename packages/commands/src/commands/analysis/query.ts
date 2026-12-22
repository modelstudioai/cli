import { type Client, type Language } from "bailian-cli-core";
import { billingActionPath, resolveBillingQuery } from "../billing/query.ts";
import { callModelStudioOpenApi, resolveModelStudioTarget } from "../shared/modelstudio-openapi.ts";
import type { CursorPage } from "../shared/usage-pagination.ts";
import {
  MODEL_USAGE_AVAILABLE_FROM,
  resolveUsageQuery,
  usageActionPath,
  usageOverviewBody,
  type ModelUsageSummaryRow,
  type UsageTimePeriod as Period,
} from "../usage/model-usage-query.ts";
import { invalid, type Kind } from "./period.ts";

export interface Filters {
  model?: string;
  workspaceId?: string;
  apiKeyId?: string;
  regionId?: import("../shared/modelstudio-openapi.ts").ModelStudioRegionId;
  groupBy?: string;
}

export async function collect(
  kind: Kind,
  client: Client,
  flags: Filters,
  language: Language,
  period: Period,
  previousPeriod: Period,
) {
  const target = resolveModelStudioTarget(client, flags.regionId);
  const scope = {
    model: flags.model,
    workspaceId: flags.workspaceId,
    apiKeyId: flags.apiKeyId,
    regionId: flags.regionId,
  };
  const group =
    flags.groupBy === "workspace"
      ? "WORKSPACE_ID"
      : flags.groupBy === "api-key-id"
        ? "API_KEY_ID"
        : undefined;
  const get = <Data>(action: string, path: string, body: Record<string, unknown>) =>
    callModelStudioOpenApi<Data>({ client, target, action, path, method: "GET", body });
  const bill = async (range: Period) => {
    const query = resolveBillingQuery({
      flags: { ...scope, ...range, feeType: "billing", chargeType: "postpaid" },
      language,
    });
    const groupBy = group ?? "BASE_MODEL";
    const result = await get<Record<string, unknown>>(
      "GetBillingTrend",
      billingActionPath("GetBillingTrend"),
      {
        locale: query.locale,
        regionId: target.regionId,
        granularity: query.granularity,
        timePeriod: query.timePeriod,
        filter: query.filter,
        groupBy: [{ code: groupBy }],
        topNum: 10,
        zeroFilter: true,
        includeHistoryPeriod: false,
      },
    );
    return { ...result, period: range, groupBy };
  };
  const models = async (range: Period, trends = false) => {
    const query = resolveUsageQuery({ flags: { ...scope, ...range }, language });
    if (query.adjusted) invalid();
    const items = [];
    const visited = new Set<string>();
    let total: number | undefined;
    let nextToken: string | undefined;
    for (;;) {
      const page: CursorPage<ModelUsageSummaryRow> = await get(
        "ListModelUsageSummary",
        usageActionPath("ListModelUsageSummary"),
        {
          locale: query.locale,
          granularity: query.granularity,
          timePeriod: query.timePeriod,
          filter: query.filter,
          groupBy: [{ code: "MODEL_NAME" }],
          maxResults: 50,
          zeroFilter: false,
          nextToken,
        },
      );
      if (!Array.isArray(page?.list)) invalid();
      const next = page.nextTokens?.[0] || page.nextToken;
      if (page.totalCount === undefined && next) invalid();
      total ??= page.totalCount ?? page.list.length;
      if (
        !Number.isSafeInteger(total) ||
        total > 5000 ||
        (page.totalCount !== undefined && total !== page.totalCount)
      )
        invalid();
      for (const item of page.list) {
        const dimension = item?.dimensions?.find((entry) => entry.code === "MODEL_NAME");
        items.push({ model: dimension?.value || dimension?.name, metrics: item?.metrics });
      }
      if (items.length === total) break;
      if (
        items.length > total ||
        !page.list.length ||
        typeof next !== "string" ||
        !next.trim() ||
        visited.has(next)
      )
        invalid();
      visited.add(next);
      nextToken = next;
    }
    const series = [];
    if (trends) {
      for (const metricCode of [
        "MODEL_USAGE_CALL_COUNT",
        "TOKEN",
        "MEDIA_DURATION",
        "IMAGE_COUNT",
      ]) {
        if (
          !items.some((item) =>
            item.metrics?.some(
              (metric) => metric.metricCode === metricCode && Number(metric.value) > 0,
            ),
          )
        )
          continue;
        const result = await get<Record<string, unknown>>(
          "GetModelUsageTrend",
          usageActionPath("GetModelUsageTrend"),
          {
            ...usageOverviewBody(query),
            metricCode,
            zeroFilter: false,
            includeHistoryPeriod: false,
            groupBy: [{ code: group ?? "MODEL_NAME" }],
          },
        );
        if (result.metricCode !== undefined && result.metricCode !== metricCode) invalid();
        series.push({ ...result, metricCode, groupBy: group ?? "MODEL_NAME" });
      }
    }
    return { period: range, items, trends: series };
  };
  // Billing includes non-inference services and predates online usage availability.
  const billing = kind === "billing" ? await bill(period) : undefined;
  const previousBilling = kind === "billing" ? await bill(previousPeriod) : undefined;
  const usage =
    kind === "usage" || period.start >= MODEL_USAGE_AVAILABLE_FROM
      ? await models(period, true)
      : undefined;
  const previousUsage =
    usage && previousPeriod.start >= MODEL_USAGE_AVAILABLE_FROM
      ? await models(previousPeriod)
      : undefined;
  return { billing, previousBilling, usage, previousUsage };
}
