import {
  detectOutputFormat,
  doctorReportExitCode,
  type ResolutionSources,
  type CommandContext,
  type DoctorReport,
} from "bailian-cli-core";
import { ansi } from "bailian-cli-runtime";
import type { Localize } from "./checks.ts";
import { renderDoctorText } from "./render.ts";
import { doctorCommand, doctorProfileArgs, doctorTargetArgs } from "./formatting.ts";

type EmitSurface = Pick<
  CommandContext,
  "identity" | "settings" | "flags" | "localize" | "output"
> & { sources?: ResolutionSources };

/**
 * Repeat only filters accepted by the offline command path.
 */
function filterArgumentValues(commandPath: string, ctx: EmitSurface): string[] {
  // Credential-domain flags are removed from ctx.flags by runtime and retained
  // in the resolved sources. Doctor's replay command must read that same surface.
  const resolvedFlags = ctx.sources?.flags ?? {};
  const filters: Record<string, readonly (readonly [string, unknown])[]> = {
    "doctor agent": [["--host", ctx.flags.host]],
    "doctor account": [
      ["--model", ctx.flags.model],
      ["--base-url", resolvedFlags.baseUrl ?? ctx.flags.baseUrl],
    ],
    "doctor auth": [
      ["--type", ctx.flags.type],
      ["--base-url", resolvedFlags.baseUrl ?? ctx.flags.baseUrl],
    ],
  };
  const args: string[] = [];
  for (const [flag, raw] of filters[commandPath] ?? []) {
    if (typeof raw !== "string" && typeof raw !== "number") continue;
    const value = String(raw);
    if (value) args.push(flag, value);
  }
  return args;
}

/**
 * Re-run command for one report. Every flag the current run resolved is
 * repeated, so the structured output describes the same target as the text one:
 * a route filter, the model origin, the Console target, and the active config profile.
 * Secrets stay out of the printed command — a key comes from the Profile the hint
 * already names with `--config`.
 */
export function structuredOutputCommand(
  ctx: EmitSurface,
  commandPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const args = ["--output", "json", ...filterArgumentValues(commandPath, ctx)];
  const consoleRoute = commandPath === "doctor account" || commandPath === "doctor auth";
  args.push(
    ...(consoleRoute
      ? doctorTargetArgs(ctx.settings, { console: true })
      : doctorProfileArgs(ctx.settings)),
  );
  if (ctx.settings.dryRun) args.push("--dry-run");
  return doctorCommand(ctx.identity, commandPath, args, platform);
}

/**
 * A credential that came from this command's flags or its environment cannot ride
 * along in the printed re-run hint: writing it there would put a secret into a report
 * that persists to disk, and dropping it means the copied command signs as whatever
 * the named Profile holds instead. The hint stays useful, but only after the same
 * credentials are supplied again.
 */
export function credentialReentryHint(localize: Localize): string {
  return localize({
    "en-US":
      "This run signed with credentials that are not saved in the Profile. The re-run command above cannot carry them — supply the same credentials again, or the copy runs with the Profile's own.",
    "zh-CN":
      "本次运行使用的凭证没有保存在 Profile 中，上面的复查命令无法携带它们。请重新提供同一套凭证后再执行，否则复制的命令会改用 Profile 里保存的凭证。",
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
