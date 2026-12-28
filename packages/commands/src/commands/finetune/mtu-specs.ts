import { defineCommand, listMtuSpecs } from "bailian-cli-core";

export default defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "List enabled training-unit (MTU) specs with stock and purchase state",
    "zh-CN": "列出启用中的训练单元（MTU）规格及其库存与已购状态",
  },
  auth: "apiKey",
  exampleArgs: ["", "--output json"],
  notes: [
    {
      "en-US":
        "stock is the currently available capacity (null means unlimited); purchased marks whether you own an active prepaid instance of the spec.",
      "zh-CN":
        "stock 为当前可用库存（null 表示无限制）；purchased 表示是否已持有该规格的 active 预付费实例。",
    },
    {
      "en-US": "For MTU postpaid unit pricing, use `finetune price --mtu-spec-code` instead.",
      "zh-CN": "如需训练单元后付费单价询价，请使用 `finetune price --mtu-spec-code`。",
    },
  ],
  async run(ctx) {
    if (ctx.settings.dryRun) {
      const resultData1 = { action: "finetune.mtu.specs" };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }
    const response = await listMtuSpecs(ctx.client);
    const items = response.output ?? response.data ?? [];
    const resultData2 = { items, request_id: response.request_id };
    ctx.output.result(
      resultData2,
      ctx.settings.output === "text" ? { text: JSON.stringify(resultData2, null, 2) } : undefined,
    );
  },
});
