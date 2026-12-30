import type { LocalizedText } from "bailian-cli-core";
import { translator } from "./presentation.ts";

type Localize = (text: LocalizedText) => string;
const roles = new Map<string, [string, string]>([
  ["ORG_OWNER", ["Organization owner", "组织所有者"]],
  ["ORG_ADMIN", ["Organization administrator", "组织管理员"]],
  ["ORG_MEMBER", ["Organization member", "组织成员"]],
  ["WS_ADMIN", ["Workspace administrator", "工作空间管理员"]],
  ["WS_MEMBER", ["Workspace member", "工作空间成员"]],
  ["unknown", ["Unknown role", "角色未知"]],
]);
const sources = new Map<string, [string, string]>([
  ["personal", ["Personal", "个人版"]],
  ["team", ["Team", "团队版"]],
  ["all", ["All plans", "全部套餐"]],
  ["catalog", ["Catalog", "套餐目录"]],
  ["buyer", ["Purchase eligibility", "购买资格"]],
  ["quotaWindows", ["Quota periods", "额度周期"]],
  ["commodity", ["Plan details", "套餐信息"]],
  ["price", ["Price", "报价"]],
  ["year", ["Annual", "年付"]],
  ["quarter", ["Quarterly", "季付"]],
  ["models", ["Models", "模型清单"]],
  ["specifications", ["Model specifications", "模型规格"]],
  ["stock", ["Availability", "售卖状态"]],
  ["account", ["Account", "账号"]],
  ["organization", ["Organization", "组织"]],
  ["loginOptions", ["SSO options", "单点登录方式"]],
  ["providers", ["Providers", "模型提供商"]],
  ["guide", ["Access guide", "接入指南"]],
  ["status", ["Status", "套餐状态"]],
  ["subscription", ["Subscription", "订阅"]],
  ["autoRenew", ["Auto-renewal", "自动续费"]],
  ["usage", ["Usage", "用量"]],
  ["addons", ["Add-ons", "加量包"]],
  ["addonList", ["Add-on details", "加量包明细"]],
  ["promoCredits", ["Promotional Credits", "赠送额度"]],
  ["harness", ["Tool quotas", "工具额度"]],
  ["equity", ["Entitlements", "权益发放"]],
  ["benefits", ["Benefits", "附赠权益"]],
  ["credits", ["Credits", "额度"]],
  ["sharedPackages", ["Shared packages", "共享包"]],
  ["qwenwork", ["Qwen Work", "千问办公"]],
  ["usageConfig", ["Usage settings", "用量配置"]],
  ["statistic", ["Usage statistics", "用量统计"]],
  ["monitor", ["Usage monitoring", "用量监控"]],
  ["activityModels", ["Model activity", "模型用量"]],
  ["seats", ["Seats", "席位"]],
  ["subscriptionStats", ["Subscription statistics", "订阅统计"]],
  ["GetSeatSubscriptionSummary", ["Billing tier summary", "账务档位汇总"]],
  ["GetSubscriptionSummary", ["Billing summary", "账务汇总"]],
  ["GetSubscriptionStats", ["Subscription statistics", "订阅统计"]],
  ["GetSubscriptionSeatDetails", ["Seat details", "席位明细"]],
  ["ListSubscriptionSharedPackages", ["Shared package details", "共享包明细"]],
]);

export function roleName(code: string, localize: Localize) {
  const name = roles.get(code);
  return name ? translator({ localize })(...name) : code;
}

/** Localize our diagnostic paths, keeping unrecognized sources and tier IDs intact. */
export function querySource(source: string, localize: Localize) {
  const translate = translator({ localize });
  return source
    .split(".")
    .map((part) => {
      const labels = sources.get(part);
      return labels ? translate(...labels) : part;
    })
    .join(" · ");
}
