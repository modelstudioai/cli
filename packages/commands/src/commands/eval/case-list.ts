import { parseCommaList } from "../shared/params.ts";
import { BailianError, ExitCode } from "bailian-cli-core";
import {
  TASK_API,
  TASK_ID_FLAG,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  parseConfigValue,
  validatePageFlags,
} from "./shared.ts";
import {
  BUCKET_FLAGS,
  K_FLAG,
  VIEW_FLAG,
  buildBucketScope,
  loadTaskRef,
  requireAggregatable,
  validateBucketFlags,
} from "./report-shared.ts";

const CASE_FILTER_FLAGS = {
  status: {
    type: "string",
    valueHint: "<status,status>",
    description: {
      "en-US": "Filter by case status, comma-separated (sample view only)",
      "zh-CN": "按 Case 状态筛选，逗号分隔（仅逐次采样视图）",
    },
  },
  searchInput: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "Search the input and reference answer (sample view only)",
      "zh-CN": "搜索输入与参考答案（仅逐次采样视图）",
    },
  },
  searchOutput: {
    type: "string",
    valueHint: "<text>",
    description: {
      "en-US": "Search the model output (sample view only)",
      "zh-CN": "搜索模型输出（仅逐次采样视图）",
    },
  },
  filters: {
    type: "string",
    valueHint: "<json|@file>",
    description: {
      "en-US":
        'Dimension filters: [{"fieldName":"<dimension-key>","fieldType":"...","filterOperator":"...","values":[...]}] (sample view only)',
      "zh-CN":
        '维度筛选：[{"fieldName":"<dimension-key>","fieldType":"...","filterOperator":"...","values":[...]}]（仅逐次采样视图）',
    },
  },
} as const;

export default defineEvalCommand({
  description: {
    "en-US": "List evaluation cases per inference (sample) or per question (aggregate pass@k)",
    "zh-CN": "列出评测 Case：逐次采样或按题聚合（pass@k）",
  },
  usageArgs:
    "--task-id <id> [--view sample|aggregate] [--k <n>] [--eval-target-code <code>] [--status <s,s>] [--search-input <text>] [--search-output <text>] [--filters <json>] [--bucket-config-code <code> --bucket-codes <c,c>] [--page <n>] [--page-size <n>]",
  flags: {
    ...TASK_ID_FLAG,
    ...VIEW_FLAG,
    ...K_FLAG,
    ...BUCKET_FLAGS,
    ...CASE_FILTER_FLAGS,
    evalTargetCode: {
      type: "string",
      valueHint: "<code>",
      description: {
        "en-US": "Evaluation target code; read from the task detail when omitted",
        "zh-CN": "评测对象编码；省略时从任务详情读取",
      },
    },
    page: {
      type: "number",
      valueHint: "<n>",
      description: { "en-US": "Page number (default: 1)", "zh-CN": "页码（默认：1）" },
    },
    pageSize: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US": "Items per page (default: server maximum)",
        "zh-CN": "每页条数（默认：服务端上限）",
      },
    },
  },
  exampleArgs: [
    "--task-id 123 --view sample --page 1 --page-size 50 --output json",
    "--task-id 123 --view aggregate --k 3",
    "--task-id 123 --status FAIL --search-input 天气",
    "--task-id 123 --bucket-config-code <code> --bucket-codes <bucket-code>",
  ],
  notes: [
    {
      "en-US":
        "Sample rows carry the `code` used by annotation set/import and case get; the list truncates long fields, so read case get for full content. Normal filters and bucket filters are mutually exclusive; aggregate view only supports bucket filters.",
      "zh-CN":
        "逐次采样行的 `code` 用于 annotation set/import 与 case get；列表会截断长字段，完整内容请用 case get。普通筛选与分桶筛选互斥；聚合视图仅支持分桶筛选。",
    },
  ],
  validate(flags) {
    const pageError = validatePageFlags(flags);
    if (pageError) return pageError;
    const bucketError = validateBucketFlags(flags);
    if (bucketError) return bucketError;
    const hasNormalFilter =
      flags.status !== undefined ||
      flags.searchInput !== undefined ||
      flags.searchOutput !== undefined ||
      flags.filters !== undefined;
    if (flags.bucketConfigCode !== undefined && hasNormalFilter) {
      return {
        "en-US":
          "Bucket filters cannot be combined with --status/--search-input/--search-output/--filters.",
        "zh-CN": "分桶筛选不能与 --status/--search-input/--search-output/--filters 同时使用。",
      };
    }
    if (flags.view === "aggregate" && hasNormalFilter) {
      return {
        "en-US":
          "Aggregate view only supports bucket filters; --status/--search-input/--search-output/--filters are sample-view only.",
        "zh-CN":
          "聚合视图仅支持分桶筛选；--status/--search-input/--search-output/--filters 仅逐次采样视图可用。",
      };
    }
    return undefined;
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const scope = buildBucketScope(flags);
    const data = {
      reqDTO: {
        taskId: flags.taskId,
        evalTargetCode: flags.evalTargetCode ?? "<evalTargetCode from task detail>",
        pageNum: flags.page ?? 1,
        ...(flags.pageSize !== undefined ? { pageSize: flags.pageSize } : {}),
        ...(scope.aggregateMetricType ? { aggregateMetricType: scope.aggregateMetricType } : {}),
        ...(scope.metricK !== undefined ? { metricK: scope.metricK } : {}),
        ...(scope.exportMode === "BUCKET"
          ? {
              queryMode: "BUCKET",
              bucketConfigCode: scope.bucketConfigCode,
              bucketCodes: scope.bucketCodes,
            }
          : { queryMode: "NORMAL" }),
        ...(flags.searchInput !== undefined ? { evalDataContent: flags.searchInput } : {}),
        ...(flags.searchOutput !== undefined ? { evalOutputContent: flags.searchOutput } : {}),
        ...(flags.status !== undefined ? { statusList: parseCommaList(flags.status) } : {}),
        ...(flags.filters !== undefined ? { filters: parseFilters(flags.filters) } : {}),
      },
    };
    const api = scope.viewType === "AGGREGATE" ? TASK_API.aggregateReport : TASK_API.report;

    if (settings.dryRun) {
      emitJson(ctx, {
        steps: [
          ...(flags.evalTargetCode === undefined
            ? [evalPreview(settings, TASK_API.get, { reqDTO: { id: flags.taskId } })]
            : []),
          evalPreview(settings, api, data),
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
    requireAggregatable(ref.task, scope);
    emitJson(
      ctx,
      await evalConsole(ctx.client, api, {
        ...data,
        reqDTO: { ...data.reqDTO, evalTargetCode: ref.evalTargetCode },
      }),
    );
  },
});

function parseFilters(value: string): unknown[] {
  const parsed = parseConfigValue(value, "--filters");
  if (!Array.isArray(parsed)) {
    throw new BailianError(
      "--filters must be a JSON/YAML array. / --filters 必须为 JSON/YAML 数组。",
      ExitCode.USAGE,
    );
  }
  return parsed;
}
