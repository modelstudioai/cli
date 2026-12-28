import { heading, cell, wrapLines, usageTable } from "../shared/usage-display.ts";
import { ansi } from "bailian-cli-runtime";
import { BailianError, ExitCode, defineCommand } from "bailian-cli-core";
import { quotaSwitchState } from "./quota-filters.ts";
import { queryModelQuotas, requireQuotaStatuses } from "./quota-batches.ts";
import { fetchAllModels, fetchFreeTierQuotasByModelTypes, pollFreeTierBatch } from "./shared.ts";

const ACTIVATE_API = "zeldaEasy.bailian-commerce.freeTrial.batchActivateFreeTierOnly";
const DEACTIVATE_API = "zeldaEasy.bailian-commerce.freeTrial.batchDeactivateFreeTierOnly";

type SwitchOutcome = { state: "confirmed" | "unconfirmed" | "failed"; errorCode?: string };

// A gateway success only confirms transport. Follow explicit envelopes even when
// the inner payload is missing. Each request in this command changes one model.
function switchOutcome(raw: unknown, model: string): SwitchOutcome {
  let value = raw;
  while (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.failureModels) && record.failureModels.length) {
      return { state: "failed", errorCode: record.failureModels[0]?.errorCode };
    }
    if (record.success === false) return { state: "failed" };
    if ("DataV2" in record || "data" in record) {
      value = "DataV2" in record ? record.DataV2 : record.data;
      continue;
    }
    const { success, successModels, successCount, failureModels } = record;
    if (
      (success !== undefined && success !== true) ||
      (failureModels !== undefined && !Array.isArray(failureModels)) ||
      (successCount !== undefined && successCount !== 1) ||
      (successModels !== undefined &&
        (!Array.isArray(successModels) || successModels.length !== 1 || successModels[0] !== model))
    )
      return { state: "unconfirmed" };
    // The legacy business object may have only success and an empty failure list.
    if (
      successModels !== undefined ||
      successCount === 1 ||
      (success === true && Array.isArray(failureModels))
    ) {
      return { state: "confirmed" };
    }
    break;
  }
  return { state: "unconfirmed" };
}

function createFreeQuotaOnly(legacy: boolean) {
  return defineCommand({
    description: legacy
      ? {
          "en-US":
            "Enable or disable auto-stop for free-tier models. Enables by default; use --off to disable",
          "zh-CN": "启用或停用免费额度模型自动停止。默认启用，使用 --off 停用",
        }
      : {
          "en-US":
            "Stop model calls when free quota is exhausted (--on) or allow paid usage (--off)",
          "zh-CN": "开启免费额度用完即停（--on），或允许额度用完后继续付费调用（--off）",
        },
    auth: "console",
    ...(legacy ? {} : { consoleScope: "account" as const }),
    risk: {
      level: "high",
      reason: "billing",
      message: {
        "en-US":
          "This changes free-tier auto-stop for the current Console account across workspaces. Enabling it makes calls fail once free quota is exhausted; disabling it allows pay-as-you-go charges after free quota is exhausted.",
        "zh-CN":
          "此操作会变更当前控制台账号的用完即停设置，影响该账号下的所有业务空间。启用后，免费额度用尽时调用将失败；停用后，免费额度用尽将继续按量计费调用。",
      },
    },
    usageArgs: legacy
      ? "<--model <model>[,model2,...] | --all> [--off] [flags]"
      : "(--model <model,...> | --all) (--on | --off) [--yes]",
    flags: {
      model: {
        type: "string",
        valueHint: "<model>",
        description: {
          "en-US": "Model name(s), comma-separated for multiple",
          "zh-CN": "模型名称，多个名称以逗号分隔",
        },
      },
      all: {
        type: "switch",
        description: {
          "en-US": "Apply to all free-tier models",
          "zh-CN": "应用于全部免费额度模型",
        },
      },
      on: {
        type: "switch",
        description: legacy
          ? {
              "en-US": "Enable auto-stop (default behavior)",
              "zh-CN": "启用自动停止（默认行为）",
            }
          : { "en-US": "Stop when free quota runs out", "zh-CN": "开启用完即停" },
      },
      off: {
        type: "switch",
        description: { "en-US": "Disable auto-stop", "zh-CN": "停用自动停止" },
      },
    },
    exampleArgs: legacy
      ? [
          "--model qwen3-max --yes",
          "--model qwen3-max,qwen-turbo --yes",
          "--all --yes",
          "--on --model qwen3-max --yes",
          "--off --model qwen3-max --yes",
          "--off --all --yes",
        ]
      : [
          "--model qwen-plus --on --dry-run",
          "--model qwen-plus,qwen-turbo --on --yes",
          "--all --off --dry-run",
        ],
    notes: [
      {
        "en-US":
          "Requires `--yes` (exit code 7 / requires_confirmation without it). Applies to both enabling and disabling auto-stop.",
        "zh-CN":
          "需要 `--yes`（缺少时退出码 7 / requires_confirmation）。启用与停用自动停止均适用。",
      },
    ],
    validate(flags) {
      if (legacy)
        return !flags.model && !flags.all
          ? "Provide --model <model>[,model2,...] or --all."
          : undefined;
      if (
        (flags.model !== undefined) === Boolean(flags.all) ||
        flags.model?.split(",").some((name) => !name.trim())
      )
        return {
          "en-US": "Specify exactly one scope, --model <model,...> or --all.",
          "zh-CN": "--model 和 --all 必须且只能指定一个，模型名不能为空。",
        };
      if (Boolean(flags.on) === Boolean(flags.off))
        return {
          "en-US": "Specify exactly one direction, --on or --off.",
          "zh-CN": "--on 和 --off 必须且只能指定一个。",
        };
    },
    async run(ctx) {
      const { settings, flags } = ctx;
      const modelFlag = flags.model || undefined;
      const off = Boolean(flags.off);
      const format = settings.output;
      const action = off ? "disable" : "enable";
      const actionZh = off ? "停用" : "启用";

      let models: string[];
      if (modelFlag) {
        models = [
          ...new Set(
            modelFlag
              .split(",")
              .map((name) => name.trim())
              .filter(Boolean),
          ),
        ];
      } else {
        models = [];
      }

      const api = off ? DEACTIVATE_API : ACTIVATE_API;
      const requestKey = off
        ? "BatchDeactivateFreeTierOnlyRequest"
        : "BatchActivateFreeTierOnlyRequest";

      if (settings.dryRun) {
        const unresolvedAll = Boolean(flags.all) && !modelFlag;
        const zh = ctx.localize({ "en-US": "en", "zh-CN": "zh" }) === "zh";
        const title = zh ? "用完即停 · 预览（未提交）" : "Free quota only · Dry run (no changes)";
        const scope = unresolvedAll
          ? zh
            ? "全部符合条件的模型，执行时确定"
            : "All eligible models (resolved at execution)"
          : models.map(cell).join(", ");
        ctx.output.result(
          {
            api,
            ...(!legacy ? { consoleScope: "account" } : {}),
            data: { [requestKey]: { models } },
            ...(unresolvedAll ? { scope: "all", models_resolved: false } : {}),
          },
          !legacy && format === "text"
            ? {
                text: [
                  heading(title),
                  "",
                  usageTable(zh ? ["范围", "目标状态", "模型"] : ["Scope", "Target", "Models"], [
                    [zh ? "账号" : "Account", off ? "OFF" : "ON", scope],
                  ]),
                  "",
                  ansi(process.stdout).dim(wrapLines(`API  ${api}`)),
                ].join("\n"),
              }
            : undefined,
        );
        return;
      }

      const skipped: string[] = [];
      const processed: { model: string; result: unknown }[] = [];
      const confirmed: string[] = [];
      const failed: string[] = [];
      const timedOut: string[] = [];
      const outcomes = new Map<string, string>();
      const textLines: string[] = [];
      let stopMap = new Map<string, boolean>();

      if (!modelFlag && legacy) {
        models = (await fetchAllModels(ctx.client)).map((item) => item.name);
        if (!off) {
          const quotas = await queryModelQuotas(ctx.client, models, "legacy");
          const valid = new Set(
            quotas
              .filter((quota) => quota.quotaStatus === "VALID" && quota.quotaInitTotal > 0)
              .map((quota) => quota.model),
          );
          models = models.filter((name) => valid.has(name));
        }
      }
      if (!modelFlag && !legacy) {
        // Align with Web: only issued free-tier models (by modelType tabs), not the full catalog.
        // Enabling further restricts to VALID quotas with remaining grant (server rejects the rest).
        const bundle = await fetchFreeTierQuotasByModelTypes(ctx.client, {
          localize: ctx.localize,
          needFreeTierOnlyStatus: true,
          returnUnissuedModels: false,
        });
        const candidates = bundle.quotas.filter((quota) =>
          off
            ? quotaSwitchState(quota) !== "unsupported"
            : quota.quotaStatus === "VALID" && quota.quotaInitTotal > 0 && quota.quotaTotal > 0,
        );
        stopMap = await requireQuotaStatuses(
          ctx.client,
          candidates.map((quota) => quota.model),
          ctx.localize,
          bundle.stopMap,
        );
        models = candidates
          .filter(
            (quota) => !off || quotaSwitchState(quota, stopMap.get(quota.model)) !== "unsupported",
          )
          .map((quota) => quota.model);
      } else if (off || !legacy) {
        stopMap = await requireQuotaStatuses(ctx.client, models, ctx.localize);
      }
      if (!legacy) models = [...new Set(models)];

      let resultWritten = false;
      /** Empty JSON is a valid success; only skip empty output when catching with no progress. */
      const writeBusinessResult = (options?: { requireProgress?: boolean }) => {
        if (resultWritten) return;
        if (format === "text" && textLines.length === 0) return;
        if (
          legacy &&
          options?.requireProgress &&
          processed.length === 0 &&
          skipped.length === 0 &&
          textLines.length === 0
        ) {
          return;
        }
        ctx.output.result(
          legacy
            ? off
              ? { processed, skipped }
              : processed.map((item) => item.result)
            : {
                requestedEnabled: !off,
                items: models.map((model) => ({
                  model,
                  status: outcomes.get(model) ?? "not_attempted",
                })),
              },
          format === "text"
            ? {
                text: legacy
                  ? textLines.join("\n")
                  : [
                      heading(ctx.localize({ "en-US": "Free quota only", "zh-CN": "用完即停" })),
                      ...textLines.map((line) => ansi(process.stdout).green(wrapLines(cell(line)))),
                    ].join("\n"),
              }
            : undefined,
        );
        resultWritten = true;
      };

      const progressMessage = (failedModel: string) =>
        ctx.localize({
          "en-US": [
            `Confirmed ${action} auto-stop for ${confirmed.length} model(s)${confirmed.length > 0 ? `: ${confirmed.join(", ")}` : ""}.`,
            `Model "${failedModel}" failed; its outcome is unconfirmed. Later models were not executed.`,
          ].join("\n"),
          "zh-CN": [
            `已确认${actionZh}自动停止 ${confirmed.length} 个模型${confirmed.length > 0 ? `：${confirmed.join("、")}` : ""}。`,
            `模型 "${failedModel}" 失败，结果未确认。后续模型未执行。`,
          ].join("\n"),
        });

      for (const name of models) {
        if (stopMap.get(name) === !off) {
          outcomes.set(name, "skipped");
          skipped.push(name);
          ctx.output.info(
            off
              ? {
                  "en-US": `Auto-stop is already disabled for "${name}".`,
                  "zh-CN": `模型 "${name}" 已停用自动停止。`,
                }
              : {
                  "en-US": `Auto-stop is already enabled for "${name}".`,
                  "zh-CN": `模型 "${name}" 已启用自动停止。`,
                },
          );
          continue;
        }

        let result: unknown;
        try {
          result = await pollFreeTierBatch(ctx.client, api, requestKey, [name]);
        } catch (error) {
          // Keep stdout progress, but do not wrap the original error (preserves cause.code /
          // ERROR_STACK). Surface confirmed work via warning instead.
          outcomes.set(name, "unconfirmed");
          writeBusinessResult({ requireProgress: true });
          if (confirmed.length > 0 || processed.length > 0 || skipped.length > 0) {
            ctx.output.warning({
              code: "FREETIER_PARTIAL_PROGRESS",
              message: progressMessage(name),
              details: {
                confirmed,
                failed_model: name,
                processed_count: processed.length,
                skipped_count: skipped.length,
              },
            });
          }
          throw error;
        }

        processed.push({ model: name, result });

        if (!result) {
          outcomes.set(name, "timeout");
          timedOut.push(name);
          ctx.output.warning({
            code: "FREETIER_OPERATION_TIMEOUT",
            message: {
              "en-US": `Operation timed out for "${name}".`,
              "zh-CN": `模型 "${name}" 的操作超时。`,
            },
            details: { model: name },
          });
          break;
        }

        const { state, errorCode } = switchOutcome(result, name);
        if (state !== "confirmed") {
          outcomes.set(name, state);
          if (state === "unconfirmed" && !legacy) {
            writeBusinessResult();
            throw new BailianError(
              ctx.localize({
                "en-US": `The server could not confirm the auto-stop change for "${name}". Later models were not changed. Check the setting before retrying.`,
                "zh-CN": `服务端未确认模型“${name}”的用完即停修改结果。后续模型未执行，请先查询开关状态再重试。`,
              }),
              ExitCode.GENERAL,
            );
          }
          failed.push(name);
          const detail = errorCode ? " (" + errorCode + ")" : "";
          ctx.output.warning({
            code: "FREETIER_OPERATION_FAILED",
            message:
              state === "failed"
                ? {
                    "en-US": `Failed to ${action} auto-stop for "${name}"${detail}.`,
                    "zh-CN": `模型 "${name}" ${actionZh}自动停止失败${detail}。`,
                  }
                : {
                    "en-US": `Auto-stop ${action} for "${name}" was not confirmed by the server.`,
                    "zh-CN": `服务端未确认模型 "${name}" 的自动停止${actionZh}。`,
                  },
            details: { model: name, ...(errorCode ? { error_code: errorCode } : {}) },
          });
          break;
        }

        outcomes.set(name, "confirmed");
        confirmed.push(name);
        textLines.push(
          ctx.localize(
            off
              ? {
                  "en-US": `Disabled auto-stop for "${name}".`,
                  "zh-CN": `已为模型 "${name}" 停用自动停止。`,
                }
              : {
                  "en-US": `Enabled auto-stop for "${name}".`,
                  "zh-CN": `已为模型 "${name}" 启用自动停止。`,
                },
          ),
        );
      }

      writeBusinessResult();
      if (failed.length === 0 && timedOut.length === 0) return;

      // Client poll timeout is internal TIMEOUT; server rejection stays GENERAL.
      const summaryPartsEn: string[] = [];
      const summaryPartsZh: string[] = [];
      if (failed.length > 0) {
        summaryPartsEn.push(
          `Failed to ${action} auto-stop for ${failed.length} model(s): ${failed.join(", ")}.`,
        );
        summaryPartsZh.push(
          `${failed.length} 个模型${actionZh}自动停止失败：${failed.join("、")}。`,
        );
      }
      if (timedOut.length > 0) {
        summaryPartsEn.push(
          `Timed out waiting to confirm ${action} auto-stop for ${timedOut.length} model(s): ${timedOut.join(", ")}.`,
        );
        summaryPartsZh.push(
          `${timedOut.length} 个模型${actionZh}自动停止超时未确认：${timedOut.join("、")}。`,
        );
      }
      throw new BailianError(
        ctx.localize({
          "en-US": summaryPartsEn.join(" "),
          "zh-CN": summaryPartsZh.join(""),
        }),
        failed.length > 0 ? ExitCode.GENERAL : ExitCode.TIMEOUT,
      );
    },
  });
}
export const benefitFreeQuotaOnly = createFreeQuotaOnly(false);
export default createFreeQuotaOnly(true);
