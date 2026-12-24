import {
  detectOutputFormat,
  doctorReportExitCode,
  formatCommand,
  type CommandContext,
  type DoctorReport,
} from "bailian-cli-core";
import { ansi } from "bailian-cli-runtime";
import { renderDoctorText } from "./render.ts";

type EmitSurface = Pick<CommandContext, "identity" | "settings" | "flags" | "localize" | "output">;

function quoteHintValue(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value);
  if (!text) return undefined;
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(text)) return text;
  return `'${text.replaceAll("'", "'\\''")}'`;
}

export function structuredOutputCommand(ctx: EmitSurface, commandPath: string): string {
  const args = [commandPath, "--output", "json"];
  const filters: Array<[string, unknown]> = [
    ["--host", ctx.flags.host],
    ["--model", ctx.flags.model],
    ["--type", ctx.flags.type],
    ["--workspace-id", ctx.settings.workspaceId],
    ["--console-region", ctx.settings.consoleRegion],
    ["--console-site", ctx.settings.consoleSite],
  ];
  for (const [flag, raw] of filters) {
    const value = quoteHintValue(raw);
    if (value) args.push(flag, value);
  }
  return formatCommand(ctx.identity, args.join(" "));
}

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
  const structuredCommand = structuredOutputCommand(ctx, commandPath);
  const hints = [
    ctx.localize({
      "en-US": `Structured output: ${structuredCommand}`,
      "zh-CN": `结构化输出：${structuredCommand}`,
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
