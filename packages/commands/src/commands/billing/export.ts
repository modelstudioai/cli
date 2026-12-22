import {
  ASYNC_FLAG,
  BailianError,
  defineCommand,
  ExitCode,
  type CommandContext,
} from "bailian-cli-core";
import { validateQueryFilters } from "../shared/modelstudio-filters.ts";
import {
  prepareModelStudioRequest,
  resolveModelStudioTarget,
  toModelStudioQueryParams,
} from "../shared/modelstudio-openapi.ts";
import { cell, heading, usageTable, wrapLines } from "../shared/usage-display.ts";
import { BILLING_ROW_FLAGS, billingRowRequest } from "./detail-query.ts";
import { billingActionPath } from "./query.ts";
import {
  checkDestination,
  checkTask,
  DETAIL_SCENE,
  finishTask,
  resumeHint,
  taskInfo,
  exportRequest,
  type BillingTask,
  type Target,
} from "./export-task.ts";

const OUTPUT_FILE = {
  type: "string",
  valueHint: "<path>",
  description: {
    "en-US": "Save the completed export to a new file. Existing files are not overwritten.",
    "zh-CN": "等待导出完成并保存到新文件，不覆盖已有文件。",
  },
} as const;
const REGION = { regionId: BILLING_ROW_FLAGS.regionId };
const invalidFile = {
  "en-US": "--output-file requires a non-empty path.",
  "zh-CN": "--output-file 需要非空文件路径。",
};
type Context = Pick<CommandContext, "output" | "client" | "localize" | "settings" | "identity">;
function common(ctx: Context, target: Target) {
  return {
    regionId: target.regionId,
    locale: ctx.localize({ "en-US": "en-US", "zh-CN": "zh-CN" }),
  };
}

function preview(
  ctx: Context,
  target: Target,
  action: "GetBillingTask" | "ListBillingTasks",
  query: Record<string, unknown>,
  options?: { outputFile?: string; async?: boolean },
) {
  const { endpoint, regionId } = prepareModelStudioRequest({
    target,
    path: billingActionPath(action),
    queryParams: toModelStudioQueryParams(query),
  });
  ctx.output.result({ action, method: "GET", endpoint, query, regionId, ...options });
}

function taskTable(rows: BillingTask[], zh: boolean) {
  if (!rows.length) return zh ? "暂无导出记录。" : "No billing exports.";
  return usageTable(
    zh
      ? ["任务 ID", "状态", "创建时间", "行数", "文件名"]
      : ["Task ID", "Status", "Created", "Rows", "File"],
    rows.map((task) => [
      cell(task.taskId),
      cell(task.status),
      cell(task.createdTime),
      cell(task.rowCount),
      cell(task.fileName),
    ]),
    [3],
  );
}

async function runTask(
  ctx: Context,
  target: Target,
  query: { locale: string; taskId?: string },
  download: boolean,
  file?: string,
) {
  if (file) await checkDestination(ctx, file);
  const initial = checkTask(
    ctx,
    await exportRequest<BillingTask>(ctx, target, "GetBillingTask", { ...query }),
    query.taskId,
  );
  const result = await finishTask(ctx, target, initial, query.locale, download, file);
  if (ctx.settings.output !== "text") {
    ctx.output.result(result);
    return;
  }
  const zh = query.locale === "zh-CN";
  const lines = [heading(zh ? "账单导出" : "Billing export"), "", taskTable([result], zh)];
  if ("outputFile" in result)
    lines.push("", wrapLines((zh ? "已保存至 " : "Saved to ") + cell(result.outputFile)));
  else lines.push("", resumeHint(ctx, target, result.taskId));
  ctx.output.result(result, { text: lines.join("\n") });
}

export const billingExport = defineCommand({
  auth: "openapi",
  description: {
    "en-US": "Export all matching billing details to a file, or submit with --async",
    "zh-CN": "导出全部匹配的账单明细，默认等待并下载，使用 --async 仅提交任务",
  },
  usageArgs: "[--output-file <path> | --async] [query flags]",
  flags: { ...BILLING_ROW_FLAGS, ...ASYNC_FLAG, outputFile: OUTPUT_FILE },
  notes: [
    {
      "en-US":
        "By default save to billing-<task-id> in the current directory with the file format extension. After two minutes of waiting, resume with export get.",
      "zh-CN":
        "默认在当前目录保存 billing-<任务ID>，扩展名与导出格式一致。等待两分钟后可用 export get 继续下载。",
    },
  ],
  exampleArgs: [
    "--days 7 --output-file ./billing.xlsx",
    "--model qwen-plus --days 30 --async --output json",
  ],
  validate(flags) {
    if (flags.async && flags.outputFile !== undefined)
      return {
        "en-US": "--async cannot be combined with --output-file.",
        "zh-CN": "--async 与 --output-file 不能同时使用。",
      };
    if (flags.outputFile !== undefined && !flags.outputFile.trim()) return invalidFile;
    return validateQueryFilters(flags);
  },
  async run(ctx) {
    const { query, target, body } = billingRowRequest(ctx);
    const request = { ...body, scene: DETAIL_SCENE, locale: query.locale };
    if (ctx.settings.dryRun)
      return preview(ctx, target, "GetBillingTask", request, {
        async: Boolean(ctx.flags.async),
        outputFile: ctx.flags.outputFile,
      });
    await runTask(ctx, target, request, !ctx.flags.async, ctx.flags.outputFile);
  },
});

export const billingExportGet = defineCommand({
  auth: "openapi",
  description: {
    "en-US": "Check an existing billing export, or wait and download it with --output-file",
    "zh-CN": "查询已有账单导出任务，指定 --output-file 可等待并下载",
  },
  usageArgs: "--task-id <id> [--output-file <path>]",
  flags: {
    ...REGION,
    taskId: {
      type: "string",
      required: true,
      valueHint: "<id>",
      description: { "en-US": "Billing export task ID", "zh-CN": "账单导出任务 ID" },
    },
    outputFile: OUTPUT_FILE,
  },
  exampleArgs: ["--task-id <id>", "--task-id <id> --output-file ./billing.xlsx"],
  validate(flags) {
    if (!flags.taskId?.trim())
      return {
        "en-US": "--task-id requires a non-empty task ID.",
        "zh-CN": "--task-id 需要非空的任务 ID。",
      };
    if (flags.outputFile !== undefined && !flags.outputFile.trim()) return invalidFile;
  },
  async run(ctx) {
    const target = resolveModelStudioTarget(ctx.client, ctx.flags.regionId);
    const query = { ...common(ctx, target), taskId: ctx.flags.taskId.trim() };
    if (ctx.settings.dryRun)
      return preview(ctx, target, "GetBillingTask", query, { outputFile: ctx.flags.outputFile });
    await runTask(ctx, target, query, Boolean(ctx.flags.outputFile), ctx.flags.outputFile);
  },
});

export const billingExportList = defineCommand({
  auth: "openapi",
  description: {
    "en-US": "List recent billing detail exports",
    "zh-CN": "列出近期账单明细导出任务",
  },
  usageArgs: "[--max-results <n>]",
  flags: {
    ...REGION,
    maxResults: {
      type: "number",
      valueHint: "<n>",
      description: {
        "en-US": "Recent tasks to return (1–50, default 20)",
        "zh-CN": "返回最近的任务数（1～50，默认 20）",
      },
    },
  },
  exampleArgs: ["", "--max-results 10 --output json"],
  validate({ maxResults = 20 }) {
    if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 50)
      return {
        "en-US": "--max-results must be an integer from 1 to 50.",
        "zh-CN": "--max-results 必须是 1 到 50 之间的整数。",
      };
  },
  async run(ctx) {
    const target = resolveModelStudioTarget(ctx.client, ctx.flags.regionId);
    const query = {
      ...common(ctx, target),
      scenes: [DETAIL_SCENE],
      taskTypes: ["EXPORT"],
      maxResults: ctx.flags.maxResults ?? 20,
    };
    const action = "ListBillingTasks";
    if (ctx.settings.dryRun) return preview(ctx, target, action, query);
    const data = await exportRequest<{ list: BillingTask[]; totalCount?: number }>(
      ctx,
      target,
      action,
      query,
    );
    if (!Array.isArray(data?.list))
      throw new BailianError(
        ctx.localize({
          "en-US": "Missing or invalid billing export list.",
          "zh-CN": "账单导出任务列表缺失或无效。",
        }),
        ExitCode.GENERAL,
      );
    const items = data.list.map((task) => taskInfo(checkTask(ctx, task)));
    const zh = query.locale === "zh-CN";
    ctx.output.result(
      { items, totalCount: data.totalCount ?? items.length },
      ctx.settings.output === "text"
        ? { text: heading(zh ? "账单导出记录" : "Billing exports") + "\n\n" + taskTable(items, zh) }
        : undefined,
    );
  },
});
