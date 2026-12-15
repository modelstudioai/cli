import {
  detectOutputFormat,
  doctorReportExitCode,
  formatCommand,
  type CommandContext,
  type DoctorReport,
} from "bailian-cli-core";
import { ansi } from "bailian-cli-runtime";
import { renderDoctorText } from "./render.ts";

type EmitSurface = Pick<CommandContext, "identity" | "settings" | "localize" | "output">;

/**
 * Single emit path for the whole `doctor` family: one report in, either the
 * JSON contract or the aligned text report out, plus the health exit code.
 *
 * Exit code is set through `process.exitCode` rather than thrown, because a
 * diagnostic must still print its report when a check fails, and the runtime
 * owns the actual process exit.
 */
export function emitDoctorReport(
  ctx: EmitSurface,
  report: DoctorReport,
  commandPath: string,
  extraHints: string[] = [],
): void {
  const format = detectOutputFormat(ctx.settings.output);
  if (format === "json") {
    ctx.output.result(report);
    process.exitCode = doctorReportExitCode(report);
    return;
  }
  const styles = ansi(process.stdout);
  const hints = [
    ctx.localize({
      "en-US": `Structured output: ${formatCommand(ctx.identity, `${commandPath} --output json`)}`,
      "zh-CN": `结构化输出：${formatCommand(ctx.identity, `${commandPath} --output json`)}`,
    }),
  ];
  hints.push(...extraHints);
  ctx.output.result(report, {
    text: renderDoctorText(report, {
      localize: ctx.localize,
      meta: {
        version: ctx.identity.version,
        platform: process.platform,
        arch: process.arch,
      },
      colorize: (value, tone) => styles[tone](value),
      width: process.stdout.columns,
      hints,
    }),
  });
  process.exitCode = doctorReportExitCode(report);
}
