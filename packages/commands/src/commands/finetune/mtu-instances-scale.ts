import { defineCommand, scaleMtuInstance, type FlagsDef } from "bailian-cli-core";

import { MTU_INSTANCE_ID_FLAGS, requirePositiveInteger } from "./mtu-shared.ts";

const SCALE_FLAGS = {
  ...MTU_INSTANCE_ID_FLAGS,
  targetCapacity: {
    type: "number",
    valueHint: "<n>",
    description: {
      "en-US": "Target capacity units (positive integer, required)",
      "zh-CN": "目标容量数（正整数，必填）",
    },
    required: true,
  },
} satisfies FlagsDef;

export default defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Scale an MTU prepaid instance to a new capacity",
    "zh-CN": "调整训练单元（MTU）预付费实例的容量",
  },
  auth: "apiKey",
  risk: {
    level: "high",
    reason: "billing",
    message: {
      "en-US":
        "This resizes the MTU instance capacity; scaling up bills the added capacity immediately.",
      "zh-CN": "该操作会变更训练单元实例容量；扩容部分将立即计费。",
    },
  },
  usageArgs: "--instance-id <id> --target-capacity <n>",
  flags: SCALE_FLAGS,
  validate(flags) {
    return requirePositiveInteger(flags.targetCapacity, "target-capacity");
  },
  exampleArgs: ["--instance-id mtu-abc123def456 --target-capacity 16"],
  notes: [
    {
      "en-US":
        "Scaling up bills the added capacity immediately; scaling down releases unused capacity. The response returns the updated instance — verify with `finetune mtu instances get`.",
      "zh-CN":
        "扩容立即对新增容量计费；缩容释放未占用的容量。响应返回更新后的实例，可用 `finetune mtu instances get` 核对。",
    },
    {
      "en-US":
        "Running training jobs occupy capacity; `finetune mtu instances list` shows used_capacity per instance.",
      "zh-CN":
        "运行中的训练任务会占用容量；`finetune mtu instances list` 可查看各实例的 used_capacity。",
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    const instanceId = flags.instanceId;
    if (settings.dryRun) {
      const resultData1 = {
        action: "finetune.mtu.instances.scale",
        instance_id: instanceId,
        request: { target_capacity: flags.targetCapacity },
      };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }
    const response = await scaleMtuInstance(ctx.client, instanceId, {
      targetCapacity: flags.targetCapacity,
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
