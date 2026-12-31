import { readNumber } from "../usage/quota-box.ts";

export interface PromoCredits {
  promoStatus: "reported" | "not_reported" | "incomplete" | "invalid";
  promoTotalCredits?: number;
  promoUsedCredits?: number;
  promoRemainingCredits?: number;
}

// Subtract at the precision reported by the service (e.g. 1000 - 999.99 = 0.01).
function fractionDigits(value: number) {
  const [base = "", exponent = "0"] = String(value).split("e");
  return Math.max(0, (base.split(".")[1]?.length ?? 0) - Number(exponent));
}

export function readPromoCredits(data: Record<string, unknown>): PromoCredits {
  const { promoTotalCredits: rawTotal, promoUsedCredits: rawUsed } = data;
  if (rawTotal == null && rawUsed == null) return { promoStatus: "not_reported" };
  const total = readNumber(rawTotal);
  const used = readNumber(rawUsed);
  if (
    (rawTotal != null && (total === undefined || total < 0)) ||
    (rawUsed != null && (used === undefined || used < 0)) ||
    (total !== undefined && used !== undefined && used > total)
  )
    return { promoStatus: "invalid" };
  const fields = { promoTotalCredits: total, promoUsedCredits: used };
  if (total === 0) return { ...fields, promoStatus: "reported", promoRemainingCredits: 0 };
  if (total === undefined || used === undefined) return { ...fields, promoStatus: "incomplete" };
  const digits = Math.max(fractionDigits(total), fractionDigits(used));
  const remaining = total - used;
  return {
    ...fields,
    promoStatus: "reported",
    promoRemainingCredits: digits <= 100 ? Number(remaining.toFixed(digits)) : remaining,
  };
}

export function renderPromoCredits(
  promo: PromoCredits,
  translate: (english: string, chinese: string) => string,
) {
  const {
    promoRemainingCredits: remaining,
    promoTotalCredits: total,
    promoUsedCredits: used,
  } = promo;
  const name = translate("Promotional Credits", "赠送额度（Credits）");
  const amount = (n?: number) =>
    n === undefined
      ? "—"
      : n > 0 && n < 0.01
        ? "<0.01"
        : n.toLocaleString("en-US", { maximumFractionDigits: 16 });
  if (promo.promoStatus === "not_reported")
    return name + "  " + translate("Not reported", "未返回");
  if (promo.promoStatus === "invalid")
    return name + "  " + translate("Inconsistent data", "数据异常");
  if (total === 0) return name + "  " + translate("None this period", "本期无赠送额度");
  const balance = translate("Remaining", "剩余") + " " + amount(remaining) + " / " + amount(total);
  const detail = translate("Used", "已用") + " " + amount(used);
  const note =
    remaining === undefined
      ? translate("Incomplete data", "数据不完整")
      : remaining === 0
        ? translate("Depleted", "已用完")
        : "";
  return name + "  " + [balance, detail, note].filter(Boolean).join(" · ");
}
