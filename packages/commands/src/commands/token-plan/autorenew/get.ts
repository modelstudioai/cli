import { safeMessage } from "../privacy.ts";
import { queryPreview } from "../query-preview.ts";
import { translator } from "../presentation.ts";
import { contract, check } from "../diagnostics.ts";
import {
  BailianError,
  defineCommand,
  type Client,
  type LocalizedText,
  unwrapConsoleResponse,
} from "bailian-cli-core";
import { formatDateTime } from "../../shared/format.ts";
import { statusRequests } from "../personal-status.ts";
import { billingTarget } from "../bss-summary.ts";
import { TOKEN_PLAN_OPENAPI_AUTH_NOTES } from "../utils.ts";

type Edition = "personal" | "team" | "all";
const personalAction = "QueryAvailableInstances";
const teamAction = "CheckTokenPlanAutoRenewal";
const version = "2017-12-14";

export async function personalReads(client: Client) {
  const { site } = await client.prepareConsoleCredential();
  const requests = statusRequests(site === "international");
  let pending: Promise<unknown> | undefined;
  const subscription = () =>
    (pending ??= client.console(requests.subscription.api, requests.subscription.data));
  return { requests, subscription };
}
type Reads = Promise<Awaited<ReturnType<typeof personalReads>>>;
export function renewalPreview(client: Client, edition: Edition, includeSubscription = true) {
  const { international, host, commodity } = billingTarget(client);
  const base = {
    method: "GET",
    version,
    endpoint: "https://" + client.resolveOpenApiHost(host) + "/",
  };
  const subscription = statusRequests(international).subscription;
  return [
    ...(edition !== "team" && includeSubscription ? [subscription] : []),
    ...(edition !== "team"
      ? [
          {
            ...base,
            action: personalAction,
            dependsOn: subscription.api,
            query: { InstanceIDs: "<subscription.instanceCode>" },
          },
        ]
      : []),
    ...(edition !== "personal"
      ? [{ ...base, action: teamAction, query: { CommodityCode: commodity } }]
      : []),
  ];
}
function renewal(
  mode: "AutoRenewal" | "ManualRenewal" | "NotRenewal" | "Disabled" | "NotApplicable",
  duration: unknown,
  unit: unknown,
  endTime?: unknown,
) {
  const enabled = mode === "NotApplicable" ? null : mode === "AutoRenewal";
  const count = Number(duration);
  const period =
    enabled && Number.isSafeInteger(count) && count > 0 && (unit === "M" || unit === "Y")
      ? { count, unit: unit === "M" ? "month" : "year" }
      : null;
  return {
    enabled,
    mode,
    period,
    endTime:
      typeof endTime === "number" && endTime > 0 && Number.isFinite(new Date(endTime).getTime())
        ? endTime
        : null,
  };
}
interface Instance {
  InstanceID: string;
  ProductCode?: string;
  RenewStatus?: string;
  RenewalDuration?: number;
  RenewalDurationUnit?: string;
}
async function personal(client: Client, reads: Reads) {
  const context = await reads;
  const data = unwrapConsoleResponse(await context.subscription()) as {
    instanceCode?: string;
    status?: string;
    endTime?: number;
  } | null;
  if (data?.status === "INVALID" && !data.instanceCode)
    return renewal("NotApplicable", null, null, data.endTime);
  const id = data?.instanceCode;
  if (typeof id !== "string" || !id.trim() || id.includes(","))
    throw new BailianError("Missing personal subscription ID. / 未返回有效个人订阅实例 ID。");
  const { host } = billingTarget(client);
  const response = await client.openApiQueryJson<{
    Success?: boolean;
    Data?: { InstanceList?: Instance[] };
  }>({
    host,
    path: "/",
    method: "GET",
    version,
    action: personalAction,
    queryParams: { InstanceIDs: id },
  });
  const row = response.Data?.InstanceList?.find((item) => item.InstanceID === id);
  const mode = row?.RenewStatus;
  if (!row || (mode !== "AutoRenewal" && mode !== "NotRenewal" && mode !== "ManualRenewal"))
    throw new BailianError("Personal renewal status unavailable. / 未返回匹配的个人版续费状态。");
  return {
    ...renewal(mode, row.RenewalDuration, row.RenewalDurationUnit, data?.endTime),
    ...(row.ProductCode ? { productCode: row.ProductCode } : {}),
  };
}
async function team(client: Client) {
  const { host, commodity } = billingTarget(client);
  const { Data: data } = await client.openApiQueryJson<{
    Success?: boolean;
    Data?: { AutoRenewal?: number; RenewalPeriod?: number; RenewalPeriodUnit?: string };
  }>({
    host,
    path: "/",
    method: "GET",
    version,
    action: teamAction,
    queryParams: { CommodityCode: commodity },
  });
  if (!data || (data.AutoRenewal !== 1 && data.AutoRenewal !== 0))
    throw new BailianError("Team renewal status unavailable. / 未返回团队版续费状态。");
  return renewal(
    data.AutoRenewal === 1 ? "AutoRenewal" : "Disabled",
    data.RenewalPeriod,
    data.RenewalPeriodUnit,
  );
}
export async function loadRenewals(client: Client, edition: Edition, reads?: Reads) {
  const [p, t] = await Promise.allSettled([
    edition === "team" ? undefined : personal(client, reads ?? personalReads(client)),
    edition === "personal" ? undefined : team(client),
  ]);
  if (p.status === "rejected" && (edition === "personal" || t.status === "rejected"))
    throw p.reason;
  if (t.status === "rejected" && edition === "team") throw t.reason;
  const errors = [
    ["personal", p],
    ["team", t],
  ] as const;
  const failures = errors.flatMap(([key, result]) =>
    result.status === "rejected"
      ? [
          {
            edition: key,
            source: "autoRenew",
            message: safeMessage(result.reason),
          },
        ]
      : [],
  );
  return {
    ...contract(
      edition,
      edition === "personal" ? "self" : edition === "team" ? "organization" : "self+organization",
      billingTarget(client).international ? "ap-southeast-1" : "cn-beijing",
      errors.flatMap(([key, result]) =>
        result.status === "rejected"
          ? [check(key, "failed", "QUERY_FAILED", {}, "Check billing permissions / 核对费用权限")]
          : result.value
            ? [
                check(
                  key,
                  result.value.enabled === null ? "not_applicable" : "ok",
                  result.value.mode,
                  { period: result.value.period },
                  "",
                ),
              ]
            : [],
      ),
    ),
    edition,
    personal: p.status === "fulfilled" ? p.value : null,
    team: t.status === "fulfilled" ? t.value : null,
    partial: failures.length > 0,
    errors: failures,
  };
}
export function renderRenewals(
  report: Awaited<ReturnType<typeof loadRenewals>>,
  localize: (t: LocalizedText) => string,
) {
  const l = (en: string, zh: string) => localize({ "en-US": en, "zh-CN": zh });
  const lines = [l("Token Plan auto-renewal", "Token Plan 自动续费")];
  for (const key of ["personal", "team"] as const) {
    const item = report[key];
    if (item === undefined) continue;
    const title = key === "personal" ? l("Personal", "个人版") : l("Team", "团队版");
    if (!item) {
      lines.push(
        "  " +
          title +
          "  " +
          l("Unknown", "未知") +
          " · " +
          report.errors.find((e) => e.edition === key)?.message,
      );
      continue;
    }
    const modes = {
      AutoRenewal: l("Enabled", "已开启"),
      ManualRenewal: l("Manual renewal", "手动续费"),
      NotRenewal: l("Do not renew", "不续费"),
      Disabled: l("Disabled", "已关闭"),
      NotApplicable: l("Not applicable", "不适用"),
    };
    const parts = [modes[item.mode]];
    if (item.enabled) {
      const p = item.period;
      parts.push(
        p
          ? l(
              `Every ${p.count} ${p.unit}${p.count === 1 ? "" : "s"}`,
              `每 ${p.count} ${p.unit === "month" ? "个月" : "年"}`,
            )
          : l("Period not reported", "周期未提供"),
      );
    }
    if (item.endTime) parts.push(l("Expires", "订阅到期") + " " + formatDateTime(item.endTime));
    lines.push("  " + title + "  " + parts.join(" · "));
  }
  return lines.join("\n");
}
export default defineCommand({
  auth: "openapi",
  description: {
    "en-US": "Check Token Plan auto-renewal status and renewal periods",
    "zh-CN": "查询 Token Plan 自动续费状态和续费周期",
  },
  usageArgs: "[--edition <personal|team|all>]",
  flags: {
    edition: {
      type: "string",
      choices: ["personal", "team", "all"] as const,
      valueHint: "<personal|team|all>",
      description: {
        "en-US": "Choose personal, team or all (default).",
        "zh-CN": "选择个人版、团队版或全部（默认）。",
      },
    },
  },
  notes: [
    {
      "en-US":
        "Read-only. Personal lookup also requires Console access. No renewal or payment is triggered.",
      "zh-CN": "只读查询。个人版还需要控制台访问权限。不会修改设置或触发续费。",
    },
    ...TOKEN_PLAN_OPENAPI_AUTH_NOTES,
  ],
  exampleArgs: ["", "--edition personal", "--edition team --output json", "--dry-run"],
  async run(ctx) {
    const edition = ctx.flags.edition ?? "all";
    if (ctx.settings.dryRun) {
      const translate = translator(ctx);
      queryPreview(
        ctx,
        { requests: renewalPreview(ctx.client, edition) },
        translate("Auto-renewal · Preview", "自动续费 · 查询预览"),
        [
          translate("Auto-renewal status and billing cycle", "自动续费状态和续费周期"),
          edition !== "team" && translate("Personal plan expiry", "个人版订阅到期时间"),
        ],
        { edition },
      );
      return;
    }
    const report = await loadRenewals(ctx.client, edition);
    ctx.output.result(
      report,
      ctx.settings.output === "text" ? { text: renderRenewals(report, ctx.localize) } : undefined,
    );
  },
});
