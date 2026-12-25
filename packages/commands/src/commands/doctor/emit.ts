import {
  commandTargetArgs,
  detectOutputFormat,
  doctorReportExitCode,
  formatCommandArgs,
  type CommandContext,
  type DoctorReport,
} from "bailian-cli-core";
import { ansi } from "bailian-cli-runtime";
import { renderDoctorText } from "./render.ts";

type EmitSurface = Pick<CommandContext, "identity" | "settings" | "flags" | "localize" | "output">;

function filterArgumentValues(commandPath: string, ctx: EmitSurface): string[] {
  const filters: Record<string, readonly [string, unknown]> = {
    "doctor agent": ["--host", ctx.flags.host],
    "doctor account": ["--model", ctx.flags.model],
    "doctor auth": ["--type", ctx.flags.type],
  };
  const filter = filters[commandPath];
  if (!filter) return [];
  const [flag, raw] = filter;
  if (typeof raw !== "string" && typeof raw !== "number") return [];
  const value = String(raw);
  return value ? [flag, value] : [];
}

/**
 * Re-run command for one report. Every flag the current run resolved is
 * repeated, so the structured output describes the same target as the text one:
 * a route filter, the Console target, and the active config profile.
 */
export function structuredOutputCommand(
  ctx: EmitSurface,
  commandPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const consoleRoute = commandPath === "doctor account" || commandPath === "doctor auth";
  const args = ["--output", "json", ...filterArgumentValues(commandPath, ctx)];
  args.push(...commandTargetArgs(ctx.settings, { console: consoleRoute }));
  if (ctx.settings.dryRun) args.push("--dry-run");
  return formatCommandArgs(ctx.identity, commandPath, args, platform);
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
      binName: ctx.identity.binName,
    }),
  });
  process.exitCode = doctorReportExitCode(report);
}
