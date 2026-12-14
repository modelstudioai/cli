import { formatCommand } from "bailian-cli-core";
import { defineCommand, findModelByName } from "bailian-cli-core";
import {
  FREE_TIER_QUOTA_ASYN_API,
  FREE_TIER_API,
  FREE_TIER_ONLY_STATUS_API,
  extractQuotas,
  extractFreeTierOnlyStatuses,
  fetchAllModels,
  FREE_TIER_MODEL_TYPES,
  fetchFreeTierQuotasByModelTypes,
  queryFreeTierQuotaAsyn,
  resolveModelType,
  formatDate,
  renderFreeTierTable,
  quotaRemainingPercent,
  type FreeTierQuota,
} from "./shared.ts";

/** Rows shown by default when listing all models; the rest go behind a hint. */
const TOP_N = 15;

function createQuotaQuery(legacy: boolean) {
  return defineCommand({
    description: {
      "en-US": "Query free-tier quota for models (all models if --model is omitted)",
      "zh-CN": "查询模型免费额度（省略 --model 时查询全部模型）",
    },
    auth: "console",
    usageArgs: "[--model <model>[,model2,...]] [--expiring <days>] [--sort <field>] [--all]",
    flags: {
      model: {
        type: "string",
        valueHint: "<model>",
        description: {
          "en-US": "Model name(s) to query, comma-separated for multiple; omit for all models",
          "zh-CN": "要查询的模型名称；多个名称以逗号分隔，省略时查询全部模型",
        },
      },
      expiring: {
        type: "string",
        valueHint: "<days>",
        description: {
          "en-US": "Only show quotas expiring within N days",
          "zh-CN": "仅显示将在 N 天内到期的额度",
        },
      },
      sort: {
        type: "string",
        valueHint: "<field>",
        description: {
          "en-US": "Sort by: remaining (ascending), expires (ascending)",
          "zh-CN": "排序方式：remaining（剩余额度升序）、expires（到期时间升序）",
        },
        choices: ["remaining", "expires"] as const,
      },
      all: {
        type: "switch",
        description: {
          "en-US": "Show all models instead of the top rows",
          "zh-CN": "显示全部模型，而不只显示前几行",
        },
      },
    },
    notes: legacy
      ? []
      : [
          {
            "en-US":
              "JSON usageBand is low (<50% used), medium (50–<80%), high (80–<100%), exhausted or null for unknown/expired quotas.",
            "zh-CN":
              "JSON 中的 usageBand 按使用率分档，low 低于 50%，medium 为 50% 至不足 80%，high 为 80% 至不足 100%，exhausted 已用尽，未知或过期返回 null。",
          },
        ],
    exampleArgs: [
      "",
      "--model qwen3-max",
      "--model qwen3-max,qwen-turbo",
      "--expiring 30",
      "--sort remaining",
      "--all",
      "--model qwen-turbo --output json",
      "--model qwen3-max --console-region cn-beijing",
    ],
    validate(flags) {
      if (legacy) return;
      if (
        flags.expiring !== undefined &&
        (!Number.isSafeInteger(Number(flags.expiring)) || Number(flags.expiring) < 1)
      )
        return {
          "en-US": "--expiring must be a positive integer.",
          "zh-CN": "--expiring 必须为正整数。",
        };
      if (flags.model !== undefined && !flags.model.split(",").some((name) => name.trim()))
        return { "en-US": "--model requires a model name.", "zh-CN": "--model 需要指定模型名称。" };
    },
    async run(ctx) {
      const { identity, settings, flags } = ctx;
      const modelFlag = flags.model || undefined;
      const expiringDays = Number(flags.expiring) || 0;
      const sortField = flags.sort || undefined;
      const showAll = Boolean(flags.all);
      const format = settings.output;

      let models: string[] = [];
      if (modelFlag) {
        models = [
          ...new Set(
            modelFlag
              .split(",")
              .map((name) => name.trim())
              .filter(Boolean),
          ),
        ];
      }

      if (settings.dryRun) {
        ctx.output.result({
          api: legacy ? FREE_TIER_API : FREE_TIER_QUOTA_ASYN_API,
          data: legacy
            ? { queryFreeTierQuotaRequest: { models } }
            : {
                queryFreeTierQuotaRequest: modelFlag
                  ? {
                      models,
                      needFreeTierOnlyStatus: true,
                      returnUnissuedModels: false,
                    }
                  : {
                      modelTypes: [...FREE_TIER_MODEL_TYPES],
                      needFreeTierOnlyStatus: true,
                      returnUnissuedModels: false,
                    },
              },
          ...(!modelFlag ? { scope: "all", models_resolved: false } : {}),
        });
        return;
      }

      const typeMap = new Map<string, string>();
      let quotas: FreeTierQuota[];
      let stopMap: Map<string, boolean>;

      if (modelFlag) {
        const matches = await Promise.all(
          models.map((name) => findModelByName((api, data) => ctx.client.console(api, data), name)),
        );
        for (let index = 0; index < models.length; index++) {
          const matched = matches[index];
          if (matched) {
            typeMap.set(models[index], resolveModelType((matched.capabilities as string[]) || []));
          }
        }
      }
      if (legacy) {
        if (!modelFlag) {
          const catalog = await fetchAllModels(ctx.client);
          models = catalog.map((item) => item.name);
          for (const item of catalog) typeMap.set(item.name, item.type);
        }
        const [quotaData, statusData] = await Promise.all([
          ctx.client.console(FREE_TIER_API, { queryFreeTierQuotaRequest: { models } }),
          ctx.client.console(FREE_TIER_ONLY_STATUS_API, {
            queryFreeTierOnlyStatusRequest: { models },
          }),
        ]);
        quotas = extractQuotas(quotaData);
        stopMap = new Map(
          extractFreeTierOnlyStatuses(statusData).map((status) => [
            status.model,
            status.freeTierOnly,
          ]),
        );
      } else if (modelFlag) {
        quotas = await queryFreeTierQuotaAsyn(ctx.client, {
          models,
          needFreeTierOnlyStatus: true,
          returnUnissuedModels: false,
        });
        stopMap = new Map(
          quotas
            .filter((quota) => typeof quota.freeTierOnly === "boolean")
            .map((quota) => [quota.model, quota.freeTierOnly as boolean]),
        );
      } else {
        const bundle = await fetchFreeTierQuotasByModelTypes(ctx.client, {
          needFreeTierOnlyStatus: true,
          returnUnissuedModels: false,
        });
        quotas = bundle.quotas;
        for (const [name, modelType] of bundle.typeMap) {
          typeMap.set(name, modelType);
        }
        stopMap = bundle.stopMap;
      }

      if (!modelFlag)
        quotas = quotas.filter(
          (quota) => quota.quotaStatus === "VALID" && quota.quotaInitTotal > 0,
        );
      if (expiringDays > 0) {
        const cutoff = Date.now() + expiringDays * 24 * 60 * 60 * 1000;
        quotas = quotas.filter(
          (quota) =>
            (legacy ? quota.quotaValidityPeriod > 0 : quota.quotaValidityPeriod >= Date.now()) &&
            quota.quotaValidityPeriod <= cutoff,
        );
      }

      // Default to urgency ordering (least remaining first) when browsing all models.
      const effectiveSort = sortField ?? (modelFlag ? undefined : "remaining");
      if (effectiveSort === "remaining") {
        quotas.sort((left, right) => {
          const pctLeft = left.quotaInitTotal ? left.quotaTotal / left.quotaInitTotal : 0;
          const pctRight = right.quotaInitTotal ? right.quotaTotal / right.quotaInitTotal : 0;
          return pctLeft - pctRight;
        });
      } else if (effectiveSort === "expires") {
        quotas.sort(
          (left, right) => (left.quotaValidityPeriod ?? 0) - (right.quotaValidityPeriod ?? 0),
        );
      }

      const items = quotas.map((quota: FreeTierQuota) => {
        const hasQuota = quota.quotaInitTotal != null && quota.quotaTotal != null;
        const used = hasQuota ? quota.quotaInitTotal - quota.quotaTotal : 0;
        const usagePercent =
          hasQuota && quota.quotaInitTotal > 0
            ? Math.round((used / quota.quotaInitTotal) * 1000) / 10
            : null;
        const remainingPercent = quotaRemainingPercent(quota);
        const usageBand =
          remainingPercent == null || usagePercent == null
            ? null
            : quota.quotaTotal <= 0
              ? "exhausted"
              : used >= quota.quotaInitTotal * 0.8
                ? "high"
                : used >= quota.quotaInitTotal * 0.5
                  ? "medium"
                  : "low";
        const stopStatus = stopMap.get(quota.model);
        const autoStop =
          stopStatus === true
            ? true
            : stopStatus === false
              ? false
              : quota.quotaStatus === "UNKNOWN"
                ? "unsupported"
                : null;
        return {
          model: quota.model,
          type: typeMap.get(quota.model) || null,
          remaining: hasQuota ? quota.quotaTotal : null,
          total: hasQuota ? quota.quotaInitTotal : null,
          usagePercent,
          remainingPercent,
          ...(legacy ? {} : { usageBand }),
          expires: quota.quotaValidityPeriod ? formatDate(quota.quotaValidityPeriod) : null,
          autoStop,
        };
      });

      const urgent = items.filter((item) => item.usageBand === "high").map((item) => item.model);
      const alert =
        !legacy && urgent.length
          ? ctx.localize({
              "en-US": "At least 80% used: ",
              "zh-CN": "免费额度已用 80% 及以上，尚有剩余的模型包括 ",
            }) + urgent.join(", ")
          : "";
      const browseAll = !modelFlag && !showAll;
      const visible = browseAll ? quotas.slice(0, TOP_N) : quotas;
      const remaining = quotas.length - visible.length;

      const titleSuffix = effectiveSort === "remaining" ? " · sorted by urgency" : "";
      ctx.output.result(
        items,
        format === "text"
          ? {
              text: quotas.length
                ? renderFreeTierTable({
                    quotas: visible,
                    stopMap,
                    typeMap,
                    title: [`Free Tier Quota · ${quotas.length} models${titleSuffix}`, alert]
                      .filter(Boolean)
                      .join("\n"),
                    showExpiry: !legacy,
                    moreHint:
                      remaining > 0
                        ? `+ ${remaining} more · ${formatCommand(identity, "benefit free-tier --all")} to browse all`
                        : undefined,
                  })
                : ctx.localize({
                    "en-US": "No free-tier quota found.",
                    "zh-CN": "未找到免费额度。",
                  }),
            }
          : undefined,
      );
    },
  });
}
export const benefitFreeTier = createQuotaQuery(false);
export default createQuotaQuery(true);
