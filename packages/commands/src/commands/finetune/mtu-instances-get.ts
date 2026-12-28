import { defineCommand, getMtuInstance } from "bailian-cli-core";

import { MTU_INSTANCE_ID_FLAGS, mtuInstanceNotFoundError } from "./mtu-shared.ts";

export default defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Get an MTU prepaid instance by ID",
    "zh-CN": "按 ID 查询训练单元（MTU）预付费实例详情",
  },
  auth: "apiKey",
  usageArgs: "--instance-id <id>",
  flags: MTU_INSTANCE_ID_FLAGS,
  exampleArgs: ["--instance-id mtu-abc123def456"],
  notes: [
    {
      "en-US": "The ID is the instanceId returned by purchase or instances list (always present).",
      "zh-CN": "此 ID 为购买或实例列表返回的 instanceId（始终有值）。",
    },
  ],
  async run(ctx) {
    const instanceId = ctx.flags.instanceId;
    if (ctx.settings.dryRun) {
      const resultData1 = { action: "finetune.mtu.instances.get", instance_id: instanceId };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }
    const response = await getMtuInstance(ctx.client, instanceId);
    const instance = response.output ?? response.data ?? null;
    if (!instance) throw mtuInstanceNotFoundError(instanceId);
    const resultData2 = { ...instance, request_id: response.request_id };
    ctx.output.result(
      resultData2,
      ctx.settings.output === "text" ? { text: JSON.stringify(resultData2, null, 2) } : undefined,
    );
  },
});
