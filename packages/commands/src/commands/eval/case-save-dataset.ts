import { BailianError, ExitCode } from "bailian-cli-core";
import {
  EVAL_TARGET_CODE_FLAG,
  nameInputFlag,
  TASK_API,
  TASK_ID_FLAG,
  defineEvalCommand,
  emitJson,
  evalPreview,
  taskScenarioOf,
  validatePollFlags,
  withInterrupt,
} from "./shared.ts";
import {
  BUCKET_FLAGS,
  DATASET_TYPE_FLAG,
  EXPORT_DEFAULTS,
  EXPORT_POLL_FLAGS,
  K_FLAG,
  VIEW_FLAG,
  buildBucketScope,
  loadTaskRef,
  requireAggregatable,
  requireExportable,
  resolveDatasetType,
  validateBucketFlags,
  waitForDownload,
  type DatasetTypeChoice,
} from "./report-shared.ts";

export default defineEvalCommand({
  description: {
    "en-US": "Export evaluation cases back into a platform dataset (eval or training set)",
    "zh-CN": "把评测 Case 回流为平台数据集（评测集或训练集）",
  },
  usageArgs:
    "--task-id <id> --name <dataset-name> [--dataset-type eval|eval-chatml|train] [--eval-target-code <code>] [--view sample|aggregate] [--k <n>] [--bucket-config-code <code> --bucket-codes <c,c>] [--interval <s>] [--poll-timeout <s>]",
  flags: {
    ...TASK_ID_FLAG,
    ...EVAL_TARGET_CODE_FLAG,
    ...nameInputFlag("New evaluation set name (max 50 characters)", "新评测集名称（最多 50 字符）"),
    ...DATASET_TYPE_FLAG,
    ...VIEW_FLAG,
    ...K_FLAG,
    ...BUCKET_FLAGS,
    ...EXPORT_POLL_FLAGS,
  },
  exampleArgs: [
    "--task-id 123 --name hard-cases --dataset-type train",
    "--task-id 123 --name hard-eval --bucket-config-code <code> --bucket-codes <bucket-code>",
  ],
  risk: {
    level: "high",
    message: {
      "en-US": "This creates a new dataset version in the platform dataset library.",
      "zh-CN": "该操作会在平台数据集库中新建一个数据集版本。",
    },
  },
  notes: [
    {
      "en-US":
        "datasetType is derived from the task scenario and --dataset-type: eval (default), eval-chatml (text-generation only) or train. The output keeps every field the service returns; datasetId/datasetName appear when the service provides them. Refused for WAITING and legacy baseline tasks.",
      "zh-CN":
        "datasetType 由任务场景与 --dataset-type 换算：eval（默认）、eval-chatml（仅文本生成）或 train。输出原样保留服务端字段；datasetId/datasetName 由服务端返回时透传。WAITING 与旧版基线任务不可回流。",
    },
  ],
  validate(flags) {
    if (flags.name === undefined) {
      return { "en-US": "--name is required.", "zh-CN": "必须提供 --name。" };
    }
    const pollError = validatePollFlags(flags);
    if (pollError) return pollError;
    return validateBucketFlags(flags);
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const scope = buildBucketScope(flags);
    const base = { taskId: flags.taskId };
    const request = {
      ...base,
      evalTargetCode: flags.evalTargetCode ?? "<evalTargetCode from task detail>",
      viewType: scope.viewType,
      exportMode: scope.exportMode,
      exportDestination: "PLATFORM_DATASET",
      datasetType: "<datasetType derived from task scenario>",
      datasetName: flags.name,
      enableAsync: true,
      ...(scope.aggregateMetricType ? { aggregateMetricType: scope.aggregateMetricType } : {}),
      ...(scope.metricK !== undefined ? { metricK: scope.metricK } : {}),
      ...(scope.bucketConfigCode !== undefined ? { bucketConfigCode: scope.bucketConfigCode } : {}),
      ...(scope.bucketCodes ? { bucketCodes: scope.bucketCodes } : {}),
    };

    if (settings.dryRun) {
      emitJson(ctx, {
        steps: [
          evalPreview(settings, TASK_API.get, { reqDTO: { id: flags.taskId } }),
          evalPreview(settings, TASK_API.download, { reqDTO: request }),
        ],
      });
      return;
    }
    const ref = await loadTaskRef(
      ctx.client,
      settings.workspaceId,
      flags.taskId,
      flags.evalTargetCode,
    );
    requireExportable(ref.task);
    requireAggregatable(ref.task, scope);
    const datasetType = resolveDatasetType(
      taskScenarioOf(ref.task),
      (flags.datasetType ?? "eval") as DatasetTypeChoice,
    );
    const first = await ctx.client.console(TASK_API.download, {
      reqDTO: { ...request, evalTargetCode: ref.evalTargetCode, datasetType },
    });
    const result = await withInterrupt((signal) =>
      waitForDownload(
        ctx.client,
        first,
        { ...base, evalTargetCode: ref.evalTargetCode },
        {
          intervalSeconds: flags.interval ?? EXPORT_DEFAULTS.interval,
          pollTimeoutSeconds: flags.pollTimeout ?? EXPORT_DEFAULTS.pollTimeout,
          signal,
        },
      ),
    );
    if (result === undefined) return;
    if (!result.datasetName && !result.datasetId) {
      throw new BailianError(
        "The service finished the export without a dataset. / 服务端完成导出但未返回数据集。",
        ExitCode.GENERAL,
      );
    }
    emitJson(ctx, result);
  },
});
