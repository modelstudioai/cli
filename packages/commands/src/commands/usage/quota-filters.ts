import type { FlagsDef } from "bailian-cli-core";
import { FREE_TIER_MODEL_TYPES, type FreeTierModelType, type FreeTierQuota } from "./shared.ts";

export const QUOTA_FILTER_FLAGS = {
  quotaStatus: {
    type: "string",
    valueHint: "<status>",
    choices: ["available", "used-50-to-80", "used-80-plus", "exhausted-or-expired", "all"],
    description: {
      "en-US":
        "Quota status. Browse available balances by default. Use all to include exhausted and expired models.",
      "zh-CN": "额度状态。默认浏览有余额的模型，all 包含用尽或过期的模型。",
    },
  },
  modelType: {
    type: "string",
    valueHint: "<type,...>",
    description: {
      "en-US": "Model types, comma-separated. Choose text, vision, multimodal, audio or embedding.",
      "zh-CN": "模型类型，可用逗号多选。支持 text、vision、multimodal、audio、embedding。",
    },
  },
  freeQuotaOnly: {
    type: "string",
    valueHint: "<state>",
    choices: ["on", "off", "unsupported"],
    description: {
      "en-US": "Filter by the free quota only setting. This query does not change the setting.",
      "zh-CN": "按用完即停状态筛选，分别为已开启、未开启、不支持。查询不会修改开关。",
    },
  },
} as const satisfies FlagsDef;

export function parseQuotaModelTypes(value: string): FreeTierModelType[] | undefined {
  const types = new Set<FreeTierModelType>();
  for (const entry of value.split(",")) {
    const type = FREE_TIER_MODEL_TYPES.find(
      (candidate) => candidate.toLowerCase() === entry.trim().toLowerCase(),
    );
    if (!type) return undefined;
    types.add(type);
  }
  return [...types];
}

// Keep the console's enabled state even when a model has run out of quota.
export function quotaSwitchState(quota: FreeTierQuota, enabled = quota.freeTierOnly) {
  if (enabled === true) return "on";
  // Unissued entries have no switch. Issued entries may still be enabled at zero balance.
  if (enabled === undefined && (quota.quotaStatus !== "UNKNOWN" || quota.quotaTotal > 0)) {
    return "unknown";
  }
  return (quota.quotaTotal ?? 0) > 0 ? "off" : "unsupported";
}

export function matchesQuotaStatus(quota: FreeTierQuota, status: string) {
  if (status === "all") return true;
  const available = quota.quotaStatus === "VALID" && quota.quotaTotal > 0;
  if (status === "exhausted-or-expired") return !available;
  if (!available || status === "available") return available;
  // The console uses the remaining percentage, with 20% and 50% in separate bands.
  const remaining =
    quota.quotaTotalPercentage ??
    (quota.quotaInitTotal > 0 ? (quota.quotaTotal / quota.quotaInitTotal) * 100 : undefined);
  if (remaining == null) return false;
  if (status === "used-80-plus") return remaining > 0 && remaining <= 20;
  return status === "used-50-to-80" && remaining > 20 && remaining <= 50;
}
