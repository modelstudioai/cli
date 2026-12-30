import {
  detectOutputFormat,
  doctorReportExitCode,
  type CommandContext,
  type DoctorReport,
} from "bailian-cli-core";
import { ansi } from "bailian-cli-runtime";
import type { Localize } from "./checks.ts";
import { renderDoctorText } from "./render.ts";
import { doctorCommand, doctorProfileArgs } from "./formatting.ts";

type EmitSurface = Pick<CommandContext, "identity" | "settings" | "flags" | "localize" | "output">;

/** Only local reports can be reconstructed without changing the credential selection. */
export function structuredOutputCommand(
  ctx: EmitSurface,
  commandPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (commandPath === "doctor auth" || commandPath === "doctor account") return "--output json";
  const args = ["--output", "json"];
  if (commandPath === "doctor agent" && typeof ctx.flags.host === "string" && ctx.flags.host)
    args.push("--host", ctx.flags.host);
  args.push(...doctorProfileArgs(ctx.settings));
  if (ctx.settings.dryRun) args.push("--dry-run");
  return doctorCommand(ctx.identity, commandPath, args, platform);
}

export function credentialReentryHint(localize: Localize): string {
  return localize({
    "en-US": "Use the same temporary credentials or Base URL when you run the check again.",
    "zh-CN": "复查时请重新提供本次使用的临时凭证或 Base URL。",
  });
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
    ctx.localize(
      structuredCommand === "--output json"
        ? {
            "en-US": "For structured output, set --output json on the original command.",
            "zh-CN": "查看结构化结果时，请在原命令中指定 --output json。",
          }
        : {
            "en-US": `Structured output: ${structuredCommand}`,
            "zh-CN": `结构化输出：${structuredCommand}`,
          },
    ),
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
