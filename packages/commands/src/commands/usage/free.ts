import { cell, heading, wrapLines } from "../shared/usage-display.ts";
import { defineCommand, findModelByName, runWithConcurrency } from "bailian-cli-core";
import {
  localPage,
  pageFlags,
  pageRequest,
  pageSummary,
  validatePage,
} from "../shared/usage-pagination.ts";
import {
  finishQuotaReads,
  queryModelQuotas,
  queryQuotaStatuses,
  requireQuotaStatuses,
  type QuotaReadFailure,
} from "./quota-batches.ts";
import {
  QUOTA_FILTER_FLAGS,
  matchesQuotaStatus,
  parseQuotaModelTypes,
  quotaSwitchState,
} from "./quota-filters.ts";
import {
  FREE_TIER_QUOTA_ASYN_API,
  FREE_TIER_API,
  fetchAllModels,
  FREE_TIER_MODEL_TYPES,
  fetchFreeTierQuotasByModelTypes,
  resolveModelType,
  formatDate,
  renderFreeTierTable,
  quotaRemainingPercent,
  type FreeTierQuota,
} from "./shared.ts";

/** Preserve the original text preview of the deprecated usage free command. */
const LEGACY_PREVIEW_SIZE = 15;

function createQuotaQuery(legacy: boolean) {
  return defineCommand({
    description: {
      "en-US": "Query account-wide free-tier balances and auto-stop status by model",
      "zh-CN": "查询当前账号下模型免费额度及用完即停状态",
    },
    auth: "console",
    ...(legacy ? {} : { consoleScope: "account" as const }),
    usageArgs: legacy
      ? "[--model <model>[,model2,...]] [--expiring <days>] [--sort <field>] [--all]"
      : "[--model <model,...>] [--model-type <type,...>] [--quota-status <status>] [--free-quota-only <state>] [--expiring <days>] [--sort <field>] [--page <n>] [--page-size <n>] [--all]",
    flags: {
      ...(legacy ? {} : { ...QUOTA_FILTER_FLAGS, ...pageFlags() }),
      model: {
        type: "string",
        valueHint: "<model>",
        description: {
          "en-US": "Model name(s) to query, comma-separated for multiple",
          "zh-CN": "要查询的模型名称，多个名称以逗号分隔",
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
          "en-US": "Sort by remaining percentage or expiry date, ascending",
          "zh-CN": "排序方式：remaining（剩余比例升序）、expires（到期时间升序）",
        },
        choices: ["remaining", "expires"] as const,
      },
      all: {
        type: "switch",
        description: legacy
          ? {
              "en-US": "Show all matching rows in text output",
              "zh-CN": "文本输出展开当前筛选的全部结果",
            }
          : {
              "en-US": "Return all matching rows. Cannot be combined with --page or --page-size.",
              "zh-CN": "返回当前筛选的全部结果，与 --page 和 --page-size 互斥。",
            },
      },
    },
    notes: legacy
      ? []
      : [
          {
            "en-US":
              "used-50-to-80 covers 50% to under 80% used. used-80-plus covers 80% or more with a balance. A model lookup or an unsupported switch filter includes all statuses unless --quota-status is set.",
            "zh-CN":
              "used-50-to-80 指已用 50% 至不足 80%，used-80-plus 指已用至少 80% 且有余额。指定模型或筛选 unsupported 时默认包含全部额度状态，可用 --quota-status 缩小范围。",
          },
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
      ...(legacy
        ? []
        : [
            "--quota-status exhausted-or-expired --all",
            "--model-type text,audio --free-quota-only off",
            "--quota-status all --page 2 --page-size 10 --output json",
          ]),
    ],
    validate(flags) {
      if (legacy) return;
      if (flags.all && (flags.page !== undefined || flags.pageSize !== undefined))
        return {
          "en-US": "--all cannot be combined with --page or --page-size.",
          "zh-CN": "--all 不能与 --page 或 --page-size 同时使用。",
        };
      const invalidPage = validatePage(flags);
      if (invalidPage) return invalidPage;
      if (flags.modelType !== undefined && !parseQuotaModelTypes(flags.modelType))
        return {
          "en-US":
            "Use --model-type with text, vision, multimodal, audio or embedding. Separate multiple values with commas.",
          "zh-CN":
            "--model-type 支持 text、vision、multimodal、audio、embedding，多个值用逗号分隔。",
        };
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
      const { settings, flags } = ctx;
      const modelFlag = flags.model || undefined;
      const modelTypes = flags.modelType ? parseQuotaModelTypes(flags.modelType) : undefined;
      const byName = modelFlag && !modelTypes;
      const quotaStatus =
        flags.quotaStatus ??
        (modelFlag || flags.freeQuotaOnly === "unsupported" ? "all" : "available");
      const expiringDays = Number(flags.expiring) || 0;
      const effectiveSort = flags.sort ?? (modelFlag ? undefined : "remaining");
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
                queryFreeTierQuotaRequest: byName
                  ? {
                      models,
                      needFreeTierOnlyStatus: true,
                      returnUnissuedModels: false,
                    }
                  : {
                      modelTypes: modelTypes ?? FREE_TIER_MODEL_TYPES,
                      needFreeTierOnlyStatus: true,
                      returnUnissuedModels: false,
                    },
              },
          ...(!legacy
            ? {
                consoleScope: "account",
                ...(!byName
                  ? {
                      requests: (modelTypes ?? FREE_TIER_MODEL_TYPES).map((modelType) => ({
                        queryFreeTierQuotaRequest: {
                          modelType,
                          needOverviewInfo: false,
                          needFreeTierOnlyStatus: true,
                          returnUnissuedModels: false,
                        },
                      })),
                    }
                  : {}),
                pagination: showAll ? { all: true } : pageRequest(flags),
                filters: {
                  quotaStatus,
                  sort: effectiveSort,
                  ...(expiringDays ? { expiring: expiringDays } : {}),
                  freeQuotaOnly: flags.freeQuotaOnly,
                  ...(modelTypes && modelFlag ? { models } : {}),
                },
              }
            : {}),
          ...(!modelFlag
            ? { scope: modelTypes ? "model-types" : "all", models_resolved: false }
            : {}),
        });
        return;
      }

      const typeMap = new Map<string, string>();
      const failures: QuotaReadFailure[] = [];
      let quotas: FreeTierQuota[];
      const stopMap = new Map<string, boolean | "unsupported">();

      // For lists larger than one catalog page, look up types via the paginated
      // catalog. The quota request still uses the exact names the user supplied.
      if ((legacy && !modelFlag) || (byName && models.length > 50)) {
        const catalog = await fetchAllModels(ctx.client);
        if (!modelFlag) models = catalog.map((item) => item.name);
        for (const item of catalog) typeMap.set(item.name, item.type);
      } else if (byName) {
        // When a catalog lookup fails, the other worker may still finish its in-flight call.
        // Do not start a new one after the command has already failed.
        const controller = new AbortController();
        const matches = await runWithConcurrency(
          models.map((name) => async () => {
            controller.signal.throwIfAborted();
            try {
              return await findModelByName(
                (api, data) => ctx.client.console(api, data, { readOnly: true }),
                name,
              );
            } catch (error) {
              controller.abort(error);
              throw error;
            }
          }),
          2,
        );
        for (let index = 0; index < models.length; index++) {
          const matched = matches[index];
          if (matched) {
            typeMap.set(models[index], resolveModelType((matched.capabilities as string[]) || []));
          }
        }
      }
      if (legacy || byName) {
        quotas = await queryModelQuotas(ctx.client, models, legacy ? "legacy" : "async", failures);
        if (!quotas.length && failures.length) throw failures[0]!.error;
      } else {
        const bundle = await fetchFreeTierQuotasByModelTypes(ctx.client, {
          localize: ctx.localize,
          modelTypes,
          needFreeTierOnlyStatus: true,
          returnUnissuedModels: false,
        });
        quotas = bundle.quotas;
        for (const [name, modelType] of bundle.typeMap) typeMap.set(name, modelType);
      }

      if (legacy) {
        if (!modelFlag)
          quotas = quotas.filter(
            (quota) => quota.quotaStatus === "VALID" && quota.quotaInitTotal > 0,
          );
      } else {
        const named = modelFlag && modelTypes ? new Set(models) : undefined;
        quotas = quotas.filter(
          (quota) => (!named || named.has(quota.model)) && matchesQuotaStatus(quota, quotaStatus),
        );
      }
      if (expiringDays > 0) {
        const cutoff = Date.now() + expiringDays * 24 * 60 * 60 * 1000;
        quotas = quotas.filter(
          (quota) =>
            (legacy ? quota.quotaValidityPeriod > 0 : quota.quotaValidityPeriod >= Date.now()) &&
            quota.quotaValidityPeriod <= cutoff,
        );
      }

      if (!legacy) {
        const pending = quotas.filter((quota) => quotaSwitchState(quota) === "unknown");
        const resolved = await requireQuotaStatuses(
          ctx.client,
          pending.map((quota) => quota.model),
          ctx.localize,
        );
        quotas = quotas.filter((quota) => {
          const state = quotaSwitchState(quota, resolved.get(quota.model));
          if (flags.freeQuotaOnly && flags.freeQuotaOnly !== state) return false;
          stopMap.set(quota.model, state === "unsupported" ? state : state === "on");
          return true;
        });
      }

      // Default to urgency ordering (least remaining first) when browsing all models.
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

      if (legacy && quotas.length > 0) {
        const filteredModels = quotas.map((quota) => quota.model);
        const statuses = await queryQuotaStatuses(ctx.client, filteredModels, failures);
        for (const status of statuses) {
          stopMap.set(status.model, status.freeTierOnly);
        }
      }

      // Filter and sort the complete set before selecting the visible page.
      const page = legacy ? undefined : localPage(quotas, flags);
      const items = (page?.items ?? quotas).map((quota: FreeTierQuota) => {
        const hasQuota = quota.quotaInitTotal != null && quota.quotaTotal != null;
        const used = hasQuota ? quota.quotaInitTotal - quota.quotaTotal : 0;
        const usagePercent =
          hasQuota && quota.quotaInitTotal > 0
            ? Math.round((used / quota.quotaInitTotal) * 1000) / 10
            : null;
        const remainingPercent = quotaRemainingPercent(quota);
        const usageBand =
          (!legacy && quota.quotaStatus !== "VALID") ||
          remainingPercent == null ||
          usagePercent == null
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
              : stopStatus === "unsupported" || quota.quotaStatus === "UNKNOWN"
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
            }) + urgent.map(cell).join(", ")
          : "";
      const visible =
        page?.items ?? (!modelFlag && !showAll ? quotas.slice(0, LEGACY_PREVIEW_SIZE) : quotas);
      const remaining = quotas.length - visible.length;
      const summary = page ? pageSummary(page.pagination, ctx.localize) : "";
      let moreHint = summary;
      if (page?.pagination.hasMore) {
        moreHint +=
          "\n" +
          ctx.localize({
            "en-US": "Replace pagination flags with --all to show all matching rows.",
            "zh-CN": "可用 --all 代替分页参数，展开当前筛选的全部结果。",
          });
      } else if (legacy && remaining > 0) {
        moreHint = ctx.localize({
          "en-US": `Add --all to this command to show ${remaining} more matching rows.`,
          "zh-CN": `在当前命令后追加 --all，展开其余 ${remaining} 条匹配结果。`,
        });
      }

      const zh = !legacy && ctx.localize({ "en-US": "en", "zh-CN": "zh" }) === "zh";
      const titleSuffix =
        effectiveSort === "remaining" ? (zh ? " · 按紧迫程度排序" : " · sorted by urgency") : "";
      const title = zh
        ? `免费额度 · ${quotas.length} 个模型${titleSuffix}`
        : `Free Tier Quota · ${quotas.length} models${titleSuffix}`;
      ctx.output.result(
        page ? { items, pagination: page.pagination } : items,
        format === "text"
          ? {
              text: visible.length
                ? renderFreeTierTable({
                    quotas: visible,
                    stopMap,
                    typeMap,
                    zh,
                    title: [title, alert].filter(Boolean).join("\n"),
                    showExpiry: !legacy,
                    moreHint,
                  })
                : (legacy ? "" : heading(title) + "\n") +
                  wrapLines(
                    page && quotas.length
                      ? summary
                      : ctx.localize({
                          "en-US": "No free-tier quota found.",
                          "zh-CN": "未找到免费额度。",
                        }),
                  ),
            }
          : undefined,
      );
      finishQuotaReads(ctx.output, failures);
    },
  });
}
export const benefitFreeTier = createQuotaQuery(false);
export default createQuotaQuery(true);
