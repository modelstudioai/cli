import { TASK_API, defineEvalCommand, emitJson, evalConsole, evalPreview } from "./shared.ts";

export const BUCKET_CONFIG_CODE_FLAG = {
  bucketConfigCode: {
    type: "string",
    valueHint: "<code>",
    required: true,
    description: {
      "en-US": "Bucket config code returned by bucket apply",
      "zh-CN": "bucket apply 返回的分桶配置编码",
    },
  },
} as const;

export default defineEvalCommand({
  description: {
    "en-US": "Clear the ACTIVE bucket config of a view by its config code",
    "zh-CN": "按配置编码清空某视图当前生效的分桶配置",
  },
  usageArgs: "--bucket-config-code <code> [--yes]",
  flags: BUCKET_CONFIG_CODE_FLAG,
  exampleArgs: ["--bucket-config-code <code> --dry-run", "--bucket-config-code <code> --yes"],
  risk: {
    level: "high",
    reason: "destructive",
    message: {
      "en-US":
        "This removes every bucket of the config; case filters by these bucket codes stop working.",
      "zh-CN": "该操作会移除该配置的全部分桶；按这些桶编码筛选 Case 将失效。",
    },
  },
  notes: [
    {
      "en-US":
        "There is no per-bucket delete: apply replaces a whole config, clear removes one. Run bucket apply again to change buckets.",
      "zh-CN":
        "没有单桶删除：apply 覆盖整套配置，clear 删除整套；要调整分桶请重新执行 bucket apply。",
    },
  ],
  async run(ctx) {
    const { flags, settings } = ctx;
    const data = { reqDTO: { bucketConfigCode: flags.bucketConfigCode } };
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, TASK_API.clearBucket, data));
      return;
    }
    emitJson(ctx, await evalConsole(ctx.client, TASK_API.clearBucket, data));
  },
});
