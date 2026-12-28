import { BailianError, ExitCode } from "bailian-cli-core";
import { TASK_API, defineEvalCommand, emitJson, evalConsole, evalPreview } from "./shared.ts";
import { VIEW_FLAG } from "./report-shared.ts";

export default defineEvalCommand({
  description: {
    "en-US": "Get one case: full content of a sample row, or all samples of one question",
    "zh-CN": "查询单个 Case：逐次采样行的完整内容，或一道题的全部采样",
  },
  usageArgs:
    "--view sample --case-code <code> [--no-realtime] | --view aggregate --task-id <id> --eval-target-code <code> --eval-data-code <code>",
  flags: {
    ...VIEW_FLAG,
    taskId: {
      type: "number",
      valueHint: "<id>",
      description: { "en-US": "Task ID (aggregate view)", "zh-CN": "任务 ID（聚合视图）" },
    },
    caseCode: {
      type: "string",
      valueHint: "<code>",
      description: {
        "en-US": "Sample row code (evalOutputCode) from case list --view sample",
        "zh-CN": "逐次采样行 code（evalOutputCode），来自 case list --view sample",
      },
    },
    noRealtime: {
      type: "switch",
      description: {
        "en-US": "Do not refresh short-lived media URLs (default refreshes)",
        "zh-CN": "不刷新媒体短期 URL（默认刷新）",
      },
    },
    evalTargetCode: {
      type: "string",
      valueHint: "<code>",
      description: {
        "en-US": "Evaluation target code (aggregate view)",
        "zh-CN": "评测对象编码（聚合视图）",
      },
    },
    evalDataCode: {
      type: "string",
      valueHint: "<code>",
      description: {
        "en-US": "Question code (evalDataCode) from case list --view aggregate",
        "zh-CN": "题目编码（evalDataCode），来自 case list --view aggregate",
      },
    },
  },
  exampleArgs: [
    "--view sample --case-code <code>",
    "--view aggregate --task-id 123 --eval-target-code <code> --eval-data-code <code>",
  ],
  validate(flags) {
    if (flags.view === "aggregate") {
      if (flags.taskId === undefined || !flags.evalTargetCode || !flags.evalDataCode) {
        return {
          "en-US": "Aggregate view needs --task-id, --eval-target-code and --eval-data-code.",
          "zh-CN": "聚合视图需要 --task-id、--eval-target-code 与 --eval-data-code。",
        };
      }
      return undefined;
    }
    if (!flags.caseCode) {
      return {
        "en-US": "Sample view needs --case-code.",
        "zh-CN": "逐次采样视图需要 --case-code。",
      };
    }
    return undefined;
  },
  async run(ctx) {
    const { flags, settings } = ctx;
    const aggregate = flags.view === "aggregate";
    const data = aggregate
      ? {
          reqDTO: {
            taskId: flags.taskId,
            evalTargetCode: flags.evalTargetCode,
            evalDataCode: flags.evalDataCode,
          },
        }
      : { reqDTO: { code: flags.caseCode, realTime: !flags.noRealtime } };
    const api = aggregate ? TASK_API.aggregateReportItem : TASK_API.reportItem;
    if (settings.dryRun) {
      emitJson(ctx, evalPreview(settings, api, data));
      return;
    }
    const item = await evalConsole(ctx.client, api, data);
    if (item === null || item === undefined) {
      throw new BailianError("Case not found. / 未找到该 Case。", ExitCode.GENERAL);
    }
    emitJson(ctx, item);
  },
});
