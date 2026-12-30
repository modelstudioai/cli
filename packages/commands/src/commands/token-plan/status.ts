import { safeMessage } from "./privacy.ts";
import { queryPreview } from "./query-preview.ts";
import { querySource } from "./query-source.ts";
import { translator } from "./presentation.ts";
import { renderPromoCredits } from "./promo-credits.ts";
import { readCatalog } from "./catalog.ts";
import { prepareTokenPlanRequest } from "./utils.ts";
import { activityRequests, loadActivity } from "./activity.ts";
import { contract, diagnose, failureCheck, failureCode, check, promoCheck } from "./diagnostics.ts";
import { loadRenewals, personalReads, renewalPreview, renderRenewals } from "./autorenew/get.ts";
import { accountPreview, loadAccount, renderAccount } from "./account/get.ts";
import { orgPreview, loadOrg, renderOrg } from "./org/get.ts";
import { defineCommand, type Client, type LocalizedText } from "bailian-cli-core";
import { renderGauge } from "bailian-cli-runtime";
import { formatDateTime, formatNumber } from "../shared/format.ts";
import { loadPersonalStatus, type PersonalStatus, statusRequests } from "./personal-status.ts";
import { loadTeamStatus, renderTeamStatus, teamPreview } from "./team-status.ts";

function renderStatus(
  report: Awaited<ReturnType<typeof personalStatus>>,
  localize: (text: LocalizedText) => string,
) {
  const label = (english: string, chinese: string) =>
    localize({ "en-US": english, "zh-CN": chinese });
  const unknown = label("Unknown", "未知");
  const missing = label("Not reported", "未提供");
  const time = (value?: number) =>
    value && Number.isFinite(new Date(value).getTime()) ? formatDateTime(value) : missing;
  const amount = (value?: number) => (value === undefined ? "—" : formatNumber(value));
  const gauge = (percent: number) =>
    renderGauge(percent, label(`${percent}% remaining`, `剩余 ${percent}%`)).colored;
  const { subscription, usage, addons, harness } = report;
  const lines = [
    label("Token Plan Personal", "Token Plan 个人版") + " · " + time(report.generatedAt),
  ];
  const status =
    subscription?.status === "VALID"
      ? label("Active", "生效中")
      : subscription?.status === "INVALID"
        ? label("Inactive", "未生效")
        : unknown;
  lines.push(
    "",
    label("Subscription", "订阅信息"),
    `  ${subscription?.specCode ?? unknown} · ${status}`,
    `  ${label("Expires", "到期时间")}  ${time(subscription?.endTime)}`,
  );

  lines.push("", label("Model quota", "模型额度"));
  if (!usage) lines.push("  " + unknown);
  else {
    const units: Record<string, string> = { Hour: "小时", Day: "天", Week: "周", Month: "个月" };
    for (const window of usage.windows) {
      const name = label(
        `${window.count}-${window.unit.toLowerCase()}`,
        `${window.count}${units[window.unit]}`,
      );
      const bar = window.remainingPercent === undefined ? missing : gauge(window.remainingPercent);
      lines.push(`  ${name}  ${bar}`);
      if (window.resetTime !== undefined || window.key === "per5Hour" || window.key === "per1Week")
        lines.push(`    ${label("Resets", "下次重置")}  ${time(window.resetTime)}`);
    }
    const { per1MonthRemainingCredits: remaining, per1MonthTotalCredits: total } = usage;
    if (usage.per1MonthUsedCredits !== undefined || total !== undefined) {
      lines.push(
        `  ${label("Monthly Credits remaining / total", "月度 Credits 剩余 / 总量")}  ${amount(remaining)} / ${amount(total)}`,
      );
    }
    lines.push("  " + renderPromoCredits(usage, label));
    if (usage.promoTotalCredits && subscription?.endTime)
      lines.push(
        "    " +
          label("Expires with subscription", "随套餐到期") +
          "  " +
          time(subscription.endTime),
      );
  }

  lines.push("", label("Harness benefits", "附赠工具权益"));
  if (harness.status === "not_applicable") lines.push("  " + label("Not applicable", "不适用"));
  else if (harness.status === "unknown" && !harness.items.length) lines.push("  " + unknown);
  else if (!harness.items.length)
    lines.push("  " + label("No benefits returned", "未返回工具权益"));
  for (const item of harness.items) {
    const detail =
      item.status === "issuing"
        ? label("Issuing", "发放中")
        : [
            item.remainingPercent === undefined
              ? label("Remaining", "剩余")
              : gauge(item.remainingPercent),
            amount(item.availableQuota),
            item.totalQuota === undefined ? "" : `/ ${amount(item.totalQuota)}`,
            item.quotaUnit,
          ]
            .filter(Boolean)
            .join(" ");
    lines.push(`  ${item.title}  ${detail}`);
  }

  lines.push(
    "",
    label("Extra resources", "额外资源"),
    `  ${label("Active add-ons", "生效用量包")}  ${addons?.activeCount ?? unknown}`,
  );
  if (addons) {
    lines.push(
      `  ${label("Add-on Credits remaining / total", "额外 Credits 剩余 / 总量")}  ${amount(addons.remainingCredits)} / ${amount(addons.totalCredits)}`,
    );
    if (addons.nearestExpireTime)
      lines.push(`  ${label("Next expiry", "最近到期")}  ${time(addons.nearestExpireTime)}`);
  }

  if (harness.status !== "not_applicable")
    lines.push(
      label(
        "Harness quotas are separate. Further use may incur charges.",
        "工具权益独立计量，超出额度后继续使用可能产生费用。",
      ),
    );
  if (subscription?.startTime)
    lines.push(label("Starts", "订阅开始") + "  " + time(subscription.startTime));
  for (const item of report.addonList.items)
    lines.push(
      [
        item.tier,
        item.status,
        label("Remaining Credits", "剩余 Credits"),
        item.remainingCredits ?? "—",
        "/",
        item.totalCredits ?? "—",
        label("Expires", "到期"),
        time(item.endTime),
      ].join(" "),
    );
  const activity = report.activity;
  lines.push(
    "",
    label("Activity by model and tool (24 h)", "模型与工具消耗明细（近 24 小时）"),
    time(activity.startTime) + " – " + time(activity.endTime),
  );
  if (!activity.metrics?.length)
    lines.push(activity.metrics ? label("No records", "暂无记录") : missing);
  const metricLine = (item: NonNullable<typeof activity.metrics>[number]) =>
    [item.key, item.value ?? "—", item.unit ?? missing].join(" ");
  for (const item of activity.metrics ?? [])
    lines.push(
      "  " +
        (item.kind === "tool"
          ? label("Tool", "工具")
          : item.kind === "model"
            ? label("Model", "模型")
            : unknown) +
        " · " +
        metricLine(item),
    );
  for (const row of activity.models)
    lines.push("  " + row.modelId + " · " + row.metrics.map(metricLine).join(" · "));
  lines.push(
    label("Qwen Work Credits (separate)", "千问办公 Credits（独立统计）") +
      "  " +
      (activity.officeCredits ?? missing),
  );
  if (report.partial) {
    lines.push("", label("Partial results", "部分查询失败"));
    for (const error of report.errors)
      lines.push("  " + querySource(error.source, localize) + " · " + error.message);
  }
  return lines.join("\n");
}

async function personalStatus(client: Client, reads = personalReads(client)) {
  const { requests, subscription } = await reads;
  const [base, details] = await Promise.all([
    loadPersonalStatus(
      (api, data) =>
        api === requests.subscription.api ? subscription() : client.console(api, data),
      requests,
    ),
    loadActivity(client, requests.addons.data.commodityCode.endsWith("_intl")),
  ]);
  return {
    ...base,
    ...details,
    errors: [...base.errors, ...details.errors],
    partial: base.partial || details.errors.length > 0,
  };
}

async function allStatus(client: Client, timeout: number, pre: boolean) {
  const reads = personalReads(client);
  const identity = loadAccount(client);
  const [personal, team, account, organization, autoRenew] = await Promise.allSettled([
    personalStatus(client, reads),
    loadTeamStatus(client, undefined, identity),
    identity,
    loadOrg(client, timeout, pre),
    loadRenewals(client, "all", reads),
  ]);
  if (
    personal.status === "rejected" &&
    team.status === "rejected" &&
    account.status === "rejected" &&
    organization.status === "rejected" &&
    autoRenew.status === "rejected"
  )
    throw team.reason;
  function errors(
    edition: string,
    result: typeof personal | typeof team | typeof account | typeof organization,
    source = "status",
  ) {
    if (result.status === "rejected") {
      const error: unknown = result.reason;
      return [
        {
          edition,
          source,
          reasonCode: failureCode(error),
          message: safeMessage(error),
        },
      ];
    }
    if (!("errors" in result.value)) return [];
    return (result.value.errors ?? []).map((error) => ({ edition, ...error }));
  }
  const reports = {
    autoRenew: autoRenew.status === "fulfilled" ? autoRenew.value : null,
    account: account.status === "fulfilled" ? account.value : null,
    organization: organization.status === "fulfilled" ? organization.value : null,
    personal: personal.status === "fulfilled" ? personal.value : null,
    team: team.status === "fulfilled" ? team.value : null,
  };
  return {
    edition: "all" as const,
    generatedAt: Date.now(),
    ...reports,
    partial: Object.values(reports).some((report) => !report || report.partial),
    errors: [
      ...errors("personal", personal),
      ...errors("team", team).filter((error) => error.source !== "account"),
      ...errors("team", account, "account"),
      ...errors("team", organization, "organization"),
      ...(autoRenew.status === "fulfilled"
        ? autoRenew.value.errors
        : [
            {
              edition: "all",
              source: "autoRenew",
              message: safeMessage(autoRenew.reason),
            },
          ]),
    ],
  };
}

export function renderAllStatus(
  report: Awaited<ReturnType<typeof allStatus>>,
  localize: (text: LocalizedText) => string,
) {
  const failure = (edition: string, title: LocalizedText, source = "status") =>
    localize(title) +
    "\n  " +
    report.errors.find((e) => e.edition === edition && e.source === source)?.message;
  return [
    report.account
      ? renderAccount(report.account, localize)
      : failure("team", { "en-US": "Token Plan account", "zh-CN": "Token Plan 账号" }, "account"),
    report.organization
      ? renderOrg(report.organization, localize)
      : failure(
          "team",
          { "en-US": "Token Plan organization", "zh-CN": "Token Plan 组织" },
          "organization",
        ),
    report.autoRenew
      ? renderRenewals(report.autoRenew, localize)
      : failure(
          "all",
          { "en-US": "Token Plan auto-renewal", "zh-CN": "Token Plan 自动续费" },
          "autoRenew",
        ),
    report.personal
      ? renderStatus(report.personal, localize)
      : failure("personal", { "en-US": "Token Plan Personal", "zh-CN": "Token Plan 个人版" }),
    report.team
      ? renderTeamStatus(report.team, localize)
      : failure("team", { "en-US": "Token Plan Team", "zh-CN": "Token Plan 团队版" }),
  ].join("\n\n");
}

export default defineCommand({
  auth: "console",
  optionalConsole: true,
  description: {
    "en-US":
      "Check remaining Credits, seat ownership, recovery steps and 24-hour model and tool activity",
    "zh-CN": "诊断个人和团队剩余额度、席位归属与恢复方式，按模型和工具查看近 24 小时消耗",
  },
  useOpenApiWhen: (flags) => flags.edition !== "personal",
  usageArgs:
    "[--include-prices] [--edition <personal|team|all>] [--seat-id <id>] [--tier <tier>] [--assignment <state>]",
  flags: {
    includePrices: {
      type: "switch",
      description: {
        "en-US": "Also query public catalog prices (no order)",
        "zh-CN": "附加公开目录报价，不下单",
      },
    },
    tier: {
      type: "string",
      choices: ["standard", "pro", "max"] as const,
      valueHint: "<tier>",
      description: {
        "en-US": "Filter visible seats by tier in team mode.",
        "zh-CN": "团队版按档位筛选可见席位。",
      },
    },
    assignment: {
      type: "string",
      choices: ["assigned", "unassigned"] as const,
      valueHint: "<state>",
      description: {
        "en-US": "Filter visible seats by assignment in team mode.",
        "zh-CN": "团队版按分配状态筛选可见席位。",
      },
    },
    seatId: {
      type: "string",
      valueHint: "<id>",
      description: { "en-US": "Show one visible team seat.", "zh-CN": "仅查询指定团队席位。" },
    },
    edition: {
      type: "string",
      valueHint: "<personal|team|all>",
      choices: ["personal", "team", "all"] as const,
      description: {
        "en-US": "All visible editions (default), personal or team.",
        "zh-CN": "默认汇总可查范围 all，也可选择个人版 personal 或团队版 team。",
      },
    },
  },
  validate(flags) {
    if (
      (flags.tier || flags.assignment) &&
      (flags.edition !== "team" || flags.seatId !== undefined)
    )
      return {
        "en-US": "Use seat filters with --edition team without --seat-id.",
        "zh-CN": "席位筛选仅适用于 --edition team 且不能同时指定 --seat-id。",
      };
    if (flags.seatId !== undefined && (!flags.seatId.trim() || flags.edition !== "team"))
      return {
        "en-US": "Use a nonempty --seat-id with --edition team.",
        "zh-CN": "--seat-id 不能为空且仅适用于 --edition team。",
      };
  },
  exampleArgs: [
    "",
    "--edition personal --output json",
    "--edition all",
    "--edition all --output json",
    "--edition team",
    "--edition team --tier standard --assignment assigned",
    "--edition team --seat-id seat-example --output json",
    "--dry-run",
  ],
  notes: [
    {
      "en-US":
        "Personal usage reports promotional Credits separately from base quota, add-ons and tool benefits. Check usage.promoStatus before using usage.promoRemainingCredits.",
      "zh-CN":
        "个人版赠送额度与套餐、用量包和工具权益分开展示。读取 usage.promoRemainingCredits 前先核对 usage.promoStatus。",
    },
    {
      "en-US":
        "All shows the account, organization, roles, auto-renewal and balances for one OpenAPI identity. Check partial and errors before using the separate personal and team balances.",
      "zh-CN":
        "all 使用同一 OpenAPI 身份查询账号、组织、角色、单点登录方式和自动续费状态，分开展示个人与团队余额。可通过 partial 和 errors 判断结果是否完整。",
    },
    {
      "en-US":
        "Team mode uses OpenAPI credentials (OAuth STS supported). BSS supplies tier, seat and shared balances. Failed reads fall back independently to ModelStudio stats or paged details. Check sources and errors. --seat-id skips team summaries.",
      "zh-CN":
        "团队版使用 OpenAPI 凭证（支持 OAuth STS），优先查 BSS 档位、席位和共享包汇总，单项失败时回退到 ModelStudio 统计或分页明细。通过 sources 和 errors 核对来源。指定 --seat-id 时跳过团队汇总。",
    },
    {
      "en-US":
        "Read-only. The preview lists all possible requests. Plans without tool benefits skip both tool queries.",
      "zh-CN": "只读查询。预览列出所有可能的请求，无附赠工具权益的套餐跳过两项工具查询。",
    },
  ],
  async run(ctx) {
    const edition = ctx.flags.edition ?? "all";
    const id = ctx.flags.seatId?.trim();
    const international =
      edition === "personal" && ctx.settings.consoleSite
        ? ctx.settings.consoleSite === "international"
        : prepareTokenPlanRequest(ctx.client, "/", {}).host.includes("ap-southeast-1");
    const region = international ? "ap-southeast-1" : "cn-beijing";
    if (ctx.settings.dryRun) {
      const requests = [
        ...(edition === "team"
          ? []
          : [
              ...Object.values(statusRequests(international)),
              ...Object.values(activityRequests(international)),
            ]),
        ...(edition === "personal"
          ? []
          : [...teamPreview(ctx.client, id).requests, ...accountPreview(ctx.client).requests]),
        ...(edition === "all"
          ? orgPreview(ctx.client, Boolean(ctx.settings.preControlPlane)).requests
          : []),
        ...(id ? [] : renewalPreview(ctx.client, edition, false)),
      ];
      const data = {
        requests,
        ...(ctx.flags.includePrices ? { publicPricing: ["GetCommodity", "QueryOrderLight"] } : {}),
        ...(edition !== "team"
          ? {
              conditionalRequests: [
                {
                  api: "zeldaHttp.dashscopeModel./zelda/api/v1/modelCenter/listTokenPlanModels",
                  when: "activity",
                  edition: "PERSONAL",
                },
                {
                  api: activityRequests(international).statistic.api,
                  when: "activity",
                  perModel: true,
                },
              ],
            }
          : {}),
      };
      const translate = translator(ctx);
      const { tier, assignment, includePrices } = ctx.flags;
      queryPreview(
        ctx,
        data,
        translate("Subscription status · Preview", "订阅状态 · 查询预览"),
        [
          edition !== "team" &&
            translate("Personal plan, balances and reset times", "个人版套餐、剩余额度及刷新时间"),
          edition !== "team" &&
            translate(
              "Recent usage, promotional Credits and add-ons",
              "近期用量、赠送额度和加量包",
            ),
          edition !== "personal" &&
            (id
              ? translate("Seat details", "席位明细") + " · " + id
              : translate("Team tiers, seats and shared balances", "团队版档位、席位及共享额度")),
          tier && translate("Seat tier", "席位档位") + " · " + tier,
          assignment &&
            (assignment === "assigned"
              ? translate("Assigned seats only", "仅看已分配席位")
              : translate("Unassigned seats only", "仅看未分配席位")),
          edition !== "personal" && translate("Account and roles", "账号和角色"),
          edition === "all" && translate("Organization and SSO options", "组织和单点登录方式"),
          !id && translate("Auto-renewal status", "自动续费状态"),
          includePrices && translate("Public plan prices", "套餐公开报价"),
        ],
        { edition, region },
      );
      return;
    }
    const localize = ctx.localize;
    const label = (english: string, chinese: string) =>
      localize({ "en-US": english, "zh-CN": chinese });
    const prices = ctx.flags.includePrices
      ? readCatalog(ctx, { edition, anonymous: true, includeModels: false, region }).then(
          (result) => ({ result, error: null }),
          (error: unknown) => ({
            result: null,
            error: error instanceof Error ? safeMessage(error) : "QueryOrderLight",
          }),
        )
      : null;
    async function emit(
      report: {
        partial: boolean;
        errors?: { source: string; message: string; edition?: string; reasonCode?: string }[];
        scope?: string;
      },
      text: string,
      personal?: PersonalStatus | null,
      team?: Awaited<ReturnType<typeof loadTeamStatus>> | null,
    ) {
      const checks = diagnose(personal, team, localize);
      const summary = checks.map(
        (item) =>
          (item.source === "personal" ? label("Personal", "个人版") : label("Team", "团队版")) +
          " · " +
          item.nextAction,
      );
      for (const error of report.errors ?? [])
        checks.push(
          failureCheck(
            { ...error, source: [error.edition, error.source].filter(Boolean).join(".") },
            localize,
          ),
        );
      if (personal) {
        if (personal.usage) checks.push(promoCheck(personal.usage, localize));
        checks.push(
          check(
            "harness",
            personal.harness.status,
            personal.harness.status.toUpperCase(),
            { items: personal.harness.items.length },
            label(
              "Tool quotas are separate. Overage may incur fees.",
              "工具独立计量，超额可能产生费用。",
            ),
          ),
        );
        for (const key of ["per5Hour", "per1Week"] as const) {
          const window = personal.usage?.windows.find((row) => row.key === key);
          // Absence can be normal for a tier. Preserve the evidence without marking status failed.
          checks.push(
            check(
              "personal.usage." + key,
              !window ? "no_data" : "ok",
              !window
                ? "WINDOW_NOT_REPORTED"
                : window.remainingPercent !== undefined && window.resetTime !== undefined
                  ? "WINDOW_REPORTED"
                  : "WINDOW_PARTIAL",
              { usedRatio: window?.percentage ?? null, resetTime: window?.resetTime ?? null },
              label(
                "Check the current plan in the console for unreported fields.",
                "未返回的字段请在控制台核对当前套餐。",
              ),
            ),
          );
        }
      }
      if (team) {
        if (team.sharedPackageDetails?.status === "count_mismatch")
          checks.push(
            check(
              "team.sharedPackages",
              "unknown",
              "PACKAGE_COUNT_MISMATCH",
              team.sharedPackageDetails,
              label(
                "Compare active package details and billing in the console.",
                "请在控制台核对生效包明细和账务汇总。",
              ),
            ),
          );
        checks.push(
          check(
            "team.harness",
            "not_applicable",
            "PERSONAL_ONLY",
            {},
            label("Personal benefits only.", "仅个人版适用。"),
          ),
        );
        if (
          team.summary.missingCredits ||
          team.sharedPackages?.items.some((item) => item.remainingCredits === null)
        )
          checks.push(
            check(
              "team.credits",
              "unknown",
              "INCOMPLETE_BALANCE",
              { missing: team.summary.missingCredits },
              label("Verify remaining Credits.", "请核对缺失的余额。"),
            ),
          );
      }
      const pricing = await prices;
      if (pricing?.result) {
        const { data } = pricing.result;
        checks.push(
          ...data.checks
            .filter((item) => item.source !== "account")
            .map((item) => ({ ...item, source: "catalog." + item.source })),
        );
        text += "\n\n" + pricing.result.text;
      } else if (pricing?.error)
        checks.push(failureCheck({ source: "catalog", message: pricing.error }, localize));
      const meta = contract(
        edition,
        edition === "team" && team?.visibility === "self" && !id
          ? "self"
          : (report.scope ?? (edition === "personal" ? "self" : "visible")),
        region,
        checks,
        report.partial,
      );
      summary.push(
        label(
          "Model calls stop when all applicable Credits run out. No automatic pay-as-you-go.",
          "适用的模型 Credits 全部耗尽后阻断调用，不自动转按量付费。",
        ),
      );
      if (meta.partial) {
        summary.push(label("Partial results", "部分信息未能确认"));
        for (const warning of meta.warnings)
          summary.push("  • " + querySource(warning.source, localize) + " · " + warning.nextAction);
      }
      ctx.output.result(
        { ...report, ...meta, ...(pricing ? { catalog: pricing.result?.data ?? null } : {}) },
        ctx.settings.output === "text"
          ? { text: [region + " · " + meta.timeZone, ...summary, "", text].join("\n") }
          : {},
      );
    }
    if (edition === "all") {
      const report = await allStatus(
        ctx.client,
        ctx.settings.timeout,
        Boolean(ctx.settings.preControlPlane),
      );
      return emit(report, renderAllStatus(report, localize), report.personal, report.team);
    }
    const reads = edition === "personal" ? personalReads(ctx.client) : undefined;
    const renewal = id
      ? undefined
      : loadRenewals(ctx.client, edition, reads).then(
          (value) => ({ value, errors: [] }),
          (error: unknown) => ({
            value: null,
            errors: [
              {
                source: "autoRenew",
                reasonCode: failureCode(error),
                message: safeMessage(error),
              },
            ],
          }),
        );
    const identity = edition === "team" ? loadAccount(ctx.client) : undefined;
    const filters =
      ctx.flags.tier || ctx.flags.assignment
        ? { tier: ctx.flags.tier, assignment: ctx.flags.assignment?.toUpperCase() }
        : undefined;
    const [report, renew] = await Promise.all([
      edition === "personal"
        ? personalStatus(ctx.client, reads)
        : loadTeamStatus(ctx.client, id, identity, filters),
      renewal,
    ]);
    const errors = [...(report.errors ?? []), ...(renew?.errors ?? [])];
    const combined = {
      ...report,
      partial: report.partial || errors.length > 0,
      ...(renew ? { autoRenew: renew.value } : {}),
      errors,
    };
    const suffix = renew?.value
      ? renderRenewals(renew.value, localize)
      : (renew?.errors[0]?.message ?? "");
    if ("seats" in report)
      return emit(combined, renderTeamStatus(report, localize) + "\n" + suffix, undefined, report);
    return emit(combined, renderStatus(report, localize) + "\n" + suffix, report);
  },
});
