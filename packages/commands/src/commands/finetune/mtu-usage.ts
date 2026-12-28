import {
  defineCommand,
  queryMtuUsageRecords,
  queryMtuUsageSummary,
  queryMtuUsageTotal,
  type FlagsDef,
  type MtuUsageFilterParams,
} from "bailian-cli-core";

import { formatMtuDuration } from "./mtu-shared.ts";

const USAGE_FILTER_FLAGS = {
  jobId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Filter by training job ID",
      "zh-CN": "按训练任务 ID 筛选",
    },
  },
  instanceId: {
    type: "string",
    valueHint: "<id>",
    description: {
      "en-US": "Filter by prepaid instance ID",
      "zh-CN": "按预付费实例 ID 筛选",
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
  chargeType: {
    type: "string",
    valueHint: "<type>",
    description: {
      "en-US": "Filter by charge type: mtu_prepaid / mtu_postpaid",
      "zh-CN": "按计费类型筛选：mtu_prepaid / mtu_postpaid",
    },
  },
  startTime: {
    type: "string",
    valueHint: "<iso-datetime>",
    description: {
      "en-US": "Time-range start (ISO 8601, e.g. 2026-03-01T00:00:00)",
      "zh-CN": "时间范围起点（ISO 8601，如 2026-03-01T00:00:00）",
    },
  },
  endTime: {
    type: "string",
    valueHint: "<iso-datetime>",
    description: {
      "en-US": "Time-range end (ISO 8601, e.g. 2026-03-31T23:59:59)",
      "zh-CN": "时间范围终点（ISO 8601，如 2026-03-31T23:59:59）",
    },
  },
} satisfies FlagsDef;

const USAGE_RECORDS_FLAGS = {
  ...USAGE_FILTER_FLAGS,
  status: {
    type: "string",
    valueHint: "<status>",
    description: {
      "en-US": "Filter by record status: running / completed",
      "zh-CN": "按记录状态筛选：running / completed",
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
      "en-US": "Results per page (default: 20)",
      "zh-CN": "每页结果数（默认：20）",
    },
  },
} satisfies FlagsDef;

const USAGE_TOTAL_FLAGS = {
  ...USAGE_FILTER_FLAGS,
  specCode: {
    type: "string",
    valueHint: "<spec>",
    description: {
      "en-US": "MTU spec code (required for the total query, e.g. MTU1)",
      "zh-CN": "训练单元规格编码（累计时长查询必填，如 MTU1）",
    },
    required: true,
  },
} satisfies FlagsDef;

function usageFilterParams(flags: {
  jobId?: string;
  instanceId?: string;
  specCode?: string;
  chargeType?: string;
  startTime?: string;
  endTime?: string;
}): MtuUsageFilterParams {
  return {
    jobId: flags.jobId || undefined,
    instanceId: flags.instanceId || undefined,
    specCode: flags.specCode || undefined,
    chargeType: flags.chargeType || undefined,
    startTime: flags.startTime || undefined,
    endTime: flags.endTime || undefined,
  };
}

/** Snake-case view of the shared filter flags, mirroring the usage-query body. */
function usageFilterPlan(flags: Record<string, string | number | undefined>) {
  return {
    ...(flags.jobId ? { job_id: flags.jobId } : {}),
    ...(flags.instanceId ? { instance_id: flags.instanceId } : {}),
    ...(flags.specCode ? { spec_code: flags.specCode } : {}),
    ...(flags.chargeType ? { charge_type: flags.chargeType } : {}),
    ...(flags.startTime ? { start_time: flags.startTime } : {}),
    ...(flags.endTime ? { end_time: flags.endTime } : {}),
  };
}

/** The shared `finetune mtu usage` command help listing the three actions. */
const USAGE_GROUP_NOTES = [
  {
    "en-US":
      "`usage records` lists usage records, `usage total` reports the cumulative duration (spec required), `usage summary` aggregates GPU-hours and job counts.",
    "zh-CN":
      "`usage records` 列出使用记录；`usage total` 查询累计使用时长（必须指定规格）；`usage summary` 汇总 GPU 时长与任务数。",
  },
];

export const finetuneMtuUsageRecords = defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "List MTU usage records with filters and pagination",
    "zh-CN": "查询训练单元（MTU）使用记录列表",
  },
  auth: "apiKey",
  usageArgs:
    "[--job-id <id>] [--instance-id <id>] [--spec-code <spec>] [--charge-type <type>] [--status <running|completed>] [--start-time <iso>] [--end-time <iso>] [--page <n>] [--page-size <n>]",
  flags: USAGE_RECORDS_FLAGS,
  exampleArgs: ["", "--spec-code MTU1 --status completed", "--job-id ft-xxx --page-size 10"],
  notes: USAGE_GROUP_NOTES,
  async run(ctx) {
    const { settings, flags } = ctx;
    if (settings.dryRun) {
      const resultData1 = {
        action: "finetune.mtu.usage.records",
        query_type: "records",
        ...usageFilterPlan(flags),
        ...(flags.status ? { status: flags.status } : {}),
        ...(flags.page !== undefined ? { page_no: flags.page } : {}),
        ...(flags.pageSize !== undefined ? { page_size: flags.pageSize } : {}),
      };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }
    const response = await queryMtuUsageRecords(ctx.client, {
      ...usageFilterParams(flags),
      status: flags.status || undefined,
      pageNo: flags.page,
      pageSize: flags.pageSize,
    });
    const payload = response.output ?? response.data ?? {};
    const records = (payload.records ?? []).map((record) => ({
      ...record,
      ...(typeof record.durationSeconds === "number"
        ? { duration_display: formatMtuDuration(record.durationSeconds) }
        : {}),
    }));
    const resultData2 = {
      items: records,
      total: payload.total,
      page_no: payload.page_no,
      page_size: payload.page_size,
      request_id: response.request_id,
    };
    ctx.output.result(
      resultData2,
      ctx.settings.output === "text" ? { text: JSON.stringify(resultData2, null, 2) } : undefined,
    );
  },
});

export const finetuneMtuUsageTotal = defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Report the cumulative MTU usage duration for a spec",
    "zh-CN": "查询训练单元（MTU）规格的累计使用时长",
  },
  auth: "apiKey",
  usageArgs:
    "--spec-code <spec> [--job-id <id>] [--instance-id <id>] [--charge-type <type>] [--start-time <iso>] [--end-time <iso>]",
  flags: USAGE_TOTAL_FLAGS,
  exampleArgs: ["--spec-code MTU1", "--spec-code MTU1 --start-time 2026-03-01T00:00:00"],
  notes: USAGE_GROUP_NOTES,
  async run(ctx) {
    const { settings, flags } = ctx;
    if (settings.dryRun) {
      const resultData1 = {
        action: "finetune.mtu.usage.total",
        query_type: "total",
        ...usageFilterPlan(flags),
      };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }
    const response = await queryMtuUsageTotal(ctx.client, {
      ...usageFilterParams(flags),
      specCode: flags.specCode,
    });
    const payload = response.output ?? response.data ?? {};
    const rawTotalSeconds = payload.totalDurationSeconds ?? payload.total_duration_seconds;
    const totalSeconds = typeof rawTotalSeconds === "number" ? rawTotalSeconds : undefined;
    const resultData2 = {
      ...payload,
      ...(totalSeconds !== undefined
        ? { total_duration_display: formatMtuDuration(totalSeconds) }
        : {}),
      request_id: response.request_id,
    };
    ctx.output.result(
      resultData2,
      ctx.settings.output === "text" ? { text: JSON.stringify(resultData2, null, 2) } : undefined,
    );
  },
});

export const finetuneMtuUsageSummary = defineCommand({
  defaultOutput: "json",
  description: {
    "en-US": "Summarize MTU GPU-hour usage and job counts",
    "zh-CN": "汇总训练单元（MTU）GPU 时长消耗与任务数",
  },
  auth: "apiKey",
  usageArgs:
    "[--job-id <id>] [--instance-id <id>] [--spec-code <spec>] [--charge-type <type>] [--start-time <iso>] [--end-time <iso>]",
  flags: USAGE_FILTER_FLAGS,
  exampleArgs: [
    "",
    "--spec-code MTU1",
    "--start-time 2026-03-01T00:00:00 --end-time 2026-03-31T23:59:59",
  ],
  notes: USAGE_GROUP_NOTES,
  async run(ctx) {
    const { settings, flags } = ctx;
    if (settings.dryRun) {
      const resultData1 = {
        action: "finetune.mtu.usage.summary",
        query_type: "summary",
        ...usageFilterPlan(flags),
      };
      ctx.output.result(
        resultData1,
        ctx.settings.output === "text" ? { text: JSON.stringify(resultData1, null, 2) } : undefined,
      );
      return;
    }
    const response = await queryMtuUsageSummary(ctx.client, usageFilterParams(flags));
    const payload = response.output ?? response.data ?? {};
    const rawTotalSeconds = payload.totalDurationSeconds ?? payload.total_duration_seconds;
    const totalSeconds = typeof rawTotalSeconds === "number" ? rawTotalSeconds : undefined;
    const resultData2 = {
      ...payload,
      ...(totalSeconds !== undefined
        ? { total_duration_display: formatMtuDuration(totalSeconds) }
        : {}),
      request_id: response.request_id,
    };
    ctx.output.result(
      resultData2,
      ctx.settings.output === "text" ? { text: JSON.stringify(resultData2, null, 2) } : undefined,
    );
  },
});
