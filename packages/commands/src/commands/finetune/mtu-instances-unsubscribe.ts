import { defineCommand, unsubscribeMtuInstance } from "bailian-cli-core";

import { MTU_INSTANCE_ID_FLAGS } from "./mtu-shared.ts";

export default defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Unsubscribe an MTU prepaid instance and stop its billing",
    "zh-CN": "退订训练单元（MTU）预付费实例并停止计费",
  },
  auth: "apiKey",
  risk: {
    level: "high",
    message: {
      "en-US":
        "This unsubscribes the MTU instance and stops its billing. This cannot be undone; the server rejects instances with running training jobs.",
      "zh-CN":
        "该操作会退订训练单元实例并停止计费，且无法撤销；存在运行中训练任务的实例会被服务端拒绝。",
    },
  },
  usageArgs: "--instance-id <id>",
  flags: MTU_INSTANCE_ID_FLAGS,
  exampleArgs: ["--instance-id mtu-abc123def456"],
  notes: [
    {
      "en-US":
        "Running training jobs block the unsubscribe; release capacity first. `finetune mtu instances list` shows used_capacity per instance.",
      "zh-CN":
        "存在运行中训练任务时无法退订，请先释放容量；`finetune mtu instances list` 可查看各实例的 used_capacity。",
    },
    {
      "en-US":
        "Unsubscribed instances fall outside the current scope; use `finetune mtu instances list --scope history` to find them.",
      "zh-CN":
        "退订后的实例不再属于 current 范围；可用 `finetune mtu instances list --scope history` 查找。",
    },
  ],
  async run(ctx) {
    const instanceId = ctx.flags.instanceId;
    if (ctx.settings.dryRun) {
      const resultData1 = { action: "finetune.mtu.instances.unsubscribe", instance_id: instanceId };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }
    const response = await unsubscribeMtuInstance(ctx.client, instanceId);
    const resultData2 = {
      unsubscribed: true,
      instanceId,
      request_id: response.request_id,
    };
    ctx.output.result(
      resultData2,
      ctx.settings.output === "text" ? { text: JSON.stringify(resultData2, null, 2) } : undefined,
    );
  },
});
