/**
 * Fixed finding-label vocabulary. The synthesizer may only emit labels from
 * this list so reports stay comparable across runs and products.
 */
import type { LocalizedText } from "../types/command.ts";

export const DOCTOR_LABELS = {
  availability: {
    "en-US": "Model availability",
    "zh-CN": "模型可用性",
  },
  "error-distribution": {
    "en-US": "Error distribution",
    "zh-CN": "错误分布",
  },
  "traffic-latency": {
    "en-US": "Traffic and latency",
    "zh-CN": "流量与延迟",
  },
  "quota-pressure": {
    "en-US": "Quota pressure",
    "zh-CN": "配额压力",
  },
  entitlement: {
    "en-US": "Plan entitlement",
    "zh-CN": "套餐权益",
  },
  "evidence-availability": {
    "en-US": "Telemetry availability",
    "zh-CN": "观测数据可用性",
  },
  deprecation: {
    "en-US": "Deprecation risk",
    "zh-CN": "下线风险",
  },
  "failure-samples": {
    "en-US": "Failure samples",
    "zh-CN": "失败请求样本",
  },
  "endpoint-mapping": {
    "en-US": "Endpoint mapping",
    "zh-CN": "接入点映射",
  },
  capacity: {
    "en-US": "Provisioned capacity",
    "zh-CN": "预留容量",
  },
  "error-route": {
    "en-US": "Error code routing",
    "zh-CN": "错误码路由",
  },
  documentation: {
    "en-US": "Documentation knowledge",
    "zh-CN": "文档知识",
  },
  credentials: {
    "en-US": "Credentials",
    "zh-CN": "凭证状态",
  },
  cost: {
    "en-US": "Cost and spend",
    "zh-CN": "费用与消费",
  },
} satisfies Record<string, LocalizedText>;

export type DoctorLabel = keyof typeof DOCTOR_LABELS;

export function isDoctorLabel(label: string): label is DoctorLabel {
  return Object.hasOwn(DOCTOR_LABELS, label);
}

export function labelName(label: DoctorLabel, locale: "en-US" | "zh-CN"): string {
  return DOCTOR_LABELS[label][locale];
}
