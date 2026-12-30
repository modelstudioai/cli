import { fields, lines, type translator } from "./presentation.ts";

type Translate = ReturnType<typeof translator>;
type Edition = "personal" | "team";
type State = "preview" | "ok" | "unchanged" | "pending";

function details(rows: [string, string | undefined][]) {
  return fields(rows.filter(([, value]) => value !== undefined));
}

export function editionName(translate: Translate, edition: Edition) {
  return edition === "team" ? translate("Team", "团队版") : translate("Personal", "个人版");
}

export function cycle(translate: Translate, code: string) {
  const count = Number(code.slice(0, -1));
  if (code.endsWith("M"))
    return count === 1
      ? translate("Monthly", "每月")
      : translate(`Every ${count} months`, `每 ${count} 个月`);
  return count === 1
    ? translate("Yearly", "每年")
    : translate(`Every ${count} years`, `每 ${count} 年`);
}

type Renewal = {
  enabled: boolean | null;
  mode: string;
  period: { count: number; unit: string } | null;
};

export function renewalText(
  translate: Translate,
  change: {
    edition: Edition;
    current: Renewal;
    mode: string;
    period: string | null;
    unchanged: boolean;
  },
  state: State,
  after?: Renewal | null,
) {
  const off = translate("Off", "已关闭");
  const enabled = translate("Automatic", "自动续费");
  const describe = (renewal: Renewal) => {
    if (renewal.mode === "ManualRenewal") return translate("Manual", "手动续费");
    if (renewal.mode === "NotRenewal") return translate("Do not renew", "不续费");
    if (renewal.enabled === null) return translate("Not applicable", "不适用");
    if (!renewal.enabled) return off;
    const period = renewal.period;
    return period
      ? enabled +
          " · " +
          cycle(translate, String(period.count) + (period.unit === "month" ? "M" : "Y"))
      : enabled + " · " + translate("Period unknown", "周期未知");
  };
  const titles = {
    preview: translate("Auto-renewal preview", "自动续费设置预览"),
    ok: translate("✓ Auto-renewal updated and verified", "✓ 自动续费设置已更新并核验"),
    unchanged: translate("Auto-renewal unchanged", "自动续费设置无需变更"),
    pending: translate("Auto-renewal update not verified", "自动续费变更待核验"),
  };
  const target = change.period ? enabled + " · " + cycle(translate, change.period) : off;
  return lines(
    editionName(translate, change.edition) + " · " + titles[state],
    details([
      [
        state === "ok" || state === "pending"
          ? translate("Before", "变更前")
          : translate("Current", "当前设置"),
        describe(change.current),
      ],
      [translate("Requested", "目标设置"), change.unchanged ? undefined : target],
      [
        translate("Readback", "回查结果"),
        after ? describe(after) : state === "pending" ? translate("Unknown", "未获取") : undefined,
      ],
    ]),
    state === "preview" &&
      (change.unchanged
        ? translate("Already configured. No changes needed.", "当前设置已满足要求，无需变更。")
        : translate("Preview only. No changes made.", "仅预览，尚未修改续费设置。")),
    state === "preview" &&
      !change.unchanged &&
      change.mode === "on" &&
      translate(
        "Enabling auto-renewal may result in future charges.",
        "开启自动续费后可能产生后续扣款。",
      ),
  );
}

export function paymentText(
  translate: Translate,
  edition: Edition,
  agreement: {
    id: string;
    pid: string | null;
    account: string | null;
    type: string | null;
    bound: boolean;
  },
  state: State | "query",
) {
  const titles = {
    query: translate("Payment agreement", "代扣协议"),
    preview: translate("Unbind payment agreement · Preview", "解除代扣协议预览"),
    ok: translate("✓ Payment agreement unbound", "✓ 代扣协议已解除"),
    unchanged: translate("No agreement to unbind", "未绑定代扣协议，无需解绑"),
    pending: translate("Unbinding not verified", "代扣协议解绑待核验"),
  };
  const submitted = state === "ok" || state === "pending";
  return lines(
    editionName(translate, edition) + " · " + titles[state],
    details([
      [
        translate("Status", "绑定状态"),
        submitted
          ? undefined
          : agreement.bound
            ? translate("Bound", "已绑定")
            : translate("Not bound", "未绑定"),
      ],
      [
        translate("Payment method", "支付方式"),
        agreement.type === "ALIPAY" ? translate("Alipay", "支付宝") : (agreement.type ?? undefined),
      ],
      [
        submitted
          ? translate("Original account", "原支付账号")
          : translate("Payment account", "支付账号"),
        agreement.account ?? undefined,
      ],
      [translate("Agreement ID", "协议编号"), agreement.pid ?? undefined],
      [translate("Subscription ID", "订阅实例"), edition === "personal" ? agreement.id : undefined],
    ]),
    state === "preview" &&
      (agreement.bound
        ? translate(
            "Preview only. Unbinding may prevent future payments.",
            "仅预览，尚未解绑。解除协议后自动扣款可能失败。",
          )
        : translate("Nothing to unbind.", "无需解绑。")),
    state === "ok" &&
      translate(
        "Unbinding verified. Check future renewal arrangements.",
        "已回查确认解绑，请检查后续续费安排。",
      ),
  );
}
