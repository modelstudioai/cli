import { defineCommand, listMtuInstances, type FlagsDef } from "bailian-cli-core";

const LIST_FLAGS = {
  status: {
    type: "string",
    valueHint: "<status>",
    description: {
      "en-US": "Filter by status: wait_to_pay / active / suspended / expired / unsubscribed",
      "zh-CN": "按状态筛选：wait_to_pay / active / suspended / expired / unsubscribed",
    },
  },
  specCode: {
    type: "string",
    valueHint: "<spec>",
    description: {
      "en-US": "Filter by MTU spec code (e.g. MTU1)",
      "zh-CN": "按训练单元规格筛选（如 MTU1）",
    },
  },
  scope: {
    type: "string",
    valueHint: "<scope>",
    description: {
      "en-US":
        "Instance scope: all (default) / current (excludes expired and unsubscribed) / history",
      "zh-CN": "实例范围：all（默认）/ current（不含已到期与已退订）/ history（仅历史实例）",
    },
    choices: ["all", "current", "history"] as const,
  },
} satisfies FlagsDef;

export default defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "List MTU prepaid instances with capacity usage and expiry",
    "zh-CN": "列出训练单元（MTU）预付费实例及其容量占用与到期时间",
  },
  auth: "apiKey",
  usageArgs: "[--status <status>] [--spec-code <spec>] [--scope <all|current|history>]",
  flags: LIST_FLAGS,
  exampleArgs: ["", "--scope current", "--status active --spec-code MTU1"],
  notes: [
    {
      "en-US":
        "Each instance reports used_capacity / capacity for the running-job usage and expire_time for renewal planning.",
      "zh-CN":
        "每条实例包含 used_capacity / capacity（运行中任务占用量）与 expire_time（到期时间）。",
    },
  ],
  async run(ctx) {
    const { settings, flags } = ctx;
    if (settings.dryRun) {
      const resultData1 = {
        action: "finetune.mtu.instances.list",
        status: flags.status || undefined,
        spec_code: flags.specCode || undefined,
        instance_scope: flags.scope || undefined,
      };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }
    const response = await listMtuInstances(ctx.client, {
      status: flags.status || undefined,
      specCode: flags.specCode || undefined,
      scope: flags.scope || undefined,
    });
    const items = response.output ?? response.data ?? [];
    const resultData2 = { items, request_id: response.request_id };
    ctx.output.result(
      resultData2,
      ctx.settings.output === "text" ? { text: JSON.stringify(resultData2, null, 2) } : undefined,
    );
  },
});
