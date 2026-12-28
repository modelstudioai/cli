import {
  CONSOLE_DATASET_RELEASE_API,
  unwrapConsoleResponse,
  type FlagsDef,
} from "bailian-cli-core";
import { defineConsoleWriteCommand, consoleReadTargetPreview } from "../shared/console-read.ts";

const PUBLISH_FLAGS = {
  datasetId: {
    type: "string",
    valueHint: "<id>",
    required: true,
    description: {
      "en-US": "Console dataset version ID (datasetId), not a file ID or datasetGroupId",
      "zh-CN": "Console 数据集版本 ID（datasetId），不是文件 ID 或 datasetGroupId",
    },
  },
} satisfies FlagsDef;

export default defineConsoleWriteCommand({
  auth: "console",
  description: {
    "en-US": "Publish one dataset version (releaseStatus 0 draft → 2 published)",
    "zh-CN": "发布一个数据集版本（releaseStatus 0 草稿 → 2 已发布）",
  },
  usageArgs: "--dataset-id <id>",
  flags: PUBLISH_FLAGS,
  exampleArgs: ["--dataset-id <dataset-id>", "--dataset-id <dataset-id> --dry-run"],
  notes: [
    {
      "en-US":
        "Publishing is asynchronous: the version moves through releaseStatus 1 (publishing) before 2 (published) or 3 (failed). Use dataset version --dataset-id <id> --follow to wait. Evaluation tasks only accept published versions.",
      "zh-CN":
        "发布是异步的：版本先进入 releaseStatus 1（发布中），再到 2（已发布）或 3（失败）。用 dataset version --dataset-id <id> --follow 等待。评测任务只能使用已发布版本。",
    },
    {
      "en-US": "The service payload is printed as returned; errors are passed through unchanged.",
      "zh-CN": "服务端返回的数据原样输出；错误原样透传。",
    },
  ],
  validate(flags) {
    if (!flags.datasetId.trim()) {
      return { "en-US": "--dataset-id must not be blank.", "zh-CN": "--dataset-id 不能为空。" };
    }
    return undefined;
  },
  async run(ctx) {
    const datasetId = ctx.flags.datasetId.trim();
    if (ctx.settings.dryRun) {
      const preview = {
        action: "dataset.publish",
        api: CONSOLE_DATASET_RELEASE_API,
        data: { input: { datasetId } },
        ...consoleReadTargetPreview(ctx.settings),
      };
      ctx.output.result(preview, { text: JSON.stringify(preview, null, 2) });
      return;
    }
    const response = await ctx.client.console<unknown>(CONSOLE_DATASET_RELEASE_API, {
      input: { datasetId },
    });
    const payload = unwrapConsoleResponse(response);
    ctx.output.result(payload, { text: JSON.stringify(payload, null, 2) });
  },
});
