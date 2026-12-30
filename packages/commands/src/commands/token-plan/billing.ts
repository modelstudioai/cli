import {
  defineCommand,
  BailianError,
  type Client,
  type AcsQueryParams,
  unwrapConsoleResponse,
} from "bailian-cli-core";
import { billingTarget } from "./bss-summary.ts";
import {
  submitOnce,
  editionFlag,
  label,
  present,
  report,
  risk,
  usage,
  plan,
  validId,
} from "./execution.ts";
import { cycle, editionName, paymentText, renewalText } from "./billing-text.ts";
import { fields, lines, translator } from "./presentation.ts";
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
    const translate = translator(ctx);
    const title =
      editionName(translate, edition) +
      " · " +
      translate("Supported renewal periods", "可选续费周期");
    if (ctx.settings.dryRun) {
      ctx.output.result(
        {
          action: "QueryRenewPeriod",
          CommodityCode: commodity(ctx.client, edition),
        },
        {
          text: lines(
            title,
            translate(
              "Preview only. Renewal periods have not been queried.",
              "仅预览，尚未查询实际可选周期。",
            ),
          ),
        },
      );
      return;
    }
    const supported = await periods(ctx.client, edition);
    const text = lines(
      title,
      fields(supported.map((code) => [cycle(translate, code), "--period " + code])),
    );
    report(present(ctx, text), edition, "QueryRenewPeriod", { periods: supported });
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
  async prepare(ctx) {
    const { client, flags } = ctx;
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
    return plan({ query, preview, reads }, preview, unchanged ? null : renewImpact, ctx, () =>
      renewalText(translator(ctx), preview, "preview"),
    );
  },
  async run(ctx) {
    const { query, preview, reads } = ctx.prepared!;
    const { edition, mode, period } = preview;
    const action = edition === "team" ? "TokenPlanSetRenewal" : "SetRenewal";
    const translate = translator(ctx);
    if (preview.unchanged)
      return report(
        present(ctx, renewalText(translate, preview, "unchanged")),
        edition,
        action,
        preview,
        "unchanged",
      );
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
      present(ctx, renewalText(translate, preview, "pending")),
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
    const state = verified ? "ok" : "pending";
    report(
      present(ctx, renewalText(translate, preview, state, after)),
      edition,
      action,
      { ...preview, after },
      state,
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
    const { edition } = ctx.flags;
    const translate = translator(ctx);
    if (ctx.settings.dryRun) {
      const text = lines(
        editionName(translate, edition) +
          " · " +
          translate("Payment agreement preview", "代扣协议查询预览"),
        translate(
          "Check binding status, payment account and agreement ID. No request sent.",
          "将查询绑定状态、支付账号和协议编号。尚未发起查询。",
        ),
      );
      ctx.output.result({ action: "GetBindPaymentMethod", edition }, { text });
      return;
    }
    const id = await binding(ctx.client, edition);
    const agreement = { id, ...(await payment(ctx.client, id)) };
    const text = paymentText(translate, edition, agreement, "query");
    report(present(ctx, text), edition, "GetBindPaymentMethod", agreement);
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
  async prepare(ctx) {
    const { client, flags } = ctx;
    const id = await binding(client, flags.edition);
    const data = { id, ...(await payment(client, id)) };
    return plan(data, data, data.bound ? impact : null, ctx, () =>
      paymentText(translator(ctx), flags.edition, data, "preview"),
    );
  },
  async run(ctx) {
    const agreement = ctx.prepared!;
    const { pid, id } = agreement;
    const render = (state: "unchanged" | "ok" | "pending") =>
      present(ctx, paymentText(translator(ctx), ctx.flags.edition, agreement, state));
    if (!pid)
      return report(
        render("unchanged"),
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
      render("pending"),
      ctx.flags.edition,
      "DeletePaymentMethod",
      "payment get",
      () => rpc<boolean>(ctx.client, "DeletePaymentMethod", { PId: pid }),
      { id },
    );
    const after = await payment(ctx.client, id).catch(() => null);
    const verified = response.Data !== false && after?.bound === false;
    const state = verified ? "ok" : "pending";
    report(
      render(state),
      ctx.flags.edition,
      "DeletePaymentMethod",
      { id, bound: after?.bound ?? null },
      state,
      verified ? "" : "Check payment get / 请回查代扣协议",
      true,
    );
  },
});
