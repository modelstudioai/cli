/**
 * `doctor export`: build the redacted support package from a saved report.
 * Only error codes, request ids and the check summary leave the machine;
 * request/response bodies and auth headers are excluded by contract.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  BailianError,
  ExitCode,
  buildExportPackage,
  defineCommand,
  type DoctorReport,
} from "bailian-cli-core";
import { lastReportPath } from "./shared.ts";

const DEFAULT_EXPORT_PATH = "bailian-doctor-export.json";

export default defineCommand({
  description: {
    "en-US": "Export a redacted support package from the last (or a given) diagnosis report",
    "zh-CN": "从最近一次（或指定）诊断报告导出脱敏支持包",
  },
  auth: "none",
  defaultOutput: "json",
  defaultInteractiveOutput: "text",
  usageArgs: "[--report <path>] [--out <path>] [flags]",
  flags: {
    report: {
      type: "string",
      valueHint: "<path>",
      description: {
        "en-US": "Report JSON to export (default: the last saved diagnosis)",
        "zh-CN": "要导出的报告 JSON（默认：最近一次保存的诊断）",
      },
    },
    out: {
      type: "string",
      valueHint: "<path>",
      description: {
        "en-US": `Output file (default: ${DEFAULT_EXPORT_PATH})`,
        "zh-CN": `输出文件（默认：${DEFAULT_EXPORT_PATH}）`,
      },
    },
  },
  exampleArgs: ["", "--report ./report.json --out ./support-package.json"],
  notes: [
    {
      "en-US":
        "The package is previewable: it contains only error codes, request ids and the check summary.",
      "zh-CN": "支持包可预览：仅包含错误码、请求 ID 与检查摘要。",
    },
  ],
  async run(ctx) {
    const reportPath = ctx.flags.report ?? lastReportPath();
    let report: DoctorReport;
    try {
      const parsed = JSON.parse(readFileSync(reportPath, "utf-8")) as DoctorReport;
      if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.findings)) {
        throw new Error("not a doctor report (schemaVersion 1)");
      }
      report = parsed;
    } catch (error) {
      throw new BailianError(
        ctx.localize({
          "en-US": `Cannot read diagnosis report "${reportPath}": ${error instanceof Error ? error.message : String(error)}`,
          "zh-CN": `无法读取诊断报告 "${reportPath}"：${error instanceof Error ? error.message : String(error)}`,
        }),
        ExitCode.GENERAL,
        ctx.localize({
          "en-US": "Run a doctor command first, or pass --report <path>.",
          "zh-CN": "请先运行 doctor 命令，或传入 --report <路径>。",
        }),
      );
    }
    const outPath = resolve(ctx.flags.out ?? DEFAULT_EXPORT_PATH);
    const exportPackage = buildExportPackage(report, outPath);
    try {
      writeFileSync(outPath, JSON.stringify(exportPackage.contents, null, 2));
    } catch (error) {
      throw new BailianError(
        ctx.localize({
          "en-US": `Cannot write export package "${outPath}": ${error instanceof Error ? error.message : String(error)}`,
          "zh-CN": `无法写入导出包 "${outPath}"：${error instanceof Error ? error.message : String(error)}`,
        }),
        ExitCode.GENERAL,
      );
    }
    const preview = [
      ctx.localize({
        "en-US": `Redacted support package written to ${outPath}`,
        "zh-CN": `脱敏支持包已写入 ${outPath}`,
      }),
      JSON.stringify(exportPackage.contents, null, 2),
      ctx.localize({
        "en-US": "Excluded: request-body, response-body, auth-headers.",
        "zh-CN": "已排除：请求体、响应体、鉴权头。",
      }),
    ].join("\n");
    ctx.output.result(exportPackage, { text: preview });
  },
});
