import { BailianError, ExitCode, type Client } from "bailian-cli-core";
import {
  TASK_API,
  defineEvalCommand,
  emitJson,
  evalConsole,
  evalPreview,
  readErrorMessage,
  readJsonlRecords,
} from "./shared.ts";
import { toGraderFields } from "./annotation-set.ts";

interface AnnotationRow {
  code: string;
  status: "succeeded" | "failed";
  error?: string;
}

function validateRows(rows: Record<string, unknown>[]): void {
  for (const [index, row] of rows.entries()) {
    if (typeof row.case_code !== "string" || !row.case_code) {
      throw new BailianError(
        `Line ${index + 1}: case_code must be a non-empty string. / 第 ${index + 1} 行：case_code 必须为非空字符串。`,
        ExitCode.USAGE,
      );
    }
    if (!row.labels || typeof row.labels !== "object" || Array.isArray(row.labels)) {
      throw new BailianError(
        `Line ${index + 1}: labels must be an object. / 第 ${index + 1} 行：labels 必须为对象。`,
        ExitCode.USAGE,
      );
    }
  }
}

/**
 * The service has no batch API; each row is one request. Rows are sent one at a time because the
 * Console gateway throttles by request rate: a 45-row live import with 2 in flight had 15 rows
 * rejected with BailianGateway.FlowControl.Throttled, while one at a time passed all of them.
 */
export async function submitAnnotations(
  client: Pick<Client, "console">,
  rows: Record<string, unknown>[],
): Promise<AnnotationRow[]> {
  const results: AnnotationRow[] = [];
  for (const row of rows) {
    const code = row.case_code as string;
    try {
      await evalConsole(client, TASK_API.submitManualResult, {
        reqDTO: { code, graderFields: toGraderFields(row.labels as Record<string, unknown>) },
      });
      results.push({ code, status: "succeeded" });
    } catch (error) {
      results.push({ code, status: "failed", error: readErrorMessage(error) });
    }
  }
  return results;
}

export default defineEvalCommand({
  description: {
    "en-US": "Import manual annotations from a JSONL file, one {case_code, labels} per line",
    "zh-CN": "从 JSONL 文件批量导入人工标注，每行一个 {case_code, labels}",
  },
  usageArgs: "--file <labels.jsonl|-> [--yes]",
  flags: {
    file: {
      type: "string",
      valueHint: "<path|->",
      required: true,
      description: {
        "en-US":
          'JSONL file or stdin: {"case_code": "<code>", "labels": {"<dimension-key>": "Pass"}}',
        "zh-CN":
          'JSONL 文件或标准输入：{"case_code": "<code>", "labels": {"<dimension-key>": "Pass"}}',
      },
    },
  },
  exampleArgs: ["--file ./labels.jsonl"],
  risk: {
    level: "high",
    message: {
      "en-US":
        "Every row overwrites the existing annotation of its case; rows that fail keep their previous annotation.",
      "zh-CN": "每行都会覆盖对应 Case 的已有标注；失败的行保留原标注。",
    },
  },
  notes: [
    {
      "en-US":
        "All rows are processed even when some fail. The output lists succeeded/failed counts with each failure and the service error; the exit status is non-zero when anything failed.",
      "zh-CN":
        "部分失败也会处理完全部行。输出成功/失败数量、每条失败及服务端错误；存在失败时退出码非零。",
    },
    {
      "en-US":
        "Rows are submitted one at a time: the Console gateway throttles annotation requests by rate (BailianGateway.FlowControl.Throttled). A failed row keeps its previous annotation; re-run the same file to retry.",
      "zh-CN":
        "逐行顺序提交：控制台网关按速率限流标注请求（BailianGateway.FlowControl.Throttled）。失败的行保留原标注，重跑同一文件即可重试。",
    },
  ],
  async run(ctx) {
    const { flags, settings } = ctx;
    const rows = readJsonlRecords(flags.file);
    validateRows(rows);

    if (settings.dryRun) {
      emitJson(ctx, {
        steps: rows.map((row) =>
          evalPreview(settings, TASK_API.submitManualResult, {
            reqDTO: {
              code: row.case_code,
              graderFields: toGraderFields(row.labels as Record<string, unknown>),
            },
          }),
        ),
      });
      return;
    }

    const results = await submitAnnotations(ctx.client, rows);
    const failed = results.filter((row) => row.status === "failed");
    emitJson(ctx, {
      total: results.length,
      succeeded: results.length - failed.length,
      failed: failed.length,
      results,
    });
    if (failed.length > 0) {
      throw new BailianError(
        `${failed.length} of ${results.length} annotations failed. / ${results.length} 条标注中 ${failed.length} 条失败。`,
        ExitCode.GENERAL,
      );
    }
  },
});
