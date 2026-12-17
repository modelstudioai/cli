import { loadRenewals, personalReads, renewalPreview, renderRenewals } from "./autorenew/get.ts";
import { accountPreview, loadAccount, renderAccount } from "./account/get.ts";
import { orgPreview, loadOrg, renderOrg } from "./org/get.ts";
import { defineCommand, type Client, type LocalizedText } from "bailian-cli-core";
import { renderGauge } from "bailian-cli-runtime";
import { formatDateTime, formatNumber } from "../shared/format.ts";
import { loadPersonalStatus, type PersonalStatus, statusRequests } from "./personal-status.ts";
import { loadTeamStatus, renderTeamStatus, teamPreview } from "./team-status.ts";

function renderStatus(report: PersonalStatus, localize: (text: LocalizedText) => string) {
  const label = (english: string, chinese: string) =>
    localize({ "en-US": english, "zh-CN": chinese });
  const unknown = label("Unknown", "未知");
  const missing = label("Not reported", "未提供");
  const time = (value?: number) =>
    value && Number.isFinite(new Date(value).getTime()) ? formatDateTime(value) : missing;
  const amount = (value?: number) => (value === undefined ? "—" : formatNumber(value));
  const gauge = (percent: number) =>
    renderGauge(percent, label(`${percent}% remaining`, `剩余 ${percent}%`)).colored;
  const { subscription, usage, addons, resetCards, harness } = report;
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
    if (!usage.hasQuotaData && !usage.windows.length) lines.push("  " + missing);
    for (const window of usage.windows) {
      const name = label(
        `${window.count}-${window.unit.toLowerCase()}`,
        `${window.count}${units[window.unit]}`,
      );
      const bar = window.remainingPercent === undefined ? missing : gauge(window.remainingPercent);
      lines.push(`  ${name}  ${bar}`);
      if (window.resetTime !== undefined)
        lines.push(`    ${label("Resets", "下次重置")}  ${time(window.resetTime)}`);
    }
    const { per1MonthRemainingCredits: remaining, per1MonthTotalCredits: total } = usage;
    if (usage.per1MonthUsedCredits !== undefined || total !== undefined) {
      lines.push(
        `  ${label("Monthly Credits remaining / total", "月度 Credits 剩余 / 总量")}  ${amount(remaining)} / ${amount(total)}`,
      );
    }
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
    `  ${label("Available reset cards", "可用重置卡")}  ${resetCards?.length ?? unknown}`,
    `  ${label("Active add-ons", "生效用量包")}  ${addons?.activeCount ?? unknown}`,
  );
  if (addons) {
    lines.push(
      `  ${label("Add-on Credits remaining / total", "额外 Credits 剩余 / 总量")}  ${amount(addons.remainingCredits)} / ${amount(addons.totalCredits)}`,
    );
    if (addons.nearestExpireTime)
      lines.push(`  ${label("Next expiry", "最近到期")}  ${time(addons.nearestExpireTime)}`);
  }
  lines.push(
    "",
    label(
      "Model calls stop when all plan Credits run out. No automatic switch to pay-as-you-go.",
      "模型可用 Credits 全部用尽后停止调用，不自动转按量付费。",
    ),
  );
  if (harness.status !== "not_applicable")
    lines.push(
      label(
        "Harness quotas are separate. Further use may incur charges.",
        "工具权益独立计量，超出额度后继续使用可能产生费用。",
      ),
    );
  if (report.partial) {
    lines.push("", label("Partial results", "部分查询失败"));
    for (const error of report.errors) lines.push(`  ${error.source}: ${error.message}`);
  }
  return lines.join("\n");
}

async function personalStatus(client: Client, reads = personalReads(client)) {
  const { requests, subscription } = await reads;
  return loadPersonalStatus(
    (api, data) => (api === requests.subscription.api ? subscription() : client.console(api, data)),
    requests,
  );
}

async function allStatus(client: Client, timeout: number, pre: boolean) {
  const reads = personalReads(client);
  const [personal, team, account, organization, autoRenew] = await Promise.allSettled([
    personalStatus(client, reads),
    loadTeamStatus(client),
    loadAccount(client),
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
          message: error instanceof Error ? error.message : String(error),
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
      ...errors("team", team),
      ...errors("team", account, "account"),
      ...errors("team", organization, "organization"),
      ...(autoRenew.status === "fulfilled"
        ? autoRenew.value.errors
        : [
            {
              edition: "all",
              source: "autoRenew",
              message:
                autoRenew.reason instanceof Error
                  ? autoRenew.reason.message
                  : String(autoRenew.reason),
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
  description: {
    "en-US":
      "Show personal subscription and benefits or team seats, shared packages and remaining Credits",
    "zh-CN": "查看个人版订阅与权益，或团队版席位、共享用量包和剩余 Credits",
  },
  useOpenApiWhen: (flags) => flags.edition === "team" || flags.edition === "all",
  usageArgs: "[--edition <personal|team|all>] [--seat-id <id>]",
  flags: {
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
        "en-US": "Personal (default, Console), team or all (OpenAPI).",
        "zh-CN":
          "个人版 personal（默认，Console）、团队版 team 或全部 all（后两者使用 OpenAPI 凭证）。",
      },
    },
  },
  validate(flags) {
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
    "--edition team --seat-id seat-example --output json",
    "--dry-run",
  ],
  notes: [
    {
      "en-US":
        "All shows the account, organization, roles, auto-renewal and balances for one OpenAPI identity. Check partial and errors before using the separate personal and team balances.",
      "zh-CN":
        "all 使用同一 OpenAPI 身份查询账号、组织、角色、单点登录方式和自动续费状态，分开展示个人与团队余额。可通过 partial 和 errors 判断结果是否完整。",
    },
    {
      "en-US":
        "Team mode uses OpenAPI credentials (OAuth STS supported). Active shared packages are separate from visible seats. --seat-id skips shared packages. Preview shows the first page.",
      "zh-CN":
        "团队版使用 OpenAPI 凭证（支持 OAuth STS），分别汇总可见席位和生效共享用量包。指定 --seat-id 时仅查席位。请求预览展示首页。",
    },
    {
      "en-US":
        "Read-only. The preview lists all possible requests. Plans without tool benefits skip both tool queries.",
      "zh-CN": "只读查询。预览列出所有可能的请求，无附赠工具权益的套餐跳过两项工具查询。",
    },
  ],
  async run(ctx) {
    if (ctx.flags.edition === "all") {
      if (ctx.settings.dryRun) {
        const team = teamPreview(ctx.client);
        const international = team.requests[0]?.endpoint.includes("ap-southeast-1") ?? false;
        ctx.output.result({
          requests: [
            ...Object.values(statusRequests(international)),
            ...team.requests,
            ...accountPreview(ctx.client).requests,
            ...orgPreview(ctx.client, Boolean(ctx.settings.preControlPlane)).requests,
            ...renewalPreview(ctx.client, "all", false),
          ],
        });
        return;
      }
      const report = await allStatus(
        ctx.client,
        ctx.settings.timeout,
        Boolean(ctx.settings.preControlPlane),
      );
      ctx.output.result(
        report,
        ctx.settings.output === "text"
          ? { text: renderAllStatus(report, ctx.localize) }
          : undefined,
      );
      return;
    }
    if (ctx.flags.edition === "team") {
      const id = ctx.flags.seatId?.trim();
      if (ctx.settings.dryRun) {
        ctx.output.result(teamPreview(ctx.client, id));
        return;
      }
      const report = await loadTeamStatus(ctx.client, id);
      ctx.output.result(
        report,
        ctx.settings.output === "text"
          ? { text: renderTeamStatus(report, ctx.localize) }
          : undefined,
      );
      return;
    }
    if (ctx.settings.dryRun) {
      const requests = statusRequests(ctx.settings.consoleSite === "international");
      ctx.output.result({ requests: Object.values(requests) });
      return;
    }
    const report = await personalStatus(ctx.client);
    ctx.output.result(
      report,
      ctx.settings.output === "text" ? { text: renderStatus(report, ctx.localize) } : undefined,
    );
  },
});
