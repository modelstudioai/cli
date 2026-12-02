import { formatCommand, defineCommand, BailianError, ExitCode } from "bailian-cli-core";
import { ansi } from "bailian-cli-runtime";
import {
  callModelStudioOpenApi,
  prepareModelStudioRequest,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import {
  FREE_TIER_API,
  FREE_TIER_ONLY_STATUS_API,
  extractFreeTierOnlyStatuses,
  extractQuotas,
  fetchAllModels,
  renderFreeTierTable,
  quotaRemainingPercent,
  type FreeTierQuota,
} from "./shared.ts";
import {
  USAGE_COMMON_QUERY_FLAGS,
  findMetric,
  resolveUsageQuery,
  usageActionPath,
  type ModelUsageOverviewData,
} from "./model-usage-query.ts";

/** Free-tier rows shown in the summary before the "+N more" hint. */
const TOP_N = 10;

export default defineCommand({
  description: {
    "en-US": "Show free-tier quota and recent model usage overview",
    "zh-CN": "显示免费额度和近期模型用量概览",
  },
  auth: "openapi",
  optionalConsole: true,
  usageArgs: "[query flags]",
  flags: { ...USAGE_COMMON_QUERY_FLAGS },
  exampleArgs: ["", "--days 30", "--workspace-id '<workspace-id>'", "--output json"],
  async run(ctx) {
    const { identity, settings, flags } = ctx;
    const format = settings.output;
    const query = resolveUsageQuery({
      flags,
      language: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }) as "en-US" | "zh-CN",
    });

    const usageBody: Record<string, unknown> = {
      locale: query.locale,
      granularity: query.granularity,
      timePeriod: query.timePeriod,
      groupBy: [{ code: "MODEL_NAME" }],
      topNum: 20,
      zeroFilter: true,
    };
    if (query.filter) usageBody.filter = query.filter;

    if (settings.dryRun) {
      const prepared = prepareModelStudioRequest({
        baseUrl: ctx.client.baseUrl,
        path: usageActionPath("GetModelUsageOverview"),
        regionOverride: query.regionOverride,
        queryParams: toModelStudioQueryParams(usageBody),
      });
      ctx.output.result({
        freeTier: { api: FREE_TIER_API, requiresConsole: true },
        usage: {
          action: "GetModelUsageOverview",
          method: "GET",
          endpoint: prepared.endpoint,
          query: usageBody,
          regionId: prepared.regionId,
        },
      });
      return;
    }

    // --- Free-tier quota (best-effort console) ---
    let freeTierPayload: {
      total: number;
      shown: number;
      items: Array<Record<string, unknown>>;
    } | null = null;
    let freeTierText = "";
    try {
      const modelInfos = await fetchAllModels(ctx.client);
      const models = modelInfos.map((info) => info.name);
      const typeMap = new Map(modelInfos.map((info) => [info.name, info.type]));

      const [quotaResult, stopResult] = await Promise.all([
        ctx.client.console(FREE_TIER_API, { queryFreeTierQuotaRequest: { models } }),
        ctx.client.console(FREE_TIER_ONLY_STATUS_API, {
          queryFreeTierOnlyStatusRequest: { models },
        }),
      ]);

      const quotas = extractQuotas(quotaResult)
        .filter((quota) => quota.quotaStatus === "VALID" && quota.quotaInitTotal > 0)
        .sort((left, right) => {
          const pctLeft = left.quotaInitTotal ? left.quotaTotal / left.quotaInitTotal : 0;
          const pctRight = right.quotaInitTotal ? right.quotaTotal / right.quotaInitTotal : 0;
          return pctLeft - pctRight;
        });

      const stopStatuses = extractFreeTierOnlyStatuses(stopResult);
      const stopMap = new Map(stopStatuses.map((status) => [status.model, status.freeTierOnly]));
      const top = quotas.slice(0, TOP_N);
      freeTierPayload = {
        total: quotas.length,
        shown: top.length,
        items: top.map((quota: FreeTierQuota) => ({
          model: quota.model,
          type: typeMap.get(quota.model) || "-",
          remaining: quota.quotaTotal,
          total: quota.quotaInitTotal,
          remainingPercent: quotaRemainingPercent(quota),
          autoStop: stopMap.get(quota.model) ?? null,
        })),
      };
      freeTierText = renderFreeTierTable({
        quotas: top,
        stopMap,
        typeMap,
        title: `Free Tier Quota · ${quotas.length} models`,
        moreHint:
          quotas.length > TOP_N
            ? `+ ${quotas.length - TOP_N} more · ${formatCommand(identity, "usage free")}`
            : undefined,
      });
    } catch (error) {
      if (!(error instanceof BailianError && error.exitCode === ExitCode.AUTH)) throw error;
      freeTierText = ctx.localize({
        "en-US":
          "Free-tier quota skipped (console credential missing/expired). Model usage still queried via OpenAPI.",
        "zh-CN": "已跳过免费额度（缺少或过期 Console 凭证）。模型用量仍通过 OpenAPI 查询。",
      });
    }

    // --- Model usage overview (OpenAPI; all visible workspaces unless filtered) ---
    const usageData = await callModelStudioOpenApi<ModelUsageOverviewData>({
      client: ctx.client,
      baseUrl: ctx.client.baseUrl,
      action: "GetModelUsageOverview",
      path: usageActionPath("GetModelUsageOverview"),
      method: "GET",
      body: usageBody,
      regionOverride: query.regionOverride,
    });

    const callMetric = findMetric(usageData.metrics, "MODEL_USAGE_CALL_COUNT");
    const color = ansi(process.stdout);
    const usageLines: string[] = [
      color.purple("Model Usage Overview"),
      `${color.dim("Time Range:")} ${query.timePeriod.start} ~ ${query.timePeriod.end}`,
    ];
    if (query.adjusted) {
      usageLines.push(
        color.dim(`Adjusted from ${query.requestedPeriod.start} ~ ${query.requestedPeriod.end}`),
      );
    }
    for (const metric of usageData.metrics ?? []) {
      usageLines.push(
        `${metric.metricName || metric.metricCode}: ${metric.value ?? "-"}${metric.unit ? ` ${metric.unit}` : ""}`,
      );
    }

    const payload = {
      period: query.timePeriod,
      requestedPeriod: query.requestedPeriod,
      adjusted: query.adjusted,
      freeTier: freeTierPayload,
      usage: {
        successfulCalls: callMetric?.value ?? null,
        metrics: usageData.metrics ?? [],
      },
    };

    ctx.output.result(
      payload,
      format === "text"
        ? { text: [freeTierText, "", usageLines.join("\n")].join("\n").trim() }
        : undefined,
    );
  },
});
