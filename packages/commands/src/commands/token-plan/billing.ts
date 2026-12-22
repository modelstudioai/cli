import {
  defineCommand,
  BailianError,
  type Client,
  type AcsQueryParams,
  unwrapConsoleResponse,
} from "bailian-cli-core";
import { billingTarget } from "./bss-summary.ts";
import { submitOnce, editionFlag, label, report, risk, usage, plan, validId } from "./execution.ts";
import { loadRenewals, personalReads } from "./autorenew/get.ts";
type Edition = "personal" | "team";
function commodity(client: Client, edition: Edition) {
  const target = billingTarget(client);
  return edition === "team"
    ? target.commodity
    : "sfm_tokenplansolo_public_" + (target.international ? "intl" : "cn");
}
async function rpc<Data>(
  client: Client,
  action: string,
  queryParams: AcsQueryParams,
  version = "2023-09-30",
) {
  const response = await client.openApiQueryJson<
    { Success?: boolean; Message?: string; Code?: string; Data?: Data } & Partial<Data>
  >({ host: billingTarget(client).host, path: "/", version, action, method: "POST", queryParams });
  if (
    response.Success === false ||
    (response.Code && !["Success", "200", "OK"].includes(response.Code))
  )
    throw new BailianError(response.Message || response.Code || action);
  return response;
}
async function instance(client: Client, reads: ReturnType<typeof personalReads>) {
  const context = await reads;
  const data = unwrapConsoleResponse(await context.subscription()) as { instanceCode?: string };
  const id = data?.instanceCode;
  if (
    !validId(id) ||
    !context.requests.subscription.data.queryInstanceInfoRequest.commodityCode.endsWith(
      billingTarget(client).international ? "_intl" : "_cn",
    )
  )
    usage("Verify the subscription and site / 请核对个人订阅和站点");
  return id;
}
interface Period {
  PeriodUnit: string;
  Period: string | number;
}
async function periods(client: Client, edition: Edition) {
  const result = await rpc<{ Data?: Period[] } | Period[]>(client, "QueryRenewPeriod", {
    CommodityCode: commodity(client, edition),
  });
  const rows = Array.isArray(result.Data) ? result.Data : result.Data?.Data;
  if (!Array.isArray(rows) || !rows.length)
    throw new BailianError("Missing renewal periods / 未返回续费周期");
  return rows.map((row) => {
    const count = Number(row.Period);
    if (!Number.isSafeInteger(count) || count <= 0 || !["Month", "Year"].includes(row.PeriodUnit))
      throw new BailianError("Invalid renewal period / 续费周期无效");
    return String(count) + (row.PeriodUnit === "Month" ? "M" : "Y");
  });
}
export const renewPeriods = defineCommand({
  auth: "openapi",
  flags: editionFlag,
  description: label("List supported renewal periods", "查询商品支持的续费周期"),
  usageArgs: "--edition <personal|team>",
  exampleArgs: ["--edition team"],
  async run(ctx) {
    const { edition } = ctx.flags;
    if (ctx.settings.dryRun) {
      ctx.output.result({
        action: "QueryRenewPeriod",
        CommodityCode: commodity(ctx.client, edition),
      });
      return;
    }
    report(ctx, edition, "QueryRenewPeriod", { periods: await periods(ctx.client, edition) });
  },
});
const renewImpact = risk(
  label(
    "Change automatic renewal. Enabling may result in future charges.",
    "修改自动续费，开启后可能产生后续扣款。",
  ),
  "billing",
);
export const renewSet = defineCommand({
  risk: renewImpact,
  description: label(
    "Change auto-renewal after checking the subscription",
    "核对订阅并设置自动续费",
  ),
  auth: "openapi",
  flags: {
    ...editionFlag,
    mode: {
      type: "string",
      required: true,
      choices: ["on", "off"] as const,
      valueHint: "<mode>",
      description: label("Turn renewal on or off", "开启或关闭续费"),
    },
    period: {
      type: "string",
      valueHint: "<period>",
      description: label("Supported period, e.g. 1M or 1Y", "支持的周期，如 1M 或 1Y"),
    },
  },
  usageArgs: "--edition <personal|team> --mode <on|off> [--period <period>]",
  exampleArgs: [
    "--edition personal --mode on --period 1M --dry-run",
    "--edition team --mode off --dry-run",
  ],
  validate: (flags) =>
    flags.mode === "on"
      ? !/^[1-9]\d*[MY]$/.test(flags.period ?? "")
        ? "Specify --period / 请指定周期"
        : undefined
      : flags.period
        ? "Omit --period / 关闭时无需指定周期"
        : undefined,
  async prepare({ client, flags }) {
    const { edition, period, mode } = flags;
    const reads = edition === "personal" ? personalReads(client) : undefined;
    const current = (await loadRenewals(client, edition, reads))[edition];
    if (!current || current.enabled === null) usage("No active subscription / 无可设置的订阅");
    const supported = await periods(client, edition);
    if (period && !supported.includes(period)) usage("Unsupported period / 不支持该周期");
    const code = commodity(client, edition);
    const id = reads ? await instance(client, reads) : code;
    const currentPeriod = current.period
      ? String(current.period.count) + (current.period.unit === "month" ? "M" : "Y")
      : null;
    const selected = period ?? currentPeriod;
    const unchanged =
      mode === "on" ? current.enabled && currentPeriod === period : !current.enabled;
    if (edition === "team" && !unchanged && !selected)
      usage("Unknown current renewal period / 当前续费周期未知");
    const query: AcsQueryParams =
      edition === "team"
        ? { CommodityCode: code, AutoRenewal: mode === "on" ? 1 : 0 }
        : {
            ProductType: code,
            ProductCode:
              "productCode" in current && typeof current.productCode === "string"
                ? current.productCode
                : code,
            InstanceIDs: id,
            RenewalStatus: mode === "on" ? "AutoRenewal" : "ManualRenewal",
          };
    if (selected && (mode === "on" || edition === "team")) {
      query.RenewalPeriod = Number(selected.slice(0, -1));
      query.RenewalPeriodUnit = selected.slice(-1);
    }
    const preview = { edition, id, current, supported, mode, period: period ?? null, unchanged };
    return plan({ query, preview, reads }, preview, unchanged ? null : renewImpact);
  },
  async run(ctx) {
    const { query, preview, reads } = ctx.prepared!;
    const { edition, mode, period } = preview;
    const action = edition === "team" ? "TokenPlanSetRenewal" : "SetRenewal";
    if (preview.unchanged) return report(ctx, edition, action, preview, "unchanged");
    const freshReads = edition === "personal" ? personalReads(ctx.client) : undefined;
    const fresh = (await loadRenewals(ctx.client, edition, freshReads))[edition];
    if (
      !fresh ||
      fresh.mode !== preview.current.mode ||
      JSON.stringify(fresh.period) !== JSON.stringify(preview.current.period) ||
      (freshReads && (await instance(ctx.client, freshReads)) !== preview.id)
    )
      usage("Subscription changed. Preview again / 订阅已变化，请重新预览");
    const updated = await submitOnce(
      ctx,
      edition,
      action,
      "autorenew get",
      () => rpc<string | number>(ctx.client, action, query, "2017-12-14"),
      { id: preview.id, mode, period },
    );
    const after = await loadRenewals(ctx.client, edition, reads).then(
      (result) => result[edition],
      () => null,
    );
    const verified =
      (edition === "personal" ||
        updated.Data == null ||
        String(updated.Data) === (mode === "on" ? "1" : "0")) &&
      after?.enabled === (mode === "on") &&
      (mode === "off" ||
        (after.period &&
          String(after.period.count) + (after.period.unit === "month" ? "M" : "Y") === period));
    report(
      ctx,
      edition,
      action,
      { ...preview, after },
      verified ? "ok" : "pending",
      verified ? "" : "Check autorenew get / 请回查自动续费状态",
      true,
    );
  },
});
async function payment(client: Client, id: string) {
  type Payment = {
    PId?: string | number;
    PaymentMethodName?: string;
    AgreementType?: string;
    RequestId?: string;
  };
  const raw = await rpc<Payment>(client, "GetBindPaymentMethod", { PaymentMethodBindKey: id });
  const data = raw.Data ?? raw;
  if (typeof data !== "object" || Array.isArray(data))
    throw new BailianError("Invalid payment response / 代扣响应无效");
  const pid = data.PId;
  if (
    (typeof pid === "number" && !Number.isSafeInteger(pid)) ||
    (pid != null && !validId(String(pid))) ||
    (pid == null &&
      (data.PaymentMethodName ||
        data.AgreementType ||
        (!raw.RequestId && !Object.hasOwn(raw, "Data"))))
  )
    throw new BailianError("Unverified agreement / 代扣协议状态未知");
  return {
    pid: pid == null ? null : String(pid),
    bound: pid != null,
    account: data.PaymentMethodName
      ? /^[^*]{0,3}\*+[^*]{0,4}$/.test(data.PaymentMethodName)
        ? data.PaymentMethodName
        : "***" + (data.PaymentMethodName.length > 4 ? data.PaymentMethodName.slice(-2) : "")
      : null,
    type: data.AgreementType ?? null,
  };
}
async function binding(client: Client, edition: Edition) {
  return edition === "team" ? commodity(client, edition) : instance(client, personalReads(client));
}
export const paymentGet = defineCommand({
  auth: "openapi",
  description: label("Check Alipay withholding agreement", "查询支付宝代扣协议"),
  flags: editionFlag,
  usageArgs: "--edition <personal|team>",
  exampleArgs: ["--edition personal"],
  async run(ctx) {
    if (ctx.settings.dryRun) {
      ctx.output.result({ action: "GetBindPaymentMethod", edition: ctx.flags.edition });
      return;
    }
    const id = await binding(ctx.client, ctx.flags.edition);
    report(ctx, ctx.flags.edition, "GetBindPaymentMethod", {
      id,
      ...(await payment(ctx.client, id)),
    });
  },
});
const impact = risk(
  label(
    "Unbind Alipay. Future automatic deductions may fail.",
    "解除支付宝代扣协议，后续自动扣款可能失败。",
  ),
  "billing",
);
export const paymentUnbind = defineCommand({
  auth: "openapi",
  risk: impact,
  description: impact.message,
  flags: editionFlag,
  usageArgs: "--edition <personal|team> [--yes]",
  exampleArgs: ["--edition team --dry-run"],
  async prepare({ client, flags }) {
    const id = await binding(client, flags.edition);
    const data = { id, ...(await payment(client, id)) };
    return plan(data, data, data.bound ? impact : null);
  },
  async run(ctx) {
    const { pid, id } = ctx.prepared!;
    if (!pid)
      return report(
        ctx,
        ctx.flags.edition,
        "DeletePaymentMethod",
        { id, bound: false },
        "unchanged",
      );
    if (
      (await binding(ctx.client, ctx.flags.edition)) !== id ||
      (await payment(ctx.client, id)).pid !== pid
    )
      usage("Agreement changed. Preview again / 协议已变化，请重新预览");
    const response = await submitOnce(
      ctx,
      ctx.flags.edition,
      "DeletePaymentMethod",
      "payment get",
      () => rpc<boolean>(ctx.client, "DeletePaymentMethod", { PId: pid }),
      { id },
    );
    const after = await payment(ctx.client, id).catch(() => null);
    const verified = response.Data !== false && after?.bound === false;
    report(
      ctx,
      ctx.flags.edition,
      "DeletePaymentMethod",
      { id, bound: after?.bound ?? null },
      verified ? "ok" : "pending",
      verified ? "" : "Check payment get / 请回查代扣协议",
      true,
    );
  },
});
