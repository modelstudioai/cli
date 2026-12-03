import { BailianError, ExitCode } from "bailian-cli-core";
import {
  TASK_API,
  TASK_ID_FLAG,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  pollUntil,
  readConfigRecord,
  validatePollFlags,
  withInterrupt,
} from "./shared.ts";
import { K_FLAG, VIEW_FLAG, loadTaskRef, requireAggregatable } from "./report-shared.ts";

export const BUCKET_CONFIG_FLAG = {
  configFile: {
    type: "string",
    valueHint: "<json|path|@file>",
    required: true,
    description: {
      "en-US":
        'Bucket config {"buckets":[{"bucketName":"...","conditions":[{"dimensionKey":"...","operator":"FAIL"}]}]}; order is filled by array position',
      "zh-CN":
        '分桶配置 {"buckets":[{"bucketName":"...","conditions":[{"dimensionKey":"...","operator":"FAIL"}]}]}；order 按数组顺序填写',
    },
  },
} as const;

export const BUCKET_APPLY_DEFAULTS = { interval: 3, pollTimeout: 600 } as const;

export const BUCKET_POLL_FLAGS = {
  interval: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US": "Poll interval in seconds (default: 3)",
      "zh-CN": "轮询间隔，单位秒（默认：3）",
    },
  },
  pollTimeout: {
    type: "number",
    valueHint: "<seconds>",
    description: {
      "en-US": "Total wait budget in seconds (default: 600); exit 5 on expiry",
      "zh-CN": "总等待时限，单位秒（默认：600）；超时退出 5",
    },
  },
} as const;

interface BucketSpec {
  bucketName: string;
  order: number;
  conditions: { dimensionKey: string; operator: string; min?: number; max?: number }[];
}

export function buildBuckets(config: Record<string, unknown>, aggregate: boolean): BucketSpec[] {
  const raw = Array.isArray(config.buckets) ? config.buckets : [];
  if (raw.length === 0) {
    throw new BailianError(
      "buckets must be a non-empty array. / buckets 必须为非空数组。",
      ExitCode.USAGE,
    );
  }
  return raw.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new BailianError(
        `buckets[${index}] must be an object. / buckets[${index}] 必须为对象。`,
        ExitCode.USAGE,
      );
    }
    const bucket = entry as Record<string, unknown>;
    if (typeof bucket.bucketName !== "string" || !bucket.bucketName.trim()) {
      throw new BailianError(
        `buckets[${index}].bucketName is required. / buckets[${index}].bucketName 必填。`,
        ExitCode.USAGE,
      );
    }
    const rawConditions = Array.isArray(bucket.conditions) ? bucket.conditions : [];
    if (rawConditions.length === 0) {
      throw new BailianError(
        `buckets[${index}].conditions needs at least one condition. / buckets[${index}].conditions 至少一个条件。`,
        ExitCode.USAGE,
      );
    }
    const conditions = rawConditions.map((condition, conditionIndex) => {
      if (!condition || typeof condition !== "object" || Array.isArray(condition)) {
        throw new BailianError(
          `buckets[${index}].conditions[${conditionIndex}] must be an object. / buckets[${index}].conditions[${conditionIndex}] 必须为对象。`,
          ExitCode.USAGE,
        );
      }
      const record = condition as Record<string, unknown>;
      if (typeof record.dimensionKey !== "string" || !record.dimensionKey) {
        throw new BailianError(
          `buckets[${index}].conditions[${conditionIndex}].dimensionKey is required. / buckets[${index}].conditions[${conditionIndex}].dimensionKey 必填。`,
          ExitCode.USAGE,
        );
      }
      const expected = aggregate ? "BETWEEN" : "PASS|FAIL";
      const operator = typeof record.operator === "string" ? record.operator : "";
      const validOperator = aggregate
        ? operator === "BETWEEN"
        : operator === "PASS" || operator === "FAIL";
      if (!validOperator) {
        throw new BailianError(
          `buckets[${index}].conditions[${conditionIndex}].operator must be ${expected} in the ${aggregate ? "aggregate" : "sample"} view. / ${aggregate ? "聚合" : "逐次采样"}视图下 operator 必须为 ${expected}。`,
          ExitCode.USAGE,
        );
      }
      if (aggregate) {
        for (const bound of ["min", "max"]) {
          if (typeof record[bound] !== "number" || Number.isNaN(record[bound])) {
            throw new BailianError(
              `buckets[${index}].conditions[${conditionIndex}].${bound} must be a number for BETWEEN. / BETWEEN 需要 ${bound} 为数字。`,
              ExitCode.USAGE,
            );
          }
        }
      }
      return record as BucketSpec["conditions"][number];
    });
    return { bucketName: bucket.bucketName, order: index + 1, conditions };
  });
}

export default defineEvalCommand({
  description: {
    "en-US": "Apply a full bucket config to a finished task and wait until it is ACTIVE",
    "zh-CN": "为已完成任务应用整套分桶配置，并等待生效",
  },
  usageArgs:
    "--task-id <id> --config-file <json|path|@file> [--view sample|aggregate] [--k <n>] [--eval-target-code <code>] [--interval <s>] [--poll-timeout <s>]",
  flags: {
    ...TASK_ID_FLAG,
    ...BUCKET_CONFIG_FLAG,
    ...VIEW_FLAG,
    ...K_FLAG,
    evalTargetCode: {
      type: "string",
      valueHint: "<code>",
      description: {
        "en-US": "Evaluation target code; read from the task detail when omitted",
        "zh-CN": "评测对象编码；省略时从任务详情读取",
      },
    },
    ...BUCKET_POLL_FLAGS,
  },
  exampleArgs: [
    "--task-id 123 --config-file ./buckets.json --view sample",
    "--task-id 123 --config-file ./buckets.json --view aggregate --k 3",
  ],
  risk: {
    level: "high",
    reason: "destructive",
    message: {
      "en-US":
        "Applying replaces the whole bucket config of this view and invalidates the previous buckets.",
      "zh-CN": "应用会覆盖该视图的整套分桶配置，原有分桶失效。",
    },
  },
  notes: [
    {
      "en-US":
        "Only finished tasks are accepted (server-checked). Sample view conditions use operator PASS/FAIL; aggregate view uses BETWEEN with min/max and pass@k. dimensionKey comes from columnConfig.graderColumns[].key in task get. The OTHER bucket is generated by the service.",
      "zh-CN":
        "仅评测完成的任务可用（服务端校验）。逐次采样视图条件用 PASS/FAIL；聚合视图用 BETWEEN 配合 min/max 与 pass@k。dimensionKey 来自 task get 的 columnConfig.graderColumns[].key。“其他”桶由服务端生成。",
    },
    {
      "en-US":
        "Output is the final getEvalBucketConfig payload: bucketConfigCode, status, processedCount/totalCount and buckets[].bucketCode for case export --bucket-codes.",
      "zh-CN":
        "输出为 getEvalBucketConfig 终态：bucketConfigCode、status、processedCount/totalCount 及 buckets[].bucketCode（供 case export --bucket-codes 使用）。",
    },
  ],
  validate(flags) {
    const pollError = validatePollFlags(flags);
    if (pollError) return pollError;
    if (flags.k !== undefined && flags.view !== "aggregate") {
      return {
        "en-US": "--k requires --view aggregate.",
        "zh-CN": "--k 需配合 --view aggregate。",
      };
    }
    return undefined;
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const aggregate = flags.view === "aggregate";
    const config = readConfigRecord(flags.configFile, "--config-file");
    const buckets = buildBuckets(config, aggregate);
    const request = {
      reqDTO: {
        taskId: flags.taskId,
        evalTargetCode: flags.evalTargetCode ?? "<evalTargetCode from task detail>",
        viewType: aggregate ? "AGGREGATE" : "SAMPLING",
        ...(aggregate ? { aggregateMetricType: "PASS_AT_K", metricK: flags.k ?? 1 } : {}),
        buckets,
      },
    };

    if (settings.dryRun) {
      emitJson(ctx, {
        steps: [
          evalPreview(settings, TASK_API.get, { reqDTO: { id: flags.taskId } }),
          evalPreview(settings, TASK_API.applyBucket, request),
          evalPreview(settings, TASK_API.bucketConfig, {
            reqDTO: { bucketConfigCode: "<bucketConfigCode>" },
          }),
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
    requireAggregatable(ref.task, {
      viewType: aggregate ? "AGGREGATE" : "SAMPLING",
      metricK: aggregate ? (flags.k ?? 1) : undefined,
    });
    const applied = (await evalConsole(ctx.client, TASK_API.applyBucket, {
      ...request,
      reqDTO: { ...request.reqDTO, evalTargetCode: ref.evalTargetCode },
    })) as Record<string, unknown> | null;
    const bucketConfigCode = applied?.bucketConfigCode;
    if (typeof bucketConfigCode !== "string" || !bucketConfigCode) {
      throw new BailianError(
        "The service did not return a bucketConfigCode. / 服务端未返回 bucketConfigCode。",
        ExitCode.GENERAL,
      );
    }
    const query = async () =>
      (await evalConsole(ctx.client, TASK_API.bucketConfig, {
        reqDTO: { bucketConfigCode },
      })) as Record<string, unknown> | null;
    const final = await withInterrupt((signal) =>
      pollUntil(
        query,
        (value) => {
          const status = value?.status;
          return status === "ACTIVE" || status === "FAILED" || status === "EXPIRED";
        },
        {
          intervalSeconds: flags.interval ?? BUCKET_APPLY_DEFAULTS.interval,
          pollTimeoutSeconds: flags.pollTimeout ?? BUCKET_APPLY_DEFAULTS.pollTimeout,
          signal,
          initial: applied,
          timeoutMessage:
            "Bucket config did not become ACTIVE within --poll-timeout. / 分桶配置未在 --poll-timeout 内生效。",
        },
      ),
    );
    if (final === undefined) return;
    if (final === null) {
      throw new BailianError(
        "The service returned no bucket config. / 服务端未返回分桶配置。",
        ExitCode.GENERAL,
      );
    }
    const failure = final.failureMessage;
    if (final.status === "FAILED") {
      throw new BailianError(
        `Bucket apply failed: ${typeof failure === "string" ? failure : "no failure message"}. / 分桶应用失败：${typeof failure === "string" ? failure : "无失败信息"}。`,
        ExitCode.GENERAL,
      );
    }
    if (final.status === "EXPIRED") {
      throw new BailianError(
        `Bucket apply expired: ${typeof failure === "string" ? failure : "no failure message"}. / 分桶应用已过期：${typeof failure === "string" ? failure : "无失败信息"}。`,
        ExitCode.GENERAL,
      );
    }
    if (final.status !== "ACTIVE") {
      throw new BailianError(
        `Bucket apply ended with unexpected status ${String(final.status)}. / 分桶应用以非预期状态 ${String(final.status)} 结束。`,
        ExitCode.GENERAL,
      );
    }
    emitJson(ctx, final);
  },
});
