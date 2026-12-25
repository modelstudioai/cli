import {
  detectOutputFormat,
  doctorReportExitCode,
  formatCommand,
  quoteShellArgument,
  type CommandContext,
  type DoctorReport,
} from "bailian-cli-core";
import { ansi } from "bailian-cli-runtime";
import { renderDoctorText } from "./render.ts";

type EmitSurface = Pick<CommandContext, "identity" | "settings" | "flags" | "localize" | "output">;

function quoteHintValue(value: unknown, platform: NodeJS.Platform): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value);
  if (!text) return undefined;
  return quoteShellArgument(text, platform);
}

export function structuredOutputCommand(
  ctx: EmitSurface,
  commandPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const args = [commandPath, "--output", "json"];
  const account = commandPath === "doctor account";
  const agent = commandPath === "doctor agent";
  const auth = commandPath === "doctor auth";
  const filters: ReadonlyArray<readonly [string, unknown]> = [
    ...(agent ? [["--host", ctx.flags.host] as const] : []),
    ...(account ? [["--model", ctx.flags.model] as const] : []),
    ...(auth ? [["--type", ctx.flags.type] as const] : []),
    ...(account || auth ? [["--workspace-id", ctx.settings.workspaceId] as const] : []),
    ...(account || auth ? [["--console-region", ctx.settings.consoleRegion] as const] : []),
    ...(account || auth ? [["--console-site", ctx.settings.consoleSite] as const] : []),
    ...(account || auth
      ? [["--console-switch-agent", ctx.settings.consoleSwitchAgent] as const]
      : []),
    ...(account || (auth && ctx.settings.configName !== "default")
      ? [["--config", ctx.settings.configName] as const]
      : []),
  ];
  for (const [flag, raw] of filters) {
    const value = quoteHintValue(raw, platform);
    if (value) args.push(flag, value);
  }
  if (ctx.settings.dryRun) args.push("--dry-run");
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
