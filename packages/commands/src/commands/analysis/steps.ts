import { formatCommand, type CommandContext } from "bailian-cli-core";
import { USAGE_METRIC_CLI_TO_CODE } from "../usage/model-usage-query.ts";
import type { Facts } from "./facts.ts";
import type { Filters } from "./query.ts";

export function limitations(facts: Facts, zh: boolean, fromFile: boolean) {
  const notes: string[] = [];
  const { billing, usage } = facts;
  if (billing)
    notes.push(
      zh
        ? "汇总数据未提供单价、实付和免费额度抵扣，无法判断是否涨价或额度用尽。"
        : "Aggregates cannot establish price changes, actual payment or free quota exhaustion.",
    );
  if (billing && usage)
    notes.push(
      zh
        ? "账单和在线用量的范围可能不同，同名模型只作关联参考。"
        : "Billing and online usage can differ in scope. Same-name comparisons are contextual.",
    );
  if (
    (billing?.previous === undefined && facts.kind === "billing") ||
    (facts.kind === "usage" && !usage?.metrics.some((item) => item.previous !== undefined))
  )
    notes.push(
      zh
        ? "缺少可比上期，无法判断整体变化。"
        : "No comparable prior total. Overall change is unknown.",
    );
  if (billing?.drivers?.unmatched || usage?.metrics.some((item) => item.drivers?.unmatched))
    notes.push(
      zh
        ? "仅比较两期都有记录的明细。未出现不等于零，也不能据此判断首次接入。"
        : "Changes cover matched rows only. An absent entry does not imply zero or a new deployment.",
    );
  if (fromFile)
    notes.push(
      zh
        ? "仅使用输入文件，请确认两期筛选范围一致。"
        : "Only supplied data was used. Verify that filters match across periods.",
    );
  return notes;
}

type Step = { code: string; description: string; command?: string };
export function nextSteps(
  facts: Facts,
  checks: string[],
  scope: Filters & { input?: string },
  ctx: Pick<CommandContext, "identity" | "settings">,
  zh: boolean,
) {
  const { billing: bill, usage, period } = facts;
  const commands: Step[] = [];
  const primary = facts.kind === "billing";
  const leader =
    primary && bill?.dimension === "BASE_MODEL"
      ? (bill.peak?.leader?.name ?? bill.groups[0]?.name)
      : undefined;
  const target = leader && leader !== "Other" ? leader : undefined;
  const profile = ctx.settings.recoveryConfigName ?? ctx.settings.configName;
  const filter = [
    "--config",
    profile,
    "--region-id",
    scope.regionId,
    "--workspace-id",
    scope.workspaceId,
    "--api-key-id",
    scope.apiKeyId,
    "--model",
    scope.model,
  ];
  const command = (path: string, day: string | undefined, extra: string[]) => {
    if (scope.input || ctx.settings.preControlPlane) return undefined;
    const args = ["--start", day ?? period.start, "--end", day ?? period.end, ...extra];
    for (let index = 0; index < filter.length; index += 2) {
      const value = filter[index + 1];
      if (value) args.push(filter[index]!, value);
    }
    // Never interpolate arbitrary labels from a request, a model or an input file into a shell.
    if (args.some((arg) => !/^([a-zA-Z0-9_]|--[a-z])[a-zA-Z0-9,._:/-]*$/.test(arg)))
      return undefined;
    return formatCommand(ctx.identity, path) + " " + args.join(" ");
  };
  const billingFlags = ["--fee-type", "billing", "--charge-type", "postpaid"];
  const group = scope.groupBy === "workspace" || scope.workspaceId ? "api-key-id" : "workspace";
  const billingTrend = primary && !scope.model;
  const metricCode = usage?.peaks[0]?.code ?? usage?.metrics.find((item) => item.current > 0)?.code;
  const metricName = Object.entries(USAGE_METRIC_CLI_TO_CODE).find(
    ([, code]) => code === metricCode,
  )?.[0];
  const trendFlags = billingTrend ? billingFlags : metricName ? ["--metric", metricName] : [];
  const trendPath = billingTrend ? "billing trend" : "usage trend";
  const codes = [
    ...new Set([...checks, primary ? "billing-details" : "sources", "peak-day", "sources"]),
  ];
  for (const code of codes) {
    let description: string;
    let query: string | undefined;
    if (code === "billing-details" && primary && bill) {
      const label = [bill.peak?.date, target].filter(Boolean).join(" ");
      description = zh
        ? "核对账单明细中的计费量和抵扣项 " + label
        : "Check billable quantities and deductions " + label;
      query = command("billing details", bill.peak?.date, [
        ...billingFlags,
        ...(target ? ["--base-model", target] : []),
      ]);
    } else if (code === "sources") {
      const dimension = group === "workspace" ? (zh ? "业务空间" : "workspace") : "API Key";
      description = zh
        ? "按" + dimension + "定位主要来源"
        : "Identify the main sources by " + dimension;
      if (!billingTrend && !metricName) continue;
      if (primary && !billingTrend)
        description = zh
          ? "按" + dimension + "核查同范围的在线用量"
          : "Check online usage by " + dimension;
      query = command(trendPath, undefined, ["--group-by", group, ...trendFlags]);
    } else if (code === "peak-day" && (primary ? bill?.peak : usage?.peaks.length)) {
      description = zh ? "对比峰值日与相邻日期" : "Compare the peak with nearby days";
      if (!billingTrend && !metricName) continue;
      if (primary && !billingTrend)
        description = zh
          ? "对比费用峰值日与相邻日期的在线用量"
          : "Compare online usage around the billing peak";
      query = command(trendPath, undefined, [
        ...trendFlags,
        ...(scope.groupBy ? ["--group-by", scope.groupBy] : []),
      ]);
    } else if (code === "budget" && bill?.budget !== undefined) {
      description = zh
        ? "核对当前账单和本期预算"
        : "Check billed amounts against the period budget";
      query = command(
        scope.model ? "billing details" : "billing overview",
        undefined,
        billingFlags,
      );
    } else {
      const metric =
        code === "media-duration"
          ? ["MEDIA_DURATION", "media-duration"]
          : code === "tokens-per-call"
            ? ["TOKEN", "token"]
            : code === "call-volume"
              ? ["MODEL_USAGE_CALL_COUNT", "call-count"]
              : undefined;
      if (!metric || !usage?.metrics.some((item) => item.code === metric[0] && item.current > 0))
        continue;
      description =
        code === "media-duration"
          ? zh
            ? "核对媒体时长的每日变化"
            : "Compare daily media duration"
          : code === "tokens-per-call"
            ? zh
              ? "核对各模型的调用次数和 Token 消耗"
              : "Check calls and tokens per model"
            : zh
              ? "按模型核对调用次数"
              : "Compare call counts by model";
      const sameModel =
        target && usage.models.some((item) => item.name === target) && !scope.model
          ? ["--model", target]
          : [];
      query =
        code === "tokens-per-call"
          ? command("usage models", undefined, [])
          : command("usage trend", undefined, ["--metric", metric[1]!, ...sameModel]);
    }
    if (query && commands.some((item) => item.command === query)) continue;
    commands.push({ code, description: description.trim(), command: query });
    if (commands.length === 2) break;
  }
  return commands;
}
