import { defineCommand, renewMtuInstance, type FlagsDef } from "bailian-cli-core";

import {
  MTU_BILLING_CYCLE_FLAG,
  MTU_INSTANCE_ID_FLAGS,
  requirePositiveInteger,
} from "./mtu-shared.ts";

const RENEW_FLAGS = {
  ...MTU_INSTANCE_ID_FLAGS,
  duration: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Number of billing cycles to renew (positive integer, required)",
      "zh-CN": "续费的计费周期数（正整数，必填）",
    },
    required: true,
  },
  ...MTU_BILLING_CYCLE_FLAG,
} satisfies FlagsDef;

export default defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Renew an MTU prepaid instance for additional billing cycles",
    "zh-CN": "为训练单元（MTU）预付费实例续费",
  },
  auth: "apiKey",
  risk: {
    level: "high",
    reason: "billing",
    message: {
      "en-US": "This renews the MTU instance and charges for the requested duration.",
      "zh-CN": "该操作会为训练单元实例续费，并按所选时长计费。",
    },
  },
  usageArgs: "--instance-id <id> --duration <n> [--billing-cycle <week|month>]",
  flags: RENEW_FLAGS,
  validate(flags) {
    return requirePositiveInteger(flags.duration, "duration");
  },
  exampleArgs: [
    "--instance-id mtu-abc123def456 --duration 1",
    "--instance-id mtu-abc123def456 --duration 3 --billing-cycle month",
  ],
  notes: [
    {
      "en-US":
        "Before payment settles the server may report the response status as pending_payment; the status vocabulary is server-owned, so unknown values are surfaced verbatim. Verify the settled state with `finetune mtu instances get`.",
      "zh-CN":
        "支付完成前服务端可能将响应 status 报为 pending_payment；status 枚举由服务端持有，未知值将原样透出。可用 `finetune mtu instances get` 核对最终状态。",
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const instanceId = flags.instanceId;
    if (settings.dryRun) {
      const resultData1 = {
        action: "finetune.mtu.instances.renew",
        instance_id: instanceId,
        request: {
          duration: flags.duration,
          ...(flags.billingCycle ? { billing_cycle: flags.billingCycle } : {}),
        },
      };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }
    const response = await renewMtuInstance(ctx.client, instanceId, {
      duration: flags.duration,
      ...(flags.billingCycle ? { billingCycle: flags.billingCycle } : {}),
    });
    const instance = response.output ?? response.data ?? null;
    const resultData2 = instance
      ? { ...instance, request_id: response.request_id }
      : { instance_id: instanceId, request_id: response.request_id };
    ctx.output.result(
      resultData2,
      ctx.settings.output === "text" ? { text: JSON.stringify(resultData2, null, 2) } : undefined,
    );
  },
});
